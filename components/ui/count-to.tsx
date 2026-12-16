'use client'

import { usePathname } from 'next/navigation'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

import { COUNT_DURATION_MS, motionKey, prefersReducedMotion, tweenValue, withRemembered, writeMotionCookie } from '@/lib/count-motion'

/**
 * Where counts are remembered for this person: the server reads the motion cookie (lib/count-motion.ts) and hands the values
 * down, so the server and the browser draw the SAME starting value; the browser writes new values back, batched into ONE cookie
 * write per tick. Without a provider nothing is remembered.
 */
type MotionStore = { start: (key: string) => number | undefined; remember: (key: string, value: number) => void }
const MotionContext = createContext<MotionStore | null>(null)

export function MotionMemoryProvider({ userId, initial, children }: { userId: string; initial: Record<string, number>; children: ReactNode }) {
  const mem = useRef<Record<string, number>>(initial)
  const pending = useRef<Record<string, number> | null>(null)
  const [store] = useState<MotionStore>(() => ({
    // What this person last saw: the server's start, then anything this page has remembered since (a count that reloads).
    start: (key) => { const k = motionKey(key); return pending.current?.[k] ?? mem.current[k] },
    remember: (key, value) => {
      const first = pending.current === null
      pending.current = { ...(pending.current ?? {}), [motionKey(key)]: value }
      if (!first) return
      setTimeout(() => {
        mem.current = withRemembered(mem.current, pending.current ?? {}, userId)
        pending.current = null
        writeMotionCookie(userId, mem.current)
      }, 0)
    },
  }))
  return <MotionContext.Provider value={store}>{children}</MotionContext.Provider>
}

/**
 * A number that moves (lib/count-motion.ts). It counts ONLY from a value this person has already seen: with `memoryKey` and a
 * remembered value it starts there (the server draws that same start: no flash) and counts up or down to `value`. Anything else
 * — money, no key, nothing remembered yet — is drawn at its real value from the first paint (never a false 0), and counts only
 * when the value changes while the page is open. `instant` = always snap (a Dollars / Sales toggle). Reduced motion = no count.
 */
export function useCountTo(value: number | null, opts: { memoryKey?: string; duration?: number; instant?: boolean } = {}): number | null {
  const { memoryKey, duration = COUNT_DURATION_MS, instant = false } = opts
  const store = useContext(MotionContext)
  const remembered = !instant && memoryKey && store ? store.start(memoryKey) : undefined
  const start = value === null ? null : remembered !== undefined && Number.isFinite(remembered) ? remembered : value
  const [shown, setShown] = useState<number | null>(start)
  const shownRef = useRef<number | null>(start)
  useEffect(() => {
    if (value === null) { shownRef.current = null; setShown(null); return }
    // A number that arrives after the page (a fetch: it was a dash until now) counts from what this person last saw, if anything.
    const from = shownRef.current ?? (remembered !== undefined && Number.isFinite(remembered) ? remembered : value)
    if (memoryKey && store) store.remember(memoryKey, value)
    if (instant || from === value || prefersReducedMotion() || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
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
 * A money number is never remembered, whatever key is passed: it is drawn at its real value (and counts only on a live change).
 */
export function CountTo({ value, format = 'count', memoryKey, duration, instant }: { value: number | null; format?: CountFormat; memoryKey?: string; duration?: number; instant?: boolean }) {
  const shown = useCountTo(value, { memoryKey: format === 'money' ? undefined : memoryKey, duration, instant })
  return <>{shown === null || value === null ? '—' : formatCount(format, shown, value)}</>
}

/**
 * A kit tile's count (StatTiles): counts from what this person last saw on THIS screen (key = the path + the tile's own key, so
 * two screens never share a memory); without a MotionMemoryProvider or a tile key, only when it changes while the page is open.
 * Only plain numbers get here: the kit's money is a formatted string, so it is never counted or remembered.
 */
export function TileCount({ value, tileKey }: { value: number; tileKey?: string }) {
  const path = usePathname()
  return <CountTo value={value} memoryKey={tileKey ? `tile:${path ?? ''}:${tileKey}` : undefined} />
}

export default CountTo
