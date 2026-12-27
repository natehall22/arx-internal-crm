'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, Download, MoreHorizontal, Printer, SlidersHorizontal, X } from 'lucide-react'

import { ChartLegend, ReportBars, type BarRow } from '@/components/reports/ReportBars'
import { ReportColumns } from '@/components/reports/ReportColumns'
import { ReportList, type ReportListGroup } from '@/components/reports/ReportList'
import { PERIODS, codeText, compact, currentPeriodKey, dayText, filterText, fmt, fmtShort, groupText, periodDays, periodText, rangeText, sentence, timeKeys } from '@/components/reports/format'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { MoreMenu, usePhone } from '@/components/ui/more-menu'
import { PageShell } from '@/components/ui/page-shell'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { cn } from '@/lib/cn'
import { columnOf, type Dataset, type DatasetColumn } from '@/lib/reporting/catalog'
import type { ReportResult } from '@/lib/reporting/run'
import { dateBounds, type DatePreset, type ReportSpec } from '@/lib/reporting/report-spec'
import type { ReportTemplate } from '@/lib/reporting/templates'
import { ymdInZone } from '@/lib/timezone'

const DATE_PRESETS: DatePreset[] = ['7d', '30d', '90d', 'ytd', 'all', 'custom']
/** A long bar chart shows this many until "Show all": the table under it should not be a screen away. */
const BAR_LIMIT = 12
/** More periods than this read better as rows than as columns. */
const COLUMN_LIMIT = 27

type DatasetInfo = { key: string; label: string; description: string; columns: DatasetColumn[] }
type Saved = { id: string; name: string; spec: ReportSpec; schedule: string | null; created_by: string }
/** The report on screen. `id` marks it in the list; `blurb` says what it answers. */
type Picked = { id: string; title: string; spec: ReportSpec; blurb?: string; chart?: boolean }
type Row = ReportResult['rows'][number]
/** One opened row: the list it runs, and the summary row that was tapped (its totals head the list). */
type Drill = { group: string; spec: ReportSpec; row: Row; columns: ReportResult['columns'] }
/** What is on screen, kept in the browser's history so Back closes the opened row, then the report. */
type View = { picked: Picked; spec: ReportSpec; drill: Drill | null }
type Previous = { value: number | null; records: number; truncated: boolean; from: string; to: string }

/** Everyday words for reports whose names do not use them. */
const SEARCH_WORDS: Record<string, string> = {
  'ar-aging': 'aging owed money owed receivable outstanding unpaid collections',
  'payments-by-month': 'paid cash received deposits',
  'cost-overruns': 'expensive overrun',
}
/** Money out: a rise is not good news. */
const COST_COLUMNS = new Set(['cost_total', 'cost', 'dealer_fee', 'uncosted_hours'])
/** On a long list these follow the sorted column, so money is in sight without scrolling. */
const LEAD_COLUMNS = ['sale_amount', 'profit_before_commission', 'address']
/** A group that is only the absence of one: never the "top" or "highest". */
const NOBODY = /^(\(none\)|no (date|division|stage)|not set)$/i
/** Lists wider than this print as several tables, each repeating the first column, so no column runs off the paper. */
const PRINT_COLUMNS = 8

const remember = (how: 'pushState' | 'replaceState', view: View | null) => window.history[how]({ arxReport: view }, '')
const remembered = (): View | null => (window.history.state as { arxReport?: View | null } | null)?.arxReport ?? null

/** Printing (any browser) shows the open report and nothing else, with its bars in color and no scrolling boxes. */
const PRINT_CSS = `@media print {
  body :not(:has([data-report-print])):not([data-report-print]):not([data-report-print] *) { display: none !important; }
  body { padding: 0 !important; }
  body :has([data-report-print]) { display: block !important; margin: 0 !important; padding: 0 !important; max-width: none !important; min-height: 0 !important; background: #fff !important; }
  [data-report-print], [data-report-print] * { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-shadow: none !important; }
  [data-report-print] [data-scroll] { max-height: none !important; overflow: visible !important; }
  [data-report-print] th, [data-report-print] td { position: static !important; white-space: normal !important; padding: 4px 6px !important; font-size: 11px !important; height: auto !important; }
  [data-report-print] td[data-nowrap] { white-space: nowrap !important; }
  [data-report-print] [data-scroll].print\\:hidden { display: none !important; }
}`

/** Dark-theme readers print on white paper: the page is light-only for as long as the print lasts. */
function usePrintLight() {
  useEffect(() => {
    const on = () => document.body.setAttribute('data-light-only', '')
    const off = () => document.body.removeAttribute('data-light-only')
    window.addEventListener('beforeprint', on)
    window.addEventListener('afterprint', off)
    return () => { window.removeEventListener('beforeprint', on); window.removeEventListener('afterprint', off); off() }
  }, [])
}

/** One compact filter: its name inside the box, the choice beside it. */
function Choice({ label, value, onChange, children, className }: { label: string; value: string; onChange: (v: string) => void; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn('flex min-h-[44px] min-w-0 items-center rounded-ui border border-[var(--ui-line-strong,#cfccc4)] bg-surface pl-3 text-ui-sm text-ink focus-within:ring-2 focus-within:ring-accent', className)}>
      <span className="shrink-0 text-ink-muted">{label}</span>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="min-h-[44px] min-w-0 flex-1 truncate rounded-ui border-0 bg-transparent py-0 pl-2 text-base font-semibold text-ink focus:outline-none">
        {children}
      </select>
    </label>
  )
}

