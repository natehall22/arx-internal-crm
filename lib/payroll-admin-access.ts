/**
 * Who may use /admin/payroll UI and /api/admin/payroll/* APIs.
 * Keep in sync with app/admin/payroll/layout.tsx.
 */
export const PAYROLL_ADMIN_ROLES = ['admin', 'owner', 'operations'] as const

export const PAYROLL_ADMIN_ROLE_SET = new Set<string>(PAYROLL_ADMIN_ROLES)

export function isPayrollAdminRole(role: string | null | undefined): boolean {
  return PAYROLL_ADMIN_ROLE_SET.has(String(role || '').toLowerCase())
}

/**
 * Roles that may approve bonuses — but only for reps within their manager hierarchy.
 * These roles are NOT in PAYROLL_ADMIN_ROLES and must not gain access to other payroll
 * endpoints (statements, commission overrides, period locking, etc.).
 */
export const REGIONAL_BONUS_APPROVER_ROLES = new Set<string>([
  'regional_manager',
  'regional_setter_manager',
])

export function isRegionalBonusApproverRole(role: string | null | undefined): boolean {
  return REGIONAL_BONUS_APPROVER_ROLES.has(String(role ?? '').toLowerCase())
}

/**
 * Bonus types only an OWNER may approve, reject or mark paid, line by line (Sisu contest and heat cash wins; owner,
 * 2026-12-16). Payroll admins (operations included) and regional approvers are refused on these lines in EVERY route
 * that changes a bonus line's status. The owner check is `isOwnerProfile` (lib/super-admin.ts).
 */
export const OWNER_ONLY_BONUS_TYPES = new Set<string>(['sisu_contest', 'sisu_heat'])

export function bonusLineNeedsOwner(bonusType: string | null | undefined): boolean {
  return OWNER_ONLY_BONUS_TYPES.has(String(bonusType ?? ''))
}

export const OWNER_ONLY_BONUS_MESSAGE = 'Only an owner can approve contest and heat cash.'
