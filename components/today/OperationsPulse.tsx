'use client'

import { statusClass } from '@/lib/color-code'
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'

import { CrewRows } from '@/components/today/TodaysCrews'
import { Button } from '@/components/ui/button'
import { FillBar } from '@/components/ui/fill-bar'
import { cn } from '@/lib/cn'
import type { PulseData } from '@/lib/dashboard-cards'
import type { PulseRange, PulseRangeData } from '@/lib/today-pulse-server'
import { PULSE_LABEL, PULSE_ORDER, type CrewPill, type CrewRangeRow } from '@/lib/today-crews-view'
import { TODAY_RANGES, TODAY_RANGE_LABEL, isTodayRange, type TodayRange } from '@/lib/today-ranges'

// Colors are text tokens drawn through currentColor, so the dark theme (lib/theme-tokens.ts) recolors them like any text.
const RING: Record<CrewPill, string> = { on_site: statusClass('in_progress').ink, scheduled: statusClass('scheduled').ink, needs_crew: statusClass('attention').ink, done: statusClass('done').ink }
const R = 40
const C = 2 * Math.PI * R
/** This device remembers the range the person last picked (a view choice, never a number). */
export const PULSE_RANGE_KEY = 'capitol.today.pulseRange'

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

const hrs = (n: number) => `${Math.round(n * 10) / 10}h`

function readRange(): TodayRange {
  try {
    const v = window.localStorage.getItem(PULSE_RANGE_KEY)
    return isTodayRange(v) ? v : 'today'
  } catch {
    return 'today'
  }
}
function saveRange(r: TodayRange): void {
  try {
    window.localStorage.setItem(PULSE_RANGE_KEY, r)
  } catch {
    /* storage blocked */
  }
}

function CrewRangeRows({ crews }: { crews: CrewRangeRow[] }) {
  if (crews.length === 0) return <p className="py-2 text-ui-sm text-ink-muted">Nothing on the schedule in this range.</p>
  return (
    <ul>
      {crews.map((c) => (
        <li key={c.id} className="border-t border-surface-line py-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 truncate font-semibold text-ink">{c.crew}</span>
            <span className="shrink-0 whitespace-nowrap text-ui-sm font-semibold tabular-nums text-ink">{c.done} of {c.jobs} done</span>
          </div>
          <div className="text-ui-sm text-ink-muted">
            {c.jobs} {c.jobs === 1 ? 'job' : 'jobs'} · {c.capacity > 0 ? `${hrs(c.planned)} of ${hrs(c.capacity)} planned` : `${hrs(c.planned)} planned`}{c.noHours ? ` · ${c.noHours} with no hours` : ''}
          </div>
          {c.pct !== null ? <FillBar share={c.pct / 100} className="mt-1 h-1.5" barClassName={c.planned > c.capacity ? 'bg-amber-600' : undefined} /> : null}
        </li>
      ))}
    </ul>
  )
}

/**
 * Operations pulse (Today, owners and office): work by status with the total in the middle, for Today (each crew booking: time,
 * place, trade, crew, status) or a Week / Month / Quarter / Year (one row per crew: jobs, hours planned against capacity, done).
 * Today comes with the page; a longer range loads when picked (GET /api/today/pulse). Every number is computed on the server.
 */
