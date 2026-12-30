/**
 * The ONE way to build the menu's context (lib/nav-config.ts `visibleNav`) from who is signed in: components/Nav.tsx (browser) and
 * the home screen's shortcuts (server, lib/home-actions.ts) both call it, so a shortcut can never offer a page the menu hides.
 * Moved unchanged from Nav.tsx. Pure.
 */
import { COMMISSION_ROLES } from '@/lib/comp-plan-defaults'
import { isCloserScoped } from '@/lib/deal-scope'
import { canViewInsideSalesFollowUp } from '@/lib/inside-sales-follow-up'
import type { NavContext } from '@/lib/nav-config'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import {
  canAccessCustomerRecords,
  canAccessCustomerRecordsFromPermissionNames,
  canAccessJobBoardFromPermissionNames,
  canAccessOpsDashboardFromPermissionNames,
  canAccessReports,
  canAccessReportsFromPermissionNames,
  isBarredFromProjectsUi,
  isBarredFromSalesDocAccess,
  isOrgSuperuserRoleSlug,
} from '@/lib/permissions'

export type NavContextInput = {
  role: string | null
  superAdmin: boolean
  fullAccess: boolean
  permissionNames: ReadonlySet<string>
  permsReady: boolean
  customRoleName?: string | null
  customRoleDisplayName?: string | null
  features?: NavContext['features']
  profile?: NavContext['profile']
  payWeek?: boolean
  roleDashboard?: boolean
  jobProfit?: boolean
  bills?: boolean
}

export function navContextFor(i: NavContextInput): NavContext {
  const fullAccess = i.fullAccess || isOrgSuperuserRoleSlug(i.role ?? '')
  const permissionNames = i.permissionNames as Set<string>
  /** Same shape as SSR guards / centralized RBAC helpers */
  const perm = { fullAccess, permissionNames }
  const roleInput = { role: i.role, customRoleName: i.customRoleName ?? null, customRoleDisplayName: i.customRoleDisplayName ?? null, permissionNames }
  return {
    permsReady: i.permsReady || fullAccess,
    role: i.role,
    fullAccess,
    permissionNames,
    features: i.features,
    profile: i.profile,
    flags: {
      isOpsOnly: i.role === 'operations' && !i.superAdmin,
      // The page is company-wide: never offered to a closer, whatever they were granted.
      canSeeOpsDashboard: canAccessOpsDashboardFromPermissionNames(perm) && !isCloserScoped({ role: i.role, is_super_admin: i.superAdmin }),
      canSeeJobBoard: canAccessJobBoardFromPermissionNames(perm),
      canSeeInsideSales: canViewInsideSalesFollowUp(roleInput),
      projectsBarred: isBarredFromProjectsUi(i.role),
      salesDocBarred: isBarredFromSalesDocAccess(roleInput),
      customerRecords: canAccessCustomerRecordsFromPermissionNames(perm) || canAccessCustomerRecords(i.role),
      reports: canAccessReportsFromPermissionNames(perm) || canAccessReports(i.role || undefined),
      isPayrollAdmin: isPayrollAdminRole(i.role),
      jobProfit: i.jobProfit === true,
      bills: i.bills === true,
      earnsPay: COMMISSION_ROLES.has(i.role ?? ''),
      payWeek: i.payWeek === true,
      roleDashboard: i.roleDashboard === true,
    },
  }
}
