'use client'

import { useId, useRef } from 'react'

import { cn } from '@/lib/cn'
import { countPre, useCountMotion } from '@/components/ui/count-to'
import { themeVar } from '@/lib/company-look'

/**
 * The goal ring: fills to `share` (0..1, never over) from empty on every open, with the percent in the middle counting with it.
 * `label` is what a screen reader hears ("59 percent of the monthly goal"). Dark text on light, like every number (contrast rule).
 */
export function GoalRing({ share, label, size = 140, instant }: { share: number | null; label: string; size?: number; instant?: boolean }) {
  const elRef = useRef<SVGSVGElement>(null)
  const target = share === null ? 0 : Math.max(0, Math.min(1, share))
  const { shown: moving, ready } = useCountMotion(target, { instant, elRef })
  const shown = moving ?? target
  const r = 60
  const circ = 2 * Math.PI * r
  return (
    <svg ref={elRef} width={size} height={size} viewBox="0 0 150 150" role="img" aria-label={label} className={cn('shrink-0', countPre(ready, instant))}>
      <circle cx="75" cy="75" r={r} fill="none" strokeWidth="16" className="stroke-gray-200" />
      <circle cx="75" cy="75" r={r} fill="none" strokeWidth="16" strokeLinecap="round" className="look-ring-progress stroke-brand-700" strokeDasharray={`${(circ * shown).toFixed(1)} ${circ.toFixed(1)}`} transform="rotate(-90 75 75)" />
      <text x="75" y="84" textAnchor="middle" fontSize="30" fontWeight="700" className="fill-gray-900">{share === null ? '—' : `${Math.round(shown * 100)}%`}</text>
    </svg>
  )
}

export default GoalRing

const DIAL_TONE = {
  /** On or past the goal: the company's look (lib/company-look.ts); Plain = the margin bar's green. */
  good: { from: themeVar('dialFrom'), mid: themeVar('dialMid'), to: themeVar('dialTo'), trackFrom: themeVar('trackFrom'), trackTo: themeVar('trackTo') },
  amber: { from: '#8A4B08', mid: '#C47A1A', to: '#E8B15A', trackFrom: '#F8EBD4', trackTo: '#E8D2A4' },
  danger: { from: '#7A1F16', mid: '#B42318', to: '#E07A62', trackFrom: '#F8E4E0', trackTo: '#E8C4BC' },
  /** No figure to judge (no cost, mixed cost, no sale): gray, never the "good" color. */
  neutral: { from: '#55544f', mid: '#77766f', to: '#9a9890', trackFrom: '#F1F0EC', trackTo: '#E3E1DB' },
} as const

export type DialTone = keyof typeof DIAL_TONE

/**
 * The speedometer colors when there is a goal: red at 0, amber halfway to the goal, the "good" color (the company's look; Plain =
 * green) at the goal and past it. Stops are placed where the goal sits on the arc: the gradient runs left to right across the half
 * circle, so a share s lands at (1 - cos(pi * s)) / 2 of its width.
 */
const SPECTRUM = {
  red: '#B42318',
  amber: '#D18A1F',
  trackRed: '#F8E4E0',
  trackAmber: '#F8EBD4',
} as const

function arcOffset(share: number): number {
  const s = Math.max(0, Math.min(1, share))
  return (1 - Math.cos(Math.PI * s)) / 2
}

type Stop = { offset: number; color: string }

/** Gradient stops for the dial's fill and track. `goal` null (or no goal) = the tone's own gradient, as before. */
export function dialStops(tone: DialTone, goal: number | null): { fill: Stop[]; track: Stop[]; spectrum: boolean } {
  const paint = DIAL_TONE[tone]
  if (tone === 'neutral' || goal === null || !(goal > 0)) {
    return {
      spectrum: false,
      fill: [{ offset: 0, color: paint.from }, { offset: 0.55, color: paint.mid }, { offset: 1, color: paint.to }],
      track: [{ offset: 0, color: paint.trackFrom }, { offset: 1, color: paint.trackTo }],
    }
  }
  const good = DIAL_TONE.good
  const half = arcOffset(goal / 2)
  const at = arcOffset(goal)
  return {
    spectrum: true,
    fill: [{ offset: 0, color: SPECTRUM.red }, { offset: half, color: SPECTRUM.amber }, { offset: at, color: good.mid }, { offset: 1, color: good.to }],
    track: [{ offset: 0, color: SPECTRUM.trackRed }, { offset: half, color: SPECTRUM.trackAmber }, { offset: at, color: good.trackFrom }, { offset: 1, color: good.trackTo }],
  }
}

/** Point on the dial at `share` (0 = left, 1 = right) and `radius`, center (60, 58). */
function dialPoint(share: number, radius: number): { x: number; y: number } {
  const angle = Math.PI * (1 - share)
  return { x: 60 + radius * Math.cos(angle), y: 58 - radius * Math.sin(angle) }
}

/**
 * A small speedometer: a half-circle that fills to `share` (0..1) with the same count motion as the goal ring.
 * The arc is a gradient, the needle follows the same share, and the caption under it is the real figure (a margin percent),
 * dark on a light face. `share` null = nothing to point at: no fill and no needle (blank is not zero).
 * The drawing is hidden from screen readers; `label` is read (sr-only) before the visible caption, so it must not repeat the
 * caption. `name` is shown under the caption but hidden from screen readers (put it in `label`); `note` is a visible caveat
 * (e.g. "Some lines have no cost"), read as written.
 */
