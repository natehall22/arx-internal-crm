// The menu's "Dashboard" with role dashboards (owner, 2026-12-16): switch OFF = the menu exactly as before; switch ON = an
// ops-only person who gets the ops preset (operations + the job board) sees "Dashboard"; nobody else's menu changes.
import { visibleNav, type NavContext } from '@/lib/nav-config'

const ctx = (role: string, opts: { roleDashboard?: boolean } = {}): NavContext => ({
  permsReady: true, role, fullAccess: role === 'admin' || role === 'owner', permissionNames: new Set<string>(),
  flags: {
    isOpsOnly: role === 'operations', canSeeOpsDashboard: role === 'operations', canSeeJobBoard: role === 'operations', canSeeInsideSales: false,
    projectsBarred: false, salesDocBarred: false, customerRecords: true, reports: false, isPayrollAdmin: false, earnsPay: false, payWeek: false,
    ...(opts.roleDashboard !== undefined ? { roleDashboard: opts.roleDashboard } : {}),
  },
})
const hasDashboard = (c: NavContext) => visibleNav(c).sections.some((s) => s.id === 'dashboard')

// Before role dashboards: who saw "Dashboard".
const BEFORE: Record<string, boolean> = { owner: true, admin: true, sales_rep: true, sales_manager: true, regional_manager: true, operations: false, setter: true, canvasser: true, crew: true, bookkeeper: true, field_tech: false }

describe('"Dashboard" in the menu', () => {
  it.each(Object.entries(BEFORE))('switch OFF: %s is exactly as before (%s)', (role, before) => {
    // the server never sends roleDashboard when the switch is off (opsHasRoleDashboard answers false)
    expect(hasDashboard(ctx(role))).toBe(before)
    expect(hasDashboard(ctx(role, { roleDashboard: false }))).toBe(before)
  })
  it('switch ON: operations WITH the job board (ops preset) now sees it', () => {
    expect(hasDashboard(ctx('operations', { roleDashboard: true }))).toBe(true)
  })
  it('switch ON: operations WITHOUT the job board (no preset) sees no change', () => {
    expect(hasDashboard(ctx('operations', { roleDashboard: false }))).toBe(false)
  })
  it.each(Object.entries(BEFORE).filter(([r]) => r !== 'operations'))('switch ON: %s is unchanged (%s)', (role, before) => {
    // roles with a preset already had the item; roles without one (crew, setters, bookkeepers, field techs) see no change
    expect(hasDashboard(ctx(role, { roleDashboard: false }))).toBe(before)
  })
  it('a field tech never gets it, whatever the flag says', () => {
    expect(hasDashboard(ctx('field_tech', { roleDashboard: true }))).toBe(false)
  })
})
