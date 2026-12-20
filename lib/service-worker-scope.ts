/**
 * The ONE place that decides which service worker lives where.
 *
 * Two workers, never sharing a scope:
 *   - the canvass app: `/canvass-sw.js`, scope `/canvass` (served with `Service-Worker-Allowed: /canvass`, see next.config.js);
 *   - the crew day page (2026-12-20, works with no signal): `/crew-sw.js`, registered twice — scope `/crew/day/` (texted
 *     crew links) and scope `/my-day` (a signed-in crew lead). Both are narrower than the script's own folder (`/`), so no
 *     Service-Worker-Allowed header is needed; neither overlaps `/canvass` or the retired `/` scope. Before 2026-11 two workers (`/sw.js` and `/canvass-sw.js`)
 * both registered at scope `/`, and a scope holds ONE registration, so the script flipped on every move between CRM
 * pages and /canvass. `/sw.js` is deleted; phones that still hold either old `/`-scope registration are cleaned up here.
 *
 * Nothing in this file touches page storage (IndexedDB / localStorage). The offline lead queue (zustand persist key
 * `canvass-offline-store`) and the photo / report queues live in it and are never read or written here.
 * `ServiceWorkerRegistration.unregister()` and `caches.delete()` do not affect page storage.
 */

export const CANVASS_SW_URL = '/canvass-sw.js'
export const CANVASS_SW_SCOPE = '/canvass'

/** Scripts that were ever registered at scope `/`. Both are retired from that scope. */
const LEGACY_SCRIPT_PATHS = ['/sw.js', '/canvass-sw.js']
/** Cache names owned by the deleted `/sw.js`. Named explicitly: never delete caches we do not own. */
export const LEGACY_SW_CACHES = ['arx-crm-v2', 'arx-static-v2', 'arx-map-tiles-v2']

function pathOf(url: string | undefined | null): string | null {
  if (!url) return null
  try {
    return new URL(url, 'https://x.invalid').pathname
  } catch {
    return null
  }
}

/** True for a registration at scope `/` whose script is one of the two retired ones. Scope `/canvass` never matches. */
export function isLegacyRegistration(reg: ServiceWorkerRegistration): boolean {
  if (pathOf(reg.scope) !== '/') return false
  const scripts = [reg.active, reg.waiting, reg.installing].map((w) => pathOf(w?.scriptURL))
  return scripts.some((p) => p !== null && LEGACY_SCRIPT_PATHS.includes(p))
}

/** A registration at exactly the canvass scope that is running (not just installing). */
function isActiveCanvassRegistration(reg: ServiceWorkerRegistration): boolean {
  return pathOf(reg.scope) === CANVASS_SW_SCOPE && !!reg.active && pathOf(reg.active.scriptURL) === CANVASS_SW_URL
}

/**
 * Unregister the old `/`-scope registrations and delete the deleted worker's caches. Never throws. Returns how many were removed.
 * Does nothing until the new `/canvass` worker is ACTIVE: a phone whose install failed (weak signal) keeps what it had
 * and retries on the next page load, so it is never left with no worker at all.
 */
export async function cleanupLegacyServiceWorkers(): Promise<number> {
  let removed = 0
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations()
      if (!regs.some(isActiveCanvassRegistration)) return 0
      for (const reg of regs) {
        if (!isLegacyRegistration(reg)) continue
        try {
          if (await reg.unregister()) removed += 1
        } catch {
          // try again on the next page load
        }
      }
    } else {
      return 0
    }
  } catch {
    return 0 // getRegistrations can reject in private modes; nothing to clean
  }
  try {
    if (typeof caches !== 'undefined') {
      await Promise.all(LEGACY_SW_CACHES.map((name) => caches.delete(name).catch(() => false)))
    }
  } catch {
    // ignore
  }
  return removed
}

/** Resolves when the registration has an active worker; rejects if its install fails (then nothing legacy is touched). */
function whenActive(registration: ServiceWorkerRegistration): Promise<void> {
  if (registration.active) return Promise.resolve()
  const worker = registration.installing ?? registration.waiting
  if (!worker) return Promise.reject(new Error('no worker'))
  return new Promise((resolve, reject) => {
    worker.addEventListener('statechange', () => {
      if (worker.state === 'activated') resolve()
      else if (worker.state === 'redundant') reject(new Error('install failed'))
    })
    if (worker.state === 'activated') resolve()
  })
}

/** True when a new worker is installed and waiting behind the running one. Never applied automatically (see applyWaitingUpdate). */
export function hasWaitingUpdate(registration: ServiceWorkerRegistration | null): boolean {
  return !!registration?.waiting && !!navigator.serviceWorker?.controller
}

/** Called only from the "New version" tap. The page reloads once, on the resulting controller change. */
export function applyWaitingUpdate(registration: ServiceWorkerRegistration | null): void {
  if (!registration?.waiting) {
    window.location.reload()
    return
  }
  let reloaded = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded) return
    reloaded = true
    window.location.reload()
  })
  registration.waiting.postMessage({ type: 'SKIP_WAITING' })
}

/**
 * Canvass page: register the scoped worker FIRST, retire the old `/` registration only once the new one is active.
 * An update is never forced onto a running page (a half-typed lead would be lost); the page asks the rep to tap.
 */
export async function registerCanvassServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null
  const registration = await navigator.serviceWorker.register(CANVASS_SW_URL, { scope: CANVASS_SW_SCOPE })
  whenActive(registration)
    .then(() => cleanupLegacyServiceWorkers())
    .catch(() => {})
  return registration
}

