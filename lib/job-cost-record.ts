/**
 * The gate + input rules for typing a cost onto a job, shared by the cost-lines route (the "+ Add a cost" buttons) and the
 * AI connector's add_cost_line — so who may add a cost, and what a cost line may say, has ONE answer. The write itself is
 * `addJobCostLine` (lib/job-cost-ledger.ts). Server only.
 */
import { jobHiddenFrom } from '@/lib/category-scope'
import type { SupabaseClient } from '@supabase/supabase-js'

import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { isDealerFeeCostLine, normalizeJobCostType, type JobCostType } from '@/lib/job-cost-ledger'
import { resolveOpsAccess } from '@/lib/ops-access'
import { isOrgFeatureOn } from '@/lib/org-features-server'

type CostProfile = { id: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; category_limit?: unknown }

export type CostJob = { id: string; org_id: string; job_number?: string | null; address_text?: string | null }

/** May record costs on jobs: the job board AND money:record. The permission half of `authorizeJobCost`. */
export async function mayRecordJobCosts(admin: SupabaseClient, profile: Pick<CostProfile, 'id' | 'role' | 'custom_role_id'>): Promise<boolean> {
  const { canJobBoard } = await resolveOpsAccess(admin, profile.id, profile as never)
  return canJobBoard && (await callerCanAccessJobBilling(admin, profile))
}

/**
 * May open supplier cost files (lib/files/cost-files.ts): the job board AND either job costs (`canViewJobFinancials`, the cost list's own
 * gate) or recording them (whoever attaches a bill can open it). Field roles have no job board, so never. The caller checks the job.
 */
export async function maySeeCostFiles(admin: SupabaseClient, profile: Pick<CostProfile, 'id' | 'role' | 'custom_role_id'>): Promise<boolean> {
  const { canJobBoard, canViewJobFinancials } = await resolveOpsAccess(admin, profile.id, profile as never)
  return canJobBoard && (canViewJobFinancials || (await callerCanAccessJobBilling(admin, profile)))
}

/** Job-board access AND money:record (adding a cost is "recording job money"), and the job is this company's. */
export async function authorizeJobCost(
  admin: SupabaseClient,
  profile: CostProfile,
  jobId: string
): Promise<{ ok: true; job: CostJob } | { ok: false; status: 403 | 404; error: string }> {
  if (!(await mayRecordJobCosts(admin, profile))) return { ok: false, status: 403, error: 'Forbidden' }
  // Not in the company's plan (or switched off): nobody types a cost, by screen or through an AI app.
  if (!(await isOrgFeatureOn(profile.org_id, 'jobCosts'))) return { ok: false, status: 403, error: 'Job costs are turned off for this company' }
  const { data: job } = await admin.from('production_jobs').select('id, org_id, job_number, address_text').eq('id', jobId).eq('org_id', profile.org_id).single()
  if (!job) return { ok: false, status: 404, error: 'Job not found' }
  // A person limited to some work categories adds costs only to jobs inside them (no limit: no query).
  if (await jobHiddenFrom(admin, profile, jobId)) return { ok: false, status: 404, error: 'Job not found' }
  return { ok: true, job: job as CostJob }
}

export type CostInput = { description: string; costType: JobCostType; amount: number; credit: boolean }

export function parseCostInput(body: { description?: unknown; amount?: unknown; cost_type?: unknown; credit?: unknown }): { ok: true; value: CostInput } | { ok: false; error: string } {
  const description = String(body.description || '').trim()
  if (isDealerFeeCostLine({ description })) return { ok: false, error: 'The lender / dealer fee is added automatically from the financing. Use a different description.' }
  const costType = normalizeJobCostType(body.cost_type, 'other')
  const raw = body.amount
  const parsed = typeof raw === 'number' && !Number.isNaN(raw) ? raw : parseFloat(String(raw ?? '0'))
  const amount = Number.isFinite(parsed) ? parsed : 0
  if (!description) return { ok: false, error: 'Description is required' }
  if (amount < 0) return { ok: false, error: 'Amount cannot be negative. For a return or refund, check "Return / credit".' }
  return { ok: true, value: { description, costType, amount, credit: body.credit === true } }
}
