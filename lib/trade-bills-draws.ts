/**
 * The draws a vendor bill can wait on: the job's own funding plan (lib/funding/plan-db.ts), read through its ONE rule for "paid".
 * A bill waits only while its draw is on the plan and not paid. Nothing here writes the plan.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isOrgFeatureOn } from '@/lib/org-features-server'
import { loadFundingPlan } from '@/lib/funding/plan-db'
import { selectIn } from '@/lib/supabase-fetch-all-pages'
import { orgDb } from '@/lib/supabase/org-db'

/** `over`: why nothing waits on it any more; null = it is still to come. */
export type Draw = { label: string; over: 'paid' | 'removed' | null }

/** Every draw on the job's plan, plus any of `alsoIds` that was taken off it. No plan, or its database update has not run = none. Null = the company does not use the funding plan: nothing waits on anything. */
export async function loadDraws(admin: SupabaseClient, orgId: string, jobId: string, alsoIds: readonly string[] = []): Promise<Map<string, Draw> | null> {
  if (!(await isOrgFeatureOn(orgId, 'fundingPlan'))) return null
  const plan = await loadFundingPlan({ admin, orgId, jobId })
  if (!plan.ready) return new Map()
  const draws = new Map<string, Draw>((plan.view?.lines ?? []).map((l) => [l.id, { label: l.label, over: l.state === 'paid' ? 'paid' : null }]))
  const gone = alsoIds.filter((id) => !draws.has(id))
  for (const r of await selectIn<{ id: string; label: string }>(gone, (chunk, from, to) => orgDb(admin, orgId).from('job_funding_lines').select('id, label').eq('job_id', jobId).in('id', chunk).order('id').range(from, to))) draws.set(r.id, { label: r.label, over: 'removed' })
  return draws
}
