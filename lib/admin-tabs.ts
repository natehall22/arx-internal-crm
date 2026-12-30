/**
 * The two merged Settings pages and who may open each tab. Every tab keeps the rule of the screen it replaced, which is
 * the rule of that screen's own data route. Client-safe.
 */
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { canEditServiceTypes, canViewProposalSettings } from '@/lib/price-list-access'

export const ROLES_HREF = '/admin/roles'
export const PRESETS_HREF = `${ROLES_HREF}?tab=presets`
export const PRICE_BOOK_HREF = '/admin/pricing?tab=price-book'

export type RolesTab = 'roles' | 'presets' | 'people'
export type PricingTab = 'price-book' | 'services'

/** Custom roles and individual permissions: the same people /api/admin/roles answers. */
export function canManageRoles(role: string | null | undefined): boolean {
  return !!role && (isOrgSuperuserRoleSlug(role) || role === 'regional_manager')
}

/** /api/admin/presets lists presets for any signed-in person (changes are gated in the route). */
export function rolesTabsFor(role: string | null | undefined): RolesTab[] {
  return canManageRoles(role) ? ['roles', 'presets', 'people'] : ['presets']
}

export function pricingTabsFor(role: string | null | undefined): PricingTab[] {
  const tabs: PricingTab[] = []
  if (canViewProposalSettings(role)) tabs.push('price-book')
  if (canEditServiceTypes(role)) tabs.push('services')
  return tabs
}

/** The tab to show: the one asked for when this person may open it, else their first. */
export function pickTab<T extends string>(tabs: readonly T[], asked: unknown): T {
  return tabs.find((t) => t === asked) ?? tabs[0]
}
