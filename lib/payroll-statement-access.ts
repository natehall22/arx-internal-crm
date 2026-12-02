import type { SupabaseClient } from '@supabase/supabase-js'
import type { User } from '@/lib/types/database'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { financialsSwitchedOff } from '@/lib/financials-access'
import { canUseManagerStatementView } from '@/lib/payroll-statement-roles'

export { canUseManagerStatementView, resolvePayrollStatementTargetUserId } from '@/lib/payroll-statement-roles'

/**
 * Walk `manager_user_id` chain from target up; true if viewer is an ancestor manager.
 */
export async function isUserInManagerHierarchy(
  supabase: SupabaseClient,
  orgId: string,
  managerId: string,
  targetUserId: string
): Promise<boolean> {
  if (managerId === targetUserId) return true
  let currentId = targetUserId
  const visited = new Set<string>()
  for (let depth = 0; depth < 24; depth++) {
    const { data, error } = await supabase
      .from('users')
      .select('manager_user_id')
      .eq('id', currentId)
      .eq('org_id', orgId)
      .maybeSingle()
    if (error || !data?.manager_user_id) return false
    const parentId = data.manager_user_id as string
    if (parentId === managerId) return true
    if (visited.has(parentId)) return false
    visited.add(parentId)
    currentId = parentId
  }
  return false
}

export async function canViewPayrollStatement(
  supabase: SupabaseClient,
  viewer: Pick<User, 'id' | 'org_id' | 'role'>,
  targetUserId: string
): Promise<boolean> {
  if (viewer.id === targetUserId) return true
  // `supabase` is the caller's service client (the statement route's): the OFF switch is read with it, never a client of our own.
  if (isPayrollAdminRole(viewer.role)) return !(await financialsSwitchedOff(supabase, viewer as never))
  if (!canUseManagerStatementView(viewer.role)) return false
  return isUserInManagerHierarchy(supabase, viewer.org_id, viewer.id, targetUserId)
}
