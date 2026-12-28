'use client'

import Link from 'next/link'
import * as React from 'react'
import type { ColumnDef } from '@tanstack/react-table'

import { DataTable, type ViewState } from '@/components/ui/data-table'
import { StatTiles } from '@/components/ui/stat-tiles'
import { COST_STATE_LABEL } from '@/lib/job-cost-state'
import { formatMoney } from '@/lib/format'
import { PROFIT_FILTERS, PROFIT_SYSTEM_VIEWS, profitStatusText, profitTicker, profitTiles, visibleProfitRows, type ProfitRow } from '@/lib/job-profit-tiles'
import type { TickerMonthDays } from '@/lib/ticker-windows'

export type { ProfitRow }

const pct = (v: number | null) => (v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(2)}%`)
const money = (c: { getValue: () => unknown }) => formatMoney(Number(c.getValue()) || 0)
const KEEP_ON_VIEW = ['from', 'to', 'jstatus', 'source']
const R = { align: 'right' as const }

/** `canApprove`: the viewer may review cost lines, so the "unreviewed" badge links to where that money is approved (the job page's Costs section). */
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
        <span>
          {/* A phone card is named by the whole customer name; the table has its own Customer column, so there this is the job number. */}
          <Link href={`/ops/jobs/${r.id}`} className="inline-flex min-h-tap items-center font-semibold underline-offset-2 hover:underline">
            <span className="whitespace-normal break-words sm:hidden">{r.customerName || r.jobNumber}</span>
            <span className="whitespace-nowrap max-sm:hidden">{r.jobNumber}</span>
          </Link>
          {r.customerName ? <span className="block text-ui-sm text-ink-muted sm:hidden">{r.jobNumber}</span> : null}
        </span>
      )
    },
    meta: { mobile: 'title' },
  },
  { id: 'customer', header: 'Customer', accessorFn: (r) => r.customerName, meta: { mobile: 'hide' as const } },
  { id: 'address', header: 'Address', accessorFn: (r) => r.address ?? '', cell: (c) => <span className="block max-w-[16rem] truncate">{(c.getValue() as string) || '—'}</span> },
  {
    accessorKey: 'saleAmount', enableGlobalFilter: false,
    header: 'Contract',
    cell: (c) => (
      <span>
        {formatMoney(Number(c.getValue()) || 0)}
        {c.row.original.billedSoFar ? <span className="block text-ui-sm text-ink">billed so far</span> : null}
        {c.row.original.notCollected ? <span className="block whitespace-nowrap text-ui-sm text-ink">Not collected {formatMoney(c.row.original.notCollected)}</span> : null}
        {c.row.original.noPayments ? <span className="block whitespace-nowrap text-ui-sm text-ink">No payments recorded</span> : null}
      </span>
    ),
    meta: R,
  },
  { accessorKey: 'financeCost', enableGlobalFilter: false, header: 'Finance costs', cell: money, meta: { ...R, mobile: 'hide' as const } },
  { accessorKey: 'commissionBase', enableGlobalFilter: false, header: 'Commission base', cell: money, meta: { ...R, mobile: 'hide' as const } },
  { accessorKey: 'materials', enableGlobalFilter: false, header: 'Materials', cell: money, meta: { ...R, mobile: 'hide' as const } },
  { accessorKey: 'labor', enableGlobalFilter: false, header: 'Labor', cell: money, meta: { ...R, mobile: 'hide' as const } },
  { accessorKey: 'misc', enableGlobalFilter: false, header: 'Misc', cell: money, meta: { ...R, mobile: 'hide' as const } },
  {
    accessorKey: 'totalExpenses', enableGlobalFilter: false,
    header: 'Total expenses',
    cell: (c) => (
      <span>
        {formatMoney(Number(c.getValue()) || 0)}
        {c.row.original.unreviewed ? (
          <span className="ml-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-ui-sm font-semibold text-ink" title={canApprove ? 'Includes a cost line nobody has approved yet. Opens this job\'s costs, where you can approve it.' : 'Includes a cost line an admin has not reviewed yet — numbers below may change'}>
            {canApprove ? <Link href={`/ops/jobs/${c.row.original.id}#job-costs-section`} className="underline underline-offset-2">unreviewed</Link> : 'unreviewed'}
          </span>
        ) : null}
      </span>
    ),
    meta: R,
  },
  {
    accessorKey: 'commission', enableGlobalFilter: false,
    header: 'Commission',
    cell: (c) => {
      const r = c.row.original
      return r.commission == null ? (
        r.commissionNote ? (
          <span title={r.commissionNote}>—<span className="block whitespace-nowrap text-ui-sm text-ink">{r.commissionUnrecorded ? 'Paid outside, not recorded' : r.commissionNote}</span></span>
        ) : (
          <span title="Payroll cannot price this job yet">—</span>
        )
      ) : (
        <span>
          {formatMoney(r.commission)}
          {r.commissionNote ? <span className="block text-ui-sm text-ink">{r.commissionNote}</span> : null}
        </span>
      )
    },
    meta: R,
  },
  { accessorKey: 'grossProfit', enableGlobalFilter: false, header: 'Gross profit', cell: (c) => {
    const state = c.row.original.costState
    if (c.getValue() == null) return state === 'no_costs' || state === 'no_price' ? COST_STATE_LABEL[state] : '—'
    return <span>{formatMoney(Number(c.getValue()))}{state === 'running' ? <span className="block text-ui-sm text-ink">so far</span> : null}</span>
  }, meta: R },
  { accessorKey: 'grossPercent', enableGlobalFilter: false, header: 'GP %', cell: (c) => pct(c.getValue()), meta: R },
  { id: 'notes', header: 'Notes', accessorFn: (r) => r.notes ?? '', cell: (c) => <span className="block max-w-[14rem] truncate" title={(c.getValue() as string) || undefined}>{(c.getValue() as string) || '—'}</span>, meta: { mobile: 'hide' as const } },
  { id: 'status', accessorFn: profitStatusText, header: 'Status', cell: (c) => {
    const r = c.row.original
    return r.stage ? <span>{r.stage}{r.payment ? <span className="block text-ui-sm text-ink">{r.payment}</span> : null}</span> : r.status
  } },
  ]
}

