'use client'

import Link from 'next/link'
import { useRef, useState } from 'react'

import { Card } from '@/components/ui/card'
import { Segmented } from '@/components/ui/segmented'
import { cn } from '@/lib/cn'
import { hueColor } from '@/lib/color-code'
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
  type PerfView,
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
  const first = data.initial
  const [period, setPeriod] = useState<PerfPeriod>(first.period)
  const [metric, setMetric] = useState<PerfMetric>(first.metric)
  // Each pick is read once, on tap (GET /api/today/performance); the page brings only the first.
  const [views, setViews] = useState<Record<string, PerfView>>({ [`${first.period}:${first.metric}`]: first })
  const [failed, setFailed] = useState<Record<string, boolean>>({})
  const asked = useRef(`${first.period}:${first.metric}`)
  const choose = (p: PerfPeriod, m: PerfMetric) => {
    setPeriod(p)
    setMetric(m)
    const key = `${p}:${m}`
    asked.current = key
    if (views[key]) return
    setFailed((f) => ({ ...f, [key]: false }))
    fetch(`/api/today/performance?period=${p}&metric=${m}`, { cache: 'no-store' })
      .then((res) => (res.ok ? (res.json() as Promise<PerfView>) : Promise.reject(new Error(String(res.status)))))
      .then((v) => setViews((all) => ({ ...all, [key]: v })))
      .catch(() => setFailed((f) => ({ ...f, [key]: true })))
  }
  const key = `${period}:${metric}`
  const view = views[key] ?? null
  const loading = !view && !failed[key]
  const s = view ? view.series : null
  const pace = s ? paceLine(s) : null
  const values = s?.actual ?? []
  const target = s?.target ?? null
  const max = Math.max(1, ...values.map((v) => v ?? 0), ...(target ?? []))
  const points = view?.points ?? []
  const firstLabel = points[0]?.label
  const mid = points[Math.floor(points.length / 2)]?.label
  const last = points[points.length - 1]?.label
  const todayIndex = view?.todayIndex ?? -1
  const todayPoint = todayIndex >= 0 && s ? s.actual[todayIndex] : null
  // Nothing to draw: one line, no headline or chart. Not when the read was cut short (that is not "nothing").
  const empty = !!s && !view?.truncated && s.total === 0 && s.actual.every((v) => !v)

  return (
    <Card role="region" aria-label={data.label} data-tint="none" className="h-full p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-ui-lg font-semibold text-ink">{data.label}</h2>
        <label className="sr-only" htmlFor="perf-metric">Measure</label>
        <select id="perf-metric" className="min-h-tap rounded-ui border border-surface-line bg-white px-3 text-ui-sm font-semibold text-ink" value={metric} onChange={(e) => choose(period, e.target.value as PerfMetric)}>
          {PERF_METRICS.filter((m) => m !== 'profit' || !data.noProfit).map((m) => <option key={m} value={m}>{PERF_METRIC_LABEL[m]}</option>)}
        </select>
      </div>
      {data.filterNote ? <p className="text-ui-sm font-medium text-ink" data-filter-note>{data.filterNote}</p> : null}
      <Segmented label="Period" className="mt-3 w-full sm:w-auto" value={period} items={PERF_PERIODS.map((p) => ({ value: p, label: PERF_PERIOD_LABEL[p] }))} onChange={(p) => choose(p, metric)} />
      {empty && s ? (
        <p className="mt-2 flex min-h-tap flex-wrap items-center gap-x-1.5 text-ui-sm font-semibold text-ink">
          <span>Nothing yet this {PERF_PERIOD_LABEL[period].toLowerCase()}</span>
          {s.targetTotal !== null ? <span>· Target {perfMoney(s.targetTotal)}</span> : null}
          {s.targetTotal === null && metric === 'sold' ? (
            data.setTargetHref
              ? <>· <Link href={data.setTargetHref} className="inline-flex min-h-tap items-center text-brand-800 underline">Set a target</Link></>
              : <span>· No target set</span>
          ) : null}
        </p>
      ) : (
      <div className="mt-3">
        <p className="whitespace-nowrap text-ui-value tabular-nums text-ink">{s ? perfMoney(s.total) : '—'}</p>
        <p className="text-ui-sm text-ink">{view ? `${view.rangeLabel} · ` : ''}{PERF_METRIC_NOTE[metric]}</p>
        {loading ? <p className="mt-1 text-ui-sm text-ink-muted" aria-live="polite">Loading…</p> : null}
        {!loading && !s ? <p className="mt-1 text-ui-sm font-semibold text-danger">Couldn’t load this number.</p> : null}
        {view?.truncated ? <p className="mt-1 text-ui-sm font-semibold text-amber-800">Totals may be incomplete (too many records to add up here).</p> : null}
        {s && pace ? <p className={cn('mt-1 text-ui-sm font-semibold', pace.tone === 'warn' ? 'text-amber-800' : pace.tone === 'good' ? 'text-green-800' : 'text-ink')}>{pace.text}</p> : null}
        {s && !pace && metric === 'sold' ? (
          <p className="mt-1 text-ui-sm text-ink-muted">
            No target set{data.setTargetHref ? <> · <Link href={data.setTargetHref} className="font-semibold text-brand-800 underline">Set a target</Link></> : null}
          </p>
        ) : null}
      </div>
      )}
      {s && !empty ? (
        <div className="mt-2">
          <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${PERF_METRIC_LABEL[metric]} ${perfMoney(s.total)}${s.targetTotal !== null ? ` against a target of ${perfMoney(s.targetTotal)}` : ''}, ${view?.rangeLabel ?? ''}`}>
            <line x1={PAD} x2={W - PAD} y1={H - PAD} y2={H - PAD} stroke="currentColor" strokeOpacity={0.25} className="text-ink-muted" />
            {target ? <path d={linePath(target, max)} fill="none" stroke="currentColor" strokeWidth={2} strokeDasharray="5 4" className="text-ink-muted" vectorEffect="non-scaling-stroke" /> : null}
            <path d={linePath(values, max)} fill="none" stroke="currentColor" strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" style={{ color: hueColor('gold') }} vectorEffect="non-scaling-stroke" />
            {todayPoint !== null && todayPoint !== undefined ? (
              <circle cx={points.length <= 1 ? W / 2 : PAD + (todayIndex * (W - 2 * PAD)) / (points.length - 1)} cy={H - PAD - (Math.max(0, todayPoint) / max) * (H - 2 * PAD)} r={4} style={{ color: hueColor('gold') }} fill="currentColor" />
            ) : null}
          </svg>
          <div className="flex justify-between text-ui-sm font-medium text-ink" aria-hidden="true">
            <span>{firstLabel}</span><span>{mid}</span><span>{last}</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-ui-sm font-semibold text-ink">
            <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="h-0.5 w-5 bg-cc-gold-solid" />Actual</span>
            {target ? <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="w-5 border-t-2 border-dashed border-ink" />Target</span> : null}
          </div>
        </div>
      ) : null}
    </Card>
  )
}
