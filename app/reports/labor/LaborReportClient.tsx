'use client'

import Link from 'next/link'
import * as React from 'react'

import { ReportHeader, type ReportChip } from '@/components/reports/ReportHeader'

import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, StatTiles } from '@/components/ui'
import type { LaborReport } from '@/lib/job-labor-db'

type Loaded = LaborReport & { withMoney: boolean }
type Filters = { from: string; to: string; crew: string; lead: string; development: string; builder: string; workType: string; unit: string; actualOnly: boolean }

const field = 'min-h-[44px] w-full rounded-ui border border-surface-line bg-white px-3 text-base text-ink'
const h = (n: number | null | undefined) => (n == null ? '—' : `${n} h`)
const usd = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }))

function query(f: Filters, format?: 'csv' | 'xlsx'): string {
  const q = new URLSearchParams({ from: f.from, to: f.to })
  if (f.crew) q.set('crew', f.crew)
  if (f.lead) q.set('lead', f.lead)
  if (f.development) q.set('development', f.development)
  if (f.builder) q.set('builder', f.builder)
  if (f.workType) q.set('workType', f.workType)
  if (f.unit) q.set('unit', f.unit)
  if (f.actualOnly) q.set('actualOnly', '1')
  if (format) q.set('format', format)
  return q.toString()
}

