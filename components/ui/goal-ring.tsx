'use client'

import { useCountTo } from '@/components/ui/count-to'

/**
 * The goal ring: fills to `share` (0..1, never over) from where it last was, with the percent in the middle counting with it.
 * `label` is what a screen reader hears ("59 percent of the monthly goal"). Dark text on light, like every number (contrast rule).
 */
export function GoalRing({ share, label, memoryKey, size = 140, instant }: { share: number | null; label: string; memoryKey?: string; size?: number; instant?: boolean }) {
  const target = share === null ? 0 : Math.max(0, Math.min(1, share))
  const shown = useCountTo(target, { memoryKey, instant }) ?? target
  const r = 60
  const circ = 2 * Math.PI * r
  return (
    <svg width={size} height={size} viewBox="0 0 150 150" role="img" aria-label={label} className="shrink-0">
      <circle cx="75" cy="75" r={r} fill="none" strokeWidth="16" className="stroke-gray-200" />
      <circle cx="75" cy="75" r={r} fill="none" strokeWidth="16" strokeLinecap="round" className="stroke-brand-700" strokeDasharray={`${(circ * shown).toFixed(1)} ${circ.toFixed(1)}`} transform="rotate(-90 75 75)" />
      <text x="75" y="84" textAnchor="middle" fontSize="30" fontWeight="700" className="fill-gray-900">{share === null ? '—' : `${Math.round(shown * 100)}%`}</text>
    </svg>
  )
}

export default GoalRing
