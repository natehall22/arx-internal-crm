'use client'

import { useCallback, useEffect, useState } from 'react'
import { PageShell } from '@/components/ui/page-shell'
import { PageHeader } from '@/components/ui/page-header'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import Link from 'next/link'
import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { ReportsTabs } from '@/components/reports/ReportsTabs'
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
type Meta = { templates: ReportTemplate[]; canExport: boolean; finance: boolean; /** Forecast tab: financials AND not category-limited (the forecast route 404s those people). */ forecast?: boolean; scope: string; role: string | null; overview?: { kpis: string[]; tiles: string[] } | null; /** Labor hours report (/reports/labor): time clock on, job board, not category-limited. */ labor?: boolean }

const INK = 'rgb(var(--p-t-ink, 44 44 42))'
const card: React.CSSProperties = { background: 'rgb(var(--p-b-white, 255 255 255))', color: INK, border: '1px solid rgb(var(--p-hex-border-d3d1c7, 211 209 199))', borderRadius: 12, padding: 16 }

type KpiDef = { key: string; label: string; money?: boolean; spec: Omit<ReportSpec, 'date'> }
const KPI_DEFS: KpiDef[] = [
  { key: 'sales', label: 'Sales signed ($)', money: true, spec: { dataset: 'sales', mode: 'summary', metric: { kind: 'sum', column: 'amount' }, filters: [] } },
  { key: 'inspections-set', label: 'Inspections set', spec: { dataset: 'inspection_sets', mode: 'summary', metric: { kind: 'count' }, filters: [] } },
  { key: 'sits', label: 'Sits', spec: { dataset: 'sits', mode: 'summary', metric: { kind: 'count' }, filters: [] } },
  { key: 'doors', label: 'Doors knocked', spec: { dataset: 'canvass_doors', mode: 'summary', metric: { kind: 'count' }, filters: [] } },
  { key: 'new-leads', label: 'New leads', spec: { dataset: 'leads', mode: 'summary', metric: { kind: 'count' }, filters: [] } },
  // Service companies (industry profile): the same revenue view the Revenue by month card reads, billed and collected as two numbers.
  { key: 'billed', label: 'Billed ($)', money: true, spec: { dataset: 'revenue', mode: 'summary', metric: { kind: 'sum', column: 'billed' }, filters: [] } },
  { key: 'collected', label: 'Collected ($)', money: true, spec: { dataset: 'revenue', mode: 'summary', metric: { kind: 'sum', column: 'collected' }, filters: [] } },
]
/** Today's roofing row, in today's order. */
const ROOFING_KPIS = ['sales', 'inspections-set', 'sits', 'doors', 'new-leads']
const ROOFING_TILES = ['revenue-by-month', 'sales-by-closer', 'sold-rate-by-closer', 'doors-by-rep', 'appointments-by-type', 'leads-by-source', 'sales-by-month']

