'use client'

import Link from 'next/link'
import * as React from 'react'
import { flushSync } from 'react-dom'
import type { ColumnDef } from '@tanstack/react-table'

import { Button } from '@/components/ui/button'
import { DataTable, type TableApi, type ViewState } from '@/components/ui/data-table'
import { ExportMenu } from '@/components/ui/export-menu'
import { Chip } from '@/components/ui/filter-bar'
import { COST_STATE_LABEL } from '@/lib/job-cost-state'
import { cn } from '@/lib/cn'
import { hueColor } from '@/lib/color-code'
import { formatMoney } from '@/lib/format'
import { computeStatChange } from '@/lib/stat-change'
import { PROFIT_FILTERS, PROFIT_SYSTEM_VIEWS, commissionWords, profitExportSheet, profitHref, profitStateFromParams, profitStatusText, profitTicker, profitTiles, visibleProfitRows, type ProfitRow, type ProfitTicker, type ProfitTile } from '@/lib/job-profit-tiles'
import { jobFixHref } from '@/lib/needs-fix'
import type { TickerMonthDays } from '@/lib/ticker-windows'

export type { ProfitRow }

const TRACKER_PATH = '/admin/job-profit-tracker'

const pct = (v: number | null) => (v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(1)}%`)
const money = (c: { getValue: () => unknown }) => formatMoney(Number(c.getValue()) || 0)
const KEEP_ON_VIEW = ['from', 'to', 'jstatus', 'source']
const R = { align: 'right' as const }
const HIDDEN = { desktop: 'hidden' as const }
/** A loss is red AND carries its minus sign (formatMoney writes it). */
const loss = (n: number | null) => (n != null && n < 0 ? 'text-red-800' : 'text-ink')

/** A day as written ("Oct 1, 2026"): a calendar day, so no time zone can move it. */
const day = (ymd: string | null | undefined) => {
  const [y, m, d] = (ymd ?? '').split('-').map(Number)
  return y && m && d ? `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${d}, ${y}` : '—'
}

const noProfit = (r: ProfitRow) => (r.costState === 'no_costs' || r.costState === 'no_price' ? COST_STATE_LABEL[r.costState] : '—')

function commissionLines(r: ProfitRow) {
  if (r.commission != null) return { main: formatMoney(r.commission), note: r.commissionNote }
  return { main: '—', note: r.commissionUnrecorded ? 'Paid outside, not recorded' : r.commissionNote }
}

/** "Unreviewed" cost lines. Only someone who may approve them gets the link to where that is done. */
function Unreviewed({ row, canApprove }: { row: ProfitRow; canApprove: boolean }) {
  if (!row.unreviewed) return null
  return (
    <span className="ml-1 inline-block rounded-full bg-amber-100 px-1.5 py-0.5 text-ui-sm font-semibold text-ink" title={canApprove ? 'Includes a cost line nobody has approved yet. Opens the line on the job, where you can approve it.' : 'Includes a cost line an admin has not reviewed yet — numbers below may change'}>
      {canApprove ? <Link href={jobFixHref(row.id, 'unreviewed_costs')} className="-my-3 inline-flex min-h-tap min-w-tap items-center justify-center underline underline-offset-2">unreviewed</Link> : 'unreviewed'}
    </span>
  )
}

/** Two sort orders live in the one Job column: by number, and by customer. */
function jobHeader(table: any) {
  return (
    <span className="flex gap-3 pl-9">
      {([['job', 'Job'], ['customer', 'Customer']] as const).map(([id, label]) => {
        const col = table.getColumn(id)
        const sorted = col.getIsSorted()
        return (
          <button key={id} type="button" onClick={col.getToggleSortingHandler()} className="inline-flex min-h-tap items-center gap-1 font-semibold">
            {label}
            {sorted ? <span aria-label={sorted === 'asc' ? 'sorted up' : 'sorted down'}>{sorted === 'asc' ? '▲' : '▼'}</span> : null}
          </button>
        )
      })}
    </span>
  )
}

/**
 * Columns. The computer draws Job, Contract, Expenses, Commission, Profit, Margin, Status. The rest stay as columns nobody sees on a
 * computer, so search finds the same words and a saved view that sorts by one of them still does.
 */
function buildColumns(canApprove: boolean): ColumnDef<ProfitRow, any>[] {
  return [
  {
    id: 'job',
    header: 'Job',
    accessorFn: (r) => r.jobNumber,
    sortingFn: 'alphanumeric',
    cell: (c) => {
      const r = c.row.original
      return (
        <span className="block min-w-[11rem] max-w-[22rem] break-words">
          <span className="block font-semibold">{r.customerName || r.jobNumber}</span>
          <span className="block text-ui-sm text-ink">
            {/* One tap to the job; the rest of the row opens its details. The margins keep a 44px link from making the row taller; with a mouse the link is only its own words, so a click on the name opens the details. */}
            <Link href={`/ops/jobs/${r.id}`} aria-label={`Open job ${r.jobNumber}`} className="-my-3 inline-flex min-h-tap items-center [@media(pointer:fine)]:my-0 [@media(pointer:fine)]:min-h-0 whitespace-nowrap font-semibold underline underline-offset-2">{r.jobNumber}</Link>
            {r.address ? ` · ${r.address}` : ''}
          </span>
        </span>
      )
    },
    meta: { mobile: 'title', mobileCell: (r: ProfitRow) => r.customerName || r.jobNumber, stick: true, headerControls: jobHeader },
  },
  { id: 'where', header: 'Number and address', enableGlobalFilter: false, enableSorting: false, accessorFn: (r) => [r.jobNumber, r.address].filter(Boolean).join(' · '), meta: { ...HIDDEN, mobile: 'line' as const } },
  { id: 'customer', header: 'Customer', accessorFn: (r) => r.customerName, meta: HIDDEN },
  { id: 'address', header: 'Address', accessorFn: (r) => r.address ?? '', meta: HIDDEN },
  {
    accessorKey: 'saleAmount', enableGlobalFilter: false,
    header: 'Contract',
    cell: (c) => (
      <span>
        {formatMoney(Number(c.getValue()) || 0)}
        {c.row.original.billedSoFar ? <span className="block text-ui-sm text-ink">billed so far</span> : null}
        {c.row.original.notCollected ? <span className="block text-ui-sm text-ink">Not collected {formatMoney(c.row.original.notCollected)}</span> : null}
        {c.row.original.noPayments ? <span className="block text-ui-sm text-ink">No payments recorded</span> : null}
      </span>
    ),
    meta: R,
  },
  { accessorKey: 'financeCost', enableGlobalFilter: false, header: 'Finance costs', cell: money, meta: HIDDEN },
  { accessorKey: 'commissionBase', enableGlobalFilter: false, header: 'Commission base', cell: money, meta: HIDDEN },
  { accessorKey: 'materials', enableGlobalFilter: false, header: 'Materials', cell: money, meta: HIDDEN },
  { accessorKey: 'labor', enableGlobalFilter: false, header: 'Labor', cell: money, meta: HIDDEN },
  { accessorKey: 'misc', enableGlobalFilter: false, header: 'Misc', cell: money, meta: HIDDEN },
  {
    accessorKey: 'totalExpenses', enableGlobalFilter: false,
    header: 'Expenses',
    cell: (c) => (
      <span>
        {formatMoney(Number(c.getValue()) || 0)}
        {c.row.original.unreviewed ? <span className="block"><Unreviewed row={c.row.original} canApprove={canApprove} /></span> : null}
      </span>
    ),
    meta: R,
  },
  {
    accessorKey: 'commission', enableGlobalFilter: false,
    header: 'Commission',
    cell: (c) => {
      const { main, note } = commissionLines(c.row.original)
      return (
        <span title={note ?? (c.row.original.commission == null ? 'Payroll cannot price this job yet' : undefined)}>
          {main}
          {note ? <span className="block text-ui-sm text-ink">{note}</span> : null}
        </span>
      )
    },
    meta: R,
  },
  {
    accessorKey: 'grossProfit', enableGlobalFilter: false, header: 'Profit',
    cell: (c) => {
      const r = c.row.original
      if (r.grossProfit == null) return <span className="text-ui-sm">{noProfit(r)}</span>
      return <span className={cn('font-semibold', loss(r.grossProfit))}><span className="whitespace-nowrap">{formatMoney(r.grossProfit)}</span>{r.costState === 'running' ? <span className="block text-ui-sm font-normal text-ink">so far</span> : null}</span>
    },
    meta: {
      ...R,
      mobile: 'end' as const,
      mobileCell: (r: ProfitRow) =>
        r.grossProfit == null ? (
          <span className="block max-w-[7rem] text-ui-sm">{noProfit(r) === '—' ? 'No profit yet' : noProfit(r)}</span>
        ) : (
          <span className={cn('block', loss(r.grossProfit))}>
            <span className="block text-ui-sm font-normal text-ink">{r.costState === 'running' ? 'Profit so far' : 'Profit'}</span>
            <span className="block whitespace-nowrap">{formatMoney(r.grossProfit)}</span>
            <span className="block text-ui-sm font-semibold">{pct(r.grossPercent)}</span>
          </span>
        ),
    },
  },
  { accessorKey: 'grossPercent', enableGlobalFilter: false, header: 'Margin', cell: (c) => <span className={cn('whitespace-nowrap', loss(c.getValue() as number | null))}>{pct(c.getValue())}</span>, meta: R },
  { id: 'notes', header: 'Notes', accessorFn: (r) => r.notes ?? '', meta: HIDDEN },
  {
    id: 'money', header: 'Contract and expenses', enableGlobalFilter: false, enableSorting: false, accessorFn: (r) => r.saleAmount,
    meta: {
      ...HIDDEN,
      mobile: 'pill' as const,
      mobileCell: (r: ProfitRow) => (
        <span className="block w-full">
          Contract {formatMoney(r.saleAmount)}{r.billedSoFar ? ' billed so far' : ''} · Expenses {formatMoney(r.totalExpenses)}
          {/* No link here: the whole phone row is the button that opens the job's details, where the link is. */}
          <Unreviewed row={r} canApprove={false} />
          {r.notCollected ? <span className="block">Not collected {formatMoney(r.notCollected)}</span> : null}
          {r.noPayments ? <span className="block">No payments recorded</span> : null}
        </span>
      ),
    },
  },
  { id: 'status', accessorFn: profitStatusText, header: 'Status', cell: (c) => {
    const r = c.row.original
    return r.stage ? <span className="block min-w-[6rem]">{r.stage}{r.payment ? <span className="block text-ui-sm text-ink">{r.payment}</span> : null}</span> : r.status
  }, meta: { mobile: 'pill' as const, mobileCell: (r: ProfitRow) => (r.stage ? [r.stage, r.payment].filter(Boolean).join(' · ') : r.status) } },
  ]
}

/** One job, opened in place: everything the row leaves out, and the way to the job. */
function Breakdown({ row: r, canApprove }: { row: ProfitRow; canApprove: boolean }) {
  const commission = commissionLines(r)
  const items: Array<[string, React.ReactNode, string?]> = [
    // A computer row already says the address; the phone row cuts it off.
    ['Address', r.address ?? '—', 'sm:hidden'],
    ['Contract', `${formatMoney(r.saleAmount)}${r.billedSoFar ? ' billed so far' : ''}`],
    ['Materials', formatMoney(r.materials)],
    ['Labor', formatMoney(r.labor)],
    ['Misc', formatMoney(r.misc)],
    ['Expenses', formatMoney(r.totalExpenses)],
    ['Finance cost', formatMoney(r.financeCost)],
    ['Not collected', r.noPayments ? 'No payments recorded' : formatMoney(r.notCollected ?? 0)],
    ['Profit before commission', <span key="b" className={loss(r.profitBeforeCommission ?? null)}>{r.profitBeforeCommission == null ? noProfit(r) : formatMoney(r.profitBeforeCommission)}</span>],
    ['Commission', commission.note ? `${commission.main} (${commission.note})` : commission.main],
    ['Commission base', formatMoney(r.commissionBase)],
    ['Profit after commission', <span key="a" className={loss(r.grossProfit)}>{r.grossProfit == null ? noProfit(r) : `${formatMoney(r.grossProfit)}${r.costState === 'running' ? ' so far' : ''}`}</span>],
    ['Margin after commission', <span key="m" className={loss(r.grossPercent)}>{pct(r.grossPercent)}</span>],
    ['Sale date', day(r.saleDate)],
    ['Payment', r.payment ?? '—'],
  ]
  return (
    <div className="text-ink">
      <dl className="grid grid-cols-1 gap-x-8 sm:grid-cols-2 xl:grid-cols-3">
        {items.map(([label, value, only]) => (
          <div key={label} className={cn('flex items-baseline justify-between gap-3 border-b border-surface-line py-1.5 text-ui-sm', only)}>
            <dt>{label}</dt>
            <dd className="text-right font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {r.notes ? <p className="mt-2 whitespace-pre-wrap break-words text-ui-sm">Notes: {r.notes}</p> : null}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button asChild><Link href={`/ops/jobs/${r.id}`}>Open job</Link></Button>
        <Link href={`/ops/jobs/${r.id}?tab=money#job-costs-section`} className="inline-flex min-h-tap items-center text-ui-sm font-semibold underline underline-offset-2">Cost lines</Link>
        <Unreviewed row={r} canApprove={canApprove} />
      </div>
    </div>
  )
}