// ---------------------------------------------------------------------------------------------------------------------
// The crew day page (public/crew-sw.js)
// ---------------------------------------------------------------------------------------------------------------------

export const CREW_SW_URL = '/crew-sw.js'
/** Keep in step with public/crew-sw.js (it only ever deletes caches starting with "crew-"). */
export const CREW_PAGE_CACHE = 'crew-pages-v1'
export const CREW_STATIC_CACHE = 'crew-static-v1'
/** My day is saved per signed-in person: "crew-my-<user id>"; "crew-meta" says who is signed in on this phone. */
export const CREW_MY_CACHE_PREFIX = 'crew-my-'
export const CREW_META_CACHE = 'crew-meta'
export const CREW_OWNER_KEY = '/__crew-owner'
/** The kill switch (env CREW_SW_OFF=1). */
export const CREW_SW_KILL_URL = '/api/crew/day-sw'

/** The crew worker's scope for a page, or null when the page is not a crew day page (the dev harness, any other screen). */
export function crewSwScopeFor(pathname: string): string | null {
  if (pathname.startsWith('/crew/day/')) return '/crew/day/'
  if (pathname === '/my-day' || pathname.startsWith('/my-day/')) return '/my-day'
  return null
}

/** The key the worker saves a page under (no hash). */
function pageKey(href: string): string {
  const u = new URL(href)
  return u.origin + u.pathname + u.search
}

/** Every crew- cache name on this phone. */
async function crewCacheNames(): Promise<string[]> {
  return (await caches.keys()).filter((n) => n.startsWith('crew-'))
}

/** The kill switch said off: unregister every crew worker and delete every crew- cache. True when it is off. */
async function crewKilled(): Promise<boolean> {
  const res = await fetch(CREW_SW_KILL_URL, { cache: 'no-store' }).catch(() => null)
  const out = res && res.ok ? ((await res.json().catch(() => null)) as { off?: unknown } | null) : null
  if (out?.off !== true) return false
  for (const reg of await navigator.serviceWorker.getRegistrations()) {
    const script = reg.active?.scriptURL ?? reg.waiting?.scriptURL ?? reg.installing?.scriptURL ?? ''
    if (script.endsWith(CREW_SW_URL)) await reg.unregister().catch(() => false)
  }
  await Promise.all((await crewCacheNames()).map((n) => caches.delete(n)))
  return true
}

/**
 * Crew day page: register the crew worker for this page's scope, then save this page and the files it loaded, so the
 * next open works with no signal. The first visit is not yet run by the worker, so the page saves itself; after that the
 * worker refreshes the saved copy on every open with signal. My day (`viewerId` = the signed-in person) is kept in that
 * person's own cache and the phone notes who is signed in; the worker opens only that person's copy. Never throws.
 */
export async function registerCrewServiceWorker(viewerId: string | null = null): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || typeof caches === 'undefined') return
    const scope = crewSwScopeFor(window.location.pathname)
    if (!scope) return
    if (await crewKilled()) return
    await navigator.serviceWorker.register(CREW_SW_URL, { scope })
    const key = pageKey(window.location.href)
    const pages = await caches.open(CREW_PAGE_CACHE)
    if (scope === '/my-day') {
      if (!viewerId) return // nobody known: nothing is kept
      const mine = await caches.open(`${CREW_MY_CACHE_PREFIX}${viewerId}`)
      // The worker saved this open under the address only; move it into this person's own copy (never opened by address).
      const fresh = navigator.serviceWorker.controller ? await pages.match(key) : undefined
      if (fresh) await mine.put(key, fresh)
      else {
        const res = await fetch(key, { credentials: 'same-origin', cache: 'no-store' })
        if (res.ok && !res.redirected) await mine.put(key, res)
      }
      await pages.delete(key)
      await (await caches.open(CREW_META_CACHE)).put(CREW_OWNER_KEY, new Response(viewerId, { headers: { 'Content-Type': 'text/plain' } }))
    } else if (!navigator.serviceWorker.controller || !(await pages.match(key))) {
      const res = await fetch(key, { credentials: 'same-origin', cache: 'no-store' })
      if (res.ok && !res.redirected) await pages.put(key, res)
    }
    const files = Array.from(new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.startsWith(`${window.location.origin}/_next/static/`))))
    const stat = await caches.open(CREW_STATIC_CACHE)
    await Promise.all(files.map(async (f) => ((await stat.match(f)) ? null : stat.add(f).catch(() => null))))
  } catch {
    // private mode / storage full: the page still works online
  }
}

/** A dead link / signed-out lead: forget the saved copy of this page (addresses and gate codes never stay on the phone). */
export async function forgetCrewPage(href: string, viewerId: string | null = null): Promise<void> {
  try {
    if (typeof caches === 'undefined') return
    await (await caches.open(CREW_PAGE_CACHE)).delete(pageKey(href))
    if (viewerId) await (await caches.open(`${CREW_MY_CACHE_PREFIX}${viewerId}`)).delete(pageKey(href))
  } catch {
    // nothing saved
  }
}

/** Sign-out: every saved crew page (texted links and every My day), the static files and who-is-signed-in go. */
export async function forgetAllCrewPages(): Promise<void> {
  try {
    if (typeof caches === 'undefined') return
    await Promise.all((await crewCacheNames()).map((n) => caches.delete(n)))
  } catch {
    // nothing saved
  }
}
