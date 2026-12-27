'use client'

import { useId, useRef } from 'react'

import { cn } from '@/lib/cn'
import { countPre, useCountMotion } from '@/components/ui/count-to'
import { hueColor } from '@/lib/color-code'
import { themeVar } from '@/lib/company-look'

/**
 * The goal ring: fills to `share` (0..1; the arc is never over) from empty on every open, with the percent in the middle counting with it.
 * `label` is what a screen reader hears ("59 percent of the monthly goal"). Dark text on light, like every number (contrast rule).
 */
export function GoalRing({ share, label, size = 140, instant, over }: { share: number | null; label: string; size?: number; instant?: boolean; /** The figure may pass 100% (the ring is then simply full). */ over?: boolean }) {
  const elRef = useRef<SVGSVGElement>(null)
  const target = share === null ? 0 : Math.max(0, over ? share : Math.min(1, share))
  const { shown: moving, ready } = useCountMotion(target, { instant, elRef })
  const shown = moving ?? target
  const r = 60
  const circ = 2 * Math.PI * r
  return (
    <svg ref={elRef} width={size} height={size} viewBox="0 0 150 150" role="img" aria-label={label} className={cn('shrink-0', countPre(ready, instant))}>
      <circle cx="75" cy="75" r={r} fill="none" strokeWidth="16" className="[stroke:rgb(var(--p-l-gray-200,229_231_235))]" />
      <circle cx="75" cy="75" r={r} fill="none" strokeWidth="16" strokeLinecap="round" style={{ stroke: hueColor('gold') }} data-ring-fill strokeDasharray={`${(circ * Math.min(1, shown)).toFixed(1)} ${circ.toFixed(1)}`} transform="rotate(-90 75 75)" />
      <text x="75" y="84" textAnchor="middle" fontSize="30" fontWeight="700" className="fill-current text-gray-900">{share === null ? '—' : `${Math.round(shown * 100)}%`}</text>
    </svg>
  )
}

export default GoalRing

/**
 * The dial's filled arc, by status (owner 2026-12-20, v3: a vivid arc on a light track, not a pale wash). `good` = the company's
 * look (lib/company-look.ts: Plain green #16A34A → #22C55E, a themed look its rich gold). `neutral` = no figure to judge (no cost,
 * mixed cost, no sale): gray, never the "good" color.
 */
const DIAL_TONE = {
  good: { from: themeVar('dialFrom'), to: themeVar('dialTo') },
  amber: { from: '#F59E0B', to: '#FBBF24' },
  danger: { from: '#DC2626', to: '#F97316' },
  neutral: { from: '#9CA3AF', to: '#D1D5DB' },
} as const

export type DialTone = keyof typeof DIAL_TONE

/** The arc's gradient stops for a tone (exported for tests: jsdom drops var() from inline styles). */
export function dialStops(tone: DialTone): { from: string; to: string } {
  return DIAL_TONE[tone]
}

/** Dial sizes: rendered width in px. `sm` = a section dial in the margin bar, `lg` = the bar's Margin dial and the Details panel, `md` = cards. */
const DIAL_WIDTH = { sm: 64, lg: 80, md: 104 } as const

/** Center and radius of the arc in the 120 x 70 drawing (stroke 12: inner edge r42, outer r54). The figure (font ≤ 22, baseline
 * just above the center) stays inside r42 with room to spare, even "100%". */
const CX = 60
const CY = 62
const R = 48

/** Point on the arc at `share` (0 = left, 1 = right) and `radius`. */
function dialPoint(share: number, radius: number): { x: number; y: number } {
  const angle = Math.PI * (1 - share)
  return { x: CX + radius * Math.cos(angle), y: CY - radius * Math.sin(angle) }
}

/** A short figure ("72.8%", "—") fits inside the dial; longer words ("No cost", "No margin yet") go under it. */
function fitsInside(caption: string): boolean {
  return caption.length <= 6
}

/** Inside the arc a percent is shown whole ("72.8%" → "73%") so it reads at 64px; the exact figure is read out (sr-only). */
function insideText(caption: string): string {
  const m = /^(-?\d+(?:\.\d+)?)%$/.exec(caption)
  return m ? `${Math.round(Number(m[1]))}%` : caption
}

