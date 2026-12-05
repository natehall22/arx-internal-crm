/** Server read for visitDone (lib/customer-file/stage.ts): has an appointment on this deal been completed? Company-scoped. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'

/** Statuses that do not count as a visit on the deal. */
const DEAD_VISIT = new Set(['cancelled', 'canceled', 'no_show'])

/**
 * The deal's inspection appointments in ONE read: `completed` (an appointment was completed: the stepper's visit-done fact) and
 * `booked` (any live appointment, booked or completed: the deal has started its own pipeline). A failed read says neither: the stepper
 * falls back to the outcome / quote facts.
 */
export async function loadInspectionVisits(admin: SupabaseClient, orgId: string, dealId: string): Promise<{ completed: boolean; booked: boolean }> {
  const { data, error } = await orgDb(admin, orgId).from('scheduled_appointments').select('status').eq('opportunity_id', dealId).limit(100)
  if (error) return { completed: false, booked: false }
  const statuses = ((data ?? []) as Array<{ status: string | null }>).map((r) => String(r.status ?? '').toLowerCase())
  return { completed: statuses.includes('completed'), booked: statuses.some((s) => !DEAD_VISIT.has(s)) }
}

/** The stepper's visit-done fact alone (the Sales tab's Deal card). Same read as {@link loadInspectionVisits}. */
export async function loadInspectionCompleted(admin: SupabaseClient, orgId: string, dealId: string): Promise<boolean> {
  return (await loadInspectionVisits(admin, orgId, dealId)).completed
}
