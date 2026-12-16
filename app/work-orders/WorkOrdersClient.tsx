'use client'

import * as React from 'react'
import Link from 'next/link'
import type { ColumnDef } from '@tanstack/react-table'

import Nav from '@/components/Nav'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { StatusPill } from '@/components/ui/badge'
import { DataTable, type TableFilter, type TableView } from '@/components/ui/data-table'
import { StatTiles } from '@/components/ui/stat-tiles'
import { formatDate } from '@/lib/format'
import type { TickerWindows } from '@/lib/ticker-windows'
import { computeWorkOrderStats, woDoneSoFar, woNewSoFar, workOrderTiles } from '@/lib/work-order-tiles'
import { rolledLabel } from '@/lib/work-order-rolls'

interface WorkOrder {
  id: string
  work_order_number: string
  title: string
  work_order_type: string
  status: string
  priority: string
  address: string
  city: string
  state: string
  scheduled_date: string | null
  created_at: string
  completed_at?: string | null
  projects?: { id: string; address_text: string } | null
  customers?: { id: string; name: string } | null
  assigned_user?: { id: string; full_name: string } | null
  assigned_sub?: { id: string; company_name: string } | null
  /** Times pushed to a later day (null until the roll counter exists). */
  roll_count?: number | null
}

const PRIORITY_LABEL: Record<string, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' }
const typeLabels: Record<string, string> = {
  go_back: 'Go Back',
  repair: 'Repair',
  warranty: 'Warranty',
  punch_list: 'Punch List',
  inspection: 'Inspection',
  install: 'Install',
  service_call: 'Service Call',
}


const DONE = new Set(['completed', 'cancelled'])
const groupOf = (w: WorkOrder) => (DONE.has(w.status) ? 'done' : 'open')
const assignee = (w: WorkOrder) => w.assigned_user?.full_name ?? w.assigned_sub?.company_name ?? ''

