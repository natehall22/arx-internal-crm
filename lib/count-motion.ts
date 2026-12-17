/**
 * The dashboard's motion rules, pure (components/ui/count-to.tsx, fill-bar.tsx, goal-ring.tsx and use-rank-slide.ts draw them).
 * Shared on purpose: the dashboards and Sisu use the same counting numbers, filling bars and sliding ranks.
 *
 *   - Every number counts up from 0 to its value EVERY time a page opens (600-800 ms); money is never counted on open (it is drawn at
 *     its real value). A change while the page is open counts from the old value to the new one, money included.
 *   - The server HTML and the first render carry the real value (never a false 0 without scripts or for a screen reader).
 *   - Anyone who asked their device for less motion (`prefers-reduced-motion: reduce`) gets the final value at once.
 *   - Only the rank slide remembers anything (the order last seen, in localStorage).
 */

export const COUNT_DURATION_MS = 700
/** Ease out (cubic): fast start, gentle stop. t in 0..1. */
export function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return 1 - Math.pow(1 - c, 3)
}

/** The value shown at a moment of the count: from → to, eased. Works the same counting up or down. */
export function tweenValue(from: number, to: number, t: number): number {
  if (t >= 1) return to
  return from + (to - from) * easeOutCubic(t)
}

export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------------ *
 * Memory: only the rank slide's order last seen, in localStorage. Sign-out clears it (`clearMotionMemory`).
 * ------------------------------------------------------------------------ */

/** The cookie the deleted count memory wrote. Only expired now (sign-out), never read or written. */
export const LEGACY_MOTION_COOKIE = 'capitol_motion'
export const MOTION_LOCAL_PREFIX = 'capitol.motion.v1:'

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

/** A remembered non-money value in localStorage (the rank order). null = never seen, or storage unavailable. */
export function readMotionMemory<T = unknown>(key: string): T | null {
  try {
    const raw = storage()?.getItem(MOTION_LOCAL_PREFIX + key)
    return raw == null ? null : (JSON.parse(raw) as T)
  } catch {
    return null
  }
}

export function writeMotionMemory(key: string, value: unknown): void {
  try {
    storage()?.setItem(MOTION_LOCAL_PREFIX + key, JSON.stringify(value))
  } catch {
    /* storage full or blocked */
  }
}

/** Sign-out: forget everything the motion remembered on this device (every `capitol.motion.*` key). */
export function clearMotionMemory(): void {
  try {
    // Transition: the count memory cookie (deleted 2026-12-16) may still sit on this browser. Expire it; remove this line after one release.
    if (typeof document !== 'undefined') document.cookie = `${LEGACY_MOTION_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`
  } catch {
    /* blocked */
  }
  try {
    const st = storage()
    if (st) for (const k of Object.keys(st)) if (k.startsWith('capitol.motion')) st.removeItem(k)
  } catch {
    /* blocked */
  }
}

/**
 * Rank slide: for each key in the new order, how many places it moved from the old order (positive = moved down the list,
 * negative = moved up). Keys new to the list are left out (they appear, they don't slide). Pure.
 */
export function rankMoves(previous: readonly string[], next: readonly string[]): Map<string, { from: number; to: number }> {
  const at = new Map(previous.map((k, i) => [k, i]))
  const out = new Map<string, { from: number; to: number }>()
  next.forEach((k, to) => {
    const from = at.get(k)
    if (from !== undefined && from !== to) out.set(k, { from, to })
  })
  return out
}

/**
 * The order a board was in BEFORE the movement window (the server's `previous_rank`, lib/reporting/rankings.ts), as the ids in
 * that order: the start of the rank slide when nothing was remembered. Rows with no previous rank (new on the board) are left
 * out, so they appear instead of sliding. Ties keep the current order. null = nothing to slide from. Pure.
 */
export function previousRankOrder(rows: ReadonlyArray<{ id: string; previous_rank?: number | null }>): string[] | null {
  const had = rows.map((r, i) => ({ id: r.id, prev: r.previous_rank, i })).filter((r): r is { id: string; prev: number; i: number } => typeof r.prev === 'number' && Number.isFinite(r.prev))
  if (had.length < 2) return null
  return had.sort((a, b) => a.prev - b.prev || a.i - b.i).map((r) => r.id)
}
