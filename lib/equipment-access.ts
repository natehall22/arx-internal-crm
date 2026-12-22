/**
 * Who manages Equipment and Inventory (owner decision 2026-12-22). No imports: the menu (lib/nav-config.ts) reads it in the browser.
 * Re-exported by lib/equipment.ts; the full rules are there.
 */
/** The roles that manage equipment and inventory (owner decision 2026-12-22). Not PAYROLL_ADMIN_ROLES: same people today, different rule. */
const STOCK_MANAGER_ROLES = new Set(['owner', 'admin', 'operations'])

export type StockProfile = { role?: string | null; is_super_admin?: boolean | null; active?: boolean | null }

/** May add, edit, hand out and count. `fieldRole` = the field-role classification (custom role names included), decided by the caller. */
export function canManageStock(profile: StockProfile | null | undefined, fieldRole: boolean): boolean {
  if (!profile || profile.active === false || fieldRole) return false
  if (profile.is_super_admin === true) return true
  return STOCK_MANAGER_ROLES.has(String(profile.role ?? '').toLowerCase().trim())
}

