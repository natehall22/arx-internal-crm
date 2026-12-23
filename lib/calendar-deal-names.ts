/**
 * Deal NAMES for calendar labels, read with the service client (server only). ONE reader for POST /api/calendar/deal-names and
 * GET /api/calendar/data.
 *
 * Why: a closer's own token reads only their own deals (closer_own_records, migration 202612220237), which would blank labels on a
 * calendar the app lets them see. So the label is read here, limited to what the person's calendar level covers:
 *   - 'admin'    -> any deal in their company;
 *   - 'regional' -> deals with someone from their region on them (owner, setter, assigned rep, or an appointment's closer / canvasser);
 *   - 'team'     -> the same, for their team;
 *   - 'none'     -> nothing (deriveCalendarAccess already denies field roles before any grant).
 * A deal has no name column: its label is its address. Label only: never an amount, status or owner. Every query is pinned to the company. A failed read throws (callers fall back / 500).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { chunks } from '@/lib/id-chunks'
import type { CalendarAccessLevel } from '@/lib/permissions'
import { orgDb } from '@/lib/supabase/org-db'

export type CalendarNameViewer = { id: string; org_id: string; team_id?: string | null; region_id?: string | null }

/** People whose deals this viewer's calendar covers; null = the whole company. */
async function coveredPeople(admin: SupabaseClient, viewer: CalendarNameViewer, access: CalendarAccessLevel): Promise<Set<string> | null> {
  if (access === 'admin') return null
  const out = new Set<string>([viewer.id])
  const col = access === 'regional' ? 'region_id' : access === 'team' ? 'team_id' : null
  const val = access === 'regional' ? viewer.region_id : access === 'team' ? viewer.team_id : null
  if (!col || !val) return out
  const { data, error } = await orgDb(admin, viewer.org_id).from('users').select('id').eq(col, val)
  if (error) throw new Error(`calendar deal names: people: ${error.message}`)
  for (const u of (data ?? []) as Array<{ id: string }>) out.add(u.id)
  return out
}

export async function readCalendarDealNames(
  admin: SupabaseClient,
  viewer: CalendarNameViewer,
  access: CalendarAccessLevel,
  ids: readonly string[]
): Promise<Record<string, string>> {
  const names: Record<string, string> = {}
  const unique = Array.from(new Set(ids.filter(Boolean)))
  if (access === 'none' || unique.length === 0) return names
  const people = await coveredPeople(admin, viewer, access)
  const db = orgDb(admin, viewer.org_id)
  for (const part of chunks(unique)) {
    const { data, error } = await db.from('opportunities').select('id, address_text, owner_user_id, setter_user_id, assigned_user_id').in('id', part)
    if (error) throw new Error(`calendar deal names: deals: ${error.message}`)
    const rows = (data ?? []) as Array<{ id: string; address_text: string | null; owner_user_id: string | null; setter_user_id: string | null; assigned_user_id: string | null }>
    let viaAppointment = new Set<string>()
    if (people) {
      const { data: appts, error: apptErr } = await db.from('scheduled_appointments').select('opportunity_id, closer_user_id, canvasser_user_id').in('opportunity_id', part)
      if (apptErr) throw new Error(`calendar deal names: appointments: ${apptErr.message}`)
      viaAppointment = new Set(
        ((appts ?? []) as Array<{ opportunity_id: string; closer_user_id: string | null; canvasser_user_id: string | null }>)
          .filter((a) => (a.closer_user_id && people.has(a.closer_user_id)) || (a.canvasser_user_id && people.has(a.canvasser_user_id)))
          .map((a) => a.opportunity_id)
      )
    }
    for (const o of rows) {
      const covered =
        !people ||
        viaAppointment.has(o.id) ||
        [o.owner_user_id, o.setter_user_id, o.assigned_user_id].some((u) => !!u && people.has(u))
      if (covered) names[o.id] = o.address_text || ''
    }
  }
  return names
}