export function OperationsPulse({ data }: { data: PulseData }) {
  const [range, setRange] = useState<TodayRange>('today')
  const [loaded, setLoaded] = useState<Partial<Record<PulseRange, PulseRangeData>>>({})
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle')
  const asked = useRef<TodayRange>('today')

  const pick = (r: TodayRange, remember = true) => {
    asked.current = r
    setRange(r)
    if (remember) saveRange(r)
    if (r === 'today' || loaded[r]) { setState('idle'); return }
    setState('loading')
    fetch(`/api/today/pulse?range=${r}`, { cache: 'no-store' })
      .then((res) => (res.ok ? (res.json() as Promise<PulseRangeData>) : Promise.reject(new Error(String(res.status)))))
      .then((body) => { setLoaded((m) => ({ ...m, [r]: body })); if (asked.current === r) setState('idle') })
      .catch(() => { if (asked.current === r) setState('failed') })
  }
  // The range picked last time on this device (after the first paint, which always shows Today like the server did).
  useEffect(() => {
    const r = readRange()
    if (r !== 'today') pick(r, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const view = range === 'today' ? null : loaded[range] ?? null
  const counts = range === 'today' ? data.counts : view?.counts ?? null
  const total = counts ? PULSE_ORDER.reduce((t, p) => t + counts[p], 0) : null
  const arcs = counts ? pulseArcs(counts) : []

  return (
    <section aria-label={data.label} className="rounded-ui border border-surface-line bg-surface px-4 py-3">
      <div className="flex items-center justify-between">
        <h2 className="text-ui-lg font-bold text-ink">{data.label}</h2>
        <Link href="/ops/schedule" className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-brand-800 hover:underline">Full calendar</Link>
      </div>
      <div role="group" aria-label="Range" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {TODAY_RANGES.map((r) => (
          <Button key={r} type="button" size="sm" variant={r === range ? 'primary' : 'secondary'} aria-pressed={r === range} onClick={() => pick(r)}>{TODAY_RANGE_LABEL[r]}</Button>
        ))}
      </div>
      {view ? <p className="pt-1 text-ui-sm text-ink-muted">{view.rangeLabel}</p> : null}
      {view?.truncated ? <p className="pt-1 text-ui-sm font-semibold text-amber-800">Totals may be incomplete (too many records to add up here).</p> : null}
      {state === 'failed' && range !== 'today' ? <p className="py-3 text-ui-sm font-semibold text-danger">Couldn’t load this range. Try again.</p> : null}
      {state === 'loading' && !view ? <p className="py-3 text-ui-sm text-ink-muted" aria-live="polite">Loading…</p> : null}
      {counts && total !== null ? (
        <div className="flex items-center gap-4 py-2">
          <div className="relative h-28 w-28 shrink-0">
            <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" role="img" aria-label={`${total} ${range === 'today' ? 'on today' : 'in this range'}: ${PULSE_ORDER.map((p) => `${counts[p]} ${PULSE_LABEL[p].toLowerCase()}`).join(', ')}`}>
              <circle cx="50" cy="50" r={R} fill="none" strokeWidth="14" stroke="currentColor" strokeOpacity={0.15} className="text-ink-muted" />
              {arcs.map((a) => (
                <circle key={a.pill} cx="50" cy="50" r={R} fill="none" strokeWidth="14" stroke="currentColor" className={RING[a.pill]} strokeDasharray={`${a.dash} ${C - a.dash}`} strokeDashoffset={a.offset} />
              ))}
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-2xl font-bold tabular-nums text-ink">{total}</span>
              <span className="text-ui-sm font-semibold text-ink-muted">{range === 'today' ? 'today' : TODAY_RANGE_LABEL[range].toLowerCase()}</span>
            </div>
          </div>
          <ul className="grid min-w-0 flex-1 grid-cols-1 gap-1 text-ui-sm min-[360px]:grid-cols-2">
            {PULSE_ORDER.map((p) => (
              <li key={p} className="flex items-center gap-2">
                <span aria-hidden="true" className={cn('h-3 w-3 shrink-0 rounded-sm bg-current', RING[p])} />
                <span className="min-w-0 flex-1 truncate text-ink">{PULSE_LABEL[p]}</span>
                <span className="font-bold tabular-nums text-ink">{counts[p]}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {range === 'today' ? (
        <>
          <h3 className="pt-1 text-ui-sm font-bold text-ink">Crew dispatch</h3>
          <CrewRows rows={data.rows} total={data.total} empty="Nothing on the schedule today." />
        </>
      ) : view ? (
        <>
          <h3 className="pt-1 text-ui-sm font-bold text-ink">By crew</h3>
          <CrewRangeRows crews={view.crews} />
        </>
      ) : null}
    </section>
  )
}
