import { limitCol } from '@/lib/category-scope'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { APPT_LIST_CAP } from '@/lib/appointment-tiles'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { appointmentVisibility, applyNeedsFeedback } from '@/lib/appointments-scope'
import { getAccessTokenFromApiRequest } from '@/lib/supabase-api-request-auth'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { orgDb } from '@/lib/supabase/org-db'
import { resolveCloseOutcomeLabel, type CloseOutcomeConfigRow } from '@/lib/close-outcomes'

export const dynamic = 'force-dynamic'

function getAuthClient(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  const accessToken = getAccessTokenFromApiRequest(req)

  return {
    client: createClient(supabaseUrl, supabaseKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: accessToken
        ? { headers: { Authorization: `Bearer ${accessToken}` } }
        : undefined,
    }),
    accessToken,
  }
}

// GET - List appointments
export async function GET(request: NextRequest) {
  try {
    const { accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const activeSession = await getActiveSessionUser(accessToken)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const { data: { user }, error: userError } = activeSession
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    // Get user profile
    const { data: profile } = await adminClient
      .from('users')
      .select(`org_id, role, team_id, region_id, custom_role_id, is_super_admin${await limitCol()}, custom_role:custom_roles(name, display_name)` as '*')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    const searchParams = request.nextUrl.searchParams
    const filter = searchParams.get('filter') || 'upcoming'
    const visibility = await appointmentVisibility(adminClient, user.id, profile as never)
    const { canReassign } = visibility

    // Build query
    let query = adminClient
      .from('scheduled_appointments')
      .select(`
        *,
        leads(homeowner_name, phone, address_text)
      `)
      .eq('org_id', profile.org_id)

    // Filter based on role - reps only see their own; scheduling managers see all.
    // Inside-sales users additionally see insurance_call rows (their calendar — calls have no closer).
    query = visibility.apply(query)

    // Apply time filters
    const now = new Date().toISOString()
    
    if (filter === 'upcoming') {
      query = query.gte('scheduled_for', now).eq('status', 'scheduled')
    } else if (filter === 'past') {
      query = query.lt('scheduled_for', now)
    } else if (filter === 'needs_feedback') {
      // One rule shared with the ticker count (lib/appointments-scope.ts): insurance calls and adjuster meetings never take the
      // inspection feedback form; a visit with no type does.
      query = applyNeedsFeedback(query, now)
    }

    query = query.order('scheduled_for', { ascending: filter === 'upcoming' })

    const { data: appointmentsAll, error: appointmentsError } = await query.limit(APPT_LIST_CAP)

    if (appointmentsError) {
      console.error('Appointments fetch error:', appointmentsError)
      return NextResponse.json({ error: 'Failed to fetch appointments' }, { status: 500 })
    }

    // Limited to some work categories: only appointments on leads inside them (no limit = unchanged).
    const appointments = appointmentsAll ? await visibility.scopeRows(appointmentsAll) : appointmentsAll

    // Get user info for closers and setters
    const userIds = new Set<string>()
    appointments?.forEach(apt => {
      if (apt.closer_user_id) userIds.add(apt.closer_user_id)
      if (apt.canvasser_user_id) userIds.add(apt.canvasser_user_id)
    })

    let usersMap: Record<string, any> = {}
    if (userIds.size > 0) {
      const { data: usersData } = await adminClient
        // org-scope-ok: ids come from rows loaded company-scoped above, then category-filtered
        .from('users')
        .select('id, full_name, role')
        .in('id', Array.from(userIds))

      usersData?.forEach(u => {
        usersMap[u.id] = u
      })
    }

    // Get feedback/status updates for appointments
    const appointmentIds = appointments?.map(a => a.id) || []
    let feedbackMap: Record<string, any> = {}
    
    if (appointmentIds.length > 0) {
      const { data: statusUpdates, error: statusError } = await adminClient
        // org-scope-ok: ids come from rows loaded company-scoped above, then category-filtered
        .from('inspection_status_updates')
        .select('appointment_id, outcome, notes, setter_feedback, completed_at:created_at')
        .in('appointment_id', appointmentIds)
        .order('created_at', { ascending: false })
      if (statusError) throw new Error(`appointment feedback: ${statusError.message}`)
      
      // Get the most recent feedback for each appointment
      statusUpdates?.forEach(update => {
        if (!feedbackMap[update.appointment_id]) {
          feedbackMap[update.appointment_id] = update
        }
      })
    }

    // A close visit's answer is on its close row.
    const closeIds = (appointments ?? []).filter((a) => a.appointment_type === 'close' && !feedbackMap[a.id]).map((a) => a.id)
    if (closeIds.length > 0) {
      const db = orgDb(adminClient, profile.org_id)
      const [{ data: answers, error: answersError }, { data: org }] = await Promise.all([
        db.from('close_appointments').select('scheduled_appointment_id, outcome, notes, outcome_submitted_at').in('scheduled_appointment_id', closeIds).not('outcome', 'is', null).order('outcome_submitted_at'), // the newest answer of a visit is set last
        adminClient.from('orgs').select('close_outcomes:settings->close_outcomes').eq('id', profile.org_id).maybeSingle(),
      ])
      if (answersError) throw new Error(`close answers: ${answersError.message}`)
      for (const a of answers ?? []) {
        feedbackMap[a.scheduled_appointment_id] = { outcome: resolveCloseOutcomeLabel(a.outcome, (org as { close_outcomes?: CloseOutcomeConfigRow[] } | null)?.close_outcomes), notes: a.notes, setter_feedback: null, completed_at: a.outcome_submitted_at }
      }
    }

    // Add user info and feedback to appointments
    const enrichedAppointments = appointments?.map(apt => ({
      ...apt,
      closer: apt.closer_user_id ? usersMap[apt.closer_user_id] : null,
      setter: apt.canvasser_user_id ? usersMap[apt.canvasser_user_id] : null,
      feedback: feedbackMap[apt.id] || null,
    }))

    // Get all users for reassignment dropdown (scheduling managers only)
    let allUsers: any[] = []
    if (canReassign) {
      const { data: orgUsers } = await adminClient
        .from('users')
        .select('id, full_name, role')
        .eq('org_id', profile.org_id)
        .in('role', ['sales_rep', 'closer', 'canvasser', 'sales_manager', 'regional_manager'])
        .order('full_name')

      allUsers = orgUsers || []
    }

    return NextResponse.json({
      appointments: enrichedAppointments || [],
      users: allUsers,
      profile: { role: profile.role },
      canReassign,
      time_zone: await loadOrgTimeZone(adminClient, profile.org_id),
    })
  } catch (error) {
    console.error('Appointments API error:', error)
    return NextResponse.json({ error: 'Failed to fetch appointments' }, { status: 500 })
  }
}
