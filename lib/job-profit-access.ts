/**
 * Who may open the Job Profit Tracker (/admin/job-profit-tracker). ONE rule for the page, the menu and Settings, so neither offers a
 * page that sends the person back to the dashboard. Server only.
 *
 * reports:financials opens it (an owner's OFF switch counts), whatever the role: accounting sees job profit without being a payroll
 * admin (Nathan, 2026-12-28). The page is the whole company's money, so it stays shut, even with that permission, for a field role, a
 * closer (a grant never widens a closer past their own records) and a person limited to some work categories.
 */
import { recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import type { EffectivePermissionsResult } from '@/lib/effective-permissions'
import { hasFinancials } from '@/lib/financials-access'
import { isFieldRoleLike } from '@/lib/permissions'

export function mayOpenJobProfit(profile: Parameters<typeof recordScopeOf>[0] & { role: string }, perms: EffectivePermissionsResult): boolean {
  return (
    hasFinancials(perms) &&
    !isFieldRoleLike({ role: profile.role, customRoleName: perms.customRoleName, customRoleDisplayName: perms.customRoleDisplayName }) &&
    seesEveryRecord(recordScopeOf(profile))
  )
}
