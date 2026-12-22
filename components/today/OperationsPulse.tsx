import Link from 'next/link'

import { CrewRows } from '@/components/today/TodaysCrews'
import { cn } from '@/lib/cn'
import type { PulseData } from '@/lib/dashboard-cards'
import { PULSE_LABEL, PULSE_ORDER, type CrewPill } from '@/lib/today-crews-view'

// Colors are text tokens drawn through currentColor, so the dark theme (lib/theme-tokens.ts) recolors them like any text.
const RING: Record<CrewPill, string> = { on_site: 'text-green-600', scheduled: 'text-blue-600', needs_crew: 'text-amber-600', done: 'text-stone-600' }
const R = 40
const C = 2 * Math.PI * R

/** The donut's arcs: each status a share of the ring, in PULSE_ORDER, starting at 12 o'clock. Pure. */
export function pulseArcs(counts: PulseData['counts']): Array<{ pill: CrewPill; dash: number; offset: number }> {
  const total = PULSE_ORDER.reduce((t, p) => t + counts[p], 0)
  if (total === 0) return []
  let at = 0
  return PULSE_ORDER.filter((p) => counts[p] > 0).map((p) => {
    const dash = (counts[p] / total) * C
    const arc = { pill: p, dash, offset: -at }
    at += dash
    return arc
  })
}

/**
 * Operations pulse (Today, owners and office): today's work by status with the total in the middle, then each crew booking (time,
 * place, trade, crew, status) and a link to the full schedule. Every number and row comes from Today's crews (lib/today-crews.ts).
 */
export function OperationsPulse({ data }: { data: PulseData }) {
  const total = PULSE_ORDER.reduce((t, p) => t + data.counts[p], 0)
  const arcs = pulseArcs(data.counts)
  return (
    <section aria-label={data.label} className="rounded-ui border border-surface-line bg-surface px-4 py-3">
      <div className="flex items-center justify-between">
        <h2 className="text-ui-lg font-bold text-ink">{data.label}</h2>
        <Link href="/ops/schedule" className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-brand-800 hover:underline">Full calendar</Link>
      </div>
      <div className="flex items-center gap-4 py-2">
        <div className="relative h-28 w-28 shrink-0">
          <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" role="img" aria-label={`${total} on today: ${PULSE_ORDER.map((p) => `${data.counts[p]} ${PULSE_LABEL[p].toLowerCase()}`).join(', ')}`}>
            <circle cx="50" cy="50" r={R} fill="none" strokeWidth="14" stroke="currentColor" strokeOpacity={0.15} className="text-ink-muted" />
            {arcs.map((a) => (
              <circle key={a.pill} cx="50" cy="50" r={R} fill="none" strokeWidth="14" stroke="currentColor" className={RING[a.pill]} strokeDasharray={`${a.dash} ${C - a.dash}`} strokeDashoffset={a.offset} />
            ))}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-2xl font-bold tabular-nums text-ink">{total}</span>
            <span className="text-ui-sm font-semibold text-ink-muted">today</span>
          </div>
        </div>
        <ul className="grid min-w-0 flex-1 grid-cols-1 gap-1 text-ui-sm min-[360px]:grid-cols-2">
          {PULSE_ORDER.map((p) => (
            <li key={p} className="flex items-center gap-2">
              <span aria-hidden="true" className={cn('h-3 w-3 shrink-0 rounded-sm bg-current', RING[p])} />
              <span className="min-w-0 flex-1 truncate text-ink">{PULSE_LABEL[p]}</span>
              <span className="font-bold tabular-nums text-ink">{data.counts[p]}</span>
            </li>
          ))}
        </ul>
      </div>
      <h3 className="pt-1 text-ui-sm font-bold text-ink">Crew dispatch</h3>
      <CrewRows rows={data.rows} total={data.total} empty="Nothing on the schedule today." />
    </section>
  )
}
