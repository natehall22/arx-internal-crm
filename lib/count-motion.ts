/**
 * The dashboard's motion rules, pure (components/ui/count-to.tsx, fill-bar.tsx, goal-ring.tsx and use-rank-slide.ts draw them).
 * Shared on purpose: the dashboards and Sisu use the same counting numbers, filling bars and sliding ranks.
 *
 *   - A number counts from the value the person LAST SAW (remembered per person per metric in this browser) to the new value:
 *     up when it rose, down when it dropped. The first time, it counts up from 0.
 *   - Anyone who asked their device for less motion (`prefers-reduced-motion: reduce`) gets the final value at once.
 *   - The memory is localStorage, wrapped: private mode, a full disk or no window simply means "nothing remembered".
 */

export const COUNT_DURATION_MS = 900
const MEMORY_PREFIX = 'capitol.motion.v1:'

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

/** Where a count starts: the remembered value, else 0 (the first visit). A non-number memory is ignored. */
export function countStart(remembered: number | null | undefined): number {
  return typeof remembered === 'number' && Number.isFinite(remembered) ? remembered : 0
}

export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

/** The last value this browser showed for a metric (null = never seen, or storage unavailable). */
export function readMotionMemory<T = number>(key: string): T | null {
  try {
    const raw = storage()?.getItem(MEMORY_PREFIX + key)
    return raw == null ? null : (JSON.parse(raw) as T)
  } catch {
    return null
  }
}

export function writeMotionMemory(key: string, value: unknown): void {
  try {
    storage()?.setItem(MEMORY_PREFIX + key, JSON.stringify(value))
  } catch {
    /* storage full or blocked: the next visit simply counts from 0 */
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
