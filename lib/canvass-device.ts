'use client'

/**
 * What the canvass app leaves on a phone, and what happens to it when the phone changes hands (2026-12-26, two companies on
 * one browser). Unsent doors and photos are NEVER removed here: they carry their own person (lib/canvass-door-owner.ts,
 * lib/job-photo-queue.ts `owner`) and wait for them. What goes is everything else that belongs to the last person: the saved
 * page shell, the map's loaded areas, a half-made soft wash sale (homeowner name and phone) and a filter on their company's
 * own pin types.
 */
import type { DoorOwner } from '@/lib/canvass-door-owner'
import { REP_STEP_PREFIX } from '@/lib/soft-wash-rep-step'
import { viewerId } from '@/lib/theme-mode'

/** The unsent doors (zustand persist key of canvass/lib/offlineStore.ts). */
export const DOOR_QUEUE_KEY = 'canvass-offline-store'
const OWNER_KEY = 'canvass-device-owner'
export const PIN_EXCLUDE_FILTER_KEY = 'canvass:pin-exclude-filter'
/** sessionStorage: loaded map areas, soft wash answers. */
export const VIEWPORT_CACHE_PREFIX = 'cvp_v2:'
export const SOFT_WASH_KEY_PREFIX = 'softwash-key:'

/** The person this page was made for (the server writes it on <html>), or null when signed out. */
export function pageViewerId(): string | null {
  if (typeof document === 'undefined') return null
  const id = viewerId()
  return id === 'anon' ? null : id
}

/** Who last used canvass here, as the server confirmed it. Lets a door knocked before the first signal of the day carry its person. */
export function readDeviceOwner(): DoorOwner | null {
  try {
    const o = JSON.parse(localStorage.getItem(OWNER_KEY) ?? 'null') as Partial<DoorOwner> | null
    return o && typeof o.userId === 'string' ? { userId: o.userId, orgId: typeof o.orgId === 'string' ? o.orgId : null } : null
  } catch {
    return null
  }
}

export function writeDeviceOwner(owner: DoorOwner): void {
  try {
    localStorage.setItem(OWNER_KEY, JSON.stringify(owner))
  } catch {
    // storage blocked: the next door is tagged once the server says who is signed in
  }
}

/**
 * Who a door is filed under when the server can't be reached: the person this page was made for. A saved copy of the page
 * still names its own person, so a remembered owner that disagrees with the page is never used.
 */
export function offlineDoorOwner(): DoorOwner | null {
  const page = pageViewerId()
  const known = readDeviceOwner()
  if (!page) return known
  return known?.userId === page ? known : { userId: page, orgId: null }
}

/** The last person's leftovers go. Unsent doors and photos stay. Never throws. */
export async function forgetCanvassOnThisPhone(): Promise<void> {
  try {
    localStorage.removeItem(OWNER_KEY)
    localStorage.removeItem(PIN_EXCLUDE_FILTER_KEY)
    for (const key of Object.keys(sessionStorage)) {
      if ([VIEWPORT_CACHE_PREFIX, SOFT_WASH_KEY_PREFIX, REP_STEP_PREFIX].some((p) => key.startsWith(p))) sessionStorage.removeItem(key)
    }
  } catch {
    // storage blocked: nothing was kept
  }
  try {
    if (typeof caches !== 'undefined') {
      await Promise.all((await caches.keys()).filter((n) => n.startsWith('canvass-')).map((n) => caches.delete(n)))
    }
  } catch {
    // nothing saved
  }
}

/** Someone other than the last canvass user is signed in on this page. */
export function phoneChangedHands(): boolean {
  const page = pageViewerId()
  const known = readDeviceOwner()
  return !!page && !!known && known.userId !== page
}

/**
 * Every page load: a different person than the one canvass was last used by is signed in (they signed in without the other
 * signing out) → forget the leftovers. On /canvass the page just saved belongs to the new person, so it is saved again.
 */
export async function forgetCanvassIfPersonChanged(): Promise<void> {
  if (!phoneChangedHands()) return
  await forgetCanvassOnThisPhone()
  if (window.location.pathname === '/canvass') await fetch('/canvass', { credentials: 'same-origin' }).catch(() => undefined)
}