/** The arrow beside a number: this period against the one before (the words for both periods are said once, under the numbers). */
function Change({ tile }: { tile: ProfitTile }) {
  const change = tile.compare && tile.value !== null ? computeStatChange(tile.compare.current, tile.compare.previous, { lowerIsBetter: tile.compare.lowerIsBetter }) : null
  const points = tile.trend
  if (!change && !points) return null
  const dir = change ? change.dir : points!.dir
  // Margin points are a plain fact, as on every other tile: no red for a tenth of a point.
  const good = change ? change.good : null
  const text = change ? change.text : points!.text.replace(/ vs .*$/, '')
  return (
    // A phone has no room for arrows: the "This month so far" line says where things stand.
    <span data-testid="ticker-change" title={tile.compare?.vs ?? points?.text} className={cn('whitespace-nowrap text-ui-sm font-semibold max-sm:hidden', good === null ? 'text-ink' : good ? 'text-green-800' : 'text-red-800')}>
      {dir === 'up' ? '▲ ' : dir === 'down' ? '▼ ' : ''}{text}
      {good !== null ? <span className="sr-only left-0">{good ? ' (better)' : ' (worse)'}</span> : null}
    </span>
  )
}

const datesText = (chosen: Record<string, string>) => (chosen.from && chosen.to ? `${day(chosen.from)} to ${day(chosen.to)}` : chosen.from ? `From ${day(chosen.from)}` : chosen.to ? `Up to ${day(chosen.to)}` : 'All dates')

