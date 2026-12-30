import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { isOwnerProfile, type SuperAdminProfile } from '@/lib/super-admin'

/** Who may make a price list: ONE role check for the API and for the button that offers it (client-safe). */
export const PRICE_LIST_EDIT_ROLES: readonly string[] = ['admin', 'operations']

export function canEditPriceLists(role: string | null | undefined): boolean {
  return !!role && PRICE_LIST_EDIT_ROLES.includes(role)
}

/** Who may change service types: ONE role check for the Service types tab and for that list's writes (client-safe). */
export const SERVICE_TYPE_EDIT_ROLES: readonly string[] = ['admin', 'operations', 'owner']

export function canEditServiceTypes(role: string | null | undefined): boolean {
  return !!role && SERVICE_TYPE_EDIT_ROLES.includes(role)
}

export const PRICE_LIST_NAME_MAX = 120

/** A price list name from a request: trimmed, 1–120 characters, or why not. */
export function cleanPriceListName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!name) return { ok: false, error: 'Give the price list a name' }
  if (name.length > PRICE_LIST_NAME_MAX) return { ok: false, error: `The name can be up to ${PRICE_LIST_NAME_MAX} characters` }
  return { ok: true, name }
}

/** What points at a price list (counts); the one input of the delete / retire rules below. Client-safe and pure. */
export type PriceListUse = {
  isDefault: boolean
  customers: number
  quotes: number
  /** Quote lines, hourly-rate pointers and time entries that name one of the list's items. */
  itemUses: number
  /** Developments set to this list (`development_price_lists`); left out = none. */
  developments?: number
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * Why a list cannot be DELETED, in plain words (null = it may be). Deleting removes its items and clears every pointer,
 * so it is refused while anything still uses it: the answer is to retire it (hidden from new quotes, nothing else changes).
 */
export function priceListDeleteBlock(use: PriceListUse): string | null {
  if (use.isDefault) return 'This is the default price list. Make another list the default first, or retire this one later.'
  const parts: string[] = []
  if (use.customers > 0) parts.push(plural(use.customers, 'customer is', 'customers are') + ' set to it')
  if ((use.developments ?? 0) > 0) parts.push(plural(use.developments as number, 'development is', 'developments are') + ' set to it')
  if (use.quotes > 0) parts.push(plural(use.quotes, 'quote was', 'quotes were') + ' made from it')
  if (use.itemUses > 0) parts.push(plural(use.itemUses, 'line or setting uses', 'lines and settings use') + ' its items')
  if (parts.length === 0) return null
  return `It cannot be deleted because ${parts.join(' and ')}. Retire it instead: it is hidden from new quotes and everything already made keeps working.`
}

/** Why a list cannot be RETIRED (null = it may be): the default list is what quotes fall back to. */
export function priceListRetireBlock(use: Pick<PriceListUse, 'isDefault'>): string | null {
  return use.isDefault ? 'This is the default price list, which new quotes fall back to. Make another list the default first.' : null
}

/** Proposals & add-ons screen (/api/admin/proposals): who may open it, and who may change it. ONE list for the API and the page (operations reads, never writes). */
export const PROPOSAL_SETTINGS_VIEW_ROLES: readonly string[] = ['admin', 'regional_manager', 'sales_manager', 'operations']
export const PROPOSAL_SETTINGS_WRITE_ROLES: readonly string[] = ['admin', 'regional_manager', 'sales_manager']

export function canViewProposalSettings(role: string | null | undefined): boolean {
  return !!role && PROPOSAL_SETTINGS_VIEW_ROLES.includes(role)
}

export function canEditProposalSettings(role: string | null | undefined): boolean {
  return !!role && PROPOSAL_SETTINGS_WRITE_ROLES.includes(role)
}

/**
 * Who may set a development's price list (Developments board picker + its route): owners and admins only (owner decision
 * 2026-12-19, Nathan). ONE check for the route and the picker (client-safe).
 */
export function canSetDevelopmentPriceList(profile: (NonNullable<SuperAdminProfile> & { role?: string | null }) | null | undefined): boolean {
  if (!profile || profile.active === false) return false
  return isOrgSuperuserRoleSlug(profile.role) || isOwnerProfile(profile)
}
