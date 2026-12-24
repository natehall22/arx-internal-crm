'use client'

import { AddressLines } from '@/components/ui/address-lines'
import { useEffect, useMemo, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'

import { useOrgProfile } from '@/hooks/useOrgFeatures'
import { dealTypeLabel, t } from '@/lib/org-profile'
import { Badge, StatusPill } from '@/components/ui/badge'
import { alertClass } from '@/lib/color-code'
import { DataTable, type TableApi, type TableFilter, type TableView, type ViewState } from '@/components/ui/data-table'
import { buildOpportunityListQuery, type OpportunityListFilters } from '@/lib/opportunity-list-filters'
import type { InspectionOutcomeConfigRow } from '@/lib/inspection-outcomes'
import { getInspectionOutcomeDisplay, type OpportunityListRow } from '@/components/opportunities/opportunity-list-shared'

const nameOf = (o: OpportunityListRow) => o.leads?.homeowner_name || o.customers?.name || 'N/A'
const NEWEST = [{ enableGlobalFilter: false, id: 'created', desc: true }]

const SYSTEM_VIEWS: TableView[] = [
  { id: 'sys:open', name: 'Open', state: { sorting: NEWEST, search: '', filters: { status: 'open' } } },
  { id: 'sys:in_progress', name: 'In progress', state: { sorting: NEWEST, search: '', filters: { status: 'in_progress' } } },
  { id: 'sys:no_inspection', name: 'No inspection yet', state: { sorting: NEWEST, search: '', filters: { outcome: 'none' } } },
  { id: 'sys:won', name: 'Won', state: { sorting: NEWEST, search: '', filters: { status: 'won' } } },
  { id: 'sys:lost', name: 'Lost', state: { sorting: NEWEST, search: '', filters: { status: 'lost' } } },
]

/**
 * The all-opportunities list on the shared DataTable. The list context (search + filters) rides on every row link as
 * the same query string the record page already reads for its queue navigation (?queue=1&status=…), so
 * "next opportunity" still follows the list you were looking at.
 */
export default function OpportunitiesTable({
  opportunities,
  loading,
  outcomeRows,
  outcomeLookup,
  initial,
  tab = null,
  onFilterState,
  empty,
  onOpen,
  universe,
  above,
  onShown,
}: {
  opportunities: OpportunityListRow[]
  loading: boolean
  outcomeRows: InspectionOutcomeConfigRow[]
  outcomeLookup: Map<string, InspectionOutcomeConfigRow>
  initial: OpportunityListFilters
  /** Stage tab this list is the body of (null = no stage tabs): it narrows the Status choices (won deals are customers, not here). */
  tab?: 'opportunity' | null
  /** The filters and search ON SCREEN (the table's own state, which the URL does not hold), so the page can act on them. */
  onFilterState?: (f: OpportunityListFilters) => void
  /** Replaces the default empty message (the page knows when deals the tiles count live in another list). */
  empty?: { title: string; body?: string; action?: React.ReactNode }
  /** A plain click on a row opens the deal in the side panel. */
  onOpen?: (id: string) => void
  /** Every deal the tiles may count (the list itself may be narrowed to a tab or one tile). */
  universe?: OpportunityListRow[]
  above?: (api: TableApi<OpportunityListRow>) => React.ReactNode
  onShown?: (n: number) => void
}) {
  const orgProfile = useOrgProfile()
  const inspectionWord = t(orgProfile, 'inspection')
  const [ctx, setCtx] = useState<ViewState>({ sorting: [], search: initial.q, filters: {} })
  const qs = useMemo(
    () =>
      buildOpportunityListQuery(
        { q: ctx.search, status: ctx.filters?.status ?? '', inspection_outcome: ctx.filters?.outcome ?? '', project_type: ctx.filters?.type ?? '' },
        { queue: '1' }
      ),
    [ctx]
  )
  useEffect(() => {
    onFilterState?.({ q: ctx.search, status: ctx.filters?.status ?? '', inspection_outcome: ctx.filters?.outcome ?? '', project_type: ctx.filters?.type ?? '' })
    // Also when the page hands a new callback (the address changed): the table re-reports what is on screen.
  }, [ctx, onFilterState])

  // A type column that says the same thing on every row is noise.
  const mixedTypes = useMemo(() => new Set((universe ?? opportunities).map((o) => o.project_type)).size > 1, [universe, opportunities])
  const noVisit = `No ${inspectionWord.toLowerCase()} yet`

  const columns = useMemo<ColumnDef<OpportunityListRow, any>[]>(
    () => {
      const outcomePill = (o: OpportunityListRow) => {
        const info = getInspectionOutcomeDisplay(o.inspection_outcome, outcomeLookup)
        if (info) return <span className={`inline-flex min-h-7 items-center whitespace-nowrap rounded-[8px] px-2.5 text-ui-sm font-medium ${info.style ? 'text-ink' : info.color}`} style={info.style}>{info.label}</span>
        // The gap is what needs doing, so an open deal with no visit says so in amber.
        return ['open', 'in_progress'].includes(String(o.status)) ? <Badge className={`whitespace-nowrap ${alertClass('warning').pill}`}>{noVisit}</Badge> : <span className="whitespace-nowrap text-ink-muted">{noVisit}</span>
      }
      const typeName = (o: OpportunityListRow) => {
        const word = dealTypeLabel(orgProfile, o.project_type) || '—'
        return word[0].toUpperCase() + word.slice(1)
      }
      return [
        { id: 'name', header: 'Lead / customer', accessorFn: (o) => `${nameOf(o)} ${o.address_text ?? ''} ${o.lead_phone ?? ''} ${o.customer_phone ?? ''}`, cell: (c) => <span className="line-clamp-2 min-w-[9rem]">{nameOf(c.row.original)}</span>, meta: { mobile: 'title', mobileCell: nameOf } },
        { id: 'address', header: 'Address', enableSorting: false, enableGlobalFilter: false, accessorFn: (o) => o.address_text ?? '', cell: (c) => <span className="block min-w-[14rem]"><AddressLines value={c.row.original.address_text} empty="No address" /></span>, meta: { mobile: 'line', mobileCell: (o: OpportunityListRow) => <span className="block whitespace-normal">{o.address_text || 'No address'}</span> } },
        ...(mixedTypes ? [{ enableGlobalFilter: false, id: 'type', header: 'Type', meta: { desktop: 'wide' as const }, accessorFn: (o: OpportunityListRow) => o.project_type ?? '', cell: (c: any) => typeName(c.row.original) } as ColumnDef<OpportunityListRow, any>] : []),
        {
          enableGlobalFilter: false, id: 'status', header: 'Status', accessorFn: (o) => o.status, cell: (c) => <StatusPill domain="opportunity" value={c.getValue()} className="whitespace-nowrap" />,
          meta: {
            mobile: 'pill',
            mobileCell: (o: OpportunityListRow) => {
              const gap = !o.inspection_outcome && ['open', 'in_progress'].includes(String(o.status))
              return (
                <>
                  {gap ? <Badge className={alertClass('warning').pill}>{noVisit}</Badge> : <StatusPill domain="opportunity" value={o.status} />}
                  <span>{[o.inspection_outcome ? getInspectionOutcomeDisplay(o.inspection_outcome, outcomeLookup)?.label : null, o.users?.full_name ?? 'Unassigned', mixedTypes ? typeName(o) : null].filter(Boolean).join(' · ')}</span>
                </>
              )
            },
          },
        },
        { id: 'outcome', header: `${inspectionWord} result`, accessorFn: (o) => o.inspection_outcome ?? '', cell: (c) => outcomePill(c.row.original) },
        { enableGlobalFilter: false, id: 'assigned', header: 'Assigned', accessorFn: (o) => o.users?.full_name ?? 'Unassigned', cell: (c) => <span className="whitespace-nowrap">{c.getValue() as string}</span> },
        { id: 'created', header: 'Created', accessorFn: (o) => o.created_at, cell: (c) => (c.getValue() ? <span className="whitespace-nowrap">{new Date(c.getValue()).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span> : '—') },
      ]
    },
    [outcomeLookup, orgProfile, inspectionWord, noVisit, mixedTypes]
  )

  const filters = useMemo<TableFilter<OpportunityListRow>[]>(
    () => [
      // With stage tabs a signed deal is a customer (the Customers page), so Won would only show an empty list here.
      { key: 'status', label: 'Status', options: (tab === 'opportunity' ? ['open', 'in_progress', 'negotiation', 'lost'] : ['open', 'in_progress', 'negotiation', 'won', 'lost']).map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1).replace(/_/g, ' ') })), accessor: (o) => String(o.status || '').toLowerCase() },
      {
        key: 'outcome',
        more: true,
        label: `${inspectionWord} result`,
        options: [{ value: 'none', label: noVisit }, ...outcomeRows.map((o) => ({ value: o.id.toLowerCase(), label: `${o.label}${o.active === false ? ' (inactive)' : ''}` }))],
        accessor: (o) => String(o.inspection_outcome || 'none').toLowerCase(),
      },
      // A roofing-shaped list of types: only the roofing company filters by it (the other profiles' deals are all one trade).
      ...(orgProfile.id === 'roofing' ? [{ key: 'type', label: 'Project type', more: true, options: ['roofing', 'siding', 'windows', 'mixed'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })), accessor: (o: OpportunityListRow) => String(o.project_type || '').toLowerCase() }] : []),
    ],
    [outcomeRows, orgProfile, tab, inspectionWord, noVisit]
  )
  const views = useMemo(
    () => (tab === 'opportunity' ? SYSTEM_VIEWS.filter((v) => v.id !== 'sys:won') : SYSTEM_VIEWS).map((v) => (v.id === 'sys:no_inspection' ? { ...v, name: noVisit } : v)),
    [tab, noVisit]
  )

  return (
    <DataTable
      columns={columns}
      data={opportunities}
      loading={loading}
      tableKey="opportunities"
      getRowId={(o) => o.id}
      getRowHref={(o) => `/opportunities/${o.id}${qs ? `?${qs}` : ''}`}
      onRowOpen={onOpen ? (o) => onOpen(o.id) : undefined}
      searchPlaceholder="Name, phone or address"
      universe={universe}
      above={above}
      onShown={onShown}
      noun={['opportunity', 'opportunities']}
      filters={filters}
      systemViews={views}
      initialSorting={NEWEST}
      initialSearch={initial.q}
      initialFilters={{ status: initial.status, outcome: initial.inspection_outcome, type: initial.project_type }}
      onStateChange={setCtx}
      empty={empty ?? { title: 'No opportunities match', body: 'Try another view or clear a filter.' }}
    />
  )
}
