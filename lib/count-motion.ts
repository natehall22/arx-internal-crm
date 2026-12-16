/**
 * The dashboard's motion rules, pure (components/ui/count-to.tsx, fill-bar.tsx, goal-ring.tsx and use-rank-slide.ts draw them).
 * Shared on purpose: the dashboards and Sisu use the same counting numbers, filling bars and sliding ranks.
 *
 *   - A number counts from the value the person LAST SAW (remembered per person per metric) to the new value: up when it rose,
 *     down when it dropped. Only a remembered value is ever a starting point: money (never remembered) and anything not seen yet
 *     are drawn at their REAL value from the first paint (never a false 0), and count only when they change while the page is open.
 *   - The server draws the same starting value the browser counts from, so the first paint and the count agree (no flash).
 *   - Anyone who asked their device for less motion (`prefers-reduced-motion: reduce`) gets the final value at once.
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

export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------------ *
 * Memory. Counts live in ONE small cookie (so the server can draw the same starting value the browser will count from: no flash),
 * tagged with the person, under short hashed keys and capped by serialized BYTES; rank orders live in localStorage. Money is NEVER remembered: callers pass no memory key for a card that
 * shows dollars (`cardShowsMoney`), and `CountTo` ignores a key on a money number. Sign-out clears both (`clearMotionMemory`, and
 * the logout route expires the cookie).
 * ------------------------------------------------------------------------ */

export const MOTION_COOKIE = 'capitol_motion'
export const MOTION_LOCAL_PREFIX = 'capitol.motion.v1:'
/** The cookie rides on every request (Path=/) and a browser silently refuses one over ~4 KB: the value is capped by BYTES. */
export const MOTION_COOKIE_MAX_BYTES = 2048
export type MotionMemory = { u: string; v: Record<string, number> }

/**
 * The short key a metric is remembered under: an 8-character FNV-1a hash of its full key (`dash:<card>:<row uuid>:<column>`), so
 * long ids in row keys do not fill the cookie. A collision only means one number counts from another's last value. Pure.
 */
export function motionKey(full: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < full.length; i++) {
    h ^= full.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(36).padStart(7, '0').slice(-8)
}

/** Tolerant read of the cookie value; anything malformed = nothing remembered. Only finite numbers under short keys. */
export function parseMotionCookie(raw: string | null | undefined): MotionMemory | null {
  if (!raw) return null
  try {
    const o = JSON.parse(decodeURIComponent(raw)) as { u?: unknown; v?: unknown }
    if (typeof o.u !== 'string' || !o.v || typeof o.v !== 'object' || Array.isArray(o.v)) return null
    const v: Record<string, number> = {}
    for (const [k, n] of Object.entries(o.v as Record<string, unknown>)) if (typeof n === 'number' && Number.isFinite(n) && k.length <= 12) v[k] = n
    return { u: o.u, v }
  } catch {
    return null
  }
}

/** The remembered counts for THIS person (another person's cookie on a shared browser counts as nothing). */
export function motionFor(memory: MotionMemory | null, userId: string): Record<string, number> {
  return memory && memory.u === userId ? memory.v : {}
}

export function serializeMotionCookie(userId: string, v: Record<string, number>): string {
  return encodeURIComponent(JSON.stringify({ u: userId, v }))
}

/**
 * Values set (by SHORT key, newest last), then the oldest dropped until the serialized cookie fits MOTION_COOKIE_MAX_BYTES. Pure.
 */
export function withRemembered(memory: Record<string, number>, updates: Record<string, number>, userId = ''): Record<string, number> {
  const next = { ...memory }
  for (const [k, value] of Object.entries(updates)) {
    delete next[k]
    next[k] = Math.round(value * 100) / 100
  }
  const keys = Object.keys(next)
  let i = 0
  while (i < keys.length && serializeMotionCookie(userId, next).length > MOTION_COOKIE_MAX_BYTES) delete next[keys[i++]]
  return next
}

/** Browser only: write the cookie (one year, this site, not sent cross-site). */
export function writeMotionCookie(userId: string, v: Record<string, number>): void {
  try {
    if (typeof document === 'undefined') return
    const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = `${MOTION_COOKIE}=${serializeMotionCookie(userId, v)}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`
  } catch {
    /* cookies blocked: the next visit simply counts from 0 */
  }
}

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

/** Sign-out: forget everything the motion remembered on this device (every `capitol.motion.*` key and the cookie). */
export function clearMotionMemory(): void {
  try {
    const st = storage()
    if (st) for (const k of Object.keys(st)) if (k.startsWith('capitol.motion')) st.removeItem(k)
  } catch {
    /* blocked */
  }
  try {
    if (typeof document !== 'undefined') document.cookie = `${MOTION_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`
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
