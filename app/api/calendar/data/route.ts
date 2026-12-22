/**
 * GET /api/calendar/data?start=ISO&end=ISO&selectedUserId=all|<id>&selectedMemberId=<id>
 *
 * Everything the calendar page shows for one date range: people, regions, teams, appointments (with lead /
 * opportunity labels) and, for the ops view, scheduled production jobs.
 *
 * Moved server-side 2026-12-22 (security audit M1): the page used to receive the person's sign-in token from
 * /api/calendar/profile and query Supabase from the browser with it. The same queries now run here with a
 * user-token client built from the session cookie, so row-level security (and therefore what each person sees)
 * is unchanged, and no token reaches page JavaScript.
 */
import { NextRequest, NextResponse } from 'next/server'
import { CompanyLookupUnavailableError, requireAuthApi } from '@/lib/auth'
import { loadCalendarProfile } from '@/lib/calendar-profile'
import { fetchSalesCalendarSlice, loadCalendarDealNames, type DealNameReader } from '@/lib/calendar-sales'
import { chunks } from '@/lib/id-chunks'
import { deriveCalendarAccess } from '@/lib/permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { createRequestScopedClient, getRequestAccessToken } from '@/lib/supabase/request-client'
import { orgDb } from '@/lib/supabase/org-db'

export const dynamic = 'force-dynamic'

/** Widest range the page asks for is the 6-week month grid; anything wider is refused. */
const MAX_RANGE_MS = 62 * 24 * 60 * 60 * 1000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(req: NextRequest) {
  let authUserId: string
  try {
    const ctx = await requireAuthApi()
    if (ctx.support) return NextResponse.json({ error: 'Not available in support access' }, { status: 403 })
    authUserId = ctx.authUser.id
  } catch (err) {
    if (err instanceof CompanyLookupUnavailableError) {
      return NextResponse.json({ error: 'Service unavailable', code: err.code }, { status: 503 })
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const token = getRequestAccessToken()
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const sp = req.nextUrl.searchParams
  const start = new Date(sp.get('start') || '')
  const end = new Date(sp.get('end') || '')
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start || end.getTime() - start.getTime() > MAX_RANGE_MS) {
    return NextResponse.json({ error: 'Invalid date range' }, { status: 400 })
  }
  const rawUser = sp.get('selectedUserId') || 'all'
  const selectedUserId = rawUser === 'all' || UUID_RE.test(rawUser) ? rawUser : 'all'
  const rawMember = sp.get('selectedMemberId') || ''
  const selectedMemberId = UUID_RE.test(rawMember) ? rawMember : ''

  try {
    const loaded = await loadCalendarProfile(createServiceClient(), authUserId)
    if ('error' in loaded) return NextResponse.json({ error: loaded.error }, { status: 404 })
    const profile = loaded.profile

    // RLS applies: these reads see exactly what the person's own token saw in the browser before.
    const userClient = createRequestScopedClient(token)
    const db = orgDb(userClient, profile.org_id)

    const calendarAccess = deriveCalendarAccess(profile)
    const canAccessTeamCalendar = calendarAccess !== 'none'

    const { data: usersData } = await db.from('users').select('id, full_name, role, team_id, region_id').order('full_name')
    const users = (usersData || []) as Array<{ id: string; full_name: string | null }>

    let regions: unknown[] = []
    let teams: unknown[] = []
    if (canAccessTeamCalendar) {
      if (calendarAccess === 'admin' || calendarAccess === 'regional') {
        const { data } = await db.from('regions').select('id, name').order('name')
        regions = data || []
      }
      let teamsQuery = db.from('teams').select('id, name, region_id').order('name')
      if (calendarAccess === 'regional' && profile.region_id) teamsQuery = teamsQuery.eq('region_id', profile.region_id)
      if (calendarAccess === 'team' && profile.team_id) teamsQuery = teamsQuery.eq('id', profile.team_id)
      const { data } = await teamsQuery
      teams = data || []
    }

    // Deal NAMES for people on the company-wide calendar come from the service client (company-pinned, name only): a closer's own token
    // reads only their own deals since closer_own_records (migration 202612220237), which would blank labels the app lets them see.
    // Same rule as POST /api/calendar/deal-names. Everyone else reads names with their own token, as before.
    const serviceDb = orgDb(createServiceClient(), profile.org_id)
    const dealNameReader: DealNameReader | undefined = canAccessTeamCalendar
      ? async (ids) => {
          const names: Record<string, string> = {}
          for (const part of chunks(ids)) {
            const { data, error } = await serviceDb.from('opportunities').select('id, name').in('id', part)
            if (error) throw new Error(error.message)
            for (const o of (data ?? []) as Array<{ id: string; name: string | null }>) names[o.id] = o.name || ''
          }
          return names
        }
      : undefined

    const { rows: calendarRows, error: calendarError } = await fetchSalesCalendarSlice(userClient, {
      orgId: profile.org_id,
      authUserId: profile.auth_user_id || profile.id,
      profile,
      start,
      end,
      canAccessTeamCalendar,
      selectedMemberId,
      selectedUserId,
      dealNameReader,
    })

    const leadIds = Array.from(new Set(calendarRows.map((a) => a.lead_id).filter(Boolean))) as string[]
    const leadsMap: Record<string, { homeowner_name: string | null; address_text: string | null }> = {}
    if (leadIds.length > 0) {
      const { data: leadsData } = await db.from('leads').select('id, homeowner_name, address_text').in('id', leadIds)
      for (const lead of leadsData || []) leadsMap[lead.id] = lead
    }

    const opportunityIds = Array.from(new Set(calendarRows.map((a) => a.opportunity_id).filter(Boolean))) as string[]
    const opportunityNameById = await loadCalendarDealNames(userClient, opportunityIds, {
      orgWide: canAccessTeamCalendar,
      serverReader: dealNameReader,
    })

    const appointments = calendarRows.map((apt) => {
      const closer = users.find((u) => u.id === apt.closer_user_id)
      const canvasser = users.find((u) => u.id === apt.canvasser_user_id)
      let lead: { homeowner_name: string | null; address_text: string | null } | null = apt.lead_id ? leadsMap[apt.lead_id] ?? null : null
      if (!lead && apt._calendarSource === 'close_only') {
        lead = { homeowner_name: apt.notes?.replace(/^Close — /, '') || 'Scheduled close', address_text: null }
      }
      const oid = apt.opportunity_id
      return {
        ...apt,
        closer: closer ? { full_name: closer.full_name } : null,
        canvasser: canvasser ? { full_name: canvasser.full_name } : null,
        lead: lead ? { homeowner_name: lead.homeowner_name, address_text: lead.address_text } : null,
        opportunity: oid ? { id: oid, name: opportunityNameById[oid] ?? null } : undefined,
      }
    })

    // Ops calendar: production jobs. Sales view: inspections + closes only.
    let jobs: unknown[] = []
    if (profile.dashboard_view === 'ops') {
      const { data: jobsData } = await db
        .from('production_jobs')
        .select(`
          id, job_number, scheduled_date, scheduled_time_start, address_text, job_type, status,
          customer:customers(name),
          assigned_crew:crews(name, color)
        `)
        .not('scheduled_date', 'is', null)
        .in('status', ['scheduled', 'in_progress'])
        .gte('scheduled_date', start.toISOString().split('T')[0])
        .lte('scheduled_date', end.toISOString().split('T')[0])
        .order('scheduled_date')
      jobs = jobsData || []
    }

    return NextResponse.json({ users: usersData || [], regions, teams, appointments, jobs, calendarError })
  } catch (err) {
    console.error('GET /api/calendar/data error:', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}