const COLUMNS: ColumnDef<WorkOrder, any>[] = [
  {
    id: 'number',
    header: 'Work order',
    accessorFn: (w) => `${w.work_order_number} ${w.title}`,
    cell: (c) => (
      <span>
        <span className="font-semibold">{c.row.original.work_order_number}</span>
        <span className="block max-w-xs truncate text-ui-sm text-ink-muted">{c.row.original.title}</span>
      </span>
    ),
    meta: { mobile: 'title' },
  },
  { id: 'type', header: 'Type', accessorFn: (w) => typeLabels[w.work_order_type] ?? w.work_order_type },
  {
    id: 'where',
    header: 'Customer / location',
    accessorFn: (w) => `${w.customers?.name ?? ''} ${w.address ?? ''} ${w.city ?? ''} ${w.state ?? ''}`,
    cell: (c) => {
      const w = c.row.original
      return (
        <span>
          {w.customers?.name ? <span className="block font-semibold">{w.customers.name}</span> : null}
          <span className="text-ui-sm text-ink-muted">{[w.address, [w.city, w.state].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</span>
        </span>
      )
    },
  },
  { id: 'assigned', header: 'Assigned to', accessorFn: (w) => assignee(w) || 'Unassigned' },
  { id: 'scheduled', header: 'Scheduled', accessorFn: (w) => w.scheduled_date ?? '', cell: (c) => (c.getValue() ? formatDate(c.getValue()) : 'Not scheduled') },
  // Shown only when service plans are on (WorkOrdersClient drops it otherwise).
  { id: 'rolled', header: 'Rolled', accessorFn: (w) => w.roll_count ?? 0, cell: (c) => rolledLabel(c.getValue()) ?? '—', meta: { mobile: 'hide' } },
  { accessorKey: 'priority', header: 'Priority', cell: (c) => PRIORITY_LABEL[c.getValue()] ?? c.getValue(), meta: { mobile: 'hide' } },
  { accessorKey: 'status', header: 'Status', cell: (c) => <StatusPill domain="work_order" value={c.getValue()} /> },
]

const FILTERS: TableFilter<WorkOrder>[] = [
  { key: 'group', label: 'Open / done', hidden: true, options: [{ value: 'open', label: 'Open' }, { value: 'done', label: 'Done' }], accessor: groupOf },
  { key: 'status', label: 'Status', options: ['pending', 'assigned', 'scheduled', 'in_progress', 'on_hold', 'completed', 'cancelled'].map((v) => ({ value: v, label: v.replace(/_/g, ' ') })), accessor: (w) => w.status },
  { key: 'type', label: 'Type', options: Object.entries(typeLabels).map(([value, label]) => ({ value, label })), accessor: (w) => w.work_order_type },
  { key: 'scheduled', label: 'Scheduled', options: [{ value: 'no', label: 'Not scheduled' }, { value: 'yes', label: 'Scheduled' }], accessor: (w) => (w.scheduled_date ? 'yes' : 'no') },
]

/** Tech / Crew / Customer dropdowns, with the options the list actually has. */
function peopleFilters(rows: WorkOrder[], rollsEnabled: boolean): TableFilter<WorkOrder>[] {
  const opts = (pick: (w: WorkOrder) => { id: string; name: string } | null) => {
    const m = new Map<string, string>()
    for (const w of rows) {
      const p = pick(w)
      if (p?.id && p.name) m.set(p.id, p.name)
    }
    return Array.from(m, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))
  }
  return [
    { key: 'tech', label: 'Tech', options: opts((w) => (w.assigned_user ? { id: w.assigned_user.id, name: w.assigned_user.full_name } : null)), accessor: (w) => w.assigned_user?.id },
    { key: 'crew', label: 'Crew', options: opts((w) => (w.assigned_sub ? { id: w.assigned_sub.id, name: w.assigned_sub.company_name } : null)), accessor: (w) => w.assigned_sub?.id },
    { key: 'customer', label: 'Customer', options: opts((w) => (w.customers ? { id: w.customers.id, name: w.customers.name } : null)), accessor: (w) => w.customers?.id },
    ...(rollsEnabled ? [{ key: 'rolled', label: 'Rolled', options: [{ value: 'none', label: 'Never rolled' }, { value: 'few', label: 'Rolled 1–2×' }, { value: 'many', label: 'Rolled 3+×' }], accessor: (w) => ((w.roll_count ?? 0) >= 3 ? 'many' : (w.roll_count ?? 0) > 0 ? 'few' : 'none') } as TableFilter<WorkOrder>] : []),
  ]
}

const SORT_NEWEST = [{ id: 'number', desc: true }]
const SYSTEM_VIEWS: TableView[] = [
  { id: 'sys:open', name: 'Open', state: { sorting: SORT_NEWEST, search: '', filters: { group: 'open' } } },
  { id: 'sys:unscheduled', name: 'Needs scheduling', state: { sorting: SORT_NEWEST, search: '', filters: { group: 'open', scheduled: 'no' } } },
  { id: 'sys:done', name: 'Done', state: { sorting: SORT_NEWEST, search: '', filters: { group: 'done' } } },
]

/** The week views a tile opens: they need the company's week. */
function weekPieces(w: TickerWindows | null) {
  if (!w) return { filters: [] as TableFilter<WorkOrder>[], views: [] as TableView[] }
  const filters: TableFilter<WorkOrder>[] = [
    { key: 'newwk', label: 'New this week', hidden: true, options: [{ value: 'yes', label: 'Yes' }], accessor: (r) => (woNewSoFar(r, w) ? 'yes' : '') },
    { key: 'donewk', label: 'Done this week', hidden: true, options: [{ value: 'yes', label: 'Yes' }], accessor: (r) => (woDoneSoFar(r, w) ? 'yes' : '') },
  ]
  const views: TableView[] = [
    { id: 'sys:new_week', name: 'New this week', state: { sorting: SORT_NEWEST, search: '', filters: { newwk: 'yes' } } },
    { id: 'sys:done_week', name: 'Done this week', state: { sorting: SORT_NEWEST, search: '', filters: { donewk: 'yes' } } },
  ]
  return { filters, views }
}

interface WorkOrdersClientProps {
  /** The company's week (server-computed). Missing = dashes on the tiles and no week views. */
  windows?: TickerWindows | null
  /** A tile opened the list on this built-in view (?view=): a system view id. */
  view?: string
  initialWorkOrders: WorkOrder[]
  /** Service plans on: the Rolled column and filter are shown. */
  rollsEnabled?: boolean
}

export default function WorkOrdersClient({ initialWorkOrders, rollsEnabled = false, windows = null, view }: WorkOrdersClientProps) {
  const pieces = React.useMemo(() => weekPieces(windows), [windows])
  const filters = React.useMemo(() => [...FILTERS, ...peopleFilters(initialWorkOrders, rollsEnabled), ...pieces.filters], [initialWorkOrders, rollsEnabled, pieces])
  const systemViews = React.useMemo(() => [...SYSTEM_VIEWS, ...pieces.views], [pieces])
  const tiles = React.useMemo(() => workOrderTiles(windows ? computeWorkOrderStats(initialWorkOrders, windows) : null), [initialWorkOrders, windows])
  const columns = React.useMemo(() => (rollsEnabled ? COLUMNS : COLUMNS.filter((c) => c.id !== 'rolled')), [rollsEnabled])
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6">
        <PageHeader
          title="Work orders"
          subtitle="Go-backs, repairs and service calls"
          actions={<Button asChild><Link href="/work-orders/new">New work order</Link></Button>}
        />
        <section aria-label="Work orders at a glance"><StatTiles memoryPrefix="work-orders" tiles={tiles} /></section>
        <DataTable
          key={view ?? ''}
          columns={columns}
          data={initialWorkOrders}
          tableKey="work_orders"
          getRowId={(w) => w.id}
          getRowHref={(w) => `/work-orders/${w.id}`}
          searchPlaceholder="Search number, title, customer or address"
          filters={filters}
          systemViews={systemViews}
          defaultViewId={view && systemViews.some((v) => v.id === view) ? view : 'sys:open'}
          empty={{ title: 'No work orders match', body: 'Try another view, or create one.', action: <Button asChild><Link href="/work-orders/new">New work order</Link></Button> }}
        />
      </main>
    </div>
  )
}
