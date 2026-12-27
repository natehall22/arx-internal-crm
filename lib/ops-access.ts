import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { hasFinancials } from '@/lib/financials-access'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { isSuperAdmin } from '@/lib/super-admin'
import {
  canAccessJobBoardFromPermissionNames,
  canAccessOpsDashboardFromPermissionNames,
} from '@/lib/permissions'

/**
 * Legacy CRM roles allowed to POST /api/ops/jobs (create from project).
 * Mirrors the pre-permission-matrix guard — users with explicit `jobs:edit` also pass {@link canEditJobs}.
 */
const LEGACY_OPS_JOB_CREATOR_ROLE = new Set([
  'admin',
  'regional_manager',
  'operations',
  'manager',
  'sales_manager',
])

export async function resolveOpsAccess(
  admin: SupabaseClient,
  userId: string,
  profile: { role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null },
  /** Already resolved for this same person by the caller. */
  known?: Awaited<ReturnType<typeof resolveEffectivePermissionNames>>
) {
  const permissions = known ?? (await resolveEffectivePermissionNames(admin, userId, profile))

  const roleNorm = String(profile.role || '').toLowerCase().trim()

  const canEditJobs = permissions.fullAccess || permissions.permissionNames.has('jobs:edit')

  /** Create job from `/projects/[id]` (Send to Ops) — grant or legacy role carve-out */
  const canCreateProductionJob =
    canEditJobs || LEGACY_OPS_JOB_CREATOR_ROLE.has(roleNorm) || isOrgSuperuserRoleSlug(roleNorm)

  const canOpsDashboard = canAccessOpsDashboardFromPermissionNames(permissions)

  /** Delete production_jobs row — superuser roles (+ custom full-access only; no coarse jobs:edit alone). */
  const canDeleteProductionJob = permissions.fullAccess || isOrgSuperuserRoleSlug(profile.role)

  const canJobBoard = canAccessJobBoardFromPermissionNames(permissions)

  /**
   * Cancel a sold job, and undo a cancel: admins and owners only (owner decision 2026-12-02, closing the
   * 2026-11-14 permission review). Admin = the delete gate above; owner = a super admin in any role.
   * `jobs:edit` alone (ops) is NOT enough. Still inside the job-board / field-role deny: a super admin whose role is a
   * field role has no job board (resolveEffectivePermissionNames strips it), so cannot cancel either.
   */
  const canCancelJob = canJobBoard && (canDeleteProductionJob || isSuperAdmin(profile))

  /**
   * Make lot jobs for a builder's lots (Developments board "Make jobs", Add lots with jobs, the AI connector's make_lot_jobs):
   * owners, admins and operations only (owner decision 2026-12-16, B3). Admin = full access or the admin/owner role; owner = a
   * super admin; operations = the operations role. Managers and crew leads may not. Inside the job-board / field-role deny.
   */
  const canMakeLotJobs = canJobBoard && (permissions.fullAccess || isOrgSuperuserRoleSlug(roleNorm) || roleNorm === 'operations' || isSuperAdmin(profile))

  // An owner's OFF switch for money:record also hides the job's money (costs, collected, balance owed).
  const canViewJobFinancials =
    !permissions.denied?.has('money:record') && (permissions.fullAccess || permissions.permissionNames.has('jobs:financials:view'))

  return {
    permissions,
    roleNorm,
    canOpsDashboard,
    canJobBoard,
    canEditJobs,
    canCreateProductionJob,
    canDeleteProductionJob,
    canCancelJob,
    canMakeLotJobs,
    canViewJobFinancials,
  }
}

/**
 * Who may read a job's internal notes (`production_job_notes`) through the API.
 *
 * The only screen that shows them is `/ops/jobs/[id]`, which redirects anyone
 * without job-board access — so the API must refuse the same people. Before
 * 2026-10-21 `/api/ops/jobs/[id]/notes` only checked the org, so any setter could
 * read (and post to) every job's notes. Subs/crews are a separate path that only
 * ever sees `share_with_sub = true` notes; this does not change it.
 *
 * Interim rule until note audiences exist (notes-messaging spec, Phase 0/1).
 */
export function canReadJobNotes(access: { canJobBoard: boolean }): boolean {
  return access.canJobBoard === true
}

/**
 * Money columns on a production job, by the gate that opens them (2026-12-01 audit; one list, every reader).
 *  - COST: coarse cost fields, `jobs:financials:view` (as before).
 *  - FINANCIALS: commission base / rates, dealer fee PERCENT, financed amount + terms - `reports:financials`.
 *  - BOOKS: what the customer has paid - `money:record`.
 * `sale_amount` stays visible to the job board (listed exception in CLAUDE.md). A column added to production_jobs whose name looks
 * like money must be put in one of these lists (money-gates test fails on a migration that adds one unclassified).
 */
// The dealer fee is a line in the one cost ledger ops reviews, so its AMOUNT follows the cost gate; its percent and the financing terms stay FINANCIALS.
export const JOB_COST_COLUMNS = ['labor_cost', 'material_cost', 'job_costs', 'job_price', 'dealer_fee_amount'] as const
export const JOB_FINANCIALS_COLUMNS = [
  'dealer_fee_percent',
  'commission_comp_base',
  'commission_pre_tax_subtotal',
  'ntp_commission_percent',
  'commission_hold_status',
  'commission_change_due_at',
  'commission_change_wait',
  'financed_contract_total',
  'financing_rate',
  'financing_term_months',
] as const
export const JOB_BOOKS_COLUMNS = ['collected_cents'] as const

export type JobMoneyGates = {
  /** `jobs:financials:view` (resolveOpsAccess.canViewJobFinancials). */
  costs: boolean
  /** `reports:financials` (hasFinancials). */
  financials: boolean
  /** `money:record` (callerCanAccessJobBilling). */
  books: boolean
}

/** Mirrors SSR `/ops` board - coarse cost fields gated by jobs:financials:view (+ fullAccess). */
export function redactProductionJobFinancialSummaryFields<T extends Record<string, unknown>>(
  job: T,
  canViewJobFinancials: boolean,
  more?: { financials: boolean; books: boolean }
): T {
  if (!job || typeof job !== 'object') return job
  const out = { ...job } as Record<string, unknown>
  const drop = (keys: readonly string[]) => {
    for (const k of keys) delete out[k]
  }
  if (!canViewJobFinancials) drop(JOB_COST_COLUMNS)
  if (more) {
    if (!more.financials) drop(JOB_FINANCIALS_COLUMNS)
    if (!more.books) drop(JOB_BOOKS_COLUMNS)
  }
  return out as T
}

export function redactProductionJobsFinancialSummaryRows(
  jobs: Array<Record<string, unknown>>,
  canViewJobFinancials: boolean,
  more?: { financials: boolean; books: boolean }
): Array<Record<string, unknown>> {
  if (canViewJobFinancials && !more) return jobs
  return jobs.map((j) => redactProductionJobFinancialSummaryFields({ ...j }, canViewJobFinancials, more))
}

/** The one place a job reader turns "who is asking" into the three money gates (financials / books come from the permission resolver, so the OFF switch counts). */
export async function resolveJobMoneyGates(
  admin: SupabaseClient,
  profile: { id: string; role?: string | null; custom_role_id?: string | null },
  access: { permissions?: Parameters<typeof hasFinancials>[0]; canViewJobFinancials: boolean }
): Promise<JobMoneyGates> {
  return {
    costs: access.canViewJobFinancials,
    financials: access.permissions ? hasFinancials(access.permissions) : false,
    books: await callerCanAccessJobBilling(admin, profile).catch(() => false),
  }
}
