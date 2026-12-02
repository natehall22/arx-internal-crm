/**
 * Client-safe statement roles (no database, no server imports): components such as CommissionWidget import this file, so it must
 * stay pure. The database checks live in lib/payroll-statement-access.ts.
 */
import type { User, UserRole } from '@/lib/types/database'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { legacyRoleHierarchyLevels } from '@/lib/permissions'

const MANAGER_STATEMENT_MIN_LEVEL = 50

function managerHierarchyLevel(role: string | null | undefined): number {
  if (!role) return 0
  return legacyRoleHierarchyLevels[role as UserRole] ?? 0
}

export function canUseManagerStatementView(role: string | null | undefined): boolean {
  return managerHierarchyLevel(role) >= MANAGER_STATEMENT_MIN_LEVEL
}

/**
 * Resolve which user's statement may be loaded. Reps may only ever request themselves,
 * even if they tamper with ?user_id= on the statement URL from email links.
 */
export function resolvePayrollStatementTargetUserId(
  viewer: Pick<User, 'id' | 'role'>,
  requestedUserId: string | null | undefined
): { userId: string; viewingOtherUser: boolean } | { error: 'forbidden' } {
  const trimmed = requestedUserId?.trim()
  if (!trimmed || trimmed === viewer.id) {
    return { userId: viewer.id, viewingOtherUser: false }
  }
  if (!isPayrollAdminRole(viewer.role) && !canUseManagerStatementView(viewer.role)) {
    return { error: 'forbidden' }
  }
  return { userId: trimmed, viewingOtherUser: true }
}
