/**
 * Who may open the Job Profit Tracker (/admin/job-profit-tracker). ONE rule for the page, the menu and Settings, so neither offers a
 * page that sends the person back to the dashboard. Server only. The second half is reports:financials (an owner's OFF switch counts),
 * which each caller reads its own way (`canSeeFinancials` / `hasFinancials`).
 */
import { categoryScopeOf } from '@/lib/category-scope'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'

/** Company-wide revenue, cost and profit cannot be cut by work category: not for a person limited to some categories. */
export function mayOpenJobProfit(profile: Parameters<typeof categoryScopeOf>[0] & { role: string }, financials: boolean): boolean {
  return financials && !categoryScopeOf(profile).limited && isPayrollAdminRole(profile.role)
}
