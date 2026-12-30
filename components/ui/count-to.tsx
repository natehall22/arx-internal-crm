'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'

import { cn } from '@/lib/cn'
import { COUNT_DURATION_MS, prefersReducedMotion, tweenValue } from '@/lib/count-motion'

type CountOpts = { /** The element that holds the number: if it is ALREADY visible when the page runs (a slow load past the 3 s reveal), the first count is skipped (no real, then 0). */ elRef?: RefObject<Element | null>; duration?: number; instant?: boolean; }

/**
 * The ONE counter (lib/count-motion.ts rules). Returns the number to draw now and whether the page is ready for the motion.
 *
 *   - Server HTML and the first browser render draw the REAL value (so scripts off, screen readers and the server's markup are never a false 0).
 *   - On mount, a number counts from 0 to its value (CountTo never does this for money); a number that arrives after the page (a fetch: a dash until then) counts the same way.
 *   - `instant`, reduced motion and "no animation frames" draw the real value at once.
 *   - A later change counts from what is on screen to the new value.
 */
export function useCountMotion(value: number | null, opts: CountOpts = {}): { shown: number | null; ready: boolean } {
  const { duration = COUNT_DURATION_MS, instant = false, elRef } = opts
  const [shown, setShown] = useState<number | null>(value)
  const [ready, setReady] = useState(false)
  const shownRef = useRef<number | null>(value)
  const seen = useRef(false)
  useEffect(() => {
    setReady(true)
    if (value === null) { shownRef.current = null; setShown(null); return }
    const first = !seen.current
    seen.current = true
    const el = elRef?.current
    const alreadyShown = first && !!el && typeof getComputedStyle === 'function' && Number.parseFloat(getComputedStyle(el).opacity) >= 0.99
    const still = alreadyShown || instant || prefersReducedMotion() || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function'
    const from = first ? (still ? value : 0) : shownRef.current ?? value
    shownRef.current = from
    setShown(from)
    if (still || from === value) {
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
    // The count restarts only when the value changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, duration])
  return { shown, ready }
}

/** For bars, rings and any number drawn by hand: the value to draw now (null stays null). Same rules as CountTo; hand-drawn users also hold themselves with `countPre(ready)` until mounted. */
export function useCountTo(value: number | null, opts: CountOpts = {}): number | null {
  return useCountMotion(value, opts).shown
}

/** The class that holds a counting thing at opacity 0 (layout kept) until it has mounted: the other half of "no false 0, no flash". */
export const countPre = (ready: boolean, off = false): string | undefined => (ready || off ? undefined : 'count-pre')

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

/** Width of the finished text in `ch`, so the number does not push its neighbours while it counts (digits are tabular; punctuation is narrower, % and the h suffix wider). */
function widthCh(text: string): number {
  let w = 0
  for (const ch of text) w += /\d/.test(ch) ? 1 : ch === ',' || ch === '.' ? 0.5 : ch === ' ' ? 0.4 : ch === '%' ? 1.5 : 1
  return Math.ceil(w * 10) / 10
}

/**
 * A counting number (formatted). null = "—" (could not load; never a false 0).
 * No false 0, no flash: the server HTML and the first render carry the REAL text. A number is wrapped in `.count-pre`,
 * which app/globals.css holds at opacity 0 only until this component has mounted (so the page never shows "real, then 0, then
 * counting"); with scripts off (a <noscript> rule in the root layout), with reduced motion (a media rule) and after 3 s (a safety
 * animation, should hydration never run) it shows the real value. While counting, the moving text is hidden from screen readers
 * and the real value is read instead. `instant` numbers are plain text: never held, never counted on open.
 */
export function CountTo({ value, format = 'count', duration, instant: asked }: { value: number | null; format?: CountFormat; duration?: number; instant?: boolean }) {
  // Money never counts up: a dollar figure on screen is always the real one.
  const instant = asked || format === 'money'
  const elRef = useRef<HTMLSpanElement>(null)
  const { shown, ready } = useCountMotion(value, { duration, instant, elRef })
  const final = value === null ? '' : formatCount(format, value)
  const width = widthCh(final)
  const lastWidth = useRef(width)
  const counting = ready && shown !== value
  // On a live change the box keeps the wider of the old and new text, so neighbours do not move while it counts.
  const minWidth = counting ? Math.max(width, lastWidth.current) : width
  useEffect(() => { if (!counting) lastWidth.current = width })
  if (shown === null || value === null) return <>—</>
  if (instant) return <>{formatCount(format, shown, value)}</>
  return (
    <>
      <span className={cn('inline-block tabular-nums', !ready && 'count-pre')} ref={elRef} style={{ minWidth: `${minWidth}ch` }} aria-hidden={counting || undefined}>{formatCount(format, shown, value)}</span>
      {/* left-0: hidden text is placed absolutely, so in the last column of a table that scrolls on its own it would leave the table and make the whole page slide sideways. */}
      {counting ? <span className="sr-only left-0">{final}</span> : null}
    </>
  )
}

export default CountTo
