'use client'

import { useCallback, useEffect, useState } from 'react'
import { PageShell } from '@/components/ui/page-shell'
import { ReportHeader } from '@/components/reports/ReportHeader'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Select } from '@/components/ui/field'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { useOrgBrandNames, useOrgFeatures } from '@/hooks/useOrgFeatures'
import type { ExportSheet } from '@/lib/xlsx-export'
import Link from 'next/link'
import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { ReportsTabs } from '@/components/reports/ReportsTabs'
import { AllReportsButton } from '@/components/reports/AllReportsButton'
import { ChartLegend, ReportBars, type BarRow } from '@/components/reports/ReportBars'
import { againstEarlier, codeText, currentPeriodKey, groupText, periodText, reportClock, shortPeriod, timeKeys, type Previous, type ReportClock } from '@/components/reports/format'
import { CardColumns } from '@/components/reports/ReportColumns'
import { canSeeCoaching, reportsTabFromParam } from '@/lib/reports-tabs'
import { forecastRowHref } from '@/lib/forecast-row-keys'
import type { ReportResult } from '@/lib/reporting/run'
import type { ReportSpec, DatePreset } from '@/lib/reporting/report-spec'
import type { ReportTemplate } from '@/lib/reporting/templates'

/**
 * Reports home. Every number comes from the reporting layer (/api/reports/run -> rpt_* views), which
 * applies the company fence and the viewer's scope on the server. The old Overview ran ~25 queries
 * from the browser, which has no database session here and so showed zeros.
 */
type Meta = { templates: ReportTemplate[]; canExport: boolean; finance: boolean; /** Forecast tab: financials AND not category-limited (the forecast route 404s those people). */ forecast?: boolean; scope: string; role: string | null; timeZone?: string; weekStartDay?: number; overview?: { kpis: string[]; tiles: string[] } | null; /** Labor hours report (/reports/labor): time clock on, job board, not category-limited. */ labor?: boolean }

const INK = 'rgb(var(--p-t-ink, 44 44 42))'

type KpiDef = { key: string; label: string; money?: boolean; /** A balance, not a period's figure: asked over all time, whatever period is picked. */ allTime?: boolean; /** The report this number opens. */ report: string; spec: Omit<ReportSpec, 'date'> }
const KPI_DEFS: KpiDef[] = [
  { key: 'sales', label: 'Sold', money: true, report: 'sales-by-month', spec: { dataset: 'sales', mode: 'summary', metric: { kind: 'sum', column: 'amount' }, filters: [] } },
  { key: 'inspections-set', label: 'Inspections set', report: 'sets-by-setter', spec: { dataset: 'inspection_sets', mode: 'summary', metric: { kind: 'count' }, filters: [] } },
  { key: 'sits', label: 'Sits', report: 'sits-by-closer', spec: { dataset: 'sits', mode: 'summary', metric: { kind: 'count' }, filters: [] } },
  { key: 'doors', label: 'Doors knocked', report: 'doors-by-rep', spec: { dataset: 'canvass_doors', mode: 'summary', metric: { kind: 'count' }, filters: [] } },
  { key: 'new-leads', label: 'New leads', report: 'leads-by-source', spec: { dataset: 'leads', mode: 'summary', metric: { kind: 'count' }, filters: [] } },
  // Service companies (industry profile): the same revenue view the Revenue by month card reads, billed and collected as two numbers.
  { key: 'billed', label: 'Billed', money: true, report: 'revenue-by-month', spec: { dataset: 'revenue', mode: 'summary', metric: { kind: 'sum', column: 'billed' }, filters: [] } },
  { key: 'collected', label: 'Collected', money: true, report: 'revenue-by-month', spec: { dataset: 'revenue', mode: 'summary', metric: { kind: 'sum', column: 'collected' }, filters: [] } },
  // The "Balance on sold jobs, by age" report's own total (lib/reporting/templates.ts 'ar-aging'): one definition.
  { key: 'balance', label: 'Balance on sold jobs', money: true, allTime: true, report: 'ar-aging', spec: { dataset: 'jobs', mode: 'summary', metric: { kind: 'sum', column: 'balance_due' }, filters: [{ column: 'balance_due', op: 'gt', value: 0 }] } },
]
/** Listed under the totals, in this order, when this person has them (labor hours sits before the last). */
const KEY_REPORTS = ['profit-by-job', 'profit-by-builder', 'profit-by-customer', 'jobs-by-status']
/** Today's roofing row, in today's order. */
const ROOFING_KPIS = ['sales', 'inspections-set', 'sits', 'doors', 'new-leads']
const ROOFING_TILES = ['revenue-by-month', 'sales-by-closer', 'sold-rate-by-closer', 'doors-by-rep', 'appointments-by-type', 'leads-by-source', 'sales-by-month']