/** The filters and search that are on, in words, for the top of a file. */
const filterWords = (chosen: Record<string, string>, search: string) => [
  ...PROFIT_FILTERS.filter((f) => f.type !== 'date' && chosen[f.key]).map((f) => `${f.label}: ${f.options.find((o) => o.value === chosen[f.key])?.label ?? chosen[f.key]}`),
  ...(search.trim() ? [`Search: ${search.trim()}`] : []),
]

/** The one summary: Contract, Expenses, both profits and the margin, then the smaller money in two lines. */
function Summary({ tiles, ticker, chosen, search, capped, loaded }: { tiles: ProfitTile[]; ticker: ProfitTicker; chosen: Record<string, string>; search: string; capped: boolean; loaded: number }) {
  const by = (k: string) => tiles.find((t) => t.key === k)!
  const { listed } = ticker
  // Whole cents are noise on the small lines: "$4,480.00" reads "$4,480" (the big numbers keep theirs).
  const short = (v: unknown) => String(v).replace(/\.00$/, '')
  const dates = datesText(chosen)
  const words = filterWords(chosen, search)
  const figure = (k: string, className?: string, size = 'text-[1.25rem] leading-6 max-[359px]:text-[0.9375rem] sm:text-[1.75rem] sm:leading-9 lg:text-[1.5rem] min-[1400px]:text-[1.75rem]') => {
    const t = by(k)
    const value = t.value === null ? '—' : String(t.value)
    return (
      <div className={cn('min-w-0', className)} data-figure={k}>
        <p className="text-ui-sm font-medium text-ink">{t.label}</p>
        <p className={cn('whitespace-nowrap font-bold tabular-nums', size, value.startsWith('-') || t.tone === 'bad' ? 'text-red-800' : 'text-ink')} style={t.tone === 'warn' ? { color: hueColor('amber') } : undefined} data-tone={t.tone}>{value}</p>
        <Change tile={t} />
      </div>
    )
  }
  const month = [by('contract').month && `contract ${short(by('contract').month)}`, by('gross').month && `profit after commission ${short(by('gross').month)}`].filter(Boolean)
  const vs = tiles.find((t) => t.compare)?.compare?.vs
  return (
    <section aria-label="Job profit at a glance" className="look-card rounded-card border border-surface-line bg-surface px-4 py-2 text-ink shadow-card sm:px-6 sm:py-4">
      <p className="text-ui-sm font-semibold">
        {listed.count.toLocaleString('en-US')} {listed.count === 1 ? 'job' : 'jobs'} · {dates}
        {capped ? ` · newest ${loaded} jobs only, older ones are not in these numbers` : ''}
      </p>
      {/* Paper has no search box or chips: say what the list is narrowed to. */}
      {words.length > 0 ? <p className="hidden text-ui-sm print:block">{words.join(' · ')}</p> : null}
      <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 lg:grid-cols-[1fr_1fr_1.6fr_0.8fr] lg:gap-x-6">
        {figure('contract')}
        {figure('expenses')}
        <div className="contents lg:block">
          {figure('gross', 'order-1')}
          {/* The other profit, plainly, in the same place: it takes its own full line on a phone. */}
          <div data-figure="before" className="order-3 col-span-2 flex flex-wrap items-baseline gap-x-2">
            <span className="text-ui-sm font-medium">Profit before commission</span>
            <span className={cn('text-ui-lg font-bold tabular-nums', String(by('before').value).startsWith('-') && 'text-red-800')}>{by('before').value ?? '—'}</span>
            <Change tile={by('before')} />
          </div>
        </div>
        <Link href={by('margin').href!} aria-label={`Margin after commission ${by('margin').value}. Show jobs under 20%`} className="order-2 block min-h-tap rounded-ui focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          {figure('margin')}
        </Link>
      </div>
      <p className="mt-1 border-t border-surface-line pt-1 text-ui-sm leading-snug">
        {commissionWords(listed)} · Finance costs {short(by('finance').value)}
        {listed.notCollected > 0 ? ` · Not collected ${formatMoney(listed.notCollected)} (taken off profit)` : ''}
        {/* Why the two profits differ by more than commission: said on every width. */}
        {listed.beforeOnly > 0 ? ` · Profit after commission skips ${listed.beforeOnly} ${listed.beforeOnly === 1 ? 'job' : 'jobs'} with no commission recorded` : ''}
        {listed.soFar !== 0 ? <span className="max-sm:hidden"> · {formatMoney(listed.soFar)} of profit is from jobs still running</span> : null}
      </p>
      {month.length > 0 || vs ? (
        <p className="text-ui-sm leading-snug">
          {month.length > 0 ? `This month so far: ${month.join(', ')}. ` : ''}
          {vs ? <span className="max-sm:hidden">Arrows: {vs}.</span> : null}
        </p>
      ) : null}
    </section>
  )
}

