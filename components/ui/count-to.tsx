'use client'

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

import { COUNT_DURATION_MS, countStart, prefersReducedMotion, tweenValue, withRemembered, writeMotionCookie } from '@/lib/count-motion'

/**
 * Where counts are remembered for this person: the server reads the motion cookie (lib/count-motion.ts) and hands the values
 * down, so the server and the browser draw the SAME starting value; the browser writes new values back. Without a provider
 * nothing is remembered (every count starts at 0).
 */
type MotionStore = { start: Record<string, number>; remember: (key: string, value: number) => void }
const MotionContext = createContext<MotionStore | null>(null)

export function MotionMemoryProvider({ userId, initial, children }: { userId: string; initial: Record<string, number>; children: ReactNode }) {
  const mem = useRef<Record<string, number>>(initial)
  const [store] = useState<MotionStore>(() => ({
    start: initial,
    remember: (key, value) => { mem.current = withRemembered(mem.current, key, value); writeMotionCookie(userId, mem.current) },
  }))
  return <MotionContext.Provider value={store}>{children}</MotionContext.Provider>
}

/**
 * A number that moves (lib/count-motion.ts): it counts from the last value seen to `value`, up or down. With `memoryKey` (and a
 * MotionMemoryProvider) the start is the value this person last saw; otherwise 0. The server draws the same start, so nothing
 * flashes before the count. `instant` = draw `value` at once (a Dollars / Sales toggle snaps, then counts only within a mode).
 * Reduced motion = the final value as soon as the page runs.
 */
export function useCountTo(value: number | null, opts: { memoryKey?: string; duration?: number; instant?: boolean } = {}): number | null {
  const { memoryKey, duration = COUNT_DURATION_MS, instant = false } = opts
  const store = useContext(MotionContext)
  const start = value === null ? null : instant ? value : countStart(memoryKey && store ? store.start[memoryKey] : null)
  const [shown, setShown] = useState<number | null>(start)
  const shownRef = useRef<number | null>(start)
  useEffect(() => {
    if (value === null) { shownRef.current = null; setShown(null); return }
    const from = shownRef.current ?? 0
    if (memoryKey && store) store.remember(memoryKey, value)
    if (from === value || prefersReducedMotion() || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      shownRef.current = value
      setShown(value)
      return
    }
    let raf = 0
    const t0 = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / duration)
      const v = tweenValue(from, value, t)
      shownRef.current = v
      setShown(v)
      if (t < 1) raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
    // `store` is stable for the page; the count restarts only when the value (or the metric) changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, memoryKey, duration])
  return shown
}

export type CountFormat = 'count' | 'money' | 'percent' | 'hours'

/** Decimal places of the final value (0 for whole numbers, at most 2): the count is rounded to them, so it ends exactly on the value. */
export function decimalsOf(n: number): number {
  if (!Number.isFinite(n) || Number.isInteger(n)) return 0
  const s = String(n)
  const i = s.indexOf('.')
  return i < 0 ? 0 : Math.min(2, s.length - i - 1)
}

/**
 * A number in the dashboard's formats (the same text as formatCardValue / the leaderboard cells once the count ends): money in
 * whole dollars, `12%`, `3.5 h`, `1,204`. `target` sets the decimals, so a count toward 12.5 ends on 12.5, never 13.
 */
export function formatCount(format: CountFormat, n: number, target: number = n): string {
  const p = Math.pow(10, decimalsOf(target))
  const v = Math.round(n * p) / p
  if (format === 'money') return v.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
  if (format === 'percent') return `${v}%`
  if (format === 'hours') return `${v} h`
  return v.toLocaleString('en-US')
}

/**
 * A counting number as plain text (no wrapper element), formatted. null = "—" (could not load; never a false 0).
 * A money number is never remembered, whatever key is passed: it always counts from 0.
 */
export function CountTo({ value, format = 'count', memoryKey, duration, instant }: { value: number | null; format?: CountFormat; memoryKey?: string; duration?: number; instant?: boolean }) {
  const shown = useCountTo(value, { memoryKey: format === 'money' ? undefined : memoryKey, duration, instant })
  return <>{shown === null || value === null ? '—' : formatCount(format, shown, value)}</>
}

export default CountTo
