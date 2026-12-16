'use client'

import { useEffect, useRef, useState } from 'react'

import { COUNT_DURATION_MS, countStart, prefersReducedMotion, readMotionMemory, tweenValue, writeMotionMemory } from '@/lib/count-motion'

/**
 * A number that moves (lib/count-motion.ts): it counts from the last value seen to `value`, up or down. `memoryKey` remembers the
 * value per person per metric (pass the user id in it) so the next visit counts from there; without it the count starts from 0
 * on first draw and from the previous value on every later change. Reduced motion = the final value at once.
 * The server draws the final value (so the page is right before scripts load); the count runs after that.
 */
export function useCountTo(value: number | null, opts: { memoryKey?: string; duration?: number } = {}): number | null {
  const { memoryKey, duration = COUNT_DURATION_MS } = opts
  const [shown, setShown] = useState<number | null>(value)
  const shownRef = useRef<number | null>(value)
  const first = useRef(true)
  useEffect(() => {
    if (value === null) { shownRef.current = null; setShown(null); return }
    const from = first.current ? countStart(memoryKey ? readMotionMemory<number>(memoryKey) : null) : shownRef.current ?? 0
    first.current = false
    if (memoryKey) writeMotionMemory(memoryKey, value)
    if (from === value || prefersReducedMotion() || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      shownRef.current = value
      setShown(value)
      return
    }
    let raf = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const v = tweenValue(from, value, t)
      shownRef.current = v
      setShown(v)
      if (t < 1) raf = window.requestAnimationFrame(tick)
    }
    shownRef.current = from
    setShown(from)
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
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

/** A counting number as plain text (no wrapper element), formatted. null = "—" (could not load; never a false 0). */
export function CountTo({ value, format = 'count', memoryKey, duration }: { value: number | null; format?: CountFormat; memoryKey?: string; duration?: number }) {
  const shown = useCountTo(value, { memoryKey, duration })
  return <>{shown === null || value === null ? '—' : formatCount(format, shown, value)}</>
}

export default CountTo
