'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { SettingsSection } from '@/components/admin/SettingsShell'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, Input, Textarea } from '@/components/ui/field'
import { Segmented } from '@/components/ui/segmented'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { OrgMonthlyGoal, ScorecardPayload } from '@/lib/goals-scorecard'
import type { ForecastMetricKey, ForecastResult } from '@/lib/goals-forecast'
import {
  deltaTextClass,
  describeGoalCoverage,
  formatAssumptionBasis,
  formatAssumptionValue,
  formatCurrency,
  formatDeltaPct,
  formatForecastRangeLabel,
  formatGapToGoal,
  formatInteger,
  formatMetricValue,
  formatPct,
  formatSignedDelta,
  FORECAST_METRIC_LABELS,
  FORECAST_METRIC_ORDER,
} from '@/lib/goals-forecast-display'
import { getCurrentMonthIso, getPreviousMonthIso, isPastGoalMonth } from '@/lib/goals-period'
import { formatNumericDraft, parseDraftFloat } from '@/lib/numeric-input-draft'

type TabId = 'scorecard' | 'goals' | 'forecast'

/** Response shape of GET /api/admin/goals/forecast. */
type ForecastPayload = {
  forecast: ForecastResult
  compare?: ForecastResult | null
  deltas?: Record<ForecastMetricKey, number | null> | null
}

/** One scorecard number on the shared stat tile. The number stays dark; only the percent of goal is green, amber (from 70%) or red. */
function kpiTile(kpi: ScorecardPayload['kpis'][number]): StatTile {
  const format = kpi.format === 'currency' ? formatCurrency : formatInteger
  const pct = kpi.attainmentPct
  const colour = pct == null ? '' : pct >= 100 ? 'text-green-800' : pct >= 70 ? 'text-amber-900' : 'text-red-800'
  return {
    key: kpi.key,
    label: kpi.label,
    ...(kpi.format === 'currency' ? { money: true as const, value: format(kpi.value) } : { value: kpi.value }),
    hint: kpi.goal == null ? 'No goal set' : `Goal ${format(kpi.goal)}`,
    hintNode: kpi.goal != null && pct != null ? <>Goal {format(kpi.goal)} <span className={`whitespace-nowrap font-semibold ${colour}`}>· {pct}%</span></> : undefined,
  }
}

