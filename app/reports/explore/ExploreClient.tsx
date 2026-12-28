'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ChevronDown } from 'lucide-react'

import { ChartLegend, ReportBars, type BarRow } from '@/components/reports/ReportBars'
import { ReportColumns } from '@/components/reports/ReportColumns'
import { ReportHeader } from '@/components/reports/ReportHeader'
import { ReportList, type ReportListGroup } from '@/components/reports/ReportList'
import { PERIODS, codeText, compact, currentPeriodKey, dayText, filterText, fmt, fmtShort, groupText, periodDays, periodText, reportClock, sentence, shortPeriod, againstEarlier, timeKeys, type Previous } from '@/components/reports/format'
import { Button } from '@/components/ui/button'
import { saveFile } from '@/components/ui/export-menu'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/field'
import { usePhone } from '@/components/ui/more-menu'
import { PageShell } from '@/components/ui/page-shell'
import { Chip } from '@/components/ui/filter-bar'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { cn } from '@/lib/cn'
import { COST_STATE_LABEL } from '@/lib/job-cost-state'
import { columnOf, type Dataset, type DatasetColumn } from '@/lib/reporting/catalog'
import type { ReportResult } from '@/lib/reporting/run'
import { MAX_ROWS_RETURNED, periodYmd, type DatePreset, type ReportSpec } from '@/lib/reporting/report-spec'
import type { ReportTemplate } from '@/lib/reporting/templates'
import { computeStatChange } from '@/lib/stat-change'
import { ymdInZone } from '@/lib/timezone'

const DATE_PRESETS: DatePreset[] = ['7d', '30d', '90d', 'ytd', 'all', 'custom']
/** A long bar chart shows this many until "Show all": the table under it should not be a screen away. */
const BAR_LIMIT = 12
/** More periods than this read better as rows than as columns. */
const COLUMN_LIMIT = 27

type DatasetInfo = { key: string; label: string; description: string; columns: DatasetColumn[] }
type Saved = { id: string; name: string; spec: ReportSpec; schedule: string | null; created_by: string }
/** The report on screen. `id` marks it in the list; `blurb` says what it answers. */
type Picked = { id: string; title: string; spec: ReportSpec; blurb?: string; short?: string; chart?: boolean; /** Opened from a builder's row: that builder, and the report to step back up to. */ builder?: { name: string; from: Picked } }
type Row = ReportResult['rows'][number]
type Col = ReportResult['columns'][number]
/** One opened row and the list it runs. */
type Drill = { group: string; spec: ReportSpec }
/** What is on screen, kept in the browser's history so Back closes the opened row, then the report. */
type View = { picked: Picked; spec: ReportSpec; drill: Drill | null; redated?: boolean }
type Answer = { result: ReportResult; previous: Previous | null }

