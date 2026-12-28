import { dealHiddenFrom, limitCol } from '@/lib/category-scope'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { mayBookNextVisit } from '@/lib/close-visit'
import { fetchOrgAppointmentTypesFromTable, getCloseSlotDurationFromTable } from '@/lib/org-appointment-types'
import { loadSchedulingPeople } from '@/lib/scheduling-people'

export const dynamic = 'force-dynamic'

function getSessionFromRequest(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const projectRef = supabaseUrl.match(/https:\/\/([^.]+)\./)?.[1] || ''
  const cookieName = `sb-${projectRef}-auth-token`

  const singleCookie = req.cookies.get(cookieName)
  if (singleCookie?.value) {
    try {
      const decoded = decodeURIComponent(singleCookie.value)
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }

  const chunks: string[] = []
  let i = 0
  while (true) {
    const chunk = req.cookies.get(`${cookieName}.${i}`)
    if (!chunk?.value) break
    chunks.push(chunk.value)
    i++
  }

  if (chunks.length > 0) {
    try {
      const decoded = decodeURIComponent(chunks.join(''))
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }

  return null
}

export async function GET(request: NextRequest) {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
    const sessionData = getSessionFromRequest(request)

    if (!sessionData?.access_token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }


    const activeSession = await getActiveSessionUser(sessionData.access_token)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const {
      data: { user },
      error: userError,
    } = activeSession
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const admin = createServiceClient()

    const { data: profile, error: profileError } = await admin
      .from('users')
      .select(`id, org_id, role, custom_role_id, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (profileError || !profile?.org_id) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    const { searchParams } = request.nextUrl
    const opportunityId = searchParams.get('opportunity_id')
    const closeId = searchParams.get('id')
    const scheduledAppointmentId = searchParams.get('scheduled_appointment_id')

    if (!opportunityId) {
      return NextResponse.json({ error: 'opportunity_id is required' }, { status: 400 })
    }

    const { data: opportunity, error: oppError } = await admin
      .from('opportunities')
      .select('id, org_id, owner_user_id, setter_user_id, address_text, lead_id, customer_id, inspection_notes, leads(homeowner_name, phone), customers(name)')
      .eq('id', opportunityId)
      .eq('org_id', profile.org_id)
      .maybeSingle()

    if (oppError || !opportunity) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    if (await dealHiddenFrom(admin, profile, opportunityId)) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    let closerName: string | null = null
    if (opportunity.owner_user_id) {
      const { data: closer } = await admin
        .from('users')
        .select('full_name')
        .eq('id', opportunity.owner_user_id)
        .maybeSingle()
      closerName = closer?.full_name || null
    }

    const customerName =
      (opportunity.leads as { homeowner_name?: string | null } | null)?.homeowner_name ||
      (opportunity.customers as { name?: string | null } | null)?.name ||
      null

    // book=1: the scheduler for the deal's next close visit, opened on the person who ran the last one.
    if (searchParams.get('book') === '1') {
      const [{ data: visit }, { data: answer }] = scheduledAppointmentId
        ? await Promise.all([
            admin.from('scheduled_appointments').select('id, closer_user_id, canvasser_user_id').eq('id', scheduledAppointmentId).eq('opportunity_id', opportunityId).eq('org_id', profile.org_id).maybeSingle(),
            admin.from('close_appointments').select('notes').eq('scheduled_appointment_id', scheduledAppointmentId).eq('org_id', profile.org_id).not('outcome', 'is', null).limit(1).maybeSingle(),
          ])
        : [{ data: null }, { data: null }]
      if (scheduledAppointmentId && !visit) return NextResponse.json({ error: 'Visit not found' }, { status: 404 })
      const closerId: string | null = visit?.closer_user_id ?? opportunity.owner_user_id ?? null
      const canBook = await mayBookNextVisit(admin, profile, [closerId, visit?.canvasser_user_id, opportunity.owner_user_id, opportunity.setter_user_id])
      const [people, types] = canBook ? await Promise.all([loadSchedulingPeople(admin, profile.org_id, closerId), fetchOrgAppointmentTypesFromTable(admin, profile.org_id)]) : [{ users: [], teams: [] }, []]
      return NextResponse.json({
        mode: 'book' as const,
        opportunity: { id: opportunity.id, address_text: opportunity.address_text, customer_name: customerName },
        closer_name: closerName,
        can_book: canBook,
        closer_user_id: closerId,
        duration_minutes: getCloseSlotDurationFromTable(types, 'close', 60),
        // What was written about the visit goes to whoever runs the next one.
        notes: (answer ? answer.notes : opportunity.inspection_notes) ?? null,
        ...people,
      })
    }

    if (closeId) {
      const { data: closeRow, error: crErr } = await admin
        .from('close_appointments')
        .select('*')
        .eq('id', closeId)
        .eq('opportunity_id', opportunityId)
        .eq('org_id', profile.org_id)
        .maybeSingle()

      if (crErr || !closeRow) {
        return NextResponse.json({ error: 'Close appointment not found' }, { status: 404 })
      }

      return NextResponse.json({
        opportunity: {
          id: opportunity.id,
          address_text: opportunity.address_text,
          customer_name: customerName,
        },
        closer_name: closerName,
        close_appointment: closeRow,
        mode: 'close_row' as const,
      })
    }

    if (scheduledAppointmentId) {
      const { data: sa, error: saErr } = await admin
        .from('scheduled_appointments')
        .select('id, scheduled_for, opportunity_id, org_id, appointment_type')
        .eq('id', scheduledAppointmentId)
        .eq('opportunity_id', opportunityId)
        .eq('org_id', profile.org_id)
        .maybeSingle()

      if (saErr || !sa) {
        return NextResponse.json({ error: 'Scheduled appointment not found' }, { status: 404 })
      }

      return NextResponse.json({
        opportunity: {
          id: opportunity.id,
          address_text: opportunity.address_text,
          customer_name: customerName,
        },
        closer_name: closerName,
        scheduled_appointment: sa,
        mode: 'legacy_scheduled' as const,
      })
    }

    return NextResponse.json({ error: 'id or scheduled_appointment_id is required' }, { status: 400 })
  } catch (e) {
    console.error('GET /api/close-appointments/context', e)
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Internal server error' },
      { status: 500 }
    )
  }
}