function WeeklyTrendChart({ points }: { points: ForecastResult['weeklyTrend'] }) {
  if (points.length === 0) {
    return <p className="text-sm text-ink">No trend data for this range.</p>
  }

  const maxVal = Math.max(...points.flatMap((p) => [p.sets, p.sits, p.sales]), 1)
  const width = 640
  const height = 180
  const pad = 24
  const innerW = width - pad * 2
  const innerH = height - pad * 2

  const xFor = (index: number) => pad + (index / Math.max(points.length - 1, 1)) * innerW
  const yFor = (value: number) => pad + innerH - (value / maxVal) * innerH

  const line = (key: 'sets' | 'sits' | 'sales', color: string) => {
    const d = points
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i)} ${yFor(p[key])}`)
      .join(' ')
    return <path key={key} d={d} fill="none" stroke={color} strokeWidth={2} />
  }

  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full max-w-3xl" role="img" aria-label="Weekly trend">
        {[0, 0.5, 1].map((t) => {
          const y = pad + innerH * (1 - t)
          return (
            <line key={t} x1={pad} x2={width - pad} y1={y} y2={y} stroke="#e5e7eb" strokeWidth={1} />
          )
        })}
        {line('sets', '#0ea5e9')}
        {line('sits', '#8b5cf6')}
        {line('sales', '#059669')}
        {points.map((p, i) => (
          <text
            key={p.weekStart}
            x={xFor(i)}
            y={height - 4}
            textAnchor="middle"
            fontSize={10}
            fill="#2c2c2a"
          >
            {p.weekStart.slice(5)}
          </text>
        ))}
      </svg>
      <div className="mt-2 flex flex-wrap gap-4 text-xs">
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-sky-500" /> Sets</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-violet-500" /> Sits</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-600" /> Sales</span>
      </div>
    </div>
  )
}

function ScorecardTab({
  month,
  onMonthChange,
}: {
  month: string
  onMonthChange: (month: string) => void
}) {
  const [data, setData] = useState<ScorecardPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    fetch(`/api/admin/goals/scorecard?month=${encodeURIComponent(month)}`)
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => ({}))
          throw new Error(body.error || `Failed (${res.status})`)
        }
        return res.json()
      })
      .then((json) => {
        if (!cancelled) setData(json)
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [month])

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        <Field label="Month" className="w-full sm:w-56">
          {(f) => <Input {...f} type="month" value={month} onChange={(e) => onMonthChange(e.target.value)} />}
        </Field>
      </div>

      {loading ? <p className="text-sm text-ink">Loading scorecard…</p> : null}
      {error ? <p className="text-ui-sm font-semibold text-danger">{error}</p> : null}

      {data ? (
        <>
          <StatTiles tiles={data.kpis.map(kpiTile)} />

          <div className="space-y-1">
          <p className="text-ui-sm text-ink">
            Costs and net profit count only jobs with costs entered. {data.dataQuality.jobsMissingCostData} of {data.dataQuality.jobsInMonth} jobs this month have none yet.
          </p>
          {data.dataQuality.commissionError ? (
            <p className="text-ui-sm font-semibold" style={{ color: 'rgb(var(--p-hex-text-7f1d1d, 127 29 29))' }}>
              Payroll could not be reached, so profit is not shown for this month. Try again in a minute.
            </p>
          ) : data.dataQuality.jobsNotPriced > 0 ? (
            <p className="text-ui-sm text-ink">
              {data.dataQuality.jobsNotPriced} job{data.dataQuality.jobsNotPriced === 1 ? '' : 's'} not priced yet (payroll can&apos;t work out the commission): left out of profit.
            </p>
          ) : null}
          </div>

          <SettingsSection title="Funnel">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {data.funnel.map((stage, index) => (
                <div key={stage.key}>
                  <p className="text-ui-sm font-medium text-ink">{stage.label}</p>
                  <p className="text-ui-value tabular-nums text-ink">{formatInteger(stage.value)}</p>
                  {index > 0 ? (
                    <p className="text-ui-sm text-ink">
                      {formatPct(stage.conversionFromPrevious)} from {data.funnel[index - 1].label.toLowerCase()}
                    </p>
                  ) : null}
                  {stage.trailing90Conversion != null ? <p className="text-ui-sm text-ink-muted">90 day average {formatPct(stage.trailing90Conversion)}</p> : null}
                </div>
              ))}
            </div>
          </SettingsSection>

          <SettingsSection title="By channel">
            <div className="overflow-x-auto">
              <table className="w-full text-ui-sm text-ink">
                <thead>
                  <tr className="border-b border-surface-line text-left">
                    <th className="py-2 pr-4 font-semibold max-sm:pr-2">Channel</th>
                    <th className="py-2 pr-4 font-semibold max-sm:pr-2">Sets</th>
                    <th className="py-2 pr-4 font-semibold max-sm:pr-2">Sales</th>
                    <th className="py-2 font-semibold">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-line">
                  {data.channels.map((row) => (
                    <tr key={row.channel} className="h-14">
                      <td className="py-2 pr-4 font-medium max-sm:pr-2">{row.label}</td>
                      <td className="py-2 pr-4 tabular-nums max-sm:pr-2">{row.sets}</td>
                      <td className="py-2 pr-4 tabular-nums max-sm:pr-2">{row.sales}</td>
                      <td className="py-2 tabular-nums">{formatCurrency(row.revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-ui-sm text-ink-muted">{data.channelFootnote}</p>
          </SettingsSection>
        </>
      ) : null}
    </div>
  )
}

function priorGoalHasTargets(goal: OrgMonthlyGoal): boolean {
  return (
    goal.doors_target != null ||
    goal.sets_target != null ||
    goal.sits_target != null ||
    goal.sales_target != null ||
    goal.revenue_target != null ||
    Boolean(goal.notes?.trim())
  )
}

function GoalsTab({
  month,
  onMonthChange,
}: {
  month: string
  onMonthChange: (month: string) => void
}) {
  const readOnly = isPastGoalMonth(month)
  const [form, setForm] = useState({
    doors_target: '',
    sets_target: '',
    sits_target: '',
    sales_target: '',
    revenue_target: '',
    notes: '',
  })
  const [meta, setMeta] = useState<OrgMonthlyGoal | null>(null)
  const [olderGoal, setOlderGoal] = useState<number | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [copying, setCopying] = useState(false)
  const [saving, setSaving] = useState(false)
  const monthRef = useRef(month)
  useEffect(() => {
    monthRef.current = month
  }, [month])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()

    async function loadGoal(targetMonth: string) {
      setLoading(true)
      setStatus(null)
      try {
        const res = await fetch(`/api/admin/goals?month=${encodeURIComponent(targetMonth)}`, {
          signal: controller.signal,
        })
        const json = await res.json()
        if (cancelled) return
        if (!res.ok) {
          setStatus(json.error || 'Failed to load goal')
          setLoading(false)
          return
        }
        const goal = json.goal as OrgMonthlyGoal | null
        setMeta(goal)
        setOlderGoal(typeof json.olderGoal === 'number' ? json.olderGoal : null)
        setForm({
          doors_target: formatNumericDraft(goal?.doors_target),
          sets_target: formatNumericDraft(goal?.sets_target),
          sits_target: formatNumericDraft(goal?.sits_target),
          sales_target: formatNumericDraft(goal?.sales_target),
          revenue_target: formatNumericDraft(goal?.revenue_target),
          notes: goal?.notes ?? '',
        })
        setLoading(false)
      } catch (error) {
        if (cancelled || (error instanceof DOMException && error.name === 'AbortError')) return
        setStatus('Failed to load goal')
        setLoading(false)
      }
    }

    void loadGoal(month)
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [month])

  const save = async () => {
    const targetMonth = month
    setSaving(true)
    setStatus('Saving…')
    try {
      const res = await fetch('/api/admin/goals', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          month: targetMonth,
          doors_target: parseDraftFloat(form.doors_target),
          sets_target: parseDraftFloat(form.sets_target),
          sits_target: parseDraftFloat(form.sits_target),
          sales_target: parseDraftFloat(form.sales_target),
          revenue_target: parseDraftFloat(form.revenue_target),
          notes: form.notes.trim() ? form.notes : null,
          expected_updated_at: meta?.updated_at ?? null,
        }),
      })
      const json = await res.json()
      // Bail if the month picker moved on while this save was in flight — applying a stale
      // response would silently overwrite the now-visible month's data with the old month's.
      if (monthRef.current !== targetMonth) return
      if (!res.ok) {
        setStatus(json.error || 'Save failed')
        return
      }
      setMeta(json.goal)
      if (json.goal?.revenue_target != null) setOlderGoal(null)
      setStatus('Saved')
    } finally {
      setSaving(false)
    }
  }

  const copyPrevious = async () => {
    const targetMonth = month
    setCopying(true)
    setStatus(null)
    try {
      const prev = getPreviousMonthIso(targetMonth)
      const res = await fetch(`/api/admin/goals?month=${encodeURIComponent(prev)}`)
      const json = await res.json()
      if (monthRef.current !== targetMonth) return
      if (!res.ok) {
        setStatus(json.error || 'Failed to load previous month')
        return
      }
      if (!json.goal) {
        setStatus('No previous month goal to copy')
        return
      }
      const goal = json.goal as OrgMonthlyGoal
      if (!priorGoalHasTargets(goal)) {
        setStatus('Previous month has no targets set')
        return
      }
      setForm({
        doors_target: formatNumericDraft(goal.doors_target),
        sets_target: formatNumericDraft(goal.sets_target),
        sits_target: formatNumericDraft(goal.sits_target),
        sales_target: formatNumericDraft(goal.sales_target),
        revenue_target: formatNumericDraft(goal.revenue_target),
        notes: goal.notes ?? '',
      })
      setStatus(`Copied from ${prev}. Tap Save goals to keep it.`)
    } finally {
      setCopying(false)
    }
  }

  const actionsDisabled = readOnly || loading || copying || saving

  return (
    <SettingsSection>
      <div className="flex flex-wrap items-end gap-4">
        <Field label="Month" className="w-full sm:w-56">
          {(f) => <Input {...f} type="month" value={month} onChange={(e) => onMonthChange(e.target.value)} disabled={copying || saving} />}
        </Field>
        {!readOnly ? (
          <Button variant="secondary" onClick={() => void copyPrevious()} disabled={actionsDisabled}>
            {copying ? 'Copying…' : 'Copy from previous month'}
          </Button>
        ) : null}
      </div>

      {readOnly ? (
        <p className="text-sm text-amber-800 bg-amber-50 ring-1 ring-amber-200 rounded-ui px-3 py-2">
          Past months are read-only. Targets display for reference only.
        </p>
      ) : null}

      {loading ? <p className="text-sm text-ink">Loading…</p> : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {([
          ['doors_target', 'Doors target'],
          ['sets_target', 'Sets target'],
          ['sits_target', 'Sits target'],
          ['sales_target', 'Sales target'],
          ['revenue_target', 'Revenue target ($)'],
        ] as const).map(([key, label]) => (
          <Field key={key} label={label}>
            {(f) => <Input {...f} type="number" min={0} value={form[key]} disabled={readOnly || loading} onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))} />}
          </Field>
        ))}
      </div>

      {olderGoal !== null && !loading ? <p className="text-sm text-ink">No revenue target saved for this month, so your older {formatCurrency(olderGoal)} monthly goal is used.</p> : null}

      <Field label="Notes">
        {(f) => <Textarea {...f} rows={3} value={form.notes} disabled={readOnly || loading} onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))} />}
      </Field>

      {!readOnly ? (
        <Button onClick={() => void save()} disabled={actionsDisabled} className="self-start max-sm:self-stretch">
          {saving ? 'Saving…' : 'Save goals'}
        </Button>
      ) : null}

      {meta?.updated_at ? (
        <p className="text-xs text-ink">
          Last updated {new Date(meta.updated_at).toLocaleString('en-US', { timeZone: 'America/New_York' })}
          {meta.updater?.full_name || meta.updater?.email ? ` by ${meta.updater.full_name || meta.updater.email}` : ''}
        </p>
      ) : null}
      {status ? <p className="text-sm">{status}</p> : null}
    </SettingsSection>
  )
}

function ForecastTab() {
  const [preset, setPreset] = useState<'mtd' | 'this_quarter' | 'last_vs_this_quarter' | 'custom'>('mtd')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [payload, setPayload] = useState<ForecastPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const query = useMemo(() => {
    if (preset === 'custom') {
      if (!start || !end) return null
      return `start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`
    }
    return `preset=${preset}`
  }, [preset, start, end])

  useEffect(() => {
    if (!query) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setPayload(null)
    fetch(`/api/admin/goals/forecast?${query}`)
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => ({}))
          throw new Error(body.error || `Failed (${res.status})`)
        }
        return res.json()
      })
      .then((json: ForecastPayload) => {
        if (!cancelled) setPayload(json)
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [query])

  const forecast = payload?.forecast ?? null
  const compare = payload?.compare ?? null
  const deltas = payload?.deltas ?? null
  const goalNote = forecast ? describeGoalCoverage(forecast.goalCoverage) : null

  const rangeHeading = forecast
    ? compare
      ? `${formatForecastRangeLabel(forecast.rangeStart, forecast.rangeEnd)} vs ${formatForecastRangeLabel(compare.rangeStart, compare.rangeEnd)}`
      : formatForecastRangeLabel(forecast.rangeStart, forecast.rangeEnd)
    : null

  return (
    <div className="space-y-6">
      <div className="overflow-x-auto">
        <Segmented
          label="Range"
          value={preset}
          onChange={setPreset}
          items={[
            { value: 'mtd', label: 'This month' },
            { value: 'this_quarter', label: 'This quarter' },
            { value: 'last_vs_this_quarter', label: 'Last vs this quarter' },
            { value: 'custom', label: 'Custom' },
          ]}
        />
      </div>

      {preset === 'custom' ? (
        <div className="flex flex-wrap gap-4">
          <Field label="Start" className="w-full sm:w-56">{(f) => <Input {...f} type="date" value={start} onChange={(e) => setStart(e.target.value)} />}</Field>
          <Field label="End" className="w-full sm:w-56">{(f) => <Input {...f} type="date" value={end} onChange={(e) => setEnd(e.target.value)} />}</Field>
        </div>
      ) : null}

      {loading ? <p className="text-sm text-ink">Loading forecast…</p> : null}
      {error ? <p className="text-ui-sm font-semibold text-danger">{error}</p> : null}

      {forecast ? (
        <>
          <SettingsSection title="Weekly trend">
            <WeeklyTrendChart points={forecast.weeklyTrend} />
          </SettingsSection>

          {rangeHeading ? (
            <p className="text-sm font-medium">
              {rangeHeading}
            </p>
          ) : null}

          <Card className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-surface-line text-left text-ink">
                  <th className="px-4 py-2 max-sm:sticky max-sm:left-0 max-sm:bg-surface max-sm:px-2">Metric</th>
                  <th className="px-4 py-2 max-sm:px-2">Actual so far</th>
                  <th className="px-4 py-2 max-sm:px-2">Projected (end of range)</th>
                  <th className="px-4 py-2 max-sm:px-2">Goal</th>
                  <th className="px-4 py-2 max-sm:px-2">Gap</th>
                </tr>
              </thead>
              <tbody>
                {FORECAST_METRIC_ORDER.map((key) => {
                  const metric = forecast.metrics[key]
                  return (
                    <tr key={key} className="h-14 border-b border-surface-line">
                      <td className="px-4 py-2 max-sm:px-2 font-medium max-sm:sticky max-sm:left-0 max-sm:bg-surface">{FORECAST_METRIC_LABELS[key]}</td>
                      <td className="px-4 py-2 max-sm:px-2">{formatMetricValue(key, metric.actual)}</td>
                      <td className="px-4 py-2 max-sm:px-2">{formatMetricValue(key, metric.projectedTotal)}</td>
                      <td className="px-4 py-2 max-sm:px-2">{metric.goal != null ? formatMetricValue(key, metric.goal) : '—'}</td>
                      <td className="px-4 py-2 max-sm:px-2">{formatGapToGoal(key, metric.gapToGoal)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </Card>

          {goalNote ? (
            <p className="text-xs text-amber-800 bg-amber-50 ring-1 ring-amber-200 rounded-ui px-3 py-2">
              Goal note: {goalNote}.
            </p>
          ) : null}

          {compare && deltas ? (
            <Card className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="border-b border-surface-line text-left text-ink">
                    <th className="px-4 py-2 max-sm:sticky max-sm:left-0 max-sm:bg-surface max-sm:px-2">Metric</th>
                    <th className="px-4 py-2 max-sm:px-2">This range</th>
                    <th className="px-4 py-2 max-sm:px-2">Compare range</th>
                    <th className="px-4 py-2 max-sm:px-2">Delta</th>
                    <th className="px-4 py-2 max-sm:px-2">Delta %</th>
                  </tr>
                </thead>
                <tbody>
                  {FORECAST_METRIC_ORDER.map((key) => {
                    const compareTotal = compare.metrics[key].projectedTotal
                    const delta = deltas[key]
                    return (
                      <tr key={key} className="h-14 border-b border-surface-line">
                        <td className="px-4 py-2 max-sm:px-2 font-medium max-sm:sticky max-sm:left-0 max-sm:bg-surface">{FORECAST_METRIC_LABELS[key]}</td>
                        <td className="px-4 py-2 max-sm:px-2">{formatMetricValue(key, forecast.metrics[key].projectedTotal)}</td>
                        <td className="px-4 py-2 max-sm:px-2">{formatMetricValue(key, compareTotal)}</td>
                        <td className={`px-4 py-2 max-sm:px-2 font-medium ${deltaTextClass(delta)}`}>
                          {formatSignedDelta(key, delta)}
                        </td>
                        <td className={`px-4 py-2 max-sm:px-2 ${deltaTextClass(delta)}`}>
                          {formatDeltaPct(delta, compareTotal)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </Card>
          ) : null}

          <SettingsSection title="Conversion rates">
            <p className="text-ui-sm text-ink">
              Measured from closed history, each stage matched to the same opportunity rather than
              just the same day. Set→sit and sit→sale drive the projection above; door→set is shown
              for reference.
            </p>
            <ul className="space-y-1.5 text-ui-sm text-ink">
              {forecast.assumptions.map((a) => (
                <li key={a.key}>
                  <span className="font-medium">{a.label}:</span> {formatAssumptionValue(a)}
                  <span className="text-ink">{formatAssumptionBasis(a)}</span>
                  {a.note ? <span className="text-ink">. {a.note}</span> : null}
                </li>
              ))}
            </ul>
          </SettingsSection>
        </>
      ) : null}
    </div>
  )
}

export default function GoalsClient() {
  const [tab, setTab] = useState<TabId>('scorecard')
  const [scorecardMonth, setScorecardMonth] = useState(getPreviousMonthIso())
  const [goalsMonth, setGoalsMonth] = useState(getCurrentMonthIso())

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as TabId)} className="flex min-w-0 flex-col gap-6">
      <TabsList>
        <TabsTrigger value="scorecard">Scorecard</TabsTrigger>
        <TabsTrigger value="goals">Goals</TabsTrigger>
        <TabsTrigger value="forecast">Forecast</TabsTrigger>
      </TabsList>
      <TabsContent value="scorecard"><ScorecardTab month={scorecardMonth} onMonthChange={setScorecardMonth} /></TabsContent>
      <TabsContent value="goals"><GoalsTab month={goalsMonth} onMonthChange={setGoalsMonth} /></TabsContent>
      <TabsContent value="forecast"><ForecastTab /></TabsContent>
    </Tabs>
  )
}
