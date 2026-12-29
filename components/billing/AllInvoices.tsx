'use client'

import * as React from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { MoreHorizontal } from 'lucide-react'

import BatchDetailDialog from '@/components/billing/BatchDetailDialog'
import BillFinishedJobsSheet from '@/components/billing/BillFinishedJobsSheet'
import InvoiceDetailModal from '@/components/ops/InvoiceDetailModal'
import { Badge, Button } from '@/components/ui'
import { LoadFailed } from '@/components/ui/empty-state'
import { MoreMenu } from '@/components/ui/more-menu'
import { DataTable, useNarrow, type TableFilter, type TableView, type ViewState } from '@/components/ui/data-table'
import { formatDate, formatDateShort } from '@/lib/format'
import {
  INVOICE_PERIOD_FILTERS,
  INVOICE_STATUS_FILTERS,
  invoicePeriodOf,
  invoiceSearchText,
  invoiceStanding,
  invoiceStandingLabel,
} from '@/lib/invoice-list'
import { formatCurrency } from '@/lib/job-payments'
import type { InvoiceListRow } from '@/lib/service-billing-db'

const TONE = { overdue: 'danger', open: 'info', paid: 'success', draft: 'neutral', void: 'neutral' } as const

type Load = { rows: InvoiceListRow[]; capped: boolean; today: string; canExport: boolean; fullHistory?: boolean; masterInvoices?: boolean }

const UNPAID_VIEWS: TableView[] = [
  { id: 'sys-unpaid', name: 'All unpaid', state: { sorting: [{ id: 'due', desc: false }], search: '', filters: {} } },
  { id: 'sys-overdue', name: 'Overdue', state: { sorting: [{ id: 'due', desc: false }], search: '', filters: { status: 'overdue' } } },
]

const SYSTEM_VIEWS: TableView[] = [
  { id: 'sys-overdue', name: 'Overdue', state: { sorting: [{ id: 'due', desc: false }], search: '', filters: { status: 'overdue' } } },
  { id: 'sys-open', name: 'Open', state: { sorting: [{ id: 'due', desc: false }], search: '', filters: { status: 'open' } } },
  { id: 'sys-month', name: 'This month', state: { sorting: [], search: '', filters: { period: 'this_month' } } },
]

/**
 * Billing → All invoices: every invoice (job and service, any status) on the shared DataTable — search, status / period /
 * customer filters, saved views — and a CSV of what's on screen for people who may export financials. A row opens the
 * invoice itself (lines, payments, void), not the print page. Data: GET /api/invoices (owed and late are computed once, server side).
 * The Unpaid tab is this same list asking the server for only what is still owed (`show`).
 */