type Answer = { result: ReportResult; previous?: Previous | null }
async function ask(spec: ReportSpec, compare = false): Promise<Answer | null> {
  const r = await fetch('/api/reports/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(compare ? { spec, compare } : { spec }) })
  if (!r.ok) return null
  return r.json()
}
const exploreHref = (template: string, preset: DatePreset) => `/reports/explore?template=${encodeURIComponent(template)}&period=${preset}`

const usd = (v: unknown) => Number(v).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const plain = (label: string) => label.replace(/^Total /, '')

function Tile({ template, preset, clock, labelled = false }: { template: ReportTemplate; preset: DatePreset; clock: ReportClock; labelled?: boolean }) {
  const [result, setResult] = useState<ReportResult | null | undefined>(undefined)
  useEffect(() => {
    setResult(undefined)
    void ask({ ...template.spec, date: { preset } }).then((a) => setResult(a?.result ?? null))
  }, [template, preset])
  // Six rows fit a card: for months and weeks the latest six, otherwise the first six as the report sorts them.
  const groupBy = template.spec.groupBy
  // "No date" is not a month: it never stands in as the latest one.
  const running = groupBy?.startsWith('@') ? currentPeriodKey(groupBy as '@month' | '@week', clock) : null
  const overTime = !!groupBy?.startsWith('@')
  // Extra totals beside the main one (billed AND collected, jobs / service): the first is a second bar on the same scale,
  // the rest are a line of numbers under it. Captions come from the result's own column labels.
  const extras = (result?.columns ?? []).filter((c) => c.key.startsWith('sum_'))
  const extra = extras[0] ?? null
  const rest = extras.slice(1)
  // A month or week with nothing in it is a zero column, never a missing one (up to the one still running).
  const dated = overTime ? (result?.rows ?? []).filter((r) => r.group !== 'No date') : []
  const byKey = new Map(dated.map((r) => [String(r.group), r]))
  const rows = overTime
    ? (dated.length ? timeKeys([...Array.from(byKey.keys()), running as string].filter((k, i, a) => a.indexOf(k) === i), groupBy as '@month' | '@week') : [])
        .slice(-6).map((k): ReportResult['rows'][number] => byKey.get(k) ?? { group: k, value: 0, ...Object.fromEntries(extras.map((c) => [c.key, 0])) })
    : (result?.rows ?? []).slice(0, 6)
  const money = result?.columns[1]?.type === 'money'
  const main = (v: unknown) => `${money ? usd(v) : Number(v).toLocaleString()}${template.spec.metric.kind === 'rate' ? '%' : ''}`
  const series = [{ label: plain(result?.columns[1]?.label ?? '') }, ...(extra ? [{ label: plain(extra.label) }] : [])]
  const bars: BarRow[] = rows.map((r) => ({
    key: String(r.group),
    label: `${codeText(template.spec.dataset, groupBy, groupText(r.group, groupBy))}${r.group === running ? ' so far' : ''}`,
    values: [Number(r.value) || 0, ...(extra ? [Number(r[extra.key]) || 0] : [])],
    texts: [labelled && extra ? `${series[0].label} ${usd(r.value)}` : main(r.value), ...(extra ? [`${labelled ? `${series[1].label} ` : ''}${usd(r[extra.key])}`] : [])],
    note: rest.length > 0 ? rest.map((c) => `${plain(c.label)} ${usd(r[c.key])}`).join(' · ') : undefined,
  }))
  return (
    <Link href={exploreHref(template.key, preset)} className="block rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
      <Card className="h-full p-4">
      <strong>{template.title}</strong>
      {result && rows.length > 0 && <div className="mt-1"><ChartLegend series={series} /></div>}
      {result === undefined && <p>Loading…</p>}
      {result === null && <p>Not available for your role.</p>}
      {result && rows.length === 0 && <p>No {template.title.toLowerCase()} {periodText({ preset }).phrase}.</p>}
      {overTime ? (
        bars.length > 0 && (
          <>
            <CardColumns rows={bars} series={series} money={money} short={(k) => `${shortPeriod(k, groupBy)}${k === running ? '\nso far' : ''}`} />
            {/* The split under the totals (jobs / service) is said once, for the latest period. */}
            {bars[bars.length - 1].note ? <p className="mt-2 text-ui-sm text-ink-muted">{bars[bars.length - 1].label}: {bars[bars.length - 1].note}</p> : null}
          </>
        )
      ) : (
        <ReportBars stacked rows={bars} series={series} />
      )}
      </Card>
    </Link>
  )
}

/**
 * The KPI row: one StatTiles row, each number from the reporting layer; a read that fails shows a dash, never a 0. Each tile
 * opens its own report (the Explore page when that report is not on this person's list), with up or down by the reports' own rule.
 */
function KpiTiles({ defs, preset, reports }: { defs: KpiDef[]; preset: DatePreset; reports: Set<string> }) {
  const [answers, setAnswers] = useState<Record<string, Answer | null | undefined>>({})
  const keys = defs.map((k) => k.key).join(',')
  useEffect(() => {
    setAnswers({})
    let live = true
    defs.forEach((k) => {
      void ask({ ...k.spec, date: { preset: k.allTime ? 'all' : preset } }, !k.allTime).then((a) => { if (live) setAnswers((v) => ({ ...v, [k.key]: a })) })
    })
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the KPI keys: the defs array is rebuilt every render
  }, [keys, preset])
  const tiles: StatTile[] = defs.map((k) => {
    const a = answers[k.key]
    const base = { key: k.key, label: k.label, href: reports.has(k.report) ? exploreHref(k.report, k.allTime ? 'all' : preset) : '/reports/explore', ...(k.allTime ? { hint: 'Unpaid today, all dates' } : {}) }
    if (a === undefined) return { ...base, value: '…' }
    if (a === null) return { ...base, value: null }
    const { result, previous } = a
    const v = result.summary?.value ?? result.rows.reduce((sum, x) => sum + (Number(x.value) || 0), 0)
    // A tile says the direction and the period; the earlier figure itself is in the report it opens.
    const change = againstEarlier(v, previous, k.money ? 'money' : 'number', result.truncated, { amount: false })
    return k.money ? { ...base, ...change, money: true, value: usd(v) } : { ...base, ...change, value: v }
  })
  return <StatTiles tiles={tiles} className="mb-4" />
}

// useSearchParams needs a Suspense boundary above it for the build.
export default function ReportsPage() {
  return <Suspense fallback={<PageShell><p>Loading…</p></PageShell>}><ReportsPageInner /></Suspense>
}

function ReportsPageInner() {
  const [meta, setMeta] = useState<Meta | null>(null)
  const [error, setError] = useState<string | null>(null)
  const requestedTab = reportsTabFromParam(useSearchParams()?.get('tab'))
  const [preset, setPreset] = useState<DatePreset>('30d')
  const [forecastPeriod, setForecastPeriod] = useState<ForecastPeriod>('quarter')
  /** The forecast on screen as a sheet; null until it has loaded. */
  const [forecastSheet, setForecastSheet] = useState<(() => ExportSheet) | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/reports/run')
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return setError(json.error || 'Could not load reports')
    setMeta(json)
  }, [])
  useEffect(() => { void load() }, [load])

  // ?tab=forecast without the forecast gate is just Overview.
  const activeTab = requestedTab === 'forecast' && meta?.forecast ? 'forecast' : 'overview'

  // The company's industry profile picks the KPI row and cards (meta.overview); none = today's roofing overview.
  const TILES = meta?.overview?.tiles ?? ROOFING_TILES
  const kpiKeys = meta?.overview?.kpis ?? ROOFING_KPIS
  const tiles = (meta?.templates ?? []).filter((t) => TILES.includes(t.key)).sort((a, b) => TILES.indexOf(a.key) - TILES.indexOf(b.key))
  const have = new Set((meta?.templates ?? []).map((t) => t.spec.dataset))
  const kpis = kpiKeys.map((key) => KPI_DEFS.find((k) => k.key === key)).filter((k): k is KpiDef => !!k)

  // Money numbers only with reports:financials (an own-scope viewer keeps their own non-revenue money, as before).
  const shownKpis = kpis.filter((k) => have.has(k.spec.dataset) && (!k.allTime || meta?.templates.some((t) => t.key === k.report)) && (meta?.finance || !k.money || (meta?.scope === 'own' && k.spec.dataset !== 'revenue')))
  const keyReports = KEY_REPORTS.flatMap((key) => (meta?.templates ?? []).filter((t) => t.key === key)).map((t) => ({ href: exploreHref(t.key, preset === 'custom' ? 'all' : t.spec.date.preset), title: t.title }))
  if (meta?.labor) keyReports.splice(Math.max(0, keyReports.length - 1), 0, { href: '/reports/labor', title: 'Labor hours by job' })

  return (
    <PageShell>
      <div style={{ color: INK }}>
        <div className="mb-4">
          <ReportHeader
            title="Reports"
            line={activeTab === 'forecast' ? 'What open work is likely to bring in.' : 'Tap a number to see what is behind it.'}
            aside={<AllReportsButton />}
            tabs={<ReportsTabs active={activeTab} forecast={!!meta?.forecast} coaching={canSeeCoaching(meta?.role)} />}
            dates={activeTab === 'forecast' ? (
              <Select aria-label="Forecast period" value={forecastPeriod} onChange={(e) => setForecastPeriod(e.target.value as ForecastPeriod)} className="w-full sm:w-52">
                <option value="month">This month</option><option value="quarter">This quarter</option><option value="year">This year</option>
              </Select>
            ) : (
              <Select aria-label="Period" value={preset} onChange={(e) => setPreset(e.target.value as DatePreset)} className="w-full sm:w-52">
                <option value="7d">7 days</option><option value="30d">30 days</option><option value="90d">90 days</option>
                <option value="ytd">This year</option><option value="all">All time</option>
              </Select>
            )}
            exports={activeTab === 'forecast' && forecastSheet ? { canExport: !!meta?.canExport, sheet: forecastSheet } : undefined}
          />
        </div>

        {error && <p style={{ color: 'rgb(var(--p-hex-text-a32d2d, 163 45 45))' }}>{error}</p>}
        {!meta && !error && <p>Loading…</p>}
        {meta?.forecast && activeTab === 'forecast' && <ForecastTab currentUser={{ role: meta.role }} period={forecastPeriod} onSheet={setForecastSheet} />}
        {meta && activeTab === 'overview' && (
          <>
            <KpiTiles defs={shownKpis} preset={preset} reports={new Set(meta.templates.map((t) => t.key))} />
            {keyReports.length > 0 ? (
              <Card className="mb-4 p-4">
                <h2 className="m-0 text-ui-base font-semibold text-ink">Key reports</h2>
                <ul className="m-0 mt-1 grid list-none grid-cols-1 gap-x-4 p-0 sm:grid-cols-2 lg:grid-cols-3">
                  {keyReports.map((r) => (
                    <li key={r.href} className="border-b border-surface-line">
                      <Link href={r.href} className="flex min-h-[44px] items-center justify-between gap-2 font-medium text-ink">{r.title}<span aria-hidden="true">›</span></Link>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
            {/* The last card of an uneven row takes the whole row: none is left on its own. */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 [&>*]:min-w-0 md:max-xl:[&>*:last-child:nth-child(odd)]:col-span-2 xl:grid-cols-3 xl:[&>*:last-child:nth-child(3n+1)]:col-span-3">
              {tiles.map((t) => <Tile key={t.key} template={t} preset={preset} clock={reportClock(meta)} labelled={!!meta.overview} />)}
            </div>
          </>
        )}
      </div>
    </PageShell>
  )
}

type ForecastPeriod = 'month' | 'quarter' | 'year'

type ForecastDealRow = { stage: string; rowKey: string; count: number; expectedRevenue: number; probability: number; locked?: boolean }

/** A body is data only when the numbers the screen reads are really there (a 404 / 500 body is truthy but is not a forecast). */
function isForecastData(d: unknown): d is ForecastData {
  const x = d as Partial<ForecastData> | null
  return !!x && typeof x.totalForecast === 'number' && typeof x.totalLocked === 'number' && typeof x.retailTotal === 'number' && typeof x.insuranceTotal === 'number' && Array.isArray(x.retailPipeline) && Array.isArray(x.insurancePipeline)
}

type ForecastData = {
  period: string
  periodLabel: string
  periodGoal: number | null
  totalForecast: number
  totalLocked: number
  retailTotal: number
  insuranceTotal: number
  commercialTotal: number
  commercialOn: boolean
  commercialEmpty: boolean
  insuranceRowKey: string
  retailPipeline: ForecastDealRow[]
  commercialPipeline: ForecastDealRow[]
  insurancePipeline: { stage: string; stageKey: string; rowKey: string; count: number; expectedRevenue: number; lockedRevenue: number; probability: number }[]
  avgDealValue: number
  avgDealBasis: string
}

function ForecastTab({ currentUser, period, onSheet }: { currentUser: any; period: ForecastPeriod; /** What the Export menu writes: the figures on screen. */ onSheet: (sheet: (() => ExportSheet) | null) => void }) {
  const insuranceOn = useOrgFeatures().insurance
  const company = useOrgBrandNames().name
  const [data, setData] = useState<ForecastData | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [editingGoal, setEditingGoal] = useState(false)
  const [goalInput, setGoalInput] = useState('')
  const [savingGoal, setSavingGoal] = useState(false)

  const isAdmin = ['admin', 'sales_manager', 'regional_manager'].includes(currentUser?.role || '')

  useEffect(() => {
    let live = true
    setLoading(true)
    setLoadFailed(false)
    fetch(`/api/reports/forecast?period=${period}`)
      .then(async (r) => {
        const d = r.ok ? await r.json().catch(() => null) : null
        if (!live) return
        if (isForecastData(d)) setData(d)
        else { setData(null); setLoadFailed(true) }
        setLoading(false)
      })
      .catch(() => { if (live) { setData(null); setLoadFailed(true); setLoading(false) } })
    return () => { live = false }
  }, [period])

  async function saveGoal() {
    if (!goalInput) return
    setSavingGoal(true)
    try {
      const res = await fetch('/api/reports/forecast', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ period, goal: Number(goalInput) }),
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        console.error('Forecast goal save failed:', payload?.error || res.status)
        return
      }
      setEditingGoal(false)
      setData(d => d ? { ...d, periodGoal: Number(goalInput) } : d)
    } finally {
      setSavingGoal(false)
    }
  }

  useEffect(() => {
    if (loading || !data) return onSheet(null)
    const lines = (pipeline: string, rows: (ForecastDealRow | ForecastData['insurancePipeline'][number])[]) => rows.map((r) => [pipeline, r.stage, r.count, r.expectedRevenue, 'lockedRevenue' in r ? shareWords(r.probability, r.lockedRevenue > 0) : shareWords(r.probability, false, r.locked)])
    onSheet(() => (): ExportSheet => ({
      file: `forecast-${data.periodLabel}`, title: `${data.periodLabel} Forecast`, company, dates: data.periodLabel,
      columns: [{ label: 'Pipeline' }, { label: 'Stage' }, { label: 'Count', type: 'number' }, { label: 'In the forecast', type: 'money' }, { label: 'How it counts' }],
      rows: [...lines('Retail', data.retailPipeline), ...(insuranceOn ? lines('Insurance', data.insurancePipeline) : []), ...(data.commercialOn ? lines('Commercial', data.commercialPipeline) : [])], // roofing-ok: gated by the insurance switch
      notes: [`Total forecast: ${usd(data.totalForecast)}. Locked (confirmed): ${usd(data.totalLocked)}.${data.periodGoal ? ` Goal: ${usd(data.periodGoal)}.` : ''}`, data.commercialOn ? 'Commercial is not in the total forecast.' : null],
    }))
    return () => onSheet(null)
  }, [data, loading, insuranceOn, company, onSheet])

  const goal = data?.periodGoal || null
  const forecast = data?.totalForecast || 0
  // The real percent is shown in the text (292% stays 292%); only the bar stops at full.
  const pct = goal && goal > 0 ? Math.round((forecast / goal) * 100) : null
  const gap = goal ? goal - forecast : null

  return (
    <div>
      {/* Period + Goal header */}
      <Card className="mb-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
          <div>
            <h2 className="mb-1 text-lg font-semibold text-gray-900">{loading ? '…' : data?.periodLabel} Forecast</h2>
            {data?.avgDealBasis && (
              <p className="text-sm text-gray-600">
                Avg deal: ${data.avgDealValue.toLocaleString()} · {data.avgDealBasis}
              </p>
            )}
          </div>

          {/* Goal */}
          <div className="flex items-center gap-2">
            {editingGoal ? (
              <>
                <span className="text-sm text-gray-700">Goal $</span>
                <input
                  type="number"
                  value={goalInput}
                  onChange={e => setGoalInput(e.target.value)}
                  className="w-32 px-2 py-1 border border-gray-300 rounded-lg text-sm"
                  placeholder="e.g. 400000"
                  autoFocus
                />
                <button onClick={saveGoal} disabled={savingGoal} className="px-3 py-1 bg-brand-700 text-white rounded-lg text-sm font-medium">
                  {savingGoal ? '…' : 'Save'}
                </button>
                <button onClick={() => setEditingGoal(false)} className="px-2 py-1 text-sm text-gray-700">Cancel</button>
              </>
            ) : (
              <>
                <span className="text-sm text-gray-600">
                  Goal: {goal ? `$${goal.toLocaleString()}` : <span className="text-gray-600">Not set</span>}
                </span>
                {isAdmin && (
                  <button
                    onClick={() => { setGoalInput(goal ? String(goal) : ''); setEditingGoal(true) }}
                    className="text-sm text-brand-700 hover:text-brand-900"
                  >
                    {goal ? 'Edit' : '+ Set goal'}
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Big number + progress */}
        {loading ? (
          <div className="h-20 animate-pulse bg-gray-100 rounded-lg" />
        ) : loadFailed || !data ? (
          <p role="alert" className="text-base text-gray-900 py-4">Couldn&apos;t load the forecast. Refresh the page to try again.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-6 mb-4">
              <div>
                <p className="text-sm text-gray-600 mb-0.5">Total forecast</p>
                <p className="text-3xl font-bold text-gray-900">${forecast.toLocaleString()}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600 mb-0.5">Locked (confirmed)</p>
                <p className="text-xl font-semibold text-green-600">${(data?.totalLocked || 0).toLocaleString()}</p>
              </div>
              {gap !== null && gap > 0 && (
                <div>
                  <p className="text-sm text-gray-600 mb-0.5">Gap to goal</p>
                  <p className="text-xl font-semibold text-red-500">${gap.toLocaleString()}</p>
                </div>
              )}
            </div>

            {pct !== null && (
              <div>
                <div className="flex justify-between text-sm text-gray-700 mb-1">
                  <span>{pct}% of goal</span>
                  <span>${forecast.toLocaleString()} of ${goal!.toLocaleString()}</span>
                </div>
                <div className="w-full bg-gray-100 rounded-full h-3">
                  <div
                    className={`h-3 rounded-full transition-all ${pct >= 90 ? 'bg-green-500' : pct >= 60 ? 'bg-brand-700' : 'bg-amber-400'}`}
                    style={{ width: `${Math.min(pct, 100)}%` }}
                  />
                </div>
              </div>
            )}
          </>
        )}
      </Card>

      {/* Pipelines: each header / row opens the exact records it counted */}
      {!loading && data && (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <PipelineCard title="Retail Pipeline" total={data.retailTotal} totalClass="text-brand-700">
              <DealRows rows={data.retailPipeline} period={period} />
            </PipelineCard>

            {/* Insurance (hidden when the company switched Insurance off — Settings → Features) */}
            {insuranceOn && (
              <PipelineCard title="Insurance Pipeline" total={data.insuranceTotal} totalClass="text-amber-800" href={forecastRowHref(data.insuranceRowKey || 'insurance', period)}>
                {data.insurancePipeline.length === 0 ? (
                  <p className="text-sm text-gray-700 py-4 text-center">No insurance claims in progress.<br />A deal appears here once its claim stage is set.</p>
                ) : (
                  <div className="space-y-2">
                    {data.insurancePipeline.map((row) => (
                      <RowLink key={row.rowKey} href={forecastRowHref(row.rowKey, period)} label={row.stage} count={row.count} locked={row.lockedRevenue > 0} amount={row.expectedRevenue} share={shareWords(row.probability, row.lockedRevenue > 0)} />
                    ))}
                  </div>
                )}
              </PipelineCard>
            )}
          </div>

          {/* Commercial: only when the company has the Commercial category on; commercial work is NOT in the two cards above */}
          {data.commercialOn && (
            <div className="mt-4">
              <PipelineCard title="Commercial Pipeline" total={data.commercialTotal} totalClass="text-gray-900">
                {data.commercialEmpty ? (
                  <p className="text-sm text-gray-800 py-4 text-center">Mark customers Commercial to see them here.</p>
                ) : (
                  <DealRows rows={data.commercialPipeline} period={period} />
                )}
              </PipelineCard>
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** How much of a row the total counts, in words. Signed work is added whole (lib/forecast-rows.ts dealStepMoney). */
function shareWords(probability: number, received: boolean, signed?: boolean): string {
  if (signed || probability >= 100) return 'Counts in full'
  return received ? `Money received counts in full, the rest ${probability}% likely` : `Counts as ${probability}% likely`
}

function PipelineCard({ title, total, totalClass, href, children }: { title: string; total: number; totalClass: string; href?: string; children: React.ReactNode }) {
  const head = (
    <>
      <h3 className="font-semibold text-gray-900 text-sm">{title}{href ? <span aria-hidden className="ml-1 text-gray-700">›</span> : null}</h3>
      <span className={`text-sm font-bold ${totalClass}`}>${total.toLocaleString()}</span>
    </>
  )
  return (
    <Card className="p-4 sm:p-5">
      {href ? (
        <Link href={href} className="mb-3 flex min-h-[44px] items-center justify-between">{head}</Link>
      ) : (
        <div className="mb-3 flex items-center justify-between">{head}</div>
      )}
      {children}
    </Card>
  )
}

function RowLink({ href, label, count, locked, amount, share }: { href: string; label: string; count: number; locked?: boolean; amount: number; /** How much of this work the total counts, in words. */ share: string }) {
  return (
    <Link href={href} className="flex min-h-[44px] items-center justify-between border-b border-gray-100 py-1.5 last:border-0">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {locked && <span className="text-green-700 text-sm font-bold">✓</span>}
          <span className="text-sm text-gray-900 break-words">{label}</span>
          <span className="text-sm text-gray-700 shrink-0">({count})</span>
        </div>
        <p className="text-sm text-gray-700">{share}</p>
      </div>
      <p className="ml-3 shrink-0 text-sm font-semibold text-gray-900">${Math.round(amount).toLocaleString()}</p>
    </Link>
  )
}

function DealRows({ rows, period }: { rows: ForecastDealRow[]; period: ForecastPeriod }) {
  return (
    <div className="space-y-2">
      {rows.map((row) => (
        <RowLink key={row.rowKey} href={forecastRowHref(row.rowKey, period)} label={row.stage} count={row.count} locked={row.locked} amount={row.expectedRevenue} share={shareWords(row.probability, false, row.locked)} />
      ))}
    </div>
  )
}
// ─────────────────────────────────────────────────────────────────────────────
