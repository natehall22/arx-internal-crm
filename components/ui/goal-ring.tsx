'use client'

import { useRef } from 'react'

import { cn } from '@/lib/cn'
import { countPre, useCountMotion } from '@/components/ui/count-to'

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
      <circle cx="75" cy="75" r={r} fill="none" strokeWidth="16" strokeLinecap="round" className="stroke-brand-700" strokeDasharray={`${(circ * shown).toFixed(1)} ${circ.toFixed(1)}`} transform="rotate(-90 75 75)" />
      <text x="75" y="84" textAnchor="middle" fontSize="30" fontWeight="700" className="fill-gray-900">{share === null ? '—' : `${Math.round(shown * 100)}%`}</text>
    </svg>
  )
}

export default GoalRing

const DIAL_STROKE = { gold: '#C4A35A', danger: '#b42318' } as const

/**
 * A small speedometer: a half-circle that fills to `share` (0..1) with the same count motion as the goal ring.
 * The caption under it is the real figure (a margin percent), dark on a light bar. `label` is for the screen reader.
 */
export function MarginDial({ share, label, caption, tone = 'gold', testId }: { share: number | null; label: string; caption: string; tone?: keyof typeof DIAL_STROKE; testId?: string }) {
  const elRef = useRef<SVGSVGElement>(null)
  const target = share === null ? 0 : Math.max(0, Math.min(1, share))
  const { shown: moving, ready } = useCountMotion(target, { elRef })
  const shown = moving ?? target
  const r = 46
  const len = Math.PI * r
  return (
    <span className="flex w-[5.25rem] shrink-0 flex-col items-center text-center" data-testid={testId}>
      <svg ref={elRef} width={84} height={52} viewBox="0 0 120 68" role="img" aria-label={label} className={cn('shrink-0', countPre(ready))}>
        <path d="M14 58 A46 46 0 0 1 106 58" fill="none" stroke="#E7D7A8" strokeWidth="8" strokeLinecap="round" />
        <path d="M14 58 A46 46 0 0 1 106 58" fill="none" stroke={DIAL_STROKE[tone]} strokeWidth="8" strokeLinecap="round" strokeDasharray={`${(len * shown).toFixed(1)} ${len.toFixed(1)}`} />
      </svg>
      <span className="text-sm font-semibold leading-tight text-[#2c2c2a]">{caption}</span>
    </span>
  )
}
