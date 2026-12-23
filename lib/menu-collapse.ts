/**
 * The left menu's (and the phone More sheet's) collapsible sections: which groups may collapse and which are open, remembered on
 * the device per person (`capitol-menu2:<user id>`; only the person's own taps are saved). Pure apart from localStorage; any storage failure means the defaults.
 */
import type { MenuGroup, MenuGroupId } from '@/lib/nav-config'

export type MenuOpen = Partial<Record<MenuGroupId, boolean>>

/** "2": the first key also saved every section a page visit had opened, so those values are not a person's choice. */
export const menuKey = (userId: string) => `capitol-menu2:${userId}`

/** A section collapses only when it holds more than two pages AND there is another named section: a short menu stays open. */
export function collapsibleGroupIds(groups: readonly MenuGroup[]): Set<MenuGroupId> {
  const named = groups.filter((g) => g.label)
  return new Set(named.length < 2 ? [] : named.filter((g) => g.items.length > 2).map((g) => g.id))
}

export function readMenuOpen(userId: string): MenuOpen {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(menuKey(userId)) ?? '{}')
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    return Object.fromEntries(Object.entries(v).filter(([, open]) => typeof open === 'boolean')) as MenuOpen
  } catch {
    return {}
  }
}

export function writeMenuOpen(userId: string, open: MenuOpen): void {
  try {
    window.localStorage.setItem(menuKey(userId), JSON.stringify(open))
  } catch {
    // Private mode / blocked storage: the choice lasts for this page only.
  }
}
