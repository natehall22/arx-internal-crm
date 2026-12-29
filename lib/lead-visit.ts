import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'

/** Where a lead's visit stands, for the lead page's next step. A cancelled visit is not a visit: nothing to log on it, its time is not "booked". */
export function leadVisitState<A extends { id: string; status: string; appointment_type?: string | null; scheduled_for?: string | null }>(
  appointments: A[] | null | undefined,
  lead: { status: string; inspection_scheduled_for?: string | null },
  hasUpdates: boolean,
) {
  const live = (appointments ?? []).filter((a) => a.status !== 'cancelled')
  const onlyCancelled = Boolean(appointments?.length) && live.length === 0
  const active = (appointments ?? []).find((a) => (a.status === 'scheduled' || a.status === 'confirmed') && (!a.appointment_type || a.appointment_type === 'inspection'))
  return {
    active,
    bookedFor: active?.scheduled_for ?? (onlyCancelled ? null : lead.inspection_scheduled_for) ?? null,
    waitingOnOutcome: !hasUpdates && (live.length > 0 || (lead.status === 'inspection' && !onlyCancelled)),
    /** The visit whose answer is logged from here (its type decides which cards open). */
    logVisit: live[0] ?? null,
  }
}

/**
 * An inspection was moved (`to`) or cancelled (`to` null): the time shown on its lead goes with it. Only a lead that still shows THIS
 * visit's time is touched, so a lead that follows another visit or a closed deal stays as it is. The closer stays on the lead: a
 * cancelled visit does not take the lead off its rep. Never fails the move or the cancel.
 *
 * Needs migration 202612290400 (applied 2026-12-29), and stays off on a database without it: there every write to a lead restarts "Last Knock" and the 14-day takeover clock, which
 * decide who owns a pin and who gets setter credit. The database says whether its trigger is the new one; no answer = do nothing.
 */
export async function moveLeadVisitTime(
  admin: SupabaseClient,
  orgId: string,
  visit: { lead_id?: string | null; appointment_type?: string | null; scheduled_for?: string | null },
  to: string | null
): Promise<void> {
  if (!visit.lead_id || !visit.scheduled_for || (visit.appointment_type && visit.appointment_type !== 'inspection')) return
  const { data: clockKept, error: notThere } = await admin.rpc('lead_visit_time_keeps_clock')
  if (notThere || clockKept !== true) return
  const { error } = await orgDb(admin, orgId).from('leads').update({ inspection_scheduled_for: to }).eq('id', visit.lead_id).eq('inspection_scheduled_for', visit.scheduled_for)
  if (error) console.error('[lead-visit] time on the lead not updated', visit.lead_id, error.message)
}
