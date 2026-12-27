/**
 * The "Updated Remaining Balance" a change order prints when the person writing it may not see what the customer has paid: the new total
 * less the money in hand on the job (else the project's jobs) — the same sum the form does for someone who may. Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadBoardPayments } from '@/lib/ops-board-money'
import { orgDb } from '@/lib/supabase/org-db'

/** Dollars. null = the payments could not be read: refuse, never print a guess. */
export async function changeOrderRemaining(admin: SupabaseClient, a: { orgId: string; projectId: string; jobId: string | null; updatedTotal: number }): Promise<number | null> {
  const jobs = orgDb(admin, a.orgId).from('production_jobs').select('id')
  const { data, error } = await (a.jobId ? jobs.eq('id', a.jobId) : jobs.eq('project_id', a.projectId))
  if (error) return null
  const paid = await loadBoardPayments(admin, ((data ?? []) as unknown as Array<{ id: string }>).map((j) => j.id))
  if (!paid) return null
  const collectedCents = Object.values(paid.collected).reduce((sum, cents) => sum + cents, 0)
  return Math.round(a.updatedTotal * 100 - collectedCents) / 100
}
