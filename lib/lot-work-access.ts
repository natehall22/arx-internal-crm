/** Who may do what with a lot job's work lines (server only). Add / change quantity / remove = jobs:edit; see or change money = money access. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { requireAuthApi } from '@/lib/auth'
import { jobHiddenFrom } from '@/lib/category-scope'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { hasFinancials, hasMoneyRecord } from '@/lib/financials-access'
import { resolveOpsAccess } from '@/lib/ops-access'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { createServiceClient } from '@/lib/supabase/service'
import { NextResponse } from 'next/server'

type Perms = Awaited<ReturnType<typeof resolveEffectivePermissionNames>>

/**
 * THE lot money rule (pure): may change a lot price = money:record or reports:financials (not switched off); may SEE lot dollars =
 * that or job financials. Used by the lot work lines and the builder PO budget (lib/lot-budget-db.ts). Field roles hold none of
 * these (resolveEffectivePermissionNames strips them first).
 */
export function lotMoneyAccess(perms: Perms, canViewJobFinancials: boolean): { mayChangePrice: boolean; withMoney: boolean } {
  const mayChangePrice = !perms.denied?.has('money:record') && (hasMoneyRecord(perms) || hasFinancials(perms))
  return { mayChangePrice, withMoney: mayChangePrice || canViewJobFinancials }
}

export type LotWorkCaller = { admin: SupabaseClient; orgId: string; userId: string; canEdit: boolean; canSeeBoard: boolean; withMoney: boolean; mayChangePrice: boolean }

export async function lotWorkGate(jobId: string): Promise<{ ok: true; c: LotWorkCaller } | { ok: false; res: NextResponse }> {
  let authUser, profile
  try {
    ;({ authUser, profile } = await requireAuthApi())
  } catch {
    return { ok: false, res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  const admin = createServiceClient()
  if (await jobHiddenFrom(admin, profile, jobId)) return { ok: false, res: NextResponse.json({ error: 'Job not found' }, { status: 404 }) }
  const access = await resolveOpsAccess(admin, authUser.id, profile)
  const perms = await resolveEffectivePermissionNames(admin, authUser.id, profile)
  const { mayChangePrice, withMoney } = lotMoneyAccess(perms, access.canViewJobFinancials)
  return { ok: true, c: { admin, orgId: profile.org_id as string, userId: authUser.id, canEdit: access.canEditJobs, canSeeBoard: access.canJobBoard || access.canEditJobs, withMoney, mayChangePrice } }
}

export type LotBillingCaller = { admin: SupabaseClient; orgId: string; userId: string; profile: Awaited<ReturnType<typeof requireAuthApi>>['profile'] }

/**
 * Billing a lot's invoice on another lot's PO (lib/lot-po-billing-db.ts): the person may make the invoice (job billing, the same door as
 * the job invoices POST) AND passes the lot money rule. Field roles hold neither (their money permissions are stripped first).
 */
export async function lotBillingGate(): Promise<{ ok: true; c: LotBillingCaller } | { ok: false; res: NextResponse }> {
  let authUser, profile
  try {
    ;({ authUser, profile } = await requireAuthApi())
  } catch {
    return { ok: false, res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  const admin = createServiceClient()
  if (!(await callerCanAccessJobBilling(admin, profile))) return { ok: false, res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  const access = await resolveOpsAccess(admin, authUser.id, profile)
  const perms = await resolveEffectivePermissionNames(admin, authUser.id, profile)
  if (!lotMoneyAccess(perms, access.canViewJobFinancials).withMoney) return { ok: false, res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  return { ok: true, c: { admin, orgId: profile.org_id as string, userId: authUser.id, profile } }
}