/** Labor hours report: per job (who, crew hours, est vs actual, hours per pallet) and the averages across jobs, per crew. */
export default function LaborReportClient({ defaultFrom, defaultTo, crewsHref }: { defaultFrom: string; defaultTo: string; crewsHref?: string }) {
  const [f, setF] = React.useState<Filters>({ from: defaultFrom, to: defaultTo, crew: '', lead: '', development: '', builder: '', workType: '', unit: 'pallet', actualOnly: false })
  /** What the figures on screen were asked with: the chips and the CSV follow it. */
  const [applied, setApplied] = React.useState(f)
  const [data, setData] = React.useState<Loaded | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [loading, setLoading] = React.useState(false)
  /** The filter lists, kept when a later read fails so a chosen filter still has its name. */
  const [options, setOptions] = React.useState<Loaded['options'] | null>(null)
  /** Chips rerun at once, so an older, slower reply is dropped. */
  const latest = React.useRef(0)
  const set = (k: keyof Filters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value }))

  const run = React.useCallback(async (filters: Filters) => {
    const mine = ++latest.current
    setLoading(true)
    setError(null)
    setApplied(filters)
    const res = await fetch(`/api/reports/labor?${query(filters)}`, { cache: 'no-store' }).catch(() => null)
    const d = res ? await res.json().catch(() => ({})) : {}
    if (mine !== latest.current) return
    setLoading(false)
    // Never the last filters' rows under these ones.
    if (!res?.ok) { setData(null); return setError((d as { error?: string }).error ?? 'Couldn’t load the report.') }
    setData(d as Loaded)
    setOptions((d as Loaded).options)
  }, [])
  React.useEffect(() => {
    void run(f)
    // first load only; later runs are Show, or closing the filters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const a = data?.average
  const unit = data?.unitLabel ?? 'pallet'

  const change = (next: Filters) => { setF(next); void run(next) }
  const apply = () => { if (query(f) !== query(applied)) void run(f) }
  const named = (list: { id: string; name: string }[] | undefined, id: string) => list?.find((x) => x.id === id)?.name ?? id
  const chips: ReportChip[] = [
    { key: 'workType' as const, text: applied.workType ? options?.workTypes.find((w) => w.slug === applied.workType)?.label ?? applied.workType : '' },
    { key: 'crew' as const, text: applied.crew ? `Crew: ${named(options?.crews, applied.crew)}` : '' },
    { key: 'lead' as const, text: applied.lead ? `Crew lead: ${named(options?.leads, applied.lead)}` : '' },
    { key: 'development' as const, text: applied.development },
    { key: 'builder' as const, text: applied.builder ? named(options?.builders, applied.builder) : '' },
  ].filter((c) => c.text).map((c) => ({ ...c, remove: () => change({ ...applied, [c.key]: '' }) }))
  if (applied.actualOnly && applied.unit === 'pallet') chips.push({ key: 'actualOnly', text: 'Pallets entered only', remove: () => change({ ...applied, actualOnly: false }) })
  const datesChanged = f.from !== applied.from || f.to !== applied.to

  return (
    <main className="mx-auto max-w-6xl px-4 py-6 text-ink">
      <style>{'@media print { [data-report-toolbar] { display: none } .labor-table { display: block !important } .labor-cards { display: none !important } }'}</style>
      <ReportHeader
        title="Labor hours"
        back={{ href: '/reports', label: 'Reports' }}
        line="Crew hours by job, and hours per pallet or item."
        aside={crewsHref ? <Link href={crewsHref} className="inline-flex min-h-[44px] items-center text-ui-base font-semibold underline">Coach the crews</Link> : undefined}
        wideDates
        dates={
          <div className="flex flex-wrap items-end gap-2">
            <label className="block min-w-0 flex-1 text-ui-sm font-medium sm:w-44 sm:flex-none">From<input type="date" className={field} value={f.from} onChange={set('from')} /></label>
            <label className="block min-w-0 flex-1 text-ui-sm font-medium sm:w-44 sm:flex-none">To<input type="date" className={field} value={f.to} onChange={set('to')} /></label>
            {datesChanged || loading ? <Button onClick={() => void run(f)} disabled={loading}>{loading ? 'Loading…' : 'Show'}</Button> : null}
          </div>
        }
        chips={chips}
        exports={{ excel: `/api/reports/labor?${query(applied, 'xlsx')}`, csv: `/api/reports/labor?${query(applied, 'csv')}` }}
        filters={{
          count: chips.length,
          done: 'Show',
          onDone: apply,
          onClear: () => change({ ...f, workType: '', crew: '', lead: '', development: '', builder: '', actualOnly: false }),
          children: (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block text-ui-sm font-medium">Work type
            <select className={field} value={f.workType} onChange={set('workType')}>
              <option value="">All work types</option>
              {(options?.workTypes ?? []).map((w) => <option key={w.slug} value={w.slug}>{w.label}</option>)}
            </select>
          </label>
          <label className="block text-ui-sm font-medium">Average per
            <select className={field} value={f.unit} onChange={set('unit')}>
              {(options?.units ?? [{ id: 'pallet', label: 'Pallets' }]).map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
            </select>
          </label>
          <label className="block text-ui-sm font-medium">Crew
            <select className={field} value={f.crew} onChange={set('crew')}>
              <option value="">All crews</option>
              {(options?.crews ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="block text-ui-sm font-medium">Crew lead
            <select className={field} value={f.lead} onChange={set('lead')}>
              <option value="">All crew leads</option>
              {(options?.leads ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="block text-ui-sm font-medium">Development
            <select className={field} value={f.development} onChange={set('development')}>
              <option value="">All developments</option>
              {(options?.developments ?? []).map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label className="block text-ui-sm font-medium">Builder
            <select className={field} value={f.builder} onChange={set('builder')}>
              <option value="">All builders</option>
              {(options?.builders ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          {f.unit === 'pallet' ? (
            <label className="flex min-h-[44px] items-center gap-2 text-ui-base sm:col-span-2">
              <input type="checkbox" className="h-5 w-5" checked={f.actualOnly} onChange={set('actualOnly')} />
              Only jobs where the crew entered pallets used
            </label>
          ) : null}
            </div>
          ),
        }}
      />

      {error ? <p className="mt-4 font-medium text-red-800">{error}</p> : null}

      {data && a ? (
        <div className="mt-4 space-y-4">
          <StatTiles
            tiles={[
              { label: `Avg crew hours per ${unit}`, value: a.hoursPerUnit == null ? null : `${a.hoursPerUnit} h`, hint: a.minPerUnit != null ? `fastest ${a.minPerUnit} h · slowest ${a.maxPerUnit} h` : undefined },
              { label: 'Jobs counted', value: a.jobs, hint: `${a.units} ${unit}${a.units === 1 ? '' : 's'} · ${a.crewHours} crew hours` },
              { label: 'Avg crew size', value: a.avgCrewSize == null ? null : String(a.avgCrewSize) },
              { label: 'Jobs left out', value: a.leftOut.noTime + a.leftOut.noUnits + a.leftOut.soldOnly, hint: [a.leftOut.noUnits ? `${a.leftOut.noUnits} no ${unit}s` : '', a.leftOut.soldOnly ? `${a.leftOut.soldOnly} pallets used not entered` : ''].filter(Boolean).join(' · ') || undefined },
            ]}
          />

          {a.byCrew.length ? (
            <Card>
              <CardHeader><div><CardTitle>By crew</CardTitle><CardDescription>Fastest first (crew hours per {unit}, weighted by {unit}s)</CardDescription></div></CardHeader>
              <CardContent>
                <ul className="divide-y divide-surface-line">
                  {a.byCrew.map((c) => (
                    <li key={c.crewKey || 'none'} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span className="font-semibold">{c.crewName}</span>
                      <span>{c.hoursPerUnit} h per {unit} · {c.jobs} job{c.jobs === 1 ? '' : 's'} · avg {c.avgCrewSize} people</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}

          {data.byWorkType.length ? (
            <Card>
              <CardHeader><div><CardTitle>By work type</CardTitle><CardDescription>Your company’s trades — pick one in Filters to see only its hours</CardDescription></div></CardHeader>
              <CardContent>
                <p>{data.byWorkType.map((w) => `${w.label}: ${w.crewHours} h on ${w.jobs} job${w.jobs === 1 ? '' : 's'}`).join(' · ')}</p>
              </CardContent>
            </Card>
          ) : null}

          {data.capped ? <p className="font-medium">Showing the newest 1,000 jobs. Pick a shorter range to see the rest.</p> : null}
          {!data.ready ? <p>The time clock isn’t set up yet.</p> : data.rows.length === 0 ? <p>No job time in this range.</p> : null}

          {/* Phones: one card per job */}
          <div className="labor-cards space-y-3 sm:hidden">
            {data.rows.map((r) => (
              <Card key={r.jobId}>
                <CardContent className="space-y-1 pt-4">
                  <Link href={`/ops/jobs/${r.jobId}`} className="font-semibold underline">Job {r.jobNumber ?? ''}</Link>
                  <p className="break-words">{r.address ?? ''}{r.development ? ` · ${r.development}` : ''}</p>
                  <p>{h(r.crewHours)} crew hours · {r.crewSize} people · {h(r.onSiteHours)} on site{r.crew ? ` · ${r.crew}` : ''}</p>
                  <p>Est. {h(r.estHours)}{r.overHours != null ? ` · ${r.overHours > 0 ? `${r.overHours} h over` : `${Math.abs(r.overHours)} h under`}` : ''}</p>
                  <p>{r.units != null ? `${r.units} ${unit}s (${r.unitSource === 'used' ? 'actual' : 'scope'}) · ${h(r.hoursPerUnit)} per ${unit}` : `No ${unit}s`}</p>
                  <p className="break-words">{r.people}</p>
                  {r.flags?.length ? <p className="font-semibold text-amber-900" data-testid="labor-flags">{r.flags.join(' · ')}</p> : null}
                  {data.withMoney ? <p>Labor {usd(r.laborCost)} · {usd(r.profitPerCrewHour)} profit before commission / crew hour</p> : null}
                </CardContent>
              </Card>
            ))}
          </div>

          {/* Tablet and up: a table that scrolls inside its own box */}
          <div className="labor-table hidden overflow-x-auto sm:block">
            <table className="min-w-full border-collapse bg-white text-left text-ui-sm text-ink">
              <thead>
                <tr className="border-b border-surface-line">
                  <th className="p-2">Job</th>
                  <th className="p-2">Crew</th>
                  <th className="p-2">People</th>
                  <th className="p-2 text-right">Crew h</th>
                  <th className="p-2 text-right">On site</th>
                  <th className="p-2 text-right">Est. h</th>
                  <th className="p-2 text-right">Over / under</th>
                  <th className="p-2 text-right">{unit}s</th>
                  <th className="p-2 text-right">h / {unit}</th>
                  {data.withMoney ? <th className="p-2 text-right">Labor $</th> : null}
                  {data.withMoney ? <th className="p-2 text-right">Profit before commission / crew h</th> : null}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.jobId} className="border-b border-surface-line align-top">
                    <td className="p-2"><Link href={`/ops/jobs/${r.jobId}`} className="font-semibold underline">{r.jobNumber ?? 'Job'}</Link><div className="max-w-[14rem] break-words">{r.address ?? ''}{r.development ? ` · ${r.development}` : ''}</div>{r.flags?.length ? <div className="max-w-[14rem] font-semibold text-amber-900">{r.flags.join(' · ')}</div> : null}</td>
                    <td className="p-2">{r.crew ?? '—'}</td>
                    <td className="max-w-[16rem] p-2">{r.people}</td>
                    <td className="p-2 text-right">{r.crewHours}</td>
                    <td className="p-2 text-right">{r.onSiteHours}</td>
                    <td className="p-2 text-right">{r.estHours ?? '—'}</td>
                    <td className="p-2 text-right">{r.overHours == null ? '—' : r.overHours > 0 ? `+${r.overHours}` : r.overHours}</td>
                    <td className="p-2 text-right">{r.units == null ? '—' : `${r.units}${r.unitSource === 'sold' ? ' (scope)' : ''}`}</td>
                    <td className="p-2 text-right">{r.hoursPerUnit ?? '—'}</td>
                    {data.withMoney ? <td className="p-2 text-right">{usd(r.laborCost)}</td> : null}
                    {data.withMoney ? <td className="p-2 text-right">{usd(r.profitPerCrewHour)}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </main>
  )
}