/**
 * A small gauge: a light track with a vivid arc filled from 0 to `share` (0..1) in the status color, with the same count motion
 * as the goal ring, and the figure (`caption`) bold and dark inside the arc. `goal` (0..1) draws a small dark tick on the arc.
 * No needle: the figure in the middle says the value, and a needle through it was clutter (owner, 2026-12-20).
 * `share` null = nothing to point at: no fill (blank is not zero).
 * The drawing is hidden from screen readers; `label` is read (sr-only) before the figure, so it must not repeat it. `name` (and
 * `detail`, e.g. the section's $) show under the dial; `note` is a visible caveat that replaces the figure (e.g. "Some lines have
 * no cost": the % would be too high), read as written.
 */
export function MarginDial({ share, label, caption, name, note, detail, tone = 'good', goal = null, testId, size = 'md' }: { share: number | null; label: string; caption: string; name?: string; note?: string; detail?: string; tone?: DialTone; /** 0..1 mark for the goal, a tick on the arc. Absent = no tick. */ goal?: number | null; testId?: string; size?: 'sm' | 'lg' | 'md' }) {
  const elRef = useRef<SVGSVGElement>(null)
  const paint = DIAL_TONE[tone]
  const id = useId().replace(/:/g, '')
  const blank = share === null
  const target = blank ? 0 : Math.max(0, Math.min(1, share))
  const { shown: moving, ready } = useCountMotion(target, { elRef })
  const shown = moving ?? target
  const len = Math.PI * R
  // The goal tick sits on the outer half of the arc and past it (r45–58): it never reaches inside the arc, where the figure is.
  const goalOuter = goal === null ? null : dialPoint(Math.max(0, Math.min(1, goal)), R + 10)
  const goalInner = goal === null ? null : dialPoint(Math.max(0, Math.min(1, goal)), R - 3)
  const width = DIAL_WIDTH[size]
  const inside = note ? '—' : fitsInside(caption) ? insideText(caption) : '—'
  const below = note ?? (fitsInside(caption) ? null : caption)
  const arc = `M${CX - R} ${CY} A${R} ${R} 0 0 1 ${CX + R} ${CY}`
  return (
    <span className="flex shrink-0 flex-col items-center text-center text-sm leading-tight text-[#2c2c2a]" style={{ minWidth: width }} data-testid={testId} data-tone={tone} data-size={size}>
      <svg ref={elRef} width={width} height={Math.round((width * 70) / 120)} viewBox="0 0 120 70" aria-hidden="true" focusable="false" className={cn('shrink-0', countPre(ready))}>
        <defs>
          <linearGradient id={`${id}-fill`} x1={CX - R} y1={CY} x2={CX + R} y2={CY} gradientUnits="userSpaceOnUse" data-dial-gradient={tone}>
            <stop offset="0%" style={{ stopColor: paint.from }} />
            <stop offset="100%" style={{ stopColor: paint.to }} />
          </linearGradient>
        </defs>
        <path d={arc} fill="none" style={{ stroke: themeVar('trackFrom') }} strokeWidth="12" strokeLinecap="round" data-dial-track />
        {blank ? null : <path d={arc} fill="none" stroke={`url(#${id}-fill)`} strokeWidth="12" strokeLinecap="round" strokeDasharray={`${(len * shown).toFixed(1)} ${len.toFixed(1)}`} data-dial-fill />}
        {goalOuter && goalInner ? <line x1={goalInner.x} y1={goalInner.y} x2={goalOuter.x} y2={goalOuter.y} stroke="#1f2937" strokeWidth="3" strokeLinecap="round" data-dial-goal /> : null}
        <text x={CX} y={CY - 1} textAnchor="middle" fontSize={inside.length > 3 ? 19 : 22} fontWeight="700" fill="#1f1f1d" className="tabular-nums" data-dial-value>{inside}</text>
      </svg>
      <span className="sr-only">{label} {note ?? caption}</span>
      {name ? <span aria-hidden="true" className="max-w-[7rem] truncate font-semibold" title={name}>{name}</span> : null}
      {below ? <span aria-hidden="true" className="max-w-[8.5rem] font-medium" data-dial-note={note ? '' : undefined}>{below}</span> : null}
      {detail && !note ? <span aria-hidden="true" className="whitespace-nowrap font-medium tabular-nums">{detail}</span> : null}
    </span>
  )
}
