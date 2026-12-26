/**
 * Who a job made at the sale is credited to (server only): the deal's closer. A project made from a quote can still belong to whoever WROTE
 * the quote; payroll lists the job's salesperson AND the deal's closer, so leaving the writer there would pay two people for one sale.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'

/**
 * Call only when this sale makes the job or brings a cancelled one back: a live job keeps its credit (lib/deal-sale-credit.ts changes that).
 * Puts the closer on the project too and returns the job's salesperson; `fallback` (project owner, then writer) only when the deal has none.
 */
export async function closerForNewJob(
  admin: SupabaseClient,
  args: { orgId: string; projectId: string; dealCloserId: string | null | undefined; projectOwnerId: string | null | undefined; fallback: string | null }
): Promise<string | null> {
  const { orgId, projectId, dealCloserId, projectOwnerId, fallback } = args
  if (!dealCloserId) return projectOwnerId || fallback
  if (dealCloserId !== projectOwnerId) {
    const { error } = await orgDb(admin, orgId).from('projects').update({ owner_user_id: dealCloserId }).eq('id', projectId)
    if (error) console.error('[job-closer] project owner not updated', projectId, error.message)
  }
  return dealCloserId
}
