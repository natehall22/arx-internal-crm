import type { SupabaseClient } from '@supabase/supabase-js'

import { calendarConnectedUserIds } from '@/lib/calendar/connection'
import { canReceiveCanvassAppointment } from '@/lib/canvass-appointment-eligibility'
import { orgDb } from '@/lib/supabase/org-db'

export type SchedulingPeople = { users: Array<{ id: string; full_name: string; has_calendar: boolean }>; teams: Array<{ id: string; name: string }> }

/**
 * Who the scheduler offers: people who take visits and have a calendar connected, and the teams (round robin). `alsoUserId` = the person
 * who ran the last visit: always offered while active, so a company with no calendars connected can still book them again.
 */
export async function loadSchedulingPeople(admin: SupabaseClient, orgId: string, alsoUserId?: string | null): Promise<SchedulingPeople> {
  const db = orgDb(admin, orgId)
  const [{ data: people }, { data: teams }] = await Promise.all([
    db.from('users').select('id, full_name, role, can_receive_appointments, active').order('full_name', { ascending: true }),
    db.from('teams').select('id, name').order('name', { ascending: true }),
  ])
  const all = (people ?? []) as Array<{ id: string; full_name: string; role: string | null; can_receive_appointments: boolean | null; active: boolean | null }>
  const eligible = all.filter((u) => canReceiveCanvassAppointment(u) || (u.id === alsoUserId && u.active !== false))
  // Only this company's users (the token table spans every company).
  const connected = await calendarConnectedUserIds(admin, eligible.map((u) => u.id))
  return {
    users: eligible.filter((u) => connected.has(u.id) || u.id === alsoUserId).map((u) => ({ id: u.id, full_name: u.full_name, has_calendar: connected.has(u.id) })),
    teams: (teams ?? []) as SchedulingPeople['teams'],
  }
}