/** Everyday words for reports whose names do not use them. */
const SEARCH_WORDS: Record<string, string> = {
  'profit-by-builder': 'builder development lot margin',
  'profit-by-customer': 'builder client margin',
  'ar-aging': 'aging owed money owed receivable outstanding unpaid collections overdue late',
  'payments-by-month': 'paid cash received deposits',
  'cost-overruns': 'expensive overrun',
}
/** Money out: a rise is not good news. */
/** Grouped by one of these, each row is one record. */
const RECORD_COLUMNS = new Set(['job_number', 'invoice_number', 'reference', 'address', 'property'])
const STATUS_COLUMN = /(status|stage|disposition|outcome)$|^was_cancelled$/
const COST_COLUMNS = new Set(['cost_total', 'cost', 'dealer_fee', 'uncosted_hours'])
/** A list of records shows these, in this order, after its sorted column; the rest is one tap away (and always in CSV and print). */
const KEY_COLUMNS: Partial<Record<ReportSpec['dataset'], string[]>> = {
  jobs: ['job_number', 'customer', 'development', 'lot', 'job_price', 'sale_amount', 'cost_total', 'profit_before_commission', 'profit_so_far', 'cost_state', 'stage', 'address', 'salesperson', 'sale_date'],
  sales: ['signed_at', 'amount', 'address', 'closer', 'setter', 'agreement_type', 'job_source'],
  revenue: ['event_date', 'billed', 'collected', 'customer', 'reference', 'service', 'work_type'],
}
/** As many as fit across a computer screen without scrolling sideways. */
const KEY_COUNT = 7
/** A group that is only the absence of one: never the "top" or "highest". */
const NOBODY = /^(\(none\)|no (date|division|stage)|not set)$/i
/** A printed list is split into tables of at most this many columns (first column repeated), so none runs off the paper. */
const PRINT_COLUMNS = 8
/** A tile whose figure needs costs, or a price, that nobody has entered. */
const NOTHING_YET = 'Nothing yet'
/** Why a summary tile has no number, named for the figure it stands for. */
const LEGAL_ENDING = /,?\s+(LLC|L\.L\.C\.|Inc\.?|Incorporated|Co\.|Corp\.?|Corporation|Ltd\.?)(?= ·|$)/i
const emptyWords = (column: string, uncosted: boolean) => (/profit|margin/i.test(column) ? 'Profit unavailable' : uncosted || /cost/i.test(column) ? 'Costs not entered' : NOTHING_YET)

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
  const [meta, setMeta] = useState<{ templates: ReportTemplate[]; datasets: DatasetInfo[]; canExport: boolean; finance: boolean; /** false = the company has the basic reports only: nothing to save or email. */ full?: boolean; timeZone?: string; weekStartDay?: number } | null>(null)
  const clock = reportClock(meta)
  const [picked, setPicked] = useState<Picked | null>(null)
  const [spec, setSpec] = useState<ReportSpec | null>(null)
  const [chart, setChart] = useState(true)
  const [allBars, setAllBars] = useState(false)
  const [result, setResult] = useState<ReportResult | null>(null)
  const [previous, setPrevious] = useState<Previous | null>(null)
  /** The totals over an opened list, from the same runner: the summary of exactly what the list holds. */
  const [totals, setTotals] = useState<Answer | null>(null)
  const [allColumns, setAllColumns] = useState(false)
  const [saving, setSaving] = useState<{ name: string; email: string; problem?: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [saved, setSaved] = useState<Saved[]>([])
  const [drilled, setDrill] = useState<Drill | null>(null)
  const drill = drilled?.group ?? null
  const [listOpen, setListOpen] = useState(false)
  /** The profit reports' chart: profit once any listed job has costs, unless the reader taps the other one. */
  const [measure, setMeasure] = useState<'profit' | 'sales' | null>(null)
  // The report list beside the app menu: folded below 1536px until asked for, then as this person last left it.
  const [list, setList] = useState<'open' | 'folded' | null>(null)
  useEffect(() => {
    try {
      const kept = window.localStorage.getItem('reports-list')
      if (kept === 'open' || kept === 'folded') setList(kept)
    } catch { /* no storage: the width decides */ }
  }, [])
  const keepList = (next: 'open' | 'folded') => {
    setList(next)
    try { window.localStorage.setItem('reports-list', next) } catch { /* this visit only */ }
  }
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
    const ask = async (s: ReportSpec) => {
      const r = await fetch('/api/reports/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: s, compare: s.mode === 'summary' }) })
      return { ok: r.ok, j: await r.json().catch(() => ({})) }
    }
    const [main, sum] = await Promise.all([
      ask(next),
      next.mode === 'rows' && next.metric.kind !== 'count' ? ask({ ...next, mode: 'summary', groupBy: null, sortBy: null }) : null,
    ])
    // A slower, older answer must not be drawn under a newer report's name.
    if (mine !== latest.current) return
    setLoading(false)
    if (!main.ok) { setResult(null); return setError(main.j.error || 'Could not run the report') }
    setResult(main.j.result)
    setPrevious(main.j.previous ?? null)
    setTotals(sum?.ok ? { result: sum.j.result, previous: sum.j.previous ?? null } : null)
  }, [])

  const show = useCallback((view: View | null) => {
    setPicked(view?.picked ?? null)
    setSpec(view?.spec ?? null)
    setDrill(view?.drill ?? null)
    setResult(null)
    setPrevious(null)
    setTotals(null)
    setAllColumns(false)
    setSaving(null)
    setError(null)
    setNotice(null)
    setAllBars(false)
    setMeasure(null)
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
  const fromTemplate = (t: ReportTemplate, over?: Partial<ReportSpec>): Picked => ({ id: t.key, title: t.title, blurb: t.blurb, short: t.short, chart: t.chart !== 'none', spec: { ...t.spec, ...over } })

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
    // New dates keep an opened person or group open (an opened month IS its dates, so it closes).
    if (drilled && !isTime && patch.date && Object.keys(patch).length === 1) {
      const view = { picked, spec: next, drill: { ...drilled, spec: { ...drilled.spec, date: patch.date } }, redated: true }
      remember('replaceState', view)
      return show(view)
    }
    setSpec(next)
    setDrill(null)
    setNotice(null)
    remember('replaceState', { picked, spec: next, drill: null })
    void run(next)
  }

  /** Back to the summary: a step back in history when the row was opened here. */
  // After new dates, the step back would bring the old dates with it, so the report is redrawn instead.
  const closeDrill = () => (remembered()?.drill && !remembered()?.redated ? window.history.back() : update({}))

  const ds = useMemo(() => {
    const d = meta?.datasets.find((x) => x.key === spec?.dataset)
    return d && { ...d, columns: d.columns.filter((c) => !c.hidden) }
  }, [meta, spec])
  const colOf = (key: string) => (ds ? columnOf(ds as unknown as Dataset, key) : undefined)
  const isTime = !!spec?.groupBy?.startsWith('@')

  // What the report now shows, once it is regrouped or counts something else.
  const screenTitle = (): string => {
    if (!picked || !spec) return ''
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
    if (spec.mode === picked.spec.mode && same(spec.groupBy, picked.spec.groupBy) && same(spec.metric, picked.spec.metric)) return picked.title
    if (spec.mode === 'rows') return `${ds?.label ?? 'Record'} list`
    const what = picked.blurb && same(spec.metric, picked.spec.metric) ? picked.title.split(/,? by /)[0]
      : spec.metric.kind === 'count' ? ds?.label ?? 'Records'
      : sentence(`${spec.metric.kind === 'sum' ? 'Total' : spec.metric.kind === 'avg' ? 'Average' : '%'} ${colOf(spec.metric.column)?.label ?? ''}`)
    const by = spec.groupBy === '@month' ? 'month' : spec.groupBy === '@week' ? 'week' : spec.groupBy ? colOf(spec.groupBy)?.label.toLowerCase() : null
    return by ? `${what} by ${by}` : what
  }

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
    // A builder with lots opens to its developments; a development opens to its jobs.
    if (spec.groupBy === 'customer' && Number(result?.rows.find((r) => String(r.group) === group)?.developments) > 0) {
      return pick({ id: picked.id, builder: { name: group, from: { ...picked, spec } }, title: `${picked.title}: ${group}`, blurb: `${group}, one line per development. Tap one to see its jobs.`, spec: { ...spec, groupBy: 'development', filters: [...spec.filters, { column: 'customer', op: 'eq', value: group }] } })
    }
    const filters = isTime
      ? spec.filters
      : [...spec.filters, { column: spec.groupBy, op: 'eq' as const, value: group === '(none)' ? '' : bool ? String(group === 'Yes') : group }]
    const date = isTime ? { preset: 'custom' as const, ...periodDays(group, spec.groupBy as '@month' | '@week', periodYmd(spec.date, clock.timeZone)) } : spec.date
    const opened: Drill = { group, spec: { ...spec, mode: 'rows', date, filters, groupBy: null, sortBy: null, limit: 200 } }
    // What is owed reads largest first.
    if (spec.groupBy === 'aging_bucket') Object.assign(opened.spec, { sortBy: 'balance_due', sortDesc: true })
    const view = { picked, spec, drill: opened }
    remember('pushState', view)
    show(view)
  }

  const shownSpec = drilled?.spec ?? spec
  const shownState = shownSpec?.filters.some((f) => f.column === 'cost_state')
  /** Exactly the jobs a profit figure leaves out: this report's own filters and dates, and that cost status. */
  const missing = !shownState && result && !loading && meta?.finance ? (result.missing ?? []).map((m) => ({ ...m, text: m.state === COST_STATE_LABEL.no_costs ? `See the ${m.count} ${m.count === 1 ? 'job' : 'jobs'} without costs` : `See the ${m.count} ${m.count === 1 ? 'job' : 'jobs'} with no price yet` })) : []
  const openMissing = (m: { state: string }) => {
    const from = drilled?.spec ?? spec
    if (!from || !picked) return
    // Profit by division reads another list: its jobs are the ones sold in the same dates.
    const filters = [...(from.dataset === 'jobs' ? from.filters : [{ column: 'status', op: 'neq' as const, value: 'cancelled' }]), { column: 'cost_state', op: 'eq' as const, value: m.state }]
    pick({ id: picked.id, title: m.state === COST_STATE_LABEL.no_costs ? 'Jobs with no costs entered' : 'Jobs with costs but no price yet', blurb: m.state === COST_STATE_LABEL.no_costs ? 'Tap Add costs to go straight to the job’s costs. A job leaves this list once it has a cost.' : 'These jobs have costs, but nothing is sold or billed on them yet.', chart: false, spec: { dataset: 'jobs', mode: 'rows', groupBy: null, metric: { kind: 'sum', column: 'job_price' }, date: from.date, filters, sortDesc: true, limit: 200 } })
  }

  // What is on screen: the opened list when a row is open. CSV and Save send this.
  // A list on screen may be the first 200 or a "top 50"; the file, the save and the email take all the engine gives.
  const onScreen = shownSpec?.mode === 'rows' ? { ...shownSpec, limit: undefined } : shownSpec
  const overCap = onScreen?.mode === 'rows' && result && result.matched > MAX_ROWS_RETURNED ? `${MAX_ROWS_RETURNED.toLocaleString('en-US')} of ${result.matched.toLocaleString('en-US')} rows` : null
  const onScreenName = () => (drilled ? `${screenTitle()}: ${drillName()}` : screenTitle())

  const download = async (format: 'csv' | 'xlsx') => {
    if (!onScreen) return
    const name = onScreenName() || 'report'
    const r = await fetch('/api/reports/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: onScreen, format, ...(format === 'xlsx' ? { title: name } : {}) }) })
    if (!r.ok) return setError((await r.json().catch(() => ({}))).error || 'Could not export')
    saveFile(`${name.replace(/[/\\:]+/g, ' ')}.${format}`, await r.blob(), '')
    if (overCap) setNotice(`Downloaded. The file has only the first ${overCap}.`)
  }

  const save = async () => {
    if (!onScreen || !saving) return
    const name = saving.name.trim()
    if (!name) return setSaving({ ...saving, problem: 'Give the report a name' })
    const recipients = saving.email.split(',').map((e) => e.trim()).filter(Boolean)
    const r = await fetch('/api/reports/saved', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, spec: onScreen, schedule: recipients.length ? 'daily' : null, schedule_recipients: recipients }),
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) return setSaving({ ...saving, problem: j.error || 'Could not save' })
    setSaving(null)
    setNotice(recipients.length ? 'Saved. It will be emailed every morning.' : 'Saved.')
    const l = await fetch('/api/reports/saved')
    if (l.ok) setSaved((await l.json()).reports ?? [])
  }

  const groups: ReportListGroup[] = [
    ...(saved.length ? [{ name: 'Saved', items: saved.map((s) => ({ id: s.id, title: s.name, emailed: !!s.schedule })) }] : []),
    // Money first: the reports opened most sit on top; a person who may not see money has no such group.
    ...Array.from(new Set((meta?.templates ?? []).map((t) => t.group))).sort((a, b) => Number(b === 'Money') - Number(a === 'Money')).map((g) => ({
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
  const builders = spec.filters.some((f) => f.column === 'is_builder' && f.op === 'is_true')
  const groupName = spec.groupBy === 'customer' && builders ? 'builder' : spec.groupBy === '@month' ? 'month' : spec.groupBy === '@week' ? 'week' : spec.groupBy ? colOf(spec.groupBy)?.label.toLowerCase() : null
  const ready = result && !loading ? result : null
  const empty = !!ready && ready.rows.length === 0
  // A report that asks for the top so many is complete at that many: it says so instead of warning.
  const topN = !drill && spec.mode === 'rows' && spec.sortBy && spec.sortBy !== '@group' && (spec.limit ?? MAX_ROWS_RETURNED) < MAX_ROWS_RETURNED && ready && ready.matched > ready.rows.length
    ? `Top ${ready.rows.length} by ${colOf(spec.sortBy)?.label.toLowerCase()}`
    : null
  const valueCol = summaryShown ? ready?.columns.find((c) => c.key === 'value') : undefined
  // A second total beside the main one (billed AND collected): drawn as a second bar, both on one scale. Profit, when there is one.
  // Profit so far (jobs still running) is its own bar beside profit, never added to it.
  const sums = summaryShown ? ready?.columns.filter((c) => c.key.startsWith('sum_')) ?? [] : []
  const profits = sums.filter((c) => c.key.startsWith('sum_profit') && ready!.rows.some((r) => r[c.key] !== null))
  const extras = profits.length ? profits : sums.filter((c) => !c.key.startsWith('sum_profit')).slice(0, valueCol?.label.includes('rofit') ? 0 : 1)

  // Ages read youngest to oldest, not by size.
  const rows = ready && summaryShown && spec.groupBy === 'aging_bucket'
    ? [...ready.rows].sort((a, b) => ageRank(a.group) - ageRank(b.group))
    : ready?.rows ?? []
  // The month or week still running says so (unless the report's own dates ended before today).
  const running = isTime && !(spec.date.preset === 'custom' && spec.date.end && spec.date.end < ymdInZone(new Date(), clock.timeZone))
    ? currentPeriodKey(spec.groupBy as '@month' | '@week', clock)
    : null
  const label = (group: unknown) => {
    if (spec.groupBy === 'development' && String(group) === '(none)') return 'Not in a development'
    const text = codeText(spec.dataset, spec.groupBy, groupText(group, spec.groupBy))
    if (spec.groupBy === 'aging_bucket') return text.charAt(0).toUpperCase() + text.slice(1)
    return group === running ? `${text} so far` : text
  }
  /** A job's number with whose job it is: "26-0004 · Sandhill Creek". */
  const named = (r: Row) => (typeof r.customer === 'string' && r.customer ? `${label(r.group)} · ${r.customer}` : label(r.group))
  // The first figure that depends on costs says so when nobody has entered any; the others after it are a dash.
  const uncosted = (r: Row) => r.cost_state === COST_STATE_LABEL.no_costs || (Number(r.sum_no_costs) > 0 && Number(r.sum_no_costs) === Number(r.rows))
  const allUncosted = !!ready && rows.length > 0 && rows.every(uncosted)
  // "No date" is not a period: it stays in the table and the total, never on the time line or in "highest".
  const dated = isTime ? rows.filter((r) => r.group !== 'No date') : rows
  const undated = isTime ? rows.find((r) => r.group === 'No date') : undefined

  const metricColumn = 'column' in spec.metric ? spec.metric.column : ''
  const lowerIsBetter = COST_COLUMNS.has(metricColumn) || spec.dataset === 'job_costs' || spec.dataset === 'payroll_lines'
  // More Cancelled or Lost is not good news: a report about statuses shows the direction with no color.
  const statusOnly = (!!spec.groupBy && STATUS_COLUMN.test(spec.groupBy)) || (onScreen?.filters ?? []).some((f) => f.op === 'eq' && STATUS_COLUMN.test(f.column))
  const against = (now: number, then: Previous | null, type: string, cut: boolean): Partial<StatTile> => againstEarlier(now, then, type, cut, { lowerIsBetter, neutral: statusOnly })

  const tiles: StatTile[] = []
  if (ready && !empty) {
    if (!summaryShown) {
      for (const c of totals?.result.columns.filter((x) => x.key === 'value' || (x.key.startsWith('sum_') && !x.label.includes(':'))).slice(0, 3) ?? []) {
        const type = spec.metric.kind === 'rate' && c.key === 'value' ? 'percent' : c.type
        const total = Number(totals!.result.rows[0]?.[c.key] ?? 0)
        if (totals!.result.rows[0]?.[c.key] === null) { tiles.push({ key: c.key, label: sentence(c.label), money: true, value: null, empty: { text: emptyWords(c.key === 'value' ? ('column' in spec.metric ? spec.metric.column : '') : c.key, uncosted(totals!.result.rows[0])) } }); continue }
        tiles.push({ key: c.key, label: sentence(c.label), ...(c.key === 'value' && totals!.result.summary ? against(total, totals!.previous, type, totals!.result.truncated) : {}), money: true, value: fmtShort(total, type) } as StatTile)
      }
      // A list with no figure of its own (the costliest jobs) still leads with what those jobs add up to.
      if (!totals && spec.dataset === 'jobs' && (topN || !ready.truncated)) {
        for (const c of ready.columns.filter((x) => x.key === 'cost_total' || x.key === 'profit_before_commission')) {
          tiles.push({ key: c.key, money: true, label: `${sentence(c.label)}${topN ? `, these ${ready.rows.length}` : ''}`, value: fmtShort(ready.rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0), 'money') })
        }
      }
      tiles.push({ key: 'records', money: true, label: topN ? ds?.label ?? 'Records' : 'Records', value: topN ? `${ready.rows.length} of ${ready.matched.toLocaleString('en-US')}` : ready.matched.toLocaleString('en-US') })
    }
    else if (valueCol) {
      if (!ready.summary && spec.metric.kind === 'sum') tiles.push({ key: 'total', label: sentence(valueCol.label), money: true, value: null, empty: { text: emptyWords(metricColumn, allUncosted) } })
      if (ready.summary) {
        tiles.push({ key: 'total', label: spec.metric.kind === 'count' ? 'Total count' : sentence(ready.summary.label), ...against(ready.summary.value, previous, valueCol.type, ready.truncated), money: true, value: fmtShort(ready.summary.value, valueCol.type) } as StatTile)
      }
      // The other totals are the table's own columns added up, only when the table holds every group.
      if (!ready.truncated && ready.matched === ready.rows.length) {
        // Splits of a total ("Billed: jobs") stay in the table.
        for (const c of ready.columns.filter((x) => x.key.startsWith('sum_') && !x.label.includes(':')).slice(0, ready.note ? 3 : 2)) {
          if (ready.rows.length > 0 && ready.rows.every((r) => r[c.key] === null)) { tiles.push({ key: c.key, money: true, label: sentence(c.label), value: null, empty: { text: emptyWords(c.key, allUncosted) } }); continue }
          tiles.push({ key: c.key, money: true, label: sentence(c.label), value: fmtShort(ready.rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0), c.type) })
        }
        // How many records stand behind a total or a rate, when no second total already fills the row.
        if (spec.metric.kind !== 'count' && ds && /s$|\(est\.\)$/.test(ds.label) && ready.columns.some((c) => c.key === 'rows') && !ready.columns.some((c) => c.key.startsWith('sum_'))) {
          tiles.push({ key: 'n', money: true, label: `Number of ${ds.label.toLowerCase()}`, value: ready.rows.reduce((s, r) => s + (Number(r.rows) || 0), 0).toLocaleString('en-US') })
        }
      }
      // Ages are a scale, not a contest: no "highest" one.
      const by = dated.filter((r) => r.value !== null && !NOBODY.test(String(r.group))).sort((a, b) => Number(b.value) - Number(a.value))
      if (spec.groupBy && spec.groupBy !== 'aging_bucket' && dated.length > 1 && by.length > 0 && tiles.length < 4) {
        const rateType = spec.metric.kind === 'rate' ? 'percent' : valueCol.type
        tiles.push({ key: 'top', money: true, label: `${!isTime && ready.summary ? 'Top' : 'Highest'} ${groupName}${metricColumn === 'job_price' ? ' by sales' : ''}`, value: fmtShort(by[0].value, rateType), hint: named(by[0]) })
        if (!ready.summary && spec.metric.kind !== 'sum' && by.length > 1) tiles.push({ key: 'low', money: true, label: `Lowest ${groupName}`, value: fmtShort(by[by.length - 1].value, rateType), hint: named(by[by.length - 1]) })
      }
    }
  }

  const overdue = (group: unknown) => spec.groupBy === 'aging_bucket' && String(group).startsWith('over')
  // Each name in a ranking: up or down from the same earlier read, "New" for a name it did not have.
  const changeFor = (r: Row): BarRow['change'] => {
    const then = previous && !previous.truncated && previous.records > 0 && ready && !ready.truncated ? previous.groups : undefined
    if (!then) return undefined
    const before = then[String(r.group)]
    // A job or invoice is its own row: of course it was not in the earlier period.
    if (before === undefined) return RECORD_COLUMNS.has(spec.groupBy ?? '') ? undefined : { text: 'New', good: null }
    const change = computeStatChange(Number(r.value) || 0, before, { words: true, lowerIsBetter, neutral: statusOnly })
    return change ? { text: change.text, good: change.good } : undefined
  }
  const builderNames = groupName === 'builder'
  const barType = spec.metric.kind === 'rate' ? 'percent' : valueCol?.type ?? 'number'
  // A starter report that totals sales AND profit (by builder, by customer) draws one of them, and says which. A saved report
  // keeps its own chart. Only the drawing changes: the totals and the table carry every figure.
  const either = summaryShown && spec.metric.kind === 'sum' && spec.metric.column === 'job_price' && !!spec.alsoSum?.includes('profit_before_commission') && meta.templates.some((t) => t.key === picked.id)
  const charted = either ? (measure ?? (profits.length ? 'profit' : 'sales')) : null
  // A chosen measure never falls back to the other one: profit with no costs draws nothing and says why.
  const noProfit = charted === 'profit' && !profits.length
  const cols = valueCol && !noProfit ? (charted === 'profit' ? profits : charted ? [valueCol] : [valueCol, ...extras]) : []
  const seriesName = (l: string) => sentence(l.replace(/^Total /, ''))
  const series = cols.map((c) => ({ label: charted === 'sales' || (charted && c.key === 'value') ? 'Sales' : seriesName(c.label) }))
  const typeOf = (c: Col) => (c.key === 'value' ? barType : c.type)
  const chartTitle = charted === 'profit' ? 'Profit before commission' : charted === 'sales' ? 'Sales' : sentence(valueCol?.label ?? 'Chart')
  const profitOf = (r: Row) => Number(r.sum_profit_before_commission ?? r.sum_profit_so_far ?? -Infinity)
  // Profit ranks by profit; the sales ranking keeps the report's own order.
  const ranked = charted === 'profit' && !isTime ? [...dated].sort((a, b) => profitOf(b) - profitOf(a)) : dated
  const bars: BarRow[] = summaryShown
    // A name with nothing known (no costs entered) is not in the ranking: the line above the chart and the table count it.
    ? ranked.filter((r) => isTime || r.value !== null || cols.some((c) => r[c.key] !== null)).map((r) => ({
        key: String(r.group),
        // A builder's name without its legal ending, so it fits the chart; the table keeps it whole.
        label: builderNames ? named(r).replace(LEGAL_ENDING, '') : named(r),
        alert: overdue(r.group),
        change: r.value === null || charted === 'profit' ? undefined : changeFor(r),
        values: cols.map((c) => Number(r[c.key]) || 0),
        texts: cols.map((c) => (r[c.key] === null ? '' : fmtShort(r[c.key], typeOf(c)))),
        // Sold, but no profit figure at all: said in words under the name.
        ...(profits.length && charted !== 'sales' && !metricColumn.startsWith('profit_') && r.value !== null && profits.every((c) => r[c.key] === null) ? { note: uncosted(r) ? 'Costs not entered yet' : 'No profit to show yet' } : {}),
      }))
    : []
  // A month or week with nothing in it is a zero on the chart, not a gap closed up (totals and counts only; an average of nothing is not 0).
  const overTime = isTime && (spec.metric.kind === 'sum' || spec.metric.kind === 'count')
    ? timeKeys(bars.map((b) => b.key), spec.groupBy as '@month' | '@week').map((k) => bars.find((b) => b.key === k) ?? { key: k, label: label(k), values: cols.map(() => 0), texts: cols.map((c) => fmtShort(0, typeOf(c))) })
    : bars
  // Too many periods for columns: the latest ones, until "Show all" lists every one.
  const long = isTime && overTime.length > COLUMN_LIMIT
  const columns = long && !allBars ? overTime.slice(-BAR_LIMIT) : overTime
  const asColumns = isTime && columns.length > 1 && columns.length <= COLUMN_LIMIT
  // What has no date, said once in words (sums and counts only; an average of it would mislead).
  const lost = undated && (spec.metric.kind === 'sum' || spec.metric.kind === 'count')
    ? cols.map((c, i) => ({ n: Number(undated[c.key]) || 0, text: fmtShort(undated[c.key], typeOf(c)), name: series[i].label })).filter((x) => x.n !== 0)
    : []
  const lostText = lost.length === 0 ? null
    : series.length > 1 ? `${lost.map((x, i) => `${i === 0 ? x.name : x.name.toLowerCase()} ${x.text}`).join(' and ')} ${lost.length > 1 ? 'have' : 'has'} no date`
    : `${lost[0].text} ${spec.metric.kind === 'count' && lost[0].n !== 1 ? 'have' : 'has'} no date`
  const showChart = summaryShown && chart && !!spec.groupBy && !empty && !!ready

  // Opened from a builder, the builder is said by the way down above the title, not by a chip.
  const under = picked.builder
  const chips: { key: string; text: string; remove: () => void }[] = [
    ...spec.filters.map((f, i) => ({ key: `${f.column}-${i}`, text: filterText(f, colOf(f.column), spec.dataset), remove: () => update({ filters: spec.filters.filter((_, j) => j !== i) }), path: !!under && f.column === 'customer' && f.value === under.name })).filter((c) => !c.path),
    ...(drill && !under ? [{ key: 'drill', text: isTime ? drillName() : `${colOf(spec.groupBy!)?.label ?? 'Group'}: ${label(drill)}`, remove: closeDrill }] : []),
  ]
  const upTo = (from: Picked) => pick({ ...from, spec: { ...from.spec, date: spec.date } })
  const crumbs = under ? [{ label: under.from.title, onClick: () => upTo(under.from) }, ...(drill ? [{ label: under.name, onClick: closeDrill }] : [])] : undefined
  // Another grouping, figure or missing filter and this is no longer the report its name and description say. Dates do not count.
  const filtersGone = picked.spec.filters.some((f) => !spec.filters.some((g) => JSON.stringify(g) === JSON.stringify(f)))
  const reshaped = spec.mode !== picked.spec.mode || (spec.groupBy ?? null) !== (picked.spec.groupBy ?? null) || JSON.stringify(spec.metric) !== JSON.stringify(picked.spec.metric)
  const edited = filtersGone || reshaped
  const reset = () => update(reshaped ? { ...picked.spec, date: spec.date } : { filters: picked.spec.filters })

  const showValue = spec.mode === 'rows' ? 'rows' : spec.metric.kind === 'count' ? 'count' : `${spec.metric.kind}:${'column' in spec.metric ? spec.metric.column : ''}`
  const showText = spec.mode === 'rows' ? 'Every record' : spec.metric.kind === 'count' ? 'How many' : `${spec.metric.kind === 'sum' ? 'Total' : spec.metric.kind === 'avg' ? 'Average' : '%'} ${colOf(spec.metric.column)?.label.toLowerCase() ?? ''}`
  // An opened month names its own dates; an opened person or group says which period (it is all that prints of it).
  const subtitle = drill ? [`${drillName()} records`, isTime ? null : period.label].filter(Boolean).join(' · ') : [period.label, topN ?? showText.trim(), groupName ? `by ${groupName}` : null].filter(Boolean).join(' · ')

  const opens = (group: unknown) => summaryShown && !!spec.groupBy && group !== 'No date'

  // A list of records leads with what matters: its first column, the figure it is about, then the dataset's key columns.
  // A count's "Rows" column would repeat the count.
  // Neither does a line per job need to say "1".
  const listed = ready?.columns.filter((c) => !(summaryShown && c.key === 'rows' && (spec.metric.kind === 'count' || spec.groupBy === 'job_number'))) ?? []
  // The price a job's profit is worked from stands in for its sale amount; an opened group's own name is not repeated on every line.
  const priced = listed.some((c) => c.key === 'job_price')
  const oneCustomer = (onScreen?.filters ?? []).some((f) => f.column === 'customer' && f.op === 'eq')
  const keys = (KEY_COLUMNS[spec.dataset] ?? listed.map((c) => c.key)).filter((k, i) => !(priced && k === 'sale_amount') && !(drilled && i > 0 && k === spec.groupBy) && !(oneCustomer && k === 'customer') && !((k === 'development' || k === 'lot') && !rows.some((r) => r[k])))
  const ordered = summaryShown ? listed : [keys[0], (drilled ? metricColumn : spec.sortBy) || keys[1], ...keys.slice(1), ...listed.map((c) => c.key)]
    .filter((k, i, all) => all.indexOf(k) === i)
    .map((k) => listed.find((c) => c.key === k))
    .filter((c): c is Col => !!c)
  const columnsShown = summaryShown || allColumns ? ordered : ordered.slice(0, KEY_COUNT)
  // Beside other totals, "Total" in every heading is only width.
  const manyTotals = summaryShown && listed.some((c) => c.key.startsWith('sum_'))
  const heading = (c: Col) => (summaryShown && c.key === 'rows' ? (ds && /s$/.test(ds.label) ? ds.label : 'Records') : sentence(manyTotals ? (c.label === 'Total cost' ? 'Costs' : c.label.replace(/^Total /, '')) : c.label))
  // Many columns of figures: headings wrap and cells sit closer, so all of them fit.
  const tight = summaryShown && listed.length > 5
  // The same report on a phone: one card a line, so nothing is a sideways swipe away.
  const cards = summaryShown && !!ready?.note && listed.length > 5
  /** What a card lists under its name: every known figure; "Costs not entered" once. */
  const inCard = (r: Row, c: Col) => {
    if (c.key === lead(r)?.key || (cards && c.key === 'customer')) return false
    // A job with no costs: one tap to where they are entered (the job page keeps its own permissions).
    if (!summaryShown && c.key === 'cost_total' && unknown(r, c) && uncosted(r) && typeof r.job_id === 'string') return <Link href={`/ops/jobs/${r.job_id}#job-costs-ledger`} className="inline-flex min-h-[44px] items-center font-semibold text-ink underline print:no-underline">Add costs</Link>
    if (unknown(r, c)) return uncosted(r) && c.key.endsWith('cost_total') && !(cards && lead(r)?.key === 'value' && r.value === null)
    return r[c.key] !== null && r[c.key] !== '' && !(uncosted(r) && c.key === 'cost_state')
  }
  /** The figure beside a card's name: the report's own, or, for a job still running, its profit so far. */
  const lead = (r: Row): Col | undefined => {
    if (!cards) return columnsShown[1]
    const own = columnsShown.find((c) => c.key === 'value')
    return r.value === null ? extras.find((c) => r[c.key] !== null) ?? own : own
  }
  // Costs and profits nobody knows yet are blank in the answer: words on the first of them, a dash on the rest.
  const unknown = (r: Row, c: Col) => c.type === 'money' && r[c.key] === null && (c.key === 'value' || /(^|_)(cost_total|profit_)/.test(c.key))
  const cell = (r: Row, c: Col) => {
    if (summaryShown && c.key === 'group') return label(r.group)
    // A job with no costs: one tap to where they are entered (the job page keeps its own permissions).
    if (!summaryShown && c.key === 'cost_total' && unknown(r, c) && uncosted(r) && typeof r.job_id === 'string') return <Link href={`/ops/jobs/${r.job_id}#job-costs-ledger`} className="inline-flex min-h-[44px] items-center font-semibold text-ink underline print:no-underline">Add costs</Link>
    if (unknown(r, c)) return uncosted(r) && columnsShown.find((x) => unknown(r, x))?.key === c.key ? COST_STATE_LABEL.no_costs : '—'
    if (c.type === 'percent' && r[c.key] === null) return '—'
    const type = summaryShown && spec.metric.kind === 'rate' && c.key === 'value' ? 'percent' : c.type
    return type === 'text' && r[c.key] !== null && r[c.key] !== undefined ? codeText(spec.dataset, c.key, r[c.key]) : fmt(r[c.key], type)
  }
  // Paper does not scroll: a list prints every column, in as many even tables as that takes, each with its totals. Columns
  // blank on every row are named instead of printed.
  const blank = summaryShown ? [] : ordered.filter((c, i) => i > 0 && rows.every((r) => r[c.key] === null || r[c.key] === ''))
  const printed = summaryShown ? [] : ordered.filter((c, i) => i > 0 && !blank.includes(c))
  const each = Math.max(1, Math.ceil(printed.length / Math.max(1, Math.ceil(printed.length / PRINT_COLUMNS))))
  const parts = printed.length ? Array.from({ length: Math.ceil(printed.length / each) }, (_, p) => [ordered[0], ...printed.slice(p * each, (p + 1) * each)]) : []
  /** A list row opens its job. */
  const jobLink = (r: Row, words: React.ReactNode) => (!summaryShown && typeof r.job_id === 'string' ? <Link href={`/ops/jobs/${r.job_id}`} className="inline-flex min-h-[44px] items-center font-semibold text-ink underline">{words}</Link> : words)
  const totalOf = (c: Col) => rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0)

  // The table's card is one flat fill (no look-card gradient), so the pinned first column shows no seam against it.
  const table = ready && !empty ? (
    <>
    {phone && (!summaryShown || cards) ? (
      <ul className="m-0 flex list-none flex-col p-0 print:hidden">
        {rows.map((r, i) => (
          <li key={i} onClick={opens(r.group) ? () => drillInto(String(r.group)) : undefined} className="border-0 border-b border-solid border-surface-line px-4 py-3 last:border-b-0">
            <div className="flex items-baseline justify-between gap-3 text-ui-base font-semibold">
              <span className="min-w-0 break-words">{opens(r.group) ? <button type="button" className="min-h-[44px] border-0 bg-transparent p-0 text-left font-semibold text-ink underline">{named(r)}</button> : jobLink(r, cell(r, columnsShown[0]))}</span>
              {[lead(r)].map((c) => c ? (
                <span key={c.key} className="shrink-0 text-right tabular-nums">
                  {numeric(c.type) && !(unknown(r, c) && uncosted(r)) ? <span className="mr-1.5 text-ui-sm font-normal text-ink-muted">{heading(c)}</span> : null}
                  {cell(r, c)}
                </span>
              ) : null)}
            </div>
            <dl className="m-0 mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-ui-sm">
              {columnsShown.slice(1).filter((c) => inCard(r, c)).map((c) => (
                <Fragment key={c.key}><dt className="text-ink-muted">{heading(c)}</dt><dd className="m-0 break-words text-right">{cell(r, c)}</dd></Fragment>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    ) : (
    <div data-scroll className={cn('max-h-[70vh] overflow-auto', !summaryShown && 'print:hidden')}>
      <table className="w-full border-collapse text-ui-sm text-ink">
        <thead>
          <tr>
            {columnsShown.map((c, i) => (
              <th key={c.key} className={cn('sticky top-0 border-0 border-b-2 border-solid border-gray-400 bg-surface py-2 align-bottom font-semibold', tight ? 'px-1.5' : 'whitespace-nowrap px-2.5', i === 0 ? 'left-0 z-10 text-left' : numeric(c.type) ? 'text-right' : 'text-left')}>{heading(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            // The row takes the click; the button in its first cell is how a keyboard gets there (its click bubbles up).
            <tr key={i} onClick={opens(r.group) ? () => drillInto(String(r.group)) : undefined} className={cn('group', opens(r.group) && 'cursor-pointer')}>
              {columnsShown.map((c, ci) => {
                const button = ci === 0 && opens(r.group)
                // In a record list, words wrap so the columns fit; figures and dates never break.
                const wraps = (!summaryShown || c.key === 'customer') && c.type === 'text' && ci > 0
                return (
                  <td key={c.key} className={cn('h-11 border-0 border-b border-solid border-surface-line', tight ? 'px-1.5' : 'px-2.5', button ? 'py-0' : 'py-1.5', ci === 0 ? cn('sticky left-0 bg-surface font-medium', (isTime || c.type === 'date' || String(r[c.key] ?? '').length <= 16) && 'whitespace-nowrap') : wraps ? (c.key === 'customer' ? 'min-w-[9rem]' : 'min-w-[6rem]') : 'whitespace-nowrap', ci > 0 && numeric(c.type) && 'text-right tabular-nums', ci === 0 && overdue(r.group) && 'font-bold text-red-800', opens(r.group) && 'group-hover:bg-inset')}>
                    {button ? (
                      <button type="button" className={cn('min-h-[44px] w-full border-0 bg-transparent p-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent', overdue(r.group) ? 'font-bold text-red-800' : 'font-medium text-ink')}>{cell(r, c)}</button>
                    ) : ci === 0 ? jobLink(r, cell(r, c)) : cell(r, c)}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    )}
    {!summaryShown && ordered.length > KEY_COUNT && (
      <div className="px-4 py-2 print:hidden">
        <Button variant="secondary" onClick={() => setAllColumns((a) => !a)}>{allColumns ? 'Show key columns' : `Show all ${ordered.length} columns`}</Button>
      </div>
    )}
    {parts.length ? (
      <div className="hidden print:block" data-print-parts>
        {blank.length ? <p className="m-0 text-ui-sm">Blank on every line, so not printed: {blank.map(heading).join(', ')}.</p> : null}
        <style>{'@media print { @page { size: landscape; margin: 10mm; } }'}</style>
        {parts.map((part, p) => {
          const widths = part.map((c) => PRINT_WIDTH[c.key] ?? PRINT_WIDTH[c.type] ?? 1.4)
          const whole = widths.reduce((s, w) => s + w, 0)
          return (
            <table key={p} className="mb-5 w-full table-fixed border-collapse text-ink">
              <colgroup>{widths.map((w, i) => <col key={i} style={{ width: `${(w / whole) * 100}%` }} />)}</colgroup>
              <thead>
                {parts.length > 1 ? <tr><th colSpan={part.length} className="border-0 text-left font-semibold">{screenTitle()}: columns {p + 1} of {parts.length}</th></tr> : null}
                <tr>{part.map((c) => <th key={c.key} className={cn('border-0 border-b-2 border-solid border-gray-400 align-bottom font-semibold', numeric(c.type) ? 'text-right' : 'text-left')}>{heading(c)}</th>)}</tr>
              </thead>
              {/* The last few rows print together with the total, so it never lands alone on a page. */}
              {[rows.slice(0, -3), rows.slice(-3)].map((chunk, tail) => (
                <tbody key={tail} className={tail ? 'break-inside-avoid' : undefined}>
                  {chunk.map((r, i) => (
                    <tr key={i} className="break-inside-avoid">
                      {part.map((c) => <td key={c.key} data-nowrap={c.type === 'date' || c.type === 'money' ? '' : undefined} className={cn('break-words border-0 border-b border-solid border-surface-line align-top', numeric(c.type) && 'text-right tabular-nums')}>{cell(r, c)}</td>)}
                    </tr>
                  ))}
                  {tail && part.some((c) => c.type === 'money') ? (
                    <tr data-print-total className="break-inside-avoid font-bold">
                      {part.map((c, i) => <td key={c.key} data-nowrap="" className={cn('border-0 border-t-2 border-solid border-gray-500', numeric(c.type) && 'text-right tabular-nums')}>{i === 0 ? (ready.truncated ? `Total of ${rows.length} shown` : 'Total') : c.type === 'money' ? fmt(totalOf(c), 'money') : ''}</td>)}
                    </tr>
                  ) : null}
                </tbody>
              ))}
            </table>
          )
        })}
      </div>
    ) : null}
    </>
  ) : null

  const panel = 'look-card rounded-card border border-surface-line bg-surface text-ink shadow-card'

  return (
    <PageShell nav={false} width="detail" className="print:block">
      <style>{PRINT_CSS}</style>
      <div className={cn('lg:grid lg:grid-cols-[minmax(0,1fr)] lg:items-start lg:gap-6 print:block', list === 'open' ? 'lg:grid-cols-[15rem_minmax(0,1fr)]' : list === null && '2xl:grid-cols-[15rem_minmax(0,1fr)]')}>
        <aside className={cn('sticky top-3 hidden max-h-[calc(100dvh-1.5rem)] overflow-y-auto pb-4 pr-1 print:hidden', list === 'open' ? 'lg:block' : list === null && '2xl:block')}>
          <div className="flex items-center justify-between">
            <button type="button" onClick={() => { remember('pushState', null); show(null) }} className="min-h-[44px] border-0 bg-transparent px-0 text-ui-lg font-semibold text-ink">Reports</button>
            <Link href="/reports" className="inline-flex min-h-[44px] items-center text-ui-sm font-semibold text-ink underline">Overview</Link>
          </div>
          <button type="button" onClick={() => keepList('folded')} className="mb-2 min-h-[44px] border-0 bg-transparent px-0 text-ui-sm font-semibold text-ink underline">Hide list</button>
          <ReportList groups={groups} current={picked.id} onPick={pickId} />
        </aside>

        <div data-report-print className="flex min-w-0 flex-col gap-3">
          <div className={cn('flex flex-wrap items-center gap-2 print:hidden', list === 'open' ? 'lg:hidden' : list === null && '2xl:hidden')}>
            <Button variant="secondary" className="flex-1 justify-between sm:flex-none" onClick={() => setListOpen(true)}>
              Change report<ChevronDown aria-hidden="true" className="h-4 w-4" />
            </Button>
            <Button variant="ghost" className="hidden underline lg:inline-flex" onClick={() => keepList('open')}>Keep list open</Button>
            <Link href="/reports" className="hidden min-h-[44px] items-center px-2 text-ui-sm font-semibold text-ink underline lg:inline-flex">Overview</Link>
          </div>

          <ReportHeader
            crumbs={crumbs}
            title={
              <>
                {under ? (drill ? drillName() : under.name) : screenTitle()}
                {edited && !reshaped ? <span className="ml-2 inline-block rounded-full border border-accent bg-accent-soft px-2.5 py-0.5 align-middle text-ui-sm font-semibold">Edited</span> : null}
              </>
            }
            line={
              <>
                {reshaped ? <p className="m-0 text-ui-sm font-semibold text-ink-muted">Edited from {picked.title}</p> : null}
                {/* The dates box and the chart's title already say this; paper has neither, so it prints. */}
                <p className={cn('m-0 text-ui-base font-semibold text-ink', picked.blurb && !edited && !drill && 'hidden print:block')}>{subtitle}</p>
                {picked.blurb && !edited && !drill ? <Blurb key={picked.id} text={picked.blurb} short={picked.short} /> : null}
                {chips.length > 0 ? <p className="m-0 hidden text-ui-sm print:block">Filters: {chips.map((c) => c.text).join('; ')}</p> : null}
              </>
            }
            dates={
              <Choice label="Dates" value={spec.date.preset} onChange={(v) => update({ date: { preset: v as DatePreset } })} className="sm:w-52">
                {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                {spec.date.preset === 'custom' && <option value="custom">{period.label}</option>}
              </Choice>
            }
            filters={{
              count: chips.length,
              done: 'Show report',
              // Back to the report's own filters (not to none): "Jobs with no costs" stays that list.
              onClear: () => update({ filters: picked.spec.filters }),
              children: (
                <>
                  <Choice label="Group by" value={spec.groupBy ?? ''} onChange={(v) => update({ groupBy: v || null, mode: 'summary' })}>
                    <option value="">None</option>
                    <option value="@month">Month</option><option value="@week">Week</option>
                    {ds?.columns.filter((c) => c.type === 'text' || c.type === 'bool').map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                  </Choice>
                  <Choice label="Show" value={showValue} onChange={(v) => {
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
                </>
              ),
            }}
            chips={chips}
            chipActions={
              drill && !under ? <Button variant="secondary" onClick={closeDrill}>Back to {isTime ? `all ${groupName}s` : 'the report'}</Button>
                : edited && !drill ? <Button variant="ghost" onClick={reset}>{reshaped ? 'Reset report' : 'Reset filters'}</Button>
                : null
            }
            exports={{
              canExport: meta.canExport,
              excel: () => void download('xlsx'),
              csv: () => void download('csv'),
              email: meta.full === false ? undefined : () => setSaving({ name: onScreenName(), email: '' }),
            }}
          />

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

          {tiles.length > 0 && <StatTiles compact big tiles={tiles} className={cn(tiles[0].compare && tiles.length % 2 === 1 ? 'max-sm:[&>*:first-child]:col-span-2' : 'max-sm:[&>*:last-child:nth-child(odd)]:col-span-2', TILE_COLS[tiles.length] ?? 'print:grid-cols-4')} />}
          {!empty && ready?.columns.some((c) => /profit|margin/i.test(c.label)) ? <p className="m-0 text-ui-sm text-ink">Profit counts only the costs entered so far.</p> : null}
          {!empty && ready?.note ? <p className="m-0 text-ui-base font-semibold text-ink">{ready.note}</p> : null}
          {!empty && ready && missing.length > 0 ? (
            <div className="flex flex-wrap gap-2 print:hidden">
              {missing.map((m) => <Button key={m.state} variant="secondary" onClick={() => openMissing(m)}>{m.text}</Button>)}
            </div>
          ) : null}
          {!empty && ready && lostText ? <p className="m-0 text-ui-sm font-semibold text-ink">{lostText}</p> : null}
          {ready?.truncated && !topN && (
            <p className="m-0 text-ui-sm font-semibold text-amber-900">
              {summaryShown || ready.matched <= ready.rows.length ? 'Showing the first rows only. Narrow the dates or filters to see everything.'
                : overCap && meta.canExport ? `Showing ${ready.rows.length.toLocaleString('en-US')} of ${ready.matched.toLocaleString('en-US')} rows. Excel, CSV and email carry only the first ${MAX_ROWS_RETURNED.toLocaleString('en-US')}: narrow the dates to get them all.`
                : `Showing ${ready.rows.length.toLocaleString('en-US')} of ${ready.matched.toLocaleString('en-US')} rows.`}
              {!summaryShown && ready.matched > ready.rows.length && !overCap && meta.canExport ? <span className="print:hidden"> Export has them all.</span> : null}
            </p>
          )}

          {summaryShown && !!spec.groupBy && !empty && ready && (
            <section className={cn(panel, !chart && 'print:hidden')} aria-label="Chart">
              <div className={cn('flex items-center justify-between gap-2 px-4 py-2', chart && 'pb-0')}>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4">
                  <h2 className="m-0 text-ui-base font-semibold">{chartTitle} by {groupName}</h2>
                  <ChartLegend series={series} />
                  {either && chart ? (
                    <div role="group" aria-label="Chart shows" className="flex gap-1 print:hidden">
                      <Chip on={charted === 'profit'} onClick={() => setMeasure('profit')}>Profit</Chip>
                      <Chip on={charted === 'sales'} onClick={() => setMeasure('sales')}>Sales</Chip>
                    </div>
                  ) : null}
                </div>
                <Button variant="ghost" size="sm" className="shrink-0 print:hidden" onClick={() => setChart(!chart)}>{chart ? 'Hide chart' : 'Show chart'}</Button>
              </div>
              {showChart && (
                <div className="px-3 pb-3 pt-2 sm:px-4">
                  {noProfit ? (
                    <p className="m-0 py-4 text-ui-base">Costs not entered yet, so there is no profit to draw.</p>
                  ) : bars.length === 0 ? (
                    <p className="m-0 py-4 text-ui-base">Nothing to draw: {dated.length > 0 ? 'none of these jobs has a profit to show yet' : 'none of it has a date'}.</p>
                  ) : bars.every((b) => b.values.every((v) => v === 0)) ? (
                    <p className="m-0 py-4 text-ui-base">Nothing to draw: every {groupName} adds up to {fmtShort(0, barType)} {period.phrase === 'yet' ? 'so far' : period.phrase}.</p>
                  ) : asColumns ? (
                    <ReportColumns rows={columns} series={series} onPick={drillInto} whole={spec.metric.kind === 'count'} axis={(n) => (barType === 'percent' ? `${n}%` : compact(n, barType === 'money'))} short={(k) => `${shortPeriod(k, spec.groupBy)}${k === running ? (shortPeriod(k, spec.groupBy).includes('\n') ? ' so far' : '\nso far') : ''}`} />
                  ) : (
                    <ReportBars rows={isTime ? overTime : bars} series={series} onPick={drillInto} limit={isTime ? undefined : BAR_LIMIT} showAll={allBars} wideNames={builderNames} />
                  )}
                  {!noProfit && (long || (!isTime && bars.length > BAR_LIMIT)) && (
                    <Button variant="secondary" className="mt-2 print:hidden" onClick={() => setAllBars((a) => !a)}>
                      {allBars ? `Show ${isTime ? 'latest' : 'first'} ${BAR_LIMIT}` : `Show all ${isTime ? `${overTime.length} ${groupName}s` : bars.length}`}
                    </Button>
                  )}
                </div>
              )}
            </section>
          )}

          {table && (
            <section className="overflow-hidden rounded-card border border-surface-line bg-surface text-ink shadow-card" aria-label="Table">
              {table}
            </section>
          )}
        </div>
      </div>

      <Dialog open={!!saving} onOpenChange={(open) => { if (!open) setSaving(null) }}>
        <DialogContent title="Save report">
          {saving && (
            <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save() }}>
              <label className="flex flex-col gap-1 text-ui-sm font-semibold">Name
                <Input value={saving.name} onChange={(e) => setSaving({ ...saving, name: e.target.value, problem: undefined })} />
              </label>
              <label className="flex flex-col gap-1 text-ui-sm font-semibold">Email it every morning to
                <Input inputMode="email" autoCapitalize="none" placeholder="Leave empty for no email" value={saving.email} onChange={(e) => setSaving({ ...saving, email: e.target.value, problem: undefined })} />
                <span className="font-normal">Separate several addresses with commas.</span>
              </label>
              {saving.email.trim() && onScreen?.date.preset === 'custom' ? (
                <p role="status" className="m-0 rounded-ui border border-accent bg-accent-soft px-3 py-2 text-ui-sm font-semibold">Its dates are fixed: every email will show {periodText(onScreen.date).label}.</p>
              ) : null}
              {overCap && saving.email.trim() ? <p role="status" className="m-0 rounded-ui border border-accent bg-accent-soft px-3 py-2 text-ui-sm font-semibold">This list is too long for one email: each one will carry only the first {overCap}.</p> : null}
              {saving.problem ? <p role="alert" className="m-0 text-ui-sm font-semibold text-danger">{saving.problem}</p> : null}
              <DialogFooter>
                <Button type="button" variant="secondary" onClick={() => setSaving(null)}>Cancel</Button>
                <Button type="submit">Save</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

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

/** How wide a printed column is beside the others, by column or else by type (default 1.4). */
const PRINT_WIDTH: Record<string, number> = { address: 2.4, customer: 2, job_number: 0.9, money: 1.3, date: 1.2, number: 0.8, bool: 0.8 }

const numeric = (type: string) => type === 'money' || type === 'number' || type === 'percent'

/** "not due yet" < "0-30 days" < "31-60 days" < … < "over 90 days" < "no sale date" and "paid". */
function ageRank(v: unknown): number {
  const s = String(v)
  if (s === 'not due yet') return -1
  if (s.startsWith('over')) return 1000
  const n = parseInt(s, 10)
  return Number.isNaN(n) ? 2000 : n
}


/** What the report answers: one whole line, never cut; the longer explanation waits under "How this is counted". */
function blurbParts(text: string): { rest: string; tax: string } {
  // The sentence about sales tax changes what the totals mean: it has its own line and always shows.
  // No lookbehind: iPhones before iOS 16.4 cannot read it and the page would not load.
  const sentences = text.replace(/\.\s+(?=[A-Z])/g, '.\n').split('\n')
  return { rest: sentences.filter((x) => !/sales tax/i.test(x)).join(' '), tax: sentences.filter((x) => /sales tax/i.test(x)).join(' ') }
}

function Blurb({ text, short }: { text: string; short?: string }) {
  const [open, setOpen] = useState(false)
  const { rest, tax } = blurbParts(text)
  return (
    <div className="max-w-3xl print:hidden">
      <p className="m-0 text-[15px] text-ink-muted">{open || !short ? rest : short}</p>
      {tax ? <p className="m-0 text-ui-sm text-ink">{tax}</p> : null}
      {short ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-[44px] border-0 bg-transparent px-0 text-ui-sm font-semibold text-ink underline">{open ? 'Less' : 'How this is counted'}</button> : null}
    </div>
  )
}