/** What is missing, on one line. Each part filters the list to those jobs. */
function Missing({ totals, api, commissionError }: { totals: ProfitTicker['listed']; api: TableApi<ProfitRow>; commissionError: boolean }) {
  const jobs = (n: number) => `${n} ${n === 1 ? 'job' : 'jobs'}`
  const parts: Array<{ patch: Record<string, string>; text: string } | false> = [
    totals.noCosts > 0 && { patch: { costs: 'none' }, text: `${jobs(totals.noCosts)} ${totals.noCosts === 1 ? 'needs' : 'need'} costs` },
    // Payroll down: every unpaid job reads as unpriced, which is the outage and not something missing (the line above says so).
    !commissionError && totals.unpriced > 0 && { patch: { priced: 'unpriced' }, text: `${jobs(totals.unpriced)} ${totals.unpriced === 1 ? 'has' : 'have'} no commission recorded` },
    totals.noPrice > 0 && { patch: { costs: 'noprice' }, text: `${jobs(totals.noPrice)} ${totals.noPrice === 1 ? 'has' : 'have'} no price yet` },
  ]
  const shown = parts.flatMap((p) => (p ? [p] : []))
  if (shown.length === 0) return null
  return (
    <div role="group" aria-label="What is missing" className="flex items-stretch divide-x divide-amber-300 rounded-card border border-amber-300 bg-amber-50 text-ink">
      {shown.map((p) => (
        <button key={p.text} type="button" aria-pressed={api.selected(p.patch)} onClick={() => api.pick(p.patch)} className={cn('min-h-tap min-w-0 flex-1 px-3 py-1 text-left text-ui-sm font-semibold leading-tight underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:flex-none', api.selected(p.patch) && 'bg-amber-100')}>
          {p.text}
        </button>
      ))}
    </div>
  )
}

