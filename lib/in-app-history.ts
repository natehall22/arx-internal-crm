/**
 * "Is there an earlier page of THIS app to go back to?" — the one rule behind BackLink.
 * Pure helpers plus a tiny module-level counter fed by components/InAppHistoryTracker.tsx
 * (client navigations never change document.referrer, so the referrer alone is stale after the first click).
 */

let navCount = 0
let poppedAt = 0

export function noteInAppNavigation(now = Date.now()): void {
  // A browser back/forward also changes the pathname; it was already handled by notePop.
  if (now - poppedAt < 600) return
  navCount += 1
}

export function notePop(now = Date.now()): void {
  poppedAt = now
  navCount = Math.max(0, navCount - 1)
}

export function inAppNavigationCount(): number {
  return navCount
}

/** Test helper. */
export function resetInAppHistory(): void {
  navCount = 0
  poppedAt = 0
}

function samePage(a: string, b: string): boolean {
  return a.replace(/\/+$/, '') === b.replace(/\/+$/, '')
}

/**
 * True when router.back() lands on a page of this app: at least one in-app navigation happened since this page
 * load, or the page was opened (full load) from another page of the same site.
 */
export function canGoBackInApp(opts: { navCount: number; referrer: string; origin: string; currentPath: string }): boolean {
  if (opts.navCount > 0) return true
  if (!opts.referrer) return false
  try {
    const ref = new URL(opts.referrer)
    if (ref.origin !== opts.origin) return false
    return !samePage(ref.pathname, opts.currentPath)
  } catch {
    return false
  }
}