export default function ExploreClient() {
  const [meta, setMeta] = useState<{ templates: ReportTemplate[]; datasets: DatasetInfo[]; canExport: boolean; finance: boolean } | null>(null)
  const [picked, setPicked] = useState<Picked | null>(null)
  const [spec, setSpec] = useState<ReportSpec | null>(null)
  const [chart, setChart] = useState(true)
  const [allBars, setAllBars] = useState(false)
  const [result, setResult] = useState<ReportResult | null>(null)
  const [previous, setPrevious] = useState<Previous | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [saved, setSaved] = useState<Saved[]>([])
  const [drilled, setDrill] = useState<Drill | null>(null)
  const drill = drilled?.group ?? null
  const [listOpen, setListOpen] = useState(false)
  const [moreFilters, setMoreFilters] = useState(false)
  const phone = usePhone()
  const latest = useRef(0)
  usePrintLight()

  useEffect(() => {
    void fetch('/api/reports/run').then(async (r) => {
      const j = await r.json().catch(() => ({}))
      if (!r.ok) return setError(j.error || 'Could not load reports')
      setMeta(j)
    })
    void fetch('/api/reports/saved').then(async (r) => r.ok && setSaved((await r.json()).reports ?? []))
  }, [])

  const run = useCallback(async (next: ReportSpec) => {
    const mine = ++latest.current
    setLoading(true)
    setError(null)
    const r = await fetch('/api/reports/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: next, compare: next.mode === 'summary' }) })
    const j = await r.json().catch(() => ({}))
    // A slower, older answer must not be drawn under a newer report's name.
    if (mine !== latest.current) return
    setLoading(false)
    if (!r.ok) { setResult(null); return setError(j.error || 'Could not run the report') }
    setResult(j.result)
    setPrevious(j.previous ?? null)
  }, [])

  const show = useCallback((view: View | null) => {
    setPicked(view?.picked ?? null)
    setSpec(view?.spec ?? null)
    setDrill(view?.drill ?? null)
    setResult(null)
    setPrevious(null)
    setError(null)
    setNotice(null)
    setAllBars(false)
    setMoreFilters(false)
    setListOpen(false)
    setChart(view?.picked.chart !== false)
    if (view) void run(view.drill?.spec ?? view.spec)
    else latest.current++
    window.scrollTo(0, 0)
  }, [run])

  useEffect(() => {
    const back = () => show(remembered())
    window.addEventListener('popstate', back)
    return () => window.removeEventListener('popstate', back)
  }, [show])

  const pick = (p: Picked, how: 'pushState' | 'replaceState' = 'pushState') => {
    const view = { picked: p, spec: p.spec, drill: null }
    remember(how, view)
    show(view)
  }
  const fromTemplate = (t: ReportTemplate, over?: Partial<ReportSpec>): Picked => ({ id: t.key, title: t.title, blurb: t.blurb, chart: t.chart !== 'none', spec: { ...t.spec, ...over } })

  // A card on the Reports page links here with ?template=<key>&period=<preset>: open that report once, as the card showed it.
  const [opened, setOpened] = useState(false)
  useEffect(() => {
    if (opened || !meta) return
    setOpened(true)
    const q = new URLSearchParams(window.location.search)
    const key = q.get('template')
    const t = key ? meta.templates.find((x) => x.key === key) : undefined
    if (!t) return
    const period = q.get('period')
    const date = period && DATE_PRESETS.includes(period as DatePreset) && period !== 'custom' ? { preset: period as DatePreset } : t.spec.date
    // Arrived from a card on the Reports page: Back goes back there.
    pick(fromTemplate(t, { date }), 'replaceState')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta, opened])

  const update = (patch: Partial<ReportSpec>) => {
    if (!spec || !picked) return
    const next = { ...spec, ...patch }
    setSpec(next)
    setDrill(null)
    setNotice(null)
    remember('replaceState', { picked, spec: next, drill: null })
    void run(next)
  }

  /** Back to the summary: a step back in history when the row was opened here. */
  const closeDrill = () => (remembered()?.drill ? window.history.back() : update({}))

  const ds = useMemo(() => meta?.datasets.find((d) => d.key === spec?.dataset), [meta, spec])
  const colOf = (key: string) => (ds ? columnOf(ds as unknown as Dataset, key) : undefined)
  const isTime = !!spec?.groupBy?.startsWith('@')

  const drillName = () => {
    if (!drilled) return ''
    const by = spec?.groupBy
    const words = codeText(spec?.dataset ?? '', by, groupText(drilled.group, by))
    return by === '@week' ? `Week of ${words}` : words
  }

  const drillInto = (group: string) => {
    if (!spec || !picked || !spec.groupBy || group === 'No date') return
    // A month or week opens as those days; any other group as one more filter.
    const bool = colOf(spec.groupBy)?.type === 'bool'
    const filters = isTime
      ? spec.filters
      : [...spec.filters, { column: spec.groupBy, op: 'eq' as const, value: group === '(none)' ? '' : bool ? String(group === 'Yes') : group }]
    const date = isTime ? { preset: 'custom' as const, ...periodDays(group, spec.groupBy as '@month' | '@week', dateBounds(spec.date)) } : spec.date
    const opened: Drill = {
      group,
      spec: { ...spec, mode: 'rows', date, filters, groupBy: null, sortBy: null, alsoSum: undefined, alsoRatio: undefined, limit: 200 },
      // An empty month filled in on the chart has no row: its totals are zero.
      row: result?.rows.find((r) => String(r.group) === group) ?? { group, value: 0 },
      columns: result?.columns ?? [],
    }
    const view = { picked, spec, drill: opened }
    remember('pushState', view)
    show(view)
  }

  // What is on screen: the opened list when a row is open. CSV and Save send this.
  const onScreen = drilled?.spec ?? spec
  const onScreenName = () => (drilled ? `${picked?.title}: ${drillName()}` : picked?.title ?? '')

  const download = async () => {
    if (!onScreen) return
    const r = await fetch('/api/reports/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: onScreen, format: 'csv' }) })
    if (!r.ok) return setError((await r.json().catch(() => ({}))).error || 'Could not export')
    const url = URL.createObjectURL(await r.blob())
    const a = document.createElement('a')
    a.href = url
    a.download = `${(onScreenName() || 'report').replace(/[/\\:]+/g, ' ')}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const save = async () => {
    if (!onScreen) return
    const name = window.prompt('Name this report', onScreenName())
    if (!name) return
    const email = window.prompt('Email it every morning to (comma separated, leave empty for no email)', '')
    const recipients = (email || '').split(',').map((e) => e.trim()).filter(Boolean)
    const r = await fetch('/api/reports/saved', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, spec: onScreen, schedule: recipients.length ? 'daily' : null, schedule_recipients: recipients }),
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) return setError(j.error || 'Could not save')
    setNotice(recipients.length ? 'Saved. It will be emailed every morning.' : 'Saved.')
    const l = await fetch('/api/reports/saved')
    if (l.ok) setSaved((await l.json()).reports ?? [])
  }

  const groups: ReportListGroup[] = [
    ...(saved.length ? [{ name: 'Saved', items: saved.map((s) => ({ id: s.id, title: s.name, emailed: !!s.schedule })) }] : []),
    ...Array.from(new Set((meta?.templates ?? []).map((t) => t.group))).map((g) => ({
      name: g as string,
      items: (meta?.templates ?? []).filter((t) => t.group === g).map((t) => ({ id: t.key, title: t.title, blurb: t.blurb, words: SEARCH_WORDS[t.key] })),
    })),
  ]
  const pickId = (id: string) => {
    const t = meta?.templates.find((x) => x.key === id)
    if (t) return pick(fromTemplate(t))
    const s = saved.find((x) => x.id === id)
    if (s) pick({ id: s.id, title: s.name, spec: s.spec })
  }

  if (!meta || !spec || !picked) {
    return (
      <PageShell nav={false} width="detail">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="look-h1 m-0 text-ui-title text-ink">Reports</h1>
          <Link href="/reports" className="inline-flex min-h-[44px] items-center text-ui-sm font-semibold text-ink underline">Overview</Link>
        </div>
        {error && <p role="alert" className="m-0 text-danger">{error}</p>}
        {!meta && !error && <p className="m-0 text-ink">Loading…</p>}
        {meta && <ReportList layout="page" folding={phone} groups={groups} current={null} onPick={pickId} />}
      </PageShell>
    )
  }

  const isSummary = spec.mode === 'summary'
  const summaryShown = isSummary && !drill
  const period = periodText(spec.date)
  const groupName = spec.groupBy === '@month' ? 'month' : spec.groupBy === '@week' ? 'week' : spec.groupBy ? colOf(spec.groupBy)?.label.toLowerCase() : null
  const ready = result && !loading ? result : null
  const empty = !!ready && ready.rows.length === 0
  const valueCol = summaryShown ? ready?.columns.find((c) => c.key === 'value') : undefined
  // A second total beside the main one (billed AND collected): drawn as a second bar, both on one scale.
  const extra = summaryShown ? ready?.columns.find((c) => c.key.startsWith('sum_')) ?? null : null

  // Ages read youngest to oldest, not by size.
  const rows = ready && summaryShown && spec.groupBy === 'aging_bucket'
    ? [...ready.rows].sort((a, b) => ageRank(a.group) - ageRank(b.group))
    : ready?.rows ?? []
  // The month or week still running says so (unless the report's own dates ended before today).
  const running = isTime && !(spec.date.preset === 'custom' && spec.date.end && spec.date.end < ymdInZone(new Date(), 'UTC'))
    ? currentPeriodKey(spec.groupBy as '@month' | '@week')
    : null
  const label = (group: unknown) => {
    const text = codeText(spec.dataset, spec.groupBy, groupText(group, spec.groupBy))
    if (spec.groupBy === 'aging_bucket') return text.charAt(0).toUpperCase() + text.slice(1)
    return group === running ? `${text} so far` : text
  }
  // "No date" is not a period: it stays in the table and the total, never on the time line or in "highest".
  const dated = isTime ? rows.filter((r) => r.group !== 'No date') : rows
  const undated = isTime ? rows.find((r) => r.group === 'No date') : undefined

  const tiles: StatTile[] = []
  if (ready && !empty) {
    if (!summaryShown) {
      // An opened row keeps the totals of the row that was tapped.
      for (const c of drilled?.columns.filter((x) => x.key === 'value' || (x.key.startsWith('sum_') && !x.label.includes(':'))).slice(0, 3) ?? []) {
        const type = drilled!.spec && spec.metric.kind === 'rate' && c.key === 'value' ? 'percent' : c.type
        if (!(spec.metric.kind === 'count' && c.key === 'value')) tiles.push({ key: c.key, money: true, label: sentence(c.label), value: fmtShort(drilled!.row[c.key] ?? 0, type) })
      }
      tiles.push({ key: 'records', money: true, label: 'Records', value: ready.matched.toLocaleString('en-US') })
    }
    else if (valueCol) {
      if (ready.summary) {
        // Up or down, against the earlier period; nothing is claimed when either read was cut short.
        const then = previous && !previous.truncated && !ready.truncated ? previous : null
        const known = !!then && then.records > 0 && then.value !== null
        const metricColumn = 'column' in spec.metric ? spec.metric.column : ''
        tiles.push({
          key: 'total', money: true, label: spec.metric.kind === 'count' ? 'Total count' : sentence(ready.summary.label), value: fmtShort(ready.summary.value, valueCol.type),
          ...(then && !known ? { hint: 'No earlier data to compare' } : {}),
          ...(known ? { compare: { current: ready.summary.value, previous: then.value, vs: `vs ${fmtShort(then.value, valueCol.type)}, ${rangeText(then.from, then.to)}`, lowerIsBetter: COST_COLUMNS.has(metricColumn) || spec.dataset === 'job_costs' || spec.dataset === 'payroll_lines' } } : {}),
        })
      }
      // The other totals are the table's own columns added up, only when the table holds every group.
      if (!ready.truncated && ready.matched === ready.rows.length) {
        // Splits of a total ("Billed: jobs") stay in the table.
        for (const c of ready.columns.filter((x) => x.key.startsWith('sum_') && !x.label.includes(':')).slice(0, 2)) {
          tiles.push({ key: c.key, money: true, label: sentence(c.label), value: fmtShort(ready.rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0), c.type) })
        }
        // How many records stand behind a total or a rate, when no second total already fills the row.
        if (spec.metric.kind !== 'count' && ds && /s$|\(est\.\)$/.test(ds.label) && ready.columns.some((c) => c.key === 'rows') && !ready.columns.some((c) => c.key.startsWith('sum_'))) {
          tiles.push({ key: 'n', money: true, label: `Number of ${ds.label.toLowerCase()}`, value: ready.rows.reduce((s, r) => s + (Number(r.rows) || 0), 0).toLocaleString('en-US') })
        }
      }
      // Ages are a scale, not a contest: no "highest" one.
      const by = dated.filter((r) => !NOBODY.test(String(r.group))).sort((a, b) => Number(b.value) - Number(a.value))
      if (spec.groupBy && spec.groupBy !== 'aging_bucket' && dated.length > 1 && by.length > 0) {
        const rateType = spec.metric.kind === 'rate' ? 'percent' : valueCol.type
        tiles.push({ key: 'top', money: true, label: `${!isTime && ready.summary ? 'Top' : 'Highest'} ${groupName}`, value: fmtShort(by[0].value, rateType), hint: label(by[0].group) })
        if (!ready.summary && by.length > 1) tiles.push({ key: 'low', money: true, label: `Lowest ${groupName}`, value: fmtShort(by[by.length - 1].value, rateType), hint: label(by[by.length - 1].group) })
      }
    }
  }

  const barType = spec.metric.kind === 'rate' ? 'percent' : valueCol?.type ?? 'number'
  const seriesName = (l: string) => sentence(l.replace(/^Total /, ''))
  const series = [{ label: seriesName(valueCol?.label ?? '') }, ...(extra ? [{ label: seriesName(extra.label) }] : [])]
  const bars: BarRow[] = summaryShown
    ? dated.map((r) => ({
        key: String(r.group),
        label: label(r.group),
        values: [Number(r.value) || 0, ...(extra ? [Number(r[extra.key]) || 0] : [])],
        texts: [fmtShort(r.value, barType), ...(extra ? [fmtShort(r[extra.key], extra.type)] : [])],
      }))
    : []
  // A month or week with nothing in it is a zero on the chart, not a gap closed up (totals and counts only; an average of nothing is not 0).
  const overTime = isTime && (spec.metric.kind === 'sum' || spec.metric.kind === 'count')
    ? timeKeys(bars.map((b) => b.key), spec.groupBy as '@month' | '@week').map((k) => bars.find((b) => b.key === k) ?? { key: k, label: label(k), values: series.map(() => 0), texts: series.map((_, i) => fmtShort(0, i === 0 ? barType : extra?.type ?? barType)) })
    : bars
  // Too many periods for columns: the latest ones, until "Show all" lists every one.
  const long = isTime && overTime.length > COLUMN_LIMIT
  const columns = long && !allBars ? overTime.slice(-BAR_LIMIT) : overTime
  const asColumns = isTime && columns.length > 1 && columns.length <= COLUMN_LIMIT
  // What has no date, said once in words (sums and counts only; an average of it would mislead).
  const lost = undated && (spec.metric.kind === 'sum' || spec.metric.kind === 'count')
    ? [undated.value, ...(extra ? [undated[extra.key]] : [])].map((v, i) => ({ n: Number(v) || 0, text: fmtShort(v, i === 0 ? barType : extra!.type), name: series[i].label })).filter((x) => x.n !== 0)
    : []
  const lostText = lost.length === 0 ? null
    : series.length > 1 ? `${lost.map((x, i) => `${i === 0 ? x.name : x.name.toLowerCase()} ${x.text}`).join(' and ')} ${lost.length > 1 ? 'have' : 'has'} no date`
    : `${lost[0].text} ${spec.metric.kind === 'count' && lost[0].n !== 1 ? 'have' : 'has'} no date`
  const showChart = summaryShown && chart && !!spec.groupBy && !empty && !!ready

  const chips: { key: string; text: string; remove: () => void }[] = [
    ...spec.filters.map((f, i) => ({ key: `${f.column}-${i}`, text: filterText(f, colOf(f.column), spec.dataset), remove: () => update({ filters: spec.filters.filter((_, j) => j !== i) }) })),
    ...(drill ? [{ key: 'drill', text: isTime ? drillName() : `${colOf(spec.groupBy!)?.label ?? 'Group'}: ${label(drill)}`, remove: closeDrill }] : []),
  ]
  // Another grouping, figure or missing filter and this is no longer the report its name and description say. Dates do not count.
  const filtersGone = picked.spec.filters.some((f) => !spec.filters.some((g) => JSON.stringify(g) === JSON.stringify(f)))
  const reshaped = spec.mode !== picked.spec.mode || (spec.groupBy ?? null) !== (picked.spec.groupBy ?? null) || JSON.stringify(spec.metric) !== JSON.stringify(picked.spec.metric)
  const edited = filtersGone || reshaped
  const reset = () => update(reshaped ? { ...picked.spec, date: spec.date } : { filters: picked.spec.filters })

  const showValue = spec.mode === 'rows' ? 'rows' : spec.metric.kind === 'count' ? 'count' : `${spec.metric.kind}:${'column' in spec.metric ? spec.metric.column : ''}`
  const showText = spec.mode === 'rows' ? 'Every record' : spec.metric.kind === 'count' ? 'How many' : `${spec.metric.kind === 'sum' ? 'Total' : spec.metric.kind === 'avg' ? 'Average' : '%'} ${colOf(spec.metric.column)?.label.toLowerCase() ?? ''}`
  const subtitle = drill ? `${drillName()} records` : [period.label, showText.trim(), groupName ? `by ${groupName}` : null].filter(Boolean).join(' · ')

  const actions = [
    ...(meta.canExport ? [{ key: 'csv', label: 'Download CSV', onSelect: () => void download() }] : []),
    { key: 'print', label: 'Print', onSelect: () => window.print() },
    { key: 'save', label: 'Save / email…', onSelect: () => void save() },
  ]

  const opens = (group: unknown) => summaryShown && !!spec.groupBy && group !== 'No date'

  // A long list leads with what it is sorted by; a count's "Rows" column would repeat the count.
  const lead = summaryShown || !ready ? [] : [drilled ? ('column' in spec.metric ? spec.metric.column : '') : spec.sortBy ?? '', ...LEAD_COLUMNS]
  const listed = ready?.columns.filter((c) => !(summaryShown && spec.metric.kind === 'count' && c.key === 'rows')) ?? []
  const columnsShown = lead.length && listed.length > 1
    ? [listed[0], ...lead.map((k) => listed.slice(1).find((c) => c.key === k)).filter((c): c is ReportResult['columns'][number] => !!c), ...listed.slice(1).filter((c) => !lead.includes(c.key))]
    : listed
  const heading = (c: ReportResult['columns'][number]) => (summaryShown && c.key === 'rows' ? (ds && /s$/.test(ds.label) ? ds.label : 'Records') : sentence(c.label))
  const cell = (r: Row, c: ReportResult['columns'][number]) => {
    if (summaryShown && c.key === 'group') return label(r.group)
    const type = summaryShown && spec.metric.kind === 'rate' && c.key === 'value' ? 'percent' : c.type
    return type === 'text' && r[c.key] !== null && r[c.key] !== undefined ? codeText(spec.dataset, c.key, r[c.key]) : fmt(r[c.key], type)
  }
  // Paper does not scroll: a wide list prints as parts. Columns blank on every row are named instead of printed.
  const wide = columnsShown.length > PRINT_COLUMNS
  const blank = wide ? columnsShown.filter((c, i) => i > 0 && rows.every((r) => r[c.key] === null || r[c.key] === '')) : []
  const printed = columnsShown.filter((c, i) => i > 0 && !blank.includes(c))
  const parts = wide ? Array.from({ length: Math.ceil(printed.length / PRINT_COLUMNS) }, (_, p) => [columnsShown[0], ...printed.slice(p * PRINT_COLUMNS, (p + 1) * PRINT_COLUMNS)]) : []

  const table = ready && !empty ? (
    <>
    <div data-scroll className={cn('max-h-[70vh] overflow-auto', wide && 'print:hidden')}>
      <table className="w-full border-collapse text-ui-sm text-ink">
        <thead>
          <tr>
            {columnsShown.map((c, i) => (
              <th key={c.key} className={cn('sticky top-0 whitespace-nowrap border-0 border-b-2 border-solid border-gray-400 bg-surface px-2.5 py-2 align-bottom font-semibold', i === 0 ? 'left-0 z-10 text-left' : numeric(c.type) ? 'text-right' : 'text-left')}>{heading(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            // The row takes the click; the button in its first cell is how a keyboard gets there (its click bubbles up).
            <tr key={i} onClick={opens(r.group) ? () => drillInto(String(r.group)) : undefined} className={cn('group', opens(r.group) && 'cursor-pointer')}>
              {columnsShown.map((c, ci) => {
                const button = ci === 0 && opens(r.group)
                return (
                  <td key={c.key} className={cn('h-11 border-0 border-b border-solid border-surface-line px-2.5', button ? 'py-0' : 'py-1.5', ci === 0 ? cn('sticky left-0 bg-surface font-medium', (isTime || c.type === 'date' || String(r[c.key] ?? '').length <= 16) && 'whitespace-nowrap') : 'whitespace-nowrap', ci > 0 && numeric(c.type) && 'text-right tabular-nums', opens(r.group) && 'group-hover:bg-inset')}>
                    {button ? (
                      <button type="button" className="min-h-[44px] w-full border-0 bg-transparent p-0 text-left font-medium text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">{cell(r, c)}</button>
                    ) : cell(r, c)}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {wide ? (
      <div className="hidden print:block" data-print-parts>
        <style>{'@media print { @page { size: landscape; margin: 10mm; } }'}</style>
        {parts.map((part, p) => (
          <table key={p} className="mb-4 w-full border-collapse text-ink">
            <thead>
              <tr>{part.map((c) => <th key={c.key} className={cn('border-0 border-b-2 border-solid border-gray-400 align-bottom font-semibold', numeric(c.type) ? 'text-right' : 'text-left')}>{heading(c)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="break-inside-avoid">
                  {part.map((c) => <td key={c.key} data-nowrap={c.type === 'date' || c.type === 'money' ? '' : undefined} className={cn('border-0 border-b border-solid border-surface-line align-top', numeric(c.type) && 'text-right tabular-nums')}>{cell(r, c)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        ))}
        {blank.length ? <p className="m-0 text-ui-sm">Blank on every line, so not printed: {blank.map(heading).join(', ')}.</p> : null}
      </div>
    ) : null}
    </>
  ) : null

  const panel = 'look-card rounded-card border border-surface-line bg-surface text-ink shadow-card'

  return (
    <PageShell nav={false} width="detail" className="print:block">
      <style>{PRINT_CSS}</style>
      <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start lg:gap-6 print:block">
        <aside className="sticky top-3 hidden max-h-[calc(100dvh-1.5rem)] overflow-y-auto pb-4 pr-1 lg:block print:hidden">
          <div className="flex items-center justify-between">
            <button type="button" onClick={() => { remember('pushState', null); show(null) }} className="min-h-[44px] border-0 bg-transparent px-0 text-ui-lg font-semibold text-ink">Reports</button>
            <Link href="/reports" className="inline-flex min-h-[44px] items-center text-ui-sm font-semibold text-ink underline">Overview</Link>
          </div>
          <ReportList groups={groups} current={picked.id} onPick={pickId} />
        </aside>

        <div data-report-print className="flex min-w-0 flex-col gap-3">
          <div className="flex gap-2 lg:hidden print:hidden">
            <Button variant="secondary" className="flex-1 justify-between sm:flex-none" onClick={() => setListOpen(true)}>
              Change report<ChevronDown aria-hidden="true" className="h-4 w-4" />
            </Button>
            {phone ? <MoreMenu items={actions} label="More" phoneIcon={<MoreHorizontal className="h-5 w-5" />} /> : null}
          </div>

          <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
            <div className="min-w-0 flex-1 basis-[16rem]">
              <h1 className="look-h1 m-0 text-balance break-words text-ui-title text-ink">
                {picked.title}
                {edited ? <span className="ml-2 inline-block rounded-full border border-accent bg-accent-soft px-2.5 py-0.5 align-middle text-ui-sm font-semibold">Edited</span> : null}
              </h1>
              <p className="m-0 text-ui-base font-semibold text-ink">{subtitle}</p>
              {picked.blurb && !edited ? <Blurb key={picked.id} text={picked.blurb} /> : null}
              {chips.length > 0 ? <p className="m-0 hidden text-ui-sm print:block">Filters: {chips.map((c) => c.text).join('; ')}</p> : null}
            </div>
            <div className="hidden gap-2 sm:flex print:hidden">
              {meta.canExport && <Button variant="secondary" onClick={() => void download()}><Download aria-hidden="true" className="h-4 w-4" />Download CSV</Button>}
              <Button variant="secondary" onClick={() => window.print()}><Printer aria-hidden="true" className="h-4 w-4" />Print</Button>
              <Button onClick={() => void save()}>Save / email…</Button>
            </div>
          </header>

          <div className="flex flex-col gap-2 print:hidden">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:flex sm:flex-wrap">
              <Choice label="Dates" value={spec.date.preset} onChange={(v) => update({ date: { preset: v as DatePreset } })} className="sm:w-52">
                {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                {spec.date.preset === 'custom' && <option value="custom">{period.label}</option>}
              </Choice>
              <button type="button" aria-expanded={moreFilters} onClick={() => setMoreFilters((o) => !o)} className="inline-flex min-h-[44px] items-center gap-2 rounded-ui border border-[var(--ui-line-strong,#cfccc4)] bg-surface px-3 text-ui-sm font-semibold text-ink sm:hidden">
                <SlidersHorizontal aria-hidden="true" className="h-[18px] w-[18px]" />Filters
              </button>
              <div className={cn('col-span-2 flex-col gap-2 sm:contents', moreFilters ? 'flex' : 'hidden')}>
                <Choice label="Group by" value={spec.groupBy ?? ''} onChange={(v) => update({ groupBy: v || null, mode: 'summary' })} className="sm:w-64">
                  <option value="">None</option>
                  <option value="@month">Month</option><option value="@week">Week</option>
                  {ds?.columns.filter((c) => c.type === 'text' || c.type === 'bool').map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </Choice>
                <Choice label="Show" value={showValue} className="sm:w-64" onChange={(v) => {
                  if (v === 'rows') return update({ mode: 'rows', groupBy: null, alsoSum: undefined })
                  if (v === 'count') return update({ mode: 'summary', metric: { kind: 'count' }, alsoSum: undefined })
                  const [kind, column] = v.split(':')
                  update({ mode: 'summary', metric: { kind: kind as 'sum' | 'avg' | 'rate', column } as ReportSpec['metric'], alsoSum: undefined })
                }}>
                  <option value="count">How many</option>
                  {ds?.columns.filter((c) => c.type === 'money' || c.type === 'number').map((c) => <option key={c.key} value={`sum:${c.key}`}>{sentence(`Total ${c.label}`)}</option>)}
                  {ds?.columns.filter((c) => c.type === 'money' || c.type === 'number').map((c) => <option key={`a${c.key}`} value={`avg:${c.key}`}>{sentence(`Average ${c.label}`)}</option>)}
                  {ds?.columns.filter((c) => c.type === 'bool').map((c) => <option key={`r${c.key}`} value={`rate:${c.key}`}>% {c.label}</option>)}
                  <option value="rows">The list itself</option>
                </Choice>
              </div>
            </div>
            {(chips.length > 0 || edited) && (
              <ul className="m-0 flex list-none flex-wrap items-center gap-2 p-0" aria-label="Active filters">
                {chips.map((c) => (
                  <li key={c.key}>
                    <button type="button" onClick={c.remove} aria-label={`Remove filter ${c.text}`} className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-accent bg-accent-soft py-1 pl-4 pr-3 text-left text-ui-sm font-semibold text-ink">
                      {c.text}<X aria-hidden="true" className="h-4 w-4 shrink-0" />
                    </button>
                  </li>
                ))}
                {drill ? <li><Button variant="secondary" onClick={closeDrill}>Back to {isTime ? `all ${groupName}s` : 'the report'}</Button></li> : null}
                {edited && !drill && <li><Button variant="ghost" onClick={reset}>{reshaped ? 'Reset report' : 'Reset filters'}</Button></li>}
              </ul>
            )}
          </div>

          {error && <p role="alert" className="m-0 text-ui-base font-semibold text-danger">{error}</p>}
          {notice && <p role="status" className="m-0 text-ui-base font-semibold text-ink print:hidden">{notice}</p>}
          {loading && <div className={cn(panel, 'p-4')} role="status"><p className="m-0">Loading…</p><div aria-hidden="true" className="mt-3 h-40 animate-pulse rounded-ui bg-inset motion-reduce:animate-none" /></div>}

          {empty && (
            <div className={cn(panel, 'p-5')}>
              <h2 className="m-0 text-ui-lg font-semibold">No {ds?.label.toLowerCase() ?? 'records'} {drill && isTime ? `in ${spec.groupBy === '@week' ? 'the week of ' : ''}${label(drill)}` : period.phrase}{chips.length > (drill ? 1 : 0) ? ' match these filters' : ''}</h2>
              <p className="mb-0 mt-1 text-ui-base text-ink-muted">
                {drill ? 'Remove the last filter to go back.' : spec.date.preset === 'all' ? 'Numbers show here as soon as the first one is recorded.' : 'Try a longer period.'}
              </p>
              <div className={cn('mt-3 flex flex-wrap gap-2 print:hidden', drill && 'hidden')}>
                {spec.date.preset !== 'all' && <Button onClick={() => update({ date: { preset: 'all' } })}>Show all time</Button>}
                {chips.length > 0 && <Button variant="secondary" onClick={() => update({ filters: [] })}>Remove filters</Button>}
              </div>
            </div>
          )}

          {tiles.length > 0 && <StatTiles compact tiles={tiles} className={cn(tiles[0].compare && tiles.length % 2 === 1 ? 'max-sm:[&>*:first-child]:col-span-2' : 'max-sm:[&>*:last-child:nth-child(odd)]:col-span-2', TILE_COLS[tiles.length] ?? 'print:grid-cols-4')} />}
          {!empty && ready && lostText ? <p className="m-0 text-ui-sm font-semibold text-ink">{lostText}</p> : null}
          {ready?.truncated && <p className="m-0 text-ui-sm font-semibold text-amber-900">Showing the first rows only. Narrow the dates or filters to see everything.</p>}

          {summaryShown && !!spec.groupBy && !empty && ready && (
            <section className={cn(panel, !chart && 'print:hidden')} aria-label="Chart">
              <div className={cn('flex items-center justify-between gap-2 px-4 py-2', chart && 'pb-0')}>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4">
                  <h2 className="m-0 text-ui-base font-semibold">{sentence(valueCol?.label ?? 'Chart')} by {groupName}</h2>
                  <ChartLegend series={series} />
                </div>
                <Button variant="ghost" size="sm" className="shrink-0 print:hidden" onClick={() => setChart(!chart)}>{chart ? 'Hide chart' : 'Show chart'}</Button>
              </div>
              {showChart && (
                <div className="px-3 pb-3 pt-2 sm:px-4">
                  {bars.length === 0 ? (
                    <p className="m-0 py-4 text-ui-base">Nothing to draw: none of it has a date.</p>
                  ) : bars.every((b) => b.values.every((v) => v === 0)) ? (
                    <p className="m-0 py-4 text-ui-base">Nothing to draw: every {groupName} adds up to {fmtShort(0, barType)} {period.phrase === 'yet' ? 'so far' : period.phrase}.</p>
                  ) : asColumns ? (
                    <ReportColumns rows={columns} series={series} onPick={drillInto} whole={spec.metric.kind === 'count'} axis={(n) => (barType === 'percent' ? `${n}%` : compact(n, barType === 'money'))} short={(k) => `${shortPeriod(k, spec.groupBy)}${k === running ? (shortPeriod(k, spec.groupBy).includes('\n') ? ' so far' : '\nso far') : ''}`} />
                  ) : (
                    <ReportBars rows={isTime ? overTime : bars} series={series} onPick={drillInto} limit={isTime ? undefined : BAR_LIMIT} showAll={allBars} />
                  )}
                  {(long || (!isTime && bars.length > BAR_LIMIT)) && (
                    <Button variant="secondary" className="mt-2 print:hidden" onClick={() => setAllBars((a) => !a)}>
                      {allBars ? `Show ${isTime ? 'latest' : 'first'} ${BAR_LIMIT}` : `Show all ${isTime ? `${overTime.length} ${groupName}s` : bars.length}`}
                    </Button>
                  )}
                </div>
              )}
            </section>
          )}

          {table && (
            <section className={cn(panel, 'overflow-hidden')} aria-label="Table">
              {table}
            </section>
          )}
        </div>
      </div>

      <Dialog open={listOpen} onOpenChange={setListOpen}>
        <DialogContent title="Change report" showClose>
          <ReportList folding={phone} groups={groups} current={picked.id} onPick={pickId} />
        </DialogContent>
      </Dialog>
    </PageShell>
  )
}

/** The tiles fill their row, however many there are. */
const TILE_COLS: Record<number, string> = { 1: 'sm:!grid-cols-1 print:!grid-cols-1', 2: 'sm:!grid-cols-2 print:!grid-cols-2', 3: 'sm:!grid-cols-3 print:!grid-cols-3' }

const numeric = (type: string) => type === 'money' || type === 'number' || type === 'percent'

/** "not due yet" < "0-30 days" < "31-60 days" < … < "over 90 days" < "no sale date" and "paid". */
function ageRank(v: unknown): number {
  const s = String(v)
  if (s === 'not due yet') return -1
  if (s.startsWith('over')) return 1000
  const n = parseInt(s, 10)
  return Number.isNaN(n) ? 2000 : n
}

/** A column's label under the axis: "Sep", "Jan 26" at a new year; a week as "Sep 21". */
function shortPeriod(key: string, groupBy: string | null | undefined): string {
  if (groupBy === '@week') return dayText(key).replace(/, \d{4}$/, '')
  const month = groupText(key, '@month')
  return /-01$/.test(key) ? month.replace(/ 20/, '\n’') : month.slice(0, 3)
}

/** What the report answers, two lines at most until asked for. */
function Blurb({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > 130
  return (
    <div className="max-w-3xl print:hidden">
      <p className={cn('m-0 text-ui-sm text-ink-muted', !open && long && 'line-clamp-1 sm:line-clamp-2')}>{text}</p>
      {long && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-[44px] border-0 bg-transparent px-0 text-ui-sm font-semibold text-ink underline">{open ? 'Less' : 'How this is counted'}</button>}
    </div>
  )
}
