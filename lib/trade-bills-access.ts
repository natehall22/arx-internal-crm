/**
 * Who may see supplier bills. ONE rule for the Bills card on a job, the Supplier bills page, its menu item and "Vendor bills due" on Today.
 *
 * Yes: people on the job board who record money (`money:record`: they change bills too) or see financials (they look only).
 * Never: a field role, a closer (a grant never widens a closer), or anyone whose money switch an owner turned off (that switch wins over
 * everything, reports:financials too). A person limited to some work categories gets in, and sees only the bills of those jobs and visits.
 * Server only. Pure: the caller has read the permissions.
 */
import { isCloserScoped } from '@/lib/deal-scope'
import type { EffectivePermissionsResult } from '@/lib/effective-permissions'
import { hasFinanceAdminLabel } from '@/lib/finance-access'
import { hasFinancials, hasMoneyRecord, MONEY_RECORD_PERMISSION } from '@/lib/financials-access'
import { canAccessJobBoardFromPermissionNames, isFieldRoleLike } from '@/lib/permissions'

const NO = { see: false, edit: false } as const

export function mayOpenBills(profile: { role: string; is_super_admin?: boolean | null }, perms: EffectivePermissionsResult): { see: boolean; edit: boolean } {
  const names = { customRoleName: perms.customRoleName, customRoleDisplayName: perms.customRoleDisplayName }
  if (perms.denied?.has(MONEY_RECORD_PERMISSION) || isFieldRoleLike({ role: profile.role, ...names }) || isCloserScoped(profile)) return NO
  if (!canAccessJobBoardFromPermissionNames(perms)) return NO
  const edit = hasMoneyRecord(perms) || hasFinanceAdminLabel(names)
  return { edit, see: edit || hasFinancials(perms) }
}
