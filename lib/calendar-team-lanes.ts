import type { SupabaseClient } from '@supabase/supabase-js'

import { nyDayRangeUtc } from '@/lib/calendar-business-tz'
import type { CalendarProfile } from '@/lib/calendar-profile'
import { fetchSalesCalendarSlice } from '@/lib/calendar-sales'
import { filterAppointmentsByCalendarScope } from '@/lib/calendar-scope-filters'
import type { CalendarAccessLevel } from '@/lib/permissions'
import { orgDb } from '@/lib/supabase/org-db'
import type { DbUserRole } from '@/lib/types/database'

/**
 * The calendar's Team view (one lane per closer for one day). Moved off the browser 2026-12-23: TeamLaneView ran these reads
 * with the browser Supabase client, which holds no session (httpOnly cookie), so lead names never loaded. Same reads, now with
 * the person's own token on the server (row-level security unchanged, like GET /api/calendar/data), scoped by the calendar
 * level the SERVER derives (never the page's claim).
 */

// Typed as DbUserRole: an unknown label makes Postgres reject the entire query (22P02) and the lane view renders empty.
export const LANE_CLOSER_ROLES: DbUserRole[] = ['sales_rep', 'closer', 'sales_manager', 'setter_manager', 'admin']

type CloserRow = { id: string; full_name: string | null; team_id?: string | null; region_id?: string | null }
type LeadRow = { id: string; homeowner_name: string | null; phone: string | null }
type AppointmentRow = { id: string; closer_user_id: string | null; canvasser_user_id: string | null; lead_id: string | null; status: string; [k: string]: unknown }

export async function loadTeamLanes(
  userClient: SupabaseClient,
  profile: CalendarProfile,
  calendarAccess: CalendarAccessLevel,
  opts: { date: Date; regionId: string; teamId: string; memberId: string }
) {
  if (calendarAccess === 'none') return { closers: [] as CloserRow[], appointments: [] as unknown[], calendarError: null as string | null }
  const orgId = profile.org_id
  const db = orgDb(userClient, orgId)
  const viewerRegionId = profile.region_id ?? ''
  const viewerTeamId = profile.team_id ?? ''
  const { regionId, teamId, memberId } = opts

  let closersQuery = db.from('users').select('id, full_name, team_id, region_id').in('role', LANE_CLOSER_ROLES).order('full_name')
  if (calendarAccess === 'team' && viewerTeamId) {
    closersQuery = closersQuery.eq('team_id', viewerTeamId)
  } else if (calendarAccess === 'regional') {
    if (viewerRegionId) closersQuery = closersQuery.eq('region_id', viewerRegionId)
    if (teamId) closersQuery = closersQuery.eq('team_id', teamId)
  } else if (calendarAccess === 'admin') {
    if (regionId) closersQuery = closersQuery.eq('region_id', regionId)
    if (teamId) closersQuery = closersQuery.eq('team_id', teamId)
  }
  if (memberId) closersQuery = closersQuery.eq('id', memberId)
  const { data: closersData } = await closersQuery
  const closers = (closersData || []) as CloserRow[]

  const { start, end } = nyDayRangeUtc(opts.date)
  const { rows, error: calendarError } = await fetchSalesCalendarSlice(userClient, {
    orgId,
    authUserId: profile.auth_user_id || profile.id,
    profile,
    start,
    end,
    canAccessTeamCalendar: true,
    selectedMemberId: memberId,
    selectedUserId: 'all',
    teamLaneFullOrg: true,
  })

  // Full day in the company: unassigned + every assigned inspection (closers outside the lane list too).
  let appts = ((rows || []) as unknown as AppointmentRow[]).filter((a) => a.status !== 'cancelled')

  const allCloserIds = Array.from(new Set(appts.map((a) => a.closer_user_id).filter(Boolean))) as string[]
  const closerMetaById: Record<string, { full_name: string | null; region_id: string | null; team_id: string | null }> = {}
  if (allCloserIds.length > 0) {
    const { data } = await db.from('users').select('id, full_name, region_id, team_id').in('id', allCloserIds)
    for (const u of (data || []) as Array<{ id: string; full_name: string | null; region_id: string | null; team_id: string | null }>) {
      closerMetaById[u.id] = { full_name: u.full_name, region_id: u.region_id, team_id: u.team_id }
    }
  }
  const userById = new Map(Object.entries(closerMetaById).map(([id, m]) => [id, { team_id: m.team_id, region_id: m.region_id }]))
  appts = filterAppointmentsByCalendarScope(appts, { calendarAccess, viewerRegionId, viewerTeamId, regionId, teamId, memberId, userById })

  const leadIds = Array.from(new Set(appts.map((a) => a.lead_id).filter(Boolean))) as string[]
  const setterIds = Array.from(new Set(appts.map((a) => a.canvasser_user_id).filter(Boolean))) as string[]
  let leadsMap: Record<string, LeadRow> = {}
  if (leadIds.length > 0) {
    const { data } = await db.from('leads').select('id, homeowner_name, phone').in('id', leadIds)
    leadsMap = Object.fromEntries(((data || []) as LeadRow[]).map((lead) => [lead.id, lead]))
  }
  let setterMap: Record<string, string> = {}
  if (setterIds.length > 0) {
    const { data } = await db.from('users').select('id, full_name').in('id', setterIds)
    setterMap = Object.fromEntries(((data || []) as CloserRow[]).map((s) => [s.id, s.full_name || 'Unknown']))
  }

  const appointments = appts.map((appt) => ({
    ...appt,
    lead: appt.lead_id ? leadsMap[appt.lead_id] || null : null,
    closer_name: appt.closer_user_id ? closerMetaById[appt.closer_user_id]?.full_name || null : null,
    canvasser_name: appt.canvasser_user_id ? setterMap[appt.canvasser_user_id] || null : null,
  }))
  return { closers, appointments, calendarError }
}
