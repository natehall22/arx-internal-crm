/** Who counts as a setter and who as a closer: the ONE rule for the Sisu boards, the Dashboard's scoreboard and Team Coaching. Pure. */
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { isInsideSalesRoleLike } from '@/lib/inside-sales-follow-up'

export type Lane = 'setters' | 'closers'

/** Roles ranked with closers on the Sisu board (setter-lane roles are decided by {@link laneForPerson}). */
export const CLOSER_ROLES = new Set(['closer', 'sales_rep', 'rep', 'sales_manager', 'regional_manager'])

/**
 * Which board a person competes on: setters (canvassers, setters, setter managers, regional setter managers, inside
 * sales / call center by role or custom-role name) rank on appointments set; closers (closers, sales reps, sales and
 * regional managers) on sales. Owners, admins, operations, subs and field techs are not on the Sisu boards (null).
 */
export function laneForPerson(person: { role: string; customRoleName?: string | null; customRoleDisplayName?: string | null }): Lane | null {
  const role = String(person.role ?? '').toLowerCase().trim()
  if (isSetterLikeRole(role) || role === 'regional_setter_manager') return 'setters'
  if (isInsideSalesRoleLike({ role, customRoleName: person.customRoleName, customRoleDisplayName: person.customRoleDisplayName })) return 'setters'
  if (CLOSER_ROLES.has(role)) return 'closers'
  return null
}
