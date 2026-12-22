'use client'

import Link from 'next/link'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'
import {
  PERF_METRICS,
  PERF_METRIC_LABEL,
  PERF_METRIC_NOTE,
  PERF_PERIODS,
  PERF_PERIOD_LABEL,
  paceLine,
  perfMoney,
  type PerfMetric,
  type PerfPeriod,
  type PerformanceData,
} from '@/lib/financial-performance'

const W = 320
const H = 140
const PAD = 6

/** A polyline path over the points (null = no point; the line stops there). Pure. */
export function linePath(values: ReadonlyArray<number | null>, max: number): string {
  const n = values.length
  const x = (i: number) => (n <= 1 ? W / 2 : PAD + (i * (W - 2 * PAD)) / (n - 1))
  const y = (v: number) => H - PAD - (Math.max(0, v) / max) * (H - 2 * PAD)
  let d = ''
  values.forEach((v, i) => {
    if (v === null) return
    d += `${d ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`
  })
  return d
}

/**
 * Financial performance (Today; reports:financials only, cut on the server): the running total of the chosen measure against the
 * company's monthly goal, for this week, month or quarter. Every number arrives computed (lib/financial-performance.ts); this only
 * picks the period and measure and draws them. Colors are text tokens through currentColor (dark mode recolors them).
 */
export function FinancialPerformance({ data }: { data: PerformanceData }) {
  const [period, setPeriod] = useState<PerfPeriod>('month')
  const [metric, setMetric] = useState<PerfMetric>('sold')
  const view = data.periods[period]
  const s = view.metrics[metric]
  const pace = s ? paceLine(s) : null
  const values = s?.actual ?? []
  const target = s?.target ?? null
  const max = Math.max(1, ...values.map((v) => v ?? 0), ...(target ?? []))
  const first = view.points[0]?.label
  const mid = view.points[Math.floor(view.points.length / 2)]?.label
  const last = view.points[view.points.length - 1]?.label
  const todayPoint = view.todayIndex >= 0 && s ? s.actual[view.todayIndex] : null

  return (
    <section aria-label={data.label} className="rounded-ui border border-surface-line bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-ui-lg font-bold text-ink">{data.label}</h2>
        <label className="sr-only" htmlFor="perf-metric">Measure</label>
        <select id="perf-metric" className="min-h-tap rounded-ui border border-surface-line bg-white px-3 text-ui-sm font-semibold text-ink" value={metric} onChange={(e) => setMetric(e.target.value as PerfMetric)}>
          {PERF_METRICS.map((m) => <option key={m} value={m}>{PERF_METRIC_LABEL[m]}</option>)}
        </select>
      </div>
      <div role="group" aria-label="Period" className="mt-2 flex gap-1">
        {PERF_PERIODS.map((p) => (
          <Button key={p} type="button" size="sm" variant={p === period ? 'primary' : 'secondary'} aria-pressed={p === period} onClick={() => setPeriod(p)}>{PERF_PERIOD_LABEL[p]}</Button>
        ))}
      </div>
      <div className="mt-3">
        <p className="whitespace-nowrap text-3xl font-bold tabular-nums text-ink">{s ? perfMoney(s.total) : '—'}</p>
        <p className="text-ui-sm text-ink-muted">{view.rangeLabel} · {PERF_METRIC_NOTE[metric]}</p>
        {!s ? <p className="mt-1 text-ui-sm font-semibold text-danger">Couldn’t load this number.</p> : null}
        {s && pace ? <p className={cn('mt-1 text-ui-sm font-semibold', pace.tone === 'warn' ? 'text-amber-800' : pace.tone === 'good' ? 'text-green-800' : 'text-ink')}>{pace.text}</p> : null}
        {s && !pace && metric === 'sold' ? (
          <p className="mt-1 text-ui-sm text-ink-muted">
            No target set{data.setTargetHref ? <> · <Link href={data.setTargetHref} className="font-semibold text-brand-800 underline">Set a target</Link></> : null}
          </p>
        ) : null}
      </div>
      {s ? (
        <div className="mt-2">
          <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${PERF_METRIC_LABEL[metric]} ${perfMoney(s.total)}${s.targetTotal !== null ? ` against a target of ${perfMoney(s.targetTotal)}` : ''}, ${view.rangeLabel}`}>
            <line x1={PAD} x2={W - PAD} y1={H - PAD} y2={H - PAD} stroke="currentColor" strokeOpacity={0.25} className="text-ink-muted" />
            {target ? <path d={linePath(target, max)} fill="none" stroke="currentColor" strokeWidth={2} strokeDasharray="5 4" className="text-ink-muted" vectorEffect="non-scaling-stroke" /> : null}
            <path d={linePath(values, max)} fill="none" stroke="currentColor" strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" className="text-brand-700" vectorEffect="non-scaling-stroke" />
            {todayPoint !== null && todayPoint !== undefined ? (
              <circle cx={view.points.length <= 1 ? W / 2 : PAD + (view.todayIndex * (W - 2 * PAD)) / (view.points.length - 1)} cy={H - PAD - (Math.max(0, todayPoint) / max) * (H - 2 * PAD)} r={4} fill="currentColor" className="text-brand-700" />
            ) : null}
          </svg>
          <div className="flex justify-between text-ui-sm font-semibold text-ink-muted" aria-hidden="true">
            <span>{first}</span><span>{mid}</span><span>{last}</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-ui-sm font-semibold text-ink">
            <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="h-0.5 w-5 bg-current text-brand-700" />Actual</span>
            {target ? <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="w-5 border-t-2 border-dashed border-ink" />Target</span> : null}
          </div>
          {s.total === 0 ? <p className="mt-1 text-ui-sm text-ink-muted">Nothing yet this {PERF_PERIOD_LABEL[period].toLowerCase()}.</p> : null}
        </div>
      ) : null}
    </section>
  )
}