export default function AllInvoices({ show }: { /** 'unpaid' = the Unpaid tab; 'overdue' = that tab opened on its overdue view. */ show?: 'unpaid' | 'overdue' }) {
  const [status, setStatus] = React.useState('')
  const phone = useNarrow()
  const [data, setData] = React.useState<Load | null>(null)
  const [error, setError] = React.useState(false)
  const [openId, setOpenId] = React.useState<string | null>(null)
  const [openBatch, setOpenBatch] = React.useState<string | null>(null)
  const [billSheet, setBillSheet] = React.useState(false)
  const state = React.useRef<ViewState>({ sorting: [], search: '', filters: {} })

  // A row is a real link (?invoice=), so opening it in a new tab lands on the invoice too.
  React.useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('invoice')
    if (id) setOpenId(id)
  }, [])

  const load = React.useCallback(async () => {
    const res = await fetch(show ? '/api/invoices?show=unpaid' : '/api/invoices', { cache: 'no-store' }).catch(() => null)
    if (!res || !res.ok) return setError(true)
    setError(false)
    setData((await res.json()) as Load)
  }, [show])
  React.useEffect(() => {
    void load()
  }, [load])

  const today = data?.today ?? ''
  const rows = React.useMemo(() => data?.rows ?? [], [data])
  // Someone without reports:financials sees open invoices only (no paid / draft / void history): the same people, the same numbers as the Unpaid list.
  const filters = React.useMemo<TableFilter<InvoiceListRow>[]>(() => {
    const customers = new Map<string, string>()
    for (const r of rows) if (r.customerId) customers.set(r.customerId, r.customerName)
    return [
      { key: 'status', label: 'Status', more: true, options: show || data?.fullHistory === false ? INVOICE_STATUS_FILTERS.filter((o) => o.value === 'overdue' || o.value === 'open') : INVOICE_STATUS_FILTERS, accessor: (r) => invoiceStanding(r) },
      { key: 'period', label: 'Issued', more: true, options: INVOICE_PERIOD_FILTERS, accessor: (r) => (today ? invoicePeriodOf(r, today) : '') },
      {
        key: 'customer',
        label: 'Customer',
        more: true,
        options: Array.from(customers, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)).slice(0, 300),
        accessor: (r) => r.customerId,
      },
    ]
  }, [rows, today, data?.fullHistory, show])

  const columns = React.useMemo<ColumnDef<InvoiceListRow, any>[]>(() => {
    const where = (r: InvoiceListRow) => [r.billedTo ? `Billed to ${r.billedTo}` : '', r.jobNumber ? `Job ${r.jobNumber}` : '', r.customerPo ? `PO ${r.customerPo}` : ''].filter(Boolean).join(' · ')
    // The master invoice it is grouped under (companies that use them): a second line, not a column of dashes.
    const master = (r: InvoiceListRow) =>
      data?.masterInvoices && r.batchId && r.batchNumber ? (
        // A 20px line that is still a 44px tap: the negative margin gives the extra height back.
        <button type="button" className="relative z-10 -my-3 inline-flex h-11 items-center self-start text-left text-ui-sm font-semibold underline" onClick={() => setOpenBatch(r.batchId)}>Master {r.batchNumber}</button>
      ) : null
    const pill = (r: InvoiceListRow) => <Badge tone={TONE[invoiceStanding(r)]} className="whitespace-nowrap">{invoiceStandingLabel(r)}</Badge>
    const money = (v: number) => <span className="whitespace-nowrap">{formatCurrency(v)}</span>
    return [
      {
        id: 'invoice',
        header: 'Invoice',
        accessorFn: (r) => invoiceSearchText(r), // the only searchable column: the CSV's search uses the same text
        cell: ({ row }) => <span className="whitespace-nowrap font-semibold">{row.original.invoiceNumber}</span>,
        meta: { mobile: 'hide' },
      },
      {
        id: 'customer',
        header: 'Customer',
        enableGlobalFilter: false,
        accessorFn: (r) => r.customerName,
        cell: ({ row }) => (
          <span className="block min-w-[14rem]">
            {row.original.customerName}
            {where(row.original) ? <span className="block text-ui-sm">{where(row.original)}</span> : null}
            {master(row.original) ? <span className="flex">{master(row.original)}</span> : null}
          </span>
        ),
        meta: { mobile: 'title', mobileCell: (r: InvoiceListRow) => <>{r.customerName}{where(r) ? <span className="block text-ui-sm font-normal">{where(r)}</span> : null}</> },
      },
      { id: 'issued', header: 'Issued', enableGlobalFilter: false, accessorFn: (r) => r.issuedAt ?? r.createdAt, cell: ({ row }) => <span className="whitespace-nowrap">{row.original.issuedAt ? formatDate(row.original.issuedAt) : '—'}</span>, meta: { desktop: 'wide' } },
      { id: 'due', header: 'Due', enableGlobalFilter: false, accessorFn: (r) => r.dueAt ?? '9999', cell: ({ row }) => <span className="whitespace-nowrap">{row.original.dueAt ? formatDate(row.original.dueAt) : '—'}</span> },
      {
        id: 'status',
        header: 'Status',
        enableGlobalFilter: false,
        accessorFn: (r) => invoiceStanding(r),
        cell: ({ row }) => pill(row.original),
        meta: { mobile: 'pill', mobileCell: (r: InvoiceListRow) => <><span className="whitespace-nowrap font-semibold">{r.invoiceNumber}</span>{invoiceStanding(r) === 'open' && r.dueAt ? <Badge tone="info" className="whitespace-nowrap">Due {formatDateShort(r.dueAt)}</Badge> : invoiceStanding(r) === 'overdue' ? <Badge tone="danger" className="whitespace-nowrap">{r.daysOverdue} day{r.daysOverdue === 1 ? '' : 's'} late</Badge> : pill(r)}</> },
      },
      {
        id: 'total',
        header: 'Total',
        enableGlobalFilter: false,
        accessorFn: (r) => r.totalCents,
        cell: ({ row }) => money(row.original.totalCents),
        // A phone shows one amount: what is owed ("left" when part of it is paid), or the total when nothing is.
        meta: { align: 'right', mobile: 'end', mobileCell: (r: InvoiceListRow) => (r.balanceCents > 0 && r.balanceCents < r.totalCents ? <span className="whitespace-nowrap">{formatCurrency(r.balanceCents)}<span className="block text-ui-sm font-normal">left</span></span> : money(r.balanceCents > 0 ? r.balanceCents : r.totalCents)) },
      },
      { id: 'owed', header: 'Owed', enableGlobalFilter: false, accessorFn: (r) => r.balanceCents, cell: ({ row }) => (row.original.balanceCents > 0 ? money(row.original.balanceCents) : '—'), meta: { align: 'right' } },
      // Phone only: the master invoice can't sit inside the row's own link, so it gets a line under it.
      ...(data?.masterInvoices ? [{ id: 'master', header: 'Master', enableGlobalFilter: false, enableSorting: false, accessorFn: (r: InvoiceListRow) => r.batchNumber ?? '', cell: ({ row }: { row: { original: InvoiceListRow } }) => { const line = master(row.original); return line ? <span className="-mt-2 flex">{line}</span> : null }, meta: { mobile: 'below' as const, desktop: 'hidden' as const } }] : []),
    ]
  }, [data?.masterInvoices])

  function exportCsv() {
    const f = state.current.filters ?? {}
    const p = new URLSearchParams()
    if (show) p.set('show', 'unpaid')
    for (const k of ['status', 'period', 'customer'] as const) if (f[k]) p.set(k, f[k])
    if (state.current.search.trim()) p.set('q', state.current.search.trim())
    window.location.assign(`/api/invoices/export?${p.toString()}`)
  }

  const csv = !!data?.canExport && rows.length > 0
  // Says why nothing is listed: none at all, none overdue, or just none for these filters.
  const empty = status === 'overdue' && !rows.some((r) => invoiceStanding(r) === 'overdue')
    ? { title: 'Nothing is overdue.' }
    : rows.length > 0 ? { title: 'No invoices match', body: 'Change the search or filters.' }
      : show ? { title: 'No unpaid invoices.' } : { title: 'No invoices yet', body: 'Invoices you make appear here.' }

  if (error) return <LoadFailed what="invoices" onRetry={() => void load()} />
  return (
    <>
      <DataTable
        rowFix={(r) => (invoiceStanding(r) === 'overdue' ? 'count:overdue-invoices' : undefined)}
        columns={columns}
        data={rows}
        loading={!data}
        tableKey={show ? 'unpaid-invoices' : 'all-invoices'}
        getRowId={(r) => r.id}
        getRowHref={(r) => (show ? `/billing?invoice=${r.id}` : `/billing?view=all&invoice=${r.id}`)}
        onRowOpen={(r) => setOpenId(r.id)}
        noun={['invoice', 'invoices']}
        key={show ?? 'all'}
        defaultViewId={show === 'overdue' ? 'sys-overdue' : show ? 'sys-unpaid' : undefined}
        filters={filters}
        systemViews={show ? UNPAID_VIEWS : SYSTEM_VIEWS}
        initialSorting={[]}
        searchPlaceholder={phone ? 'Search' : 'Number, customer or PO'}
        empty={empty}
        onStateChange={(s) => {
          state.current = s
          setStatus(s.filters?.status ?? '')
        }}
        toolbar={
          <>
            {data?.masterInvoices ? <Button size="sm" variant="secondary" className="max-sm:hidden" onClick={() => setBillSheet(true)}>Bill finished jobs</Button> : null}
            {csv ? <Button variant="secondary" size="sm" className="max-sm:hidden" onClick={exportCsv}>Download CSV</Button> : null}
            {data?.masterInvoices || csv ? (
              <span className="sm:hidden">
                <MoreMenu label="More invoice actions" phoneIcon={<MoreHorizontal aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />} items={[...(data?.masterInvoices ? [{ key: 'bill', label: 'Bill finished jobs', onSelect: () => setBillSheet(true) }] : []), ...(csv ? [{ key: 'csv', label: 'Download CSV', onSelect: exportCsv }] : [])]} />
              </span>
            ) : null}
          </>
        }
      />
      {data?.capped ? <p className="mt-2 text-ui-sm text-ink">{show ? 'Showing the oldest 5,000 unpaid invoices.' : 'Showing the newest 2,000 invoices and every older unpaid one.'}</p> : null}
      {billSheet ? (
        <BillFinishedJobsSheet
          onClose={() => setBillSheet(false)}
          onCreated={(id) => {
            setBillSheet(false)
            setOpenBatch(id)
            void load()
          }}
        />
      ) : null}
      {openBatch ? (
        <BatchDetailDialog
          batchId={openBatch}
          onClose={() => {
            setOpenBatch(null)
            void load()
          }}
        />
      ) : null}
      {openId ? (
        <InvoiceDetailModal
          invoiceId={openId}
          onClose={() => {
            setOpenId(null)
            void load()
          }}
        />
      ) : null}
    </>
  )
}