/** The three everyday choices. Dates, job status and source are kept; the other choices are cleared. */
const QUICK = [
  { label: 'All', patch: { costs: '', recon: '', priced: '', margin: '', status: '' } },
  { label: 'Missing costs', patch: { costs: 'none', recon: '', priced: '', margin: '', status: '' } },
  { label: 'Not paid in full', patch: { costs: '', recon: 'open', priced: '', margin: '', status: '' } },
]

/**
 * The job profit tracker: one summary, what is missing, ONE filter bar and the list. The summary is computed from the same rows and the
 * same bar state as the list (lib/job-profit-tiles.ts), so a number can never disagree with the rows under it.
 */
export default function JobProfitTable({
  rows,
  month,
  oldestLoaded = null,
  capped = false,
  commissionError = false,
  canApprove = false,
  canExport = false,
  company = null,
  initialFilters,
  initialSearch = '',
}: {
  rows: ProfitRow[]
  month?: TickerMonthDays
  /** Set only when the loader hit its cap: the oldest sale date it holds. */
  oldestLoaded?: string | null
  capped?: boolean
  commissionError?: boolean
  /** The viewer may approve cost lines (payroll admin): the unreviewed badge becomes a link to the first cost line waiting. */
  canApprove?: boolean
  /** reports:export, answered by the server: Excel and CSV. */
  canExport?: boolean
  company?: string | null
  initialFilters?: Record<string, string>
  initialSearch?: string
}) {
  // The bar lives in the address, so Back from a job finds the list as it was (the props are then the first load's, out of date).
  const [start] = React.useState(() => {
    if (typeof window === 'undefined' || window.location.pathname !== TRACKER_PATH) return { filters: initialFilters ?? {}, search: initialSearch }
    return profitStateFromParams(Object.fromEntries(new URLSearchParams(window.location.search)))
  })
  const [bar, setBar] = React.useState<{ chosen: Record<string, string>; search: string }>({ chosen: start.filters, search: start.search })
  const onState = React.useCallback((s: ViewState) => {
    setBar({ chosen: s.filters ?? {}, search: s.search })
    if (window.location.pathname !== TRACKER_PATH) return
    const next = profitHref(TRACKER_PATH, s.filters ?? {}, {}, s.search)
    // Safari refuses more than 100 of these in 30 seconds (fast typing in the search box): the next one catches up.
    try {
      if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, '', next)
    } catch {}
  }, [])
  const m = React.useMemo<TickerMonthDays>(() => month ?? { monthStart: '9999-01-01', today: '9999-01-01', prevStart: '9999-01-01', prevEnd: '9999-01-01' }, [month])
  const ticker = React.useMemo(() => profitTicker(rows, bar.chosen, bar.search, m, oldestLoaded, commissionError), [rows, bar, m, oldestLoaded, commissionError])
  const tiles = React.useMemo(() => profitTiles(ticker, bar.chosen, bar.search), [ticker, bar.chosen, bar.search])
  const unrecorded = ticker.listed.unrecorded
  // Only the rows on screen: the note shows when a listed cancelled job has no paid commission.
  const cancelledUnpaid = React.useMemo(() => visibleProfitRows(rows, bar.chosen, bar.search).some((r) => r.jobStatus === 'cancelled' && r.commission == null), [rows, bar])

  const columns = React.useMemo(() => buildColumns(canApprove), [canApprove])
  const list = React.useRef<{ rows: () => ProfitRow[]; showAll: () => void } | null>(null)
  const sheet = () =>
    profitExportSheet(list.current?.rows() ?? [], {
      file: `Job profit ${month ? month.today : ''}`.trim(),
      company,
      dates: datesText(bar.chosen),
      filters: filterWords(bar.chosen, bar.search),
      notes: [
        commissionError ? 'Payroll could not be reached: jobs not paid yet show no commission or profit after commission.' : null,
        ticker.listed.beforeOnly > 0 ? `Profit after commission and margin leave out ${ticker.listed.beforeOnly} ${ticker.listed.beforeOnly === 1 ? 'job' : 'jobs'} with no commission recorded.` : null,
        ticker.listed.noCosts > 0 ? `${ticker.listed.noCosts} ${ticker.listed.noCosts === 1 ? 'job has' : 'jobs have'} no costs entered and no profit.` : null,
        capped ? `Only the newest ${rows.length} jobs are loaded.` : null,
      ],
    })
  // A long list is drawn a window at a time: draw it all before the printer reads the page.
  const print = () => {
    flushSync(() => list.current?.showAll())
    window.print()
  }

  return (
    <div className="flex flex-col gap-3">
      {/* The page's header. Its buttons go on the right: they belong here because only here knows which jobs the filters show. */}
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="look-h1 text-ui-title text-ink">Job Profit Tracker</h1>
        <div className="print:hidden">
          <ExportMenu canExport={canExport} sheet={sheet} print={print} />
        </div>
      </header>

      {commissionError && (
        <p className="text-sm font-semibold" style={{ color: 'rgb(var(--p-hex-text-7f1d1d, 127 29 29))' }}>
          Payroll could not be reached, so jobs that are not paid yet show no commission or profit after commission. Try again in a minute.
        </p>
      )}

      {/* Company financials: this whole page is behind reports:financials. */}
      <DataTable
        columns={columns}
        stickyHeader
        dense
        sortHints
        data={rows}
        tableKey="job_profit"
        getRowId={(r) => r.id}
        searchPlaceholder="Search jobs"
        filters={PROFIT_FILTERS}
        filterChips
        systemViews={PROFIT_SYSTEM_VIEWS}
        initialFilters={start.filters}
        initialSearch={start.search}
        onStateChange={onState}
        keepFilterKeys={KEEP_ON_VIEW}
        noun={['job', 'jobs']}
        rowName={(r) => r.customerName || r.jobNumber}
        // A phone row is a button to its details, so the one-tap way to the job sits beside it (a computer has it on the job number).
        rowActionsOnPhone
        rowActions={(r) => <Link href={`/ops/jobs/${r.id}`} aria-label={`Open job ${r.jobNumber}`} className="inline-flex min-h-tap min-w-tap items-center justify-center text-ui-sm font-semibold underline underline-offset-2">Job</Link>}
        listRef={list}
        expandRow={(r) => <Breakdown row={r} canApprove={canApprove} />}
        above={() => <Summary tiles={tiles} ticker={ticker} chosen={bar.chosen} search={bar.search} capped={capped} loaded={rows.length} />}
        below={(api) => (
          <div className="flex flex-col gap-3 print:hidden">
            <div role="group" aria-label="Quick choices" className="flex flex-wrap gap-2">
              {QUICK.map((q) => <Chip key={q.label} on={api.selected(q.patch)} onClick={() => api.pick(q.patch)}>{q.label}</Chip>)}
            </div>
            <Missing totals={ticker.listed} api={api} commissionError={commissionError} />
          </div>
        )}
        empty={{ title: 'No jobs match', body: 'Change the dates or filters above.' }}
      />

      <details className="look-card rounded-card border border-surface-line bg-surface px-4 text-ink print:hidden">
        <summary className="flex min-h-tap cursor-pointer items-center text-ui-sm font-semibold">How this is counted</summary>
        <div className="flex max-w-3xl flex-col gap-2 pb-3 text-ui-sm">
          <p>Read-only. Commission is what payroll paid, or will pay, on each job; costs come from the job cost list.</p>
          <p>Profit before commission is the contract, less expenses, finance costs and money not collected. It is the same figure Reports shows for these jobs (Profit before commission, plus the same so far on running jobs). Profit after commission also takes off commission, and margin after commission is that profit as a share of those jobs&apos; contracts.</p>
          <p>A job with no costs entered yet has no profit, so it is left out of both profits and the margin{ticker.listed.noCosts > 0 ? ` (now ${ticker.listed.noCosts} of ${ticker.listed.count}, ${formatMoney(ticker.listed.noCostsSold)} sold)` : ''}. So is a job with costs and no price yet.</p>
          <p>A job with no commission recorded because payroll has not priced it (no sale price or nobody credited) is left out of commission and of profit after commission.</p>
          <p>
            A job paid outside the CRM with no amount recorded has no commission figure{unrecorded > 0 ? ` (now ${unrecorded})` : ''}. An owner can record the payments, or that no commission was paid, on the job page.
          </p>
          {cancelledUnpaid && <p>Cancelled jobs are never priced by payroll: a commission shows only where one was already paid.</p>}
          <p>Commission counts every listed job, including ones with no profit yet. The line under the numbers says how much that is, because it is not part of the gap between the two profits.</p>
        </div>
      </details>
    </div>
  )
}