/**
 * The job profit tracker's tiles + ONE filter bar + list. The tiles are computed from the same rows and the same bar state as the list
 * (lib/job-profit-tiles.ts), so a tile can never disagree with the rows under it; the change line is the earlier equal period of those rows.
 */
export default function JobProfitTable({
  rows,
  month,
  oldestLoaded = null,
  capped = false,
  commissionError = false,
  canApprove = false,
  initialFilters,
  initialSearch = '',
}: {
  rows: ProfitRow[]
  month?: TickerMonthDays
  /** Set only when the loader hit its cap: the oldest sale date it holds. */
  oldestLoaded?: string | null
  capped?: boolean
  commissionError?: boolean
  /** The viewer may approve cost lines (payroll admin): the unreviewed badge becomes a link to the job's Costs section. */
  canApprove?: boolean
  initialFilters?: Record<string, string>
  initialSearch?: string
}) {
  const [bar, setBar] = React.useState<{ chosen: Record<string, string>; search: string }>({ chosen: initialFilters ?? {}, search: initialSearch })
  const onState = React.useCallback((s: ViewState) => setBar({ chosen: s.filters ?? {}, search: s.search }), [])
  const m = React.useMemo<TickerMonthDays>(() => month ?? { monthStart: '9999-01-01', today: '9999-01-01', prevStart: '9999-01-01', prevEnd: '9999-01-01' }, [month])
  const ticker = React.useMemo(() => profitTicker(rows, bar.chosen, bar.search, m, oldestLoaded, commissionError), [rows, bar, m, oldestLoaded, commissionError])
  const tiles = React.useMemo(() => profitTiles(ticker, bar.chosen, bar.search), [ticker, bar.chosen, bar.search])
  const unrecorded = ticker.listed.unrecorded
  const unpriced = ticker.listed.unpriced - unrecorded
  // Only the rows on screen: the note shows when a listed cancelled job has no paid commission.
  const cancelledUnpaid = React.useMemo(() => visibleProfitRows(rows, bar.chosen, bar.search).some((r) => r.jobStatus === 'cancelled' && r.commission == null), [rows, bar])

  const columns = React.useMemo(() => buildColumns(canApprove), [canApprove])

  return (
    <>
      {/* The ONE tile row (the kit). Company financials: this whole page is behind reports:financials. */}
      <section aria-label="Job profit at a glance" className="mb-6">
        <StatTiles className="sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6" tiles={tiles} />
      </section>

      {commissionError && (
        <p className="mb-4 text-sm font-semibold" style={{ color: 'rgb(var(--p-hex-text-7f1d1d, 127 29 29))' }}>
          Payroll could not be reached, so jobs that are not paid yet show no commission or profit. Try again in a minute.
        </p>
      )}
      {unpriced > 0 && (
        <p className="mb-4 text-sm text-gray-900">
          {unpriced} {unpriced === 1 ? 'job is' : 'jobs are'} not priced by payroll yet (no sale price or nobody credited), so {unpriced === 1 ? 'it is' : 'they are'} left out of commission and profit.
        </p>
      )}
      {unrecorded > 0 && (
        <p className="mb-4 text-sm text-gray-900">
          {unrecorded} {unrecorded === 1 ? 'job was' : 'jobs were'} paid outside the CRM with no amount recorded, so {unrecorded === 1 ? 'it is' : 'they are'} left out of commission and profit. An owner can record the payments, or that no commission was paid, on the job page.
        </p>
      )}
      {ticker.listed.noCosts > 0 && (
        <p className="mb-4 text-sm text-gray-900">
          {ticker.listed.noCosts} of {ticker.listed.count} {ticker.listed.count === 1 ? 'job has' : 'jobs have'} no costs entered yet ({formatMoney(ticker.listed.noCostsSold)} sold), so {ticker.listed.noCosts === 1 ? 'it is' : 'they are'} left out of gross profit and margin.
        </p>
      )}
      {cancelledUnpaid && <p className="mb-4 text-sm text-gray-900">Cancelled jobs are never priced by payroll: a commission shows only where one was already paid.</p>}
      {capped && <p className="mb-4 text-sm text-gray-900">Showing the newest {rows.length} jobs. Older jobs are not in these numbers.</p>}

      <DataTable
        columns={columns}
        stickyHeader
        data={rows}
        tableKey="job_profit"
        getRowId={(r) => r.id}
        searchPlaceholder="Search customer, job number or address"
        filters={PROFIT_FILTERS}
        systemViews={PROFIT_SYSTEM_VIEWS}
        initialFilters={initialFilters}
        initialSearch={initialSearch}
        onStateChange={onState}
        keepFilterKeys={KEEP_ON_VIEW}
        empty={{ title: 'No jobs match', body: 'Change the dates or filters above.' }}
      />
    </>
  )
}
