/**
 * "Is the previous page of THIS app something Back may return to?" — the one rule behind BackLink.
 *
 * Every history entry the app creates carries the path of the entry before it (`history.state.__arxPrev`), written by
 * `installHistoryMarker` (wraps pushState / replaceState once, mounted by components/InAppHistoryTracker.tsx). Because the
 * marker lives ON the entry, back / forward / reload / replace can never make it wrong: an entry without one (opened
 * directly, from another site, from before the marker existed) simply has no known in-app previous page and BackLink
 * uses its parent link instead. Back never overshoots out of the app.
 */

export const PREV_KEY = '__arxPrev'

// Pages Back must never return to: sign-in screens (after login the person should not land on login again) and
// create forms (going back onto a blank form invites a duplicate save).
const BLOCKED = [
  /^\/(login|oauth|auth|forgot-password|reset-password|trial)(\/|$)/,
  /^\/api\//,
  /^\/portal\/enter(\/|$)/,
  /(^|\/)new(\/|$)/,
  /(^|\/)builder(\/|$)/,
]

export function isBlockedBackTarget(path: string): boolean {
  return BLOCKED.some((re) => re.test(path))
}

function samePage(a: string, b: string): boolean {
  return a.replace(/\/+$/, '') === b.replace(/\/+$/, '')
}

/** True when router.back() is known to land on an earlier page of this app that Back may return to. */
export function canGoBackInApp(opts: { prev: unknown; historyLength: number; currentPath: string }): boolean {
  const { prev } = opts
  if (typeof prev !== 'string' || !prev.startsWith('/')) return false
  if (opts.historyLength <= 1) return false
  if (samePage(prev, opts.currentPath)) return false
  return !isBlockedBackTarget(prev)
}

/** The same-site path of a referrer ('' when none, another site, or unparsable). */
export function referrerPath(referrer: string, origin: string): string {
  if (!referrer) return ''
  try {
    const u = new URL(referrer)
    return u.origin === origin ? u.pathname : ''
  } catch {
    return ''
  }
}

type HistoryLike = {
  state: unknown
  pushState: (data: unknown, unused: string, url?: string | URL | null) => void
  replaceState: (data: unknown, unused: string, url?: string | URL | null) => void
}
type WinLike = { history: HistoryLike; location: { pathname: string; origin: string }; document?: { referrer: string } }

function withKey(data: unknown, prev: string): unknown {
  const base = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  return { ...base, [PREV_KEY]: prev }
}

/** Stamp the current entry and wrap pushState / replaceState so every later entry carries its previous path. Idempotent. */
export function installHistoryMarker(win: WinLike, referrer: string): void {
  const h = win.history as HistoryLike & { __arxWrapped?: boolean }
  if (h.__arxWrapped) return
  h.__arxWrapped = true
  const push = h.pushState.bind(h)
  const replace = h.replaceState.bind(h)
  const keyOf = (s: unknown): string | undefined => {
    const v = s && typeof s === 'object' ? (s as Record<string, unknown>)[PREV_KEY] : undefined
    return typeof v === 'string' ? v : undefined
  }
  // The page we are on right now becomes the previous page of the entry being created.
  h.pushState = (data, unused, url) => push(withKey(data, win.location.pathname), unused, url)
  // A replace keeps the entry, so it keeps that entry's previous page (unless the caller set one).
  h.replaceState = (data, unused, url) => {
    const kept = keyOf(h.state)
    replace(keyOf(data) !== undefined || kept === undefined ? data : withKey(data, kept), unused, url)
  }
  // The entry this page was opened on: previous = the same-site page it came from, if any.
  // A first entry in this tab (history.length 1) has no earlier page in it, whatever the referrer says (the opener is another tab).
  const opened = (win.history as { length?: number }).length === 1 ? '' : referrerPath(referrer, win.location.origin)
  if (keyOf(h.state) === undefined) replace(withKey(h.state, opened), '')
}

export function previousInAppPath(state: unknown): unknown {
  return state && typeof state === 'object' ? (state as Record<string, unknown>)[PREV_KEY] : undefined
}
