/**
 * The left menu's (and the phone More sheet's) collapsible sections: every named group starts closed; which ones are open is remembered on
 * the device per person (`capitol-menu2:<user id>`; only the person's own taps are saved). Pure apart from localStorage; any storage failure means the defaults.
 */
import type { MenuGroupId } from '@/lib/nav-config'

export type MenuOpen = Partial<Record<MenuGroupId, boolean>>

/** "2": the first key also saved every section a page visit had opened, so those values are not a person's choice. */
export const menuKey = (userId: string) => `capitol-menu2:${userId}`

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