async function run(spec: ReportSpec): Promise<ReportResult | null> {
  const r = await fetch('/api/reports/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec }) })
  if (!r.ok) return null
  return (await r.json()).result
}

const usd = (v: unknown) => Number(v).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const plain = (label: string) => label.replace(/^Total /, '')

function Tile({ template, preset, labelled = false }: { template: ReportTemplate; preset: DatePreset; labelled?: boolean }) {
  const [result, setResult] = useState<ReportResult | null | undefined>(undefined)
  useEffect(() => {
    setResult(undefined)
    void run({ ...template.spec, date: { preset } }).then(setResult)
  }, [template, preset])
  const rows = (result?.rows ?? []).slice(0, 6)
  // Extra totals beside the main one (billed AND collected, jobs / service): the first is a second bar on the same scale,
  // the rest are a line of numbers under it. Captions come from the result's own column labels.
  const extras = (result?.columns ?? []).filter((c) => c.key.startsWith('sum_'))
  const extra = extras[0] ?? null
  const rest = extras.slice(1)
  const max = Math.max(1, ...rows.flatMap((r) => [Number(r.value) || 0, extra ? Number(r[extra.key]) || 0 : 0]))
  const money = result?.columns[1]?.type === 'money'
  return (
    <Link href={`/reports/explore?template=${encodeURIComponent(template.key)}&period=${preset}`} style={{ ...card, display: 'block', textDecoration: 'none' }}>
      <strong>{template.title}</strong>
      {extra && result && !labelled && <p style={{ margin: '2px 0 0', fontSize: 14 }}>{plain(result.columns[1].label)} (top bar) and {plain(extra.label)} (bottom bar)</p>}
      {result === undefined && <p>Loading…</p>}
      {result === null && <p>Not available for your role.</p>}
      {result && rows.length === 0 && <p>No data for this period.</p>}
      {rows.map((r) => (
        <div key={String(r.group)} style={{ margin: '8px 0' }}>
          <div style={{ display: 'grid', gridTemplateColumns: labelled && extra ? '1fr 150px' : '1fr 90px', gap: 8 }}>
            <div>
              <div style={{ fontSize: 14 }}>{String(r.group)}</div>
              <div style={{ background: 'rgb(var(--p-hex-bg-e6e4dc, 230 228 220))', height: 8, borderRadius: 3 }}>
                <div style={{ background: 'rgb(var(--p-t-ink-muted, 95 94 90))', height: 8, borderRadius: 3, width: `${Math.max(2, ((Number(r.value) || 0) / max) * 100)}%` }} />
              </div>
              {extra && !labelled && (
                <div style={{ background: 'rgb(var(--p-hex-bg-e6e4dc, 230 228 220))', height: 8, borderRadius: 3, marginTop: 3 }}>
                  <div style={{ background: 'rgb(var(--p-t-brand-900, 43 10 61))', height: 8, borderRadius: 3, width: `${Math.max(2, ((Number(r[extra.key]) || 0) / max) * 100)}%` }} /* contrast-ok: bar fill, no text on it */ />
                </div>
              )}
            </div>
            <div style={{ textAlign: 'right', fontSize: 14 }}>
              {labelled && extra ? `${plain(result!.columns[1].label)} ${usd(r.value)}` : <>{money ? usd(r.value) : Number(r.value).toLocaleString()}{template.spec.metric.kind === 'rate' ? '%' : ''}</>}
              {extra && <div>{labelled ? `${plain(extra.label)} ` : ''}{usd(r[extra.key])}</div>}
            </div>
          </div>
          {rest.length > 0 && (
            <div style={{ fontSize: 14, marginTop: 2 }}>
              {rest.map((c) => `${plain(c.label)} ${usd(r[c.key])}`).join(' · ')}
            </div>
          )}
        </div>
      ))}
    </Link>
  )
}

/** The KPI row: one StatTiles row, each number from the reporting layer; a read that fails shows a dash, never a 0. */
function KpiTiles({ defs, preset }: { defs: KpiDef[]; preset: DatePreset }) {
  const [values, setValues] = useState<Record<string, number | null | undefined>>({})
  const keys = defs.map((k) => k.key).join(',')
  useEffect(() => {
    setValues({})
    defs.forEach((k) => {
      void run({ ...k.spec, date: { preset } }).then((r) => setValues((v) => ({ ...v, [k.key]: r ? r.summary?.value ?? r.rows.reduce((sum, x) => sum + (Number(x.value) || 0), 0) : null })))
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the KPI keys: the defs array is rebuilt every render
  }, [keys, preset])
  const tiles: StatTile[] = defs.map((k) => {
    const v = values[k.key]
    const base = { key: k.key, label: k.label, href: `/reports/explore` }
    if (v === undefined) return { ...base, value: '…' }
    if (v === null) return { ...base, value: null }
    return k.money ? { ...base, money: true, value: usd(v) } : { ...base, value: v }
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
  const shownKpis = kpis.filter((k) => have.has(k.spec.dataset) && (meta?.finance || !k.money || (meta?.scope === 'own' && k.spec.dataset !== 'revenue')))

  return (
    <PageShell>
      <div style={{ color: INK }}>
        <PageHeader
          title="Reports"
          subtitle="Performance at a glance. Click any card for the full report, filters, CSV and email."
          actions={activeTab === 'overview' ? (
            <select aria-label="Period" value={preset} onChange={(e) => setPreset(e.target.value as DatePreset)} className="min-h-[44px] rounded-lg border border-[#8a877d] bg-white px-3 py-2 text-base">
              <option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="90d">Last 90 days</option>
              <option value="ytd">This year</option><option value="all">All time</option>
            </select>
          ) : undefined}
          primary={<Link href="/reports/explore" className="inline-flex min-h-[44px] items-center rounded-lg bg-brand-800 px-4 py-2 text-sm font-medium text-white">All reports</Link>}
        />

        <ReportsTabs active={activeTab} forecast={!!meta?.forecast} coaching={canSeeCoaching(meta?.role)} />

        {error && <p style={{ color: 'rgb(var(--p-hex-text-a32d2d, 163 45 45))' }}>{error}</p>}
        {!meta && !error && <p>Loading…</p>}
        {meta?.forecast && activeTab === 'forecast' && <ForecastTab currentUser={{ role: meta.role }} />}
        {meta && activeTab === 'overview' && (
          <>
            {meta.labor ? (
              <Link href="/reports/labor" className="mb-3 inline-flex min-h-[44px] items-center font-semibold underline" style={{ color: INK }}>Labor hours by job — crew hours, hours per pallet, by crew</Link>
            ) : null}
            <KpiTiles defs={shownKpis} preset={preset} />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
              {tiles.map((t) => <Tile key={t.key} template={t} preset={preset} labelled={!!meta.overview} />)}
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

function ForecastTab({ currentUser }: { currentUser: any }) {
  const insuranceOn = useOrgFeatures().insurance
  const [period, setPeriod] = useState<ForecastPeriod>('quarter')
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

  const goal = data?.periodGoal || null
  const forecast = data?.totalForecast || 0
  // The real percent is shown in the text (292% stays 292%); only the bar stops at full.
  const pct = goal && goal > 0 ? Math.round((forecast / goal) * 100) : null
  const gap = goal ? goal - forecast : null

  return (
    <div>
      {/* Period + Goal header */}
      <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-6 mb-4">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
          <div>
            <div className="flex items-center gap-3 mb-1">
              <h2 className="text-lg font-semibold text-gray-900">
                {loading ? '…' : data?.periodLabel} Forecast
              </h2>
              <select
                value={period}
                onChange={e => setPeriod(e.target.value as ForecastPeriod)}
                className="px-2 py-1 border border-gray-300 rounded-lg text-sm bg-white"
              >
                <option value="month">This month</option>
                <option value="quarter">This quarter</option>
                <option value="year">This year</option>
              </select>
            </div>
            {data?.avgDealBasis && (
              <p className="text-xs text-gray-600">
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
                    className="text-xs text-brand-700 hover:text-brand-900"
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
                <p className="text-xs text-gray-600 mb-0.5">Total forecast</p>
                <p className="text-3xl font-bold text-gray-900">${forecast.toLocaleString()}</p>
              </div>
              <div>
                <p className="text-xs text-gray-600 mb-0.5">Locked (confirmed)</p>
                <p className="text-xl font-semibold text-green-600">${(data?.totalLocked || 0).toLocaleString()}</p>
              </div>
              {gap !== null && gap > 0 && (
                <div>
                  <p className="text-xs text-gray-600 mb-0.5">Gap to goal</p>
                  <p className="text-xl font-semibold text-red-500">${gap.toLocaleString()}</p>
                </div>
              )}
            </div>

            {pct !== null && (
              <div>
                <div className="flex justify-between text-xs text-gray-700 mb-1">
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
      </div>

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
                      <RowLink key={row.rowKey} href={forecastRowHref(row.rowKey, period)} label={row.stage} count={row.count} locked={row.lockedRevenue > 0} amount={row.expectedRevenue} probability={row.probability} />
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

function PipelineCard({ title, total, totalClass, href, children }: { title: string; total: number; totalClass: string; href?: string; children: React.ReactNode }) {
  const head = (
    <>
      <h3 className="font-semibold text-gray-900 text-sm">{title}{href ? <span aria-hidden className="ml-1 text-gray-700">›</span> : null}</h3>
      <span className={`text-sm font-bold ${totalClass}`}>${total.toLocaleString()}</span>
    </>
  )
  return (
    <div className="bg-white rounded-ui shadow-sm border p-4 sm:p-5">
      {href ? (
        <Link href={href} className="mb-3 flex min-h-[44px] items-center justify-between">{head}</Link>
      ) : (
        <div className="mb-3 flex items-center justify-between">{head}</div>
      )}
      {children}
    </div>
  )
}

function RowLink({ href, label, count, locked, amount, probability }: { href: string; label: string; count: number; locked?: boolean; amount: number; probability: number }) {
  return (
    <Link href={href} className="flex min-h-[44px] items-center justify-between border-b border-gray-100 py-1.5 last:border-0">
      <div className="flex items-center gap-2 min-w-0">
        {locked && <span className="text-green-700 text-xs font-bold">✓</span>}
        <span className="text-sm text-gray-900 truncate">{label}</span>
        <span className="text-xs text-gray-700 shrink-0">({count})</span>
      </div>
      <div className="text-right shrink-0 ml-3">
        <p className="text-sm font-semibold text-gray-900">${Math.round(amount).toLocaleString()}</p>
        <p className="text-xs text-gray-700">{probability}%</p>
      </div>
    </Link>
  )
}

function DealRows({ rows, period }: { rows: ForecastDealRow[]; period: ForecastPeriod }) {
  return (
    <div className="space-y-2">
      {rows.map((row) => (
        <RowLink key={row.rowKey} href={forecastRowHref(row.rowKey, period)} label={row.stage} count={row.count} locked={row.locked} amount={row.expectedRevenue} probability={row.probability} />
      ))}
    </div>
  )
}
// ─────────────────────────────────────────────────────────────────────────────