export function MarginDial({ share, label, caption, name, note, detail, tone = 'good', goal = null, testId, size = 'md' }: { share: number | null; label: string; caption: string; name?: string; note?: string; tone?: DialTone; /** 0..1 mark for the goal, drawn on the arc; with a goal the arc is the red → amber → good speedometer gradient. Absent = no mark, the tone's own gradient. */ goal?: number | null; testId?: string; /** `sm` = the margin bar's dial: 60px wide, the name under it, then the figure (and `detail`, e.g. the section's $); a `note` there replaces the figure. */ size?: 'md' | 'sm'; /** Shown after the caption in the `sm` dial ("72.8% · $420"). */ detail?: string }) {
  const elRef = useRef<SVGSVGElement>(null)
  const paint = DIAL_TONE[tone]
  const id = useId().replace(/:/g, '')
  const blank = share === null
  const target = blank ? 0 : Math.max(0, Math.min(1, share))
  const { shown: moving, ready } = useCountMotion(target, { elRef })
  const shown = moving ?? target
  const r = 46
  const len = Math.PI * r
  const tip = dialPoint(shown, 36)
  const angle = Math.PI * (1 - shown)
  const px = Math.sin(angle)
  const py = Math.cos(angle)
  const goalMark = goal === null ? null : dialPoint(Math.max(0, Math.min(1, goal)), 48)
  const goalInner = goal === null ? null : dialPoint(Math.max(0, Math.min(1, goal)), 34)
  const stops = dialStops(tone, goal)
  const small = size === 'sm'
  const svg = (
      <svg ref={elRef} width={small ? 60 : 104} height={small ? 36 : 62} viewBox="0 0 120 72" aria-hidden="true" focusable="false" className={cn('shrink-0', countPre(ready))}>
        <defs>
          <radialGradient id={`${id}-face`} cx="50%" cy="78%" r="72%">
            <stop offset="0%" style={{ stopColor: themeVar('cardTop') }} />
            <stop offset="100%" style={{ stopColor: tone === 'neutral' ? '#F1F0EC' : themeVar('cardDeep') }} />
          </radialGradient>
          <linearGradient id={`${id}-track`} x1="14" y1="58" x2="106" y2="58" gradientUnits="userSpaceOnUse">
            {stops.track.map((st, i) => <stop key={i} offset={`${(st.offset * 100).toFixed(1)}%`} style={{ stopColor: st.color }} />)}
          </linearGradient>
          <linearGradient id={`${id}-fill`} x1="14" y1="58" x2="106" y2="58" gradientUnits="userSpaceOnUse" data-dial-gradient={stops.spectrum ? 'spectrum' : 'tone'}>
            {stops.fill.map((st, i) => <stop key={i} offset={`${(st.offset * 100).toFixed(1)}%`} style={{ stopColor: st.color }} />)}
          </linearGradient>
        </defs>
        <path d="M16 58 A44 44 0 0 1 104 58 Z" fill={`url(#${id}-face)`} />
        <path d="M14 58 A46 46 0 0 1 106 58" fill="none" stroke={`url(#${id}-track)`} strokeWidth="9" strokeLinecap="round" />
        {blank ? null : <path d="M14 58 A46 46 0 0 1 106 58" fill="none" stroke={`url(#${id}-fill)`} strokeWidth="9" strokeLinecap="round" strokeDasharray={`${(len * shown).toFixed(1)} ${len.toFixed(1)}`} data-dial-fill />}
        {[0, 0.25, 0.5, 0.75, 1].map((mark) => {
          const inner = dialPoint(mark, 30)
          const outer = dialPoint(mark, 36)
          return <line key={mark} x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y} stroke="#6B5424" strokeWidth="1.5" strokeLinecap="round" />
        })}
        {goalMark && goalInner ? <line x1={goalInner.x} y1={goalInner.y} x2={goalMark.x} y2={goalMark.y} style={{ stroke: themeVar('needle') }} strokeWidth="2.5" strokeLinecap="round" /> : null}
        {blank ? null : <polygon points={`${tip.x},${tip.y} ${60 + px * 3.2},${58 + py * 3.2} ${60 - px * 3.2},${58 - py * 3.2}`} style={{ fill: themeVar('needle') }} data-dial-needle />}
        <circle cx="60" cy="58" r="4.5" style={{ fill: paint.mid }} />
        <circle cx="60" cy="58" r="2" style={{ fill: themeVar('needle') }} />
      </svg>
  )
  if (small) {
    return (
      <span className="flex min-w-[4.75rem] shrink-0 flex-col items-center text-center text-sm leading-tight text-[#2c2c2a]" data-testid={testId} data-tone={tone} data-size="sm">
        {svg}
        {name ? <span aria-hidden="true" className="max-w-[7rem] truncate font-medium" title={name}>{name}</span> : null}
        {note ? (
          // A caveat replaces the figure (e.g. a margin that is too high because some lines have no cost): never show the guess.
          <span className="max-w-[6.5rem] font-medium" data-dial-note><span className="sr-only">{label} </span>{note}</span>
        ) : (
          <span className="whitespace-nowrap font-semibold tabular-nums"><span className="sr-only">{label} </span>{caption}{detail ? <span className="font-medium"> · {detail}</span> : null}</span>
        )}
      </span>
    )
  }
  return (
    <span className="flex w-[6.5rem] shrink-0 flex-col items-center text-center" data-testid={testId} data-tone={tone}>
      {svg}
      <span className="text-sm font-semibold leading-tight text-[#2c2c2a]"><span className="sr-only">{label} </span>{caption}</span>
      {name ? <span aria-hidden="true" className="max-w-[6.5rem] truncate text-sm font-medium text-[#2c2c2a]" title={name}>{name}</span> : null}
      {note ? <span className="max-w-[6.5rem] text-sm leading-tight text-[#2c2c2a]">{note}</span> : null}
    </span>
  )
}
