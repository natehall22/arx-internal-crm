/**
 * Who may open and who may attach supplier cost files (which files those are: lib/files/cost-files.ts). Server only. The caller has
 * already checked the job itself (`jobHiddenFrom`: a closer only their own jobs, work categories).
 *
 * Open: whoever is shown a cost amount for the job anywhere: the cost list (`jobs:financials:view`), its purchase orders and vendor
 * bills (`canSeeMoney`, lib/purchase-orders-access.ts), or the Job Profit Tracker (`mayOpenJobProfit`).
 * Attach or replace: whoever works the job's orders and bills (`canSeeMoney`: `jobs:edit` or `money:record`). Typing a cost LINE still needs
 * `money:record` (`authorizeJobCost`): an office person who edits orders may add the paper, not the amount.
 * Nobody without the job board (field roles never have it), and nobody whose money switch an owner turned off.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { MONEY_RECORD_PERMISSION } from '@/lib/financials-access'
import { mayOpenJobProfit } from '@/lib/job-profit-access'
import { resolveOpsAccess } from '@/lib/ops-access'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { resolvePoAccess } from '@/lib/purchase-orders-access'

export type CostFileProfile = { id: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null; category_limit?: unknown }

export async function resolveCostFileAccess(admin: SupabaseClient, profile: CostFileProfile): Promise<{ see: boolean; attach: boolean }> {
  const ops = await resolveOpsAccess(admin, profile.id, profile)
  if (!ops.canJobBoard || ops.permissions.denied?.has(MONEY_RECORD_PERMISSION)) return { see: false, attach: false }
  const attach = (await resolvePoAccess(admin, profile.id, profile)).canSeeMoney
  return { attach, see: attach || ops.canViewJobFinancials || mayOpenJobProfit(profile, ops.permissions) }
}

export const maySeeCostFiles = async (admin: SupabaseClient, profile: CostFileProfile): Promise<boolean> => (await resolveCostFileAccess(admin, profile)).see
export const mayAttachCostFiles = async (admin: SupabaseClient, profile: CostFileProfile): Promise<boolean> => (await resolveCostFileAccess(admin, profile)).attach

/**
 * Cost files among a CUSTOMER's files, where no one job says whose they are (deleting a job leaves its files on the customer): only
 * people who see every record of the company. Never a closer, nor a person limited to some work categories.
 */
export async function maySeeCustomerCostFiles(admin: SupabaseClient, profile: CostFileProfile): Promise<boolean> {
  return seesEveryRecord(recordScopeOf(profile)) && (await maySeeCostFiles(admin, profile))
}

/** Filing a cost file on a job: null = go on. The same plan switch as the cost lines. */
export async function costFileRefusal(admin: SupabaseClient, profile: CostFileProfile): Promise<{ status: 403; error: string } | null> {
  if (!(await mayAttachCostFiles(admin, profile))) return { status: 403, error: 'Forbidden' }
  if (!(await isOrgFeatureOn(profile.org_id, 'jobCosts'))) return { status: 403, error: 'Job costs are turned off for this company' }
  return null
}
