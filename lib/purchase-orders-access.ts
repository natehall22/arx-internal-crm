/**
 * Who may do what with purchase orders. One place, used by every PO route.
 *   view     = the job board (job-board roles)
 *   edit/send = ops `jobs:edit` (or full access) or an owner — the same people who may send a materials order
 *   money    = unit costs, totals and bills are shown to editors (they type the costs) and anyone with money:record
 *   pricebookCost = OUR price-book cost (the item picker / suggested lines): reports:financials only (stripPricebookCosts rule)
 *   bill     = money:record (the same rule as adding a job cost)
 * Field roles (setters, canvassers, inside sales) never pass: they have no job-board access.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { hasFinancials } from '@/lib/financials-access'
import { resolveOpsAccess } from '@/lib/ops-access'
import { isSuperAdmin, type SuperAdminProfile } from '@/lib/super-admin'

export type PoAccess = { canView: boolean; canEdit: boolean; canSeeMoney: boolean; canBill: boolean; canSeePricebookCost: boolean }

export async function resolvePoAccess(
  admin: SupabaseClient,
  userId: string,
  profile: { role: string; custom_role_id?: string | null } & NonNullable<SuperAdminProfile>
): Promise<PoAccess> {
  const ops = await resolveOpsAccess(admin, userId, profile)
  const canEdit = ops.canJobBoard && (ops.canEditJobs || isSuperAdmin(profile))
  const canBill = ops.canJobBoard && (await callerCanAccessJobBilling(admin, profile as never))
  return {
    canView: ops.canJobBoard,
    canEdit,
    // Editors keep seeing costs: the editor sheet sends unit costs back on save, so hiding them would zero them.
    // TODO(money-gates): preserve stored costs on save for editors without money:record, then gate editors too.
    canSeeMoney: ops.canJobBoard && (canEdit || canBill),
    canBill,
    canSeePricebookCost: ops.canJobBoard && hasFinancials(ops.permissions),
  }
}
