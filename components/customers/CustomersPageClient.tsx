'use client'

import { useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import type { ColumnDef } from '@tanstack/react-table'
import { PageHeader } from '@/components/ui/page-header'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { customerViewPath } from '@/lib/customer-tiles'
import { Button } from '@/components/ui/button'
import { DataTable, type TableFilter, type TableView } from '@/components/ui/data-table'
import LinkCreateCustomerModal from './LinkCreateCustomerModal'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { customerHref } from '@/lib/customer-file/links'
import { describeLastContact, type LastContact } from '@/lib/customer-last-contact'
import { categoryLabel, orderedCategories, type Category } from '@/lib/categories'

interface Customer {
  id: string
  name: string | null
  phone: string | null
  email: string | null
  address_text: string | null
  /** Has a project or a won deal. Everyone else is a prospect (a deal exists, nothing sold yet). */
  bought?: boolean
  /** Work category slug (customers.category); null = not set. */
  category?: string | null
  /** Has an active service plan (derived; only set when the company uses service plans). */
  recurring?: boolean
  /** Newest logged call / text / email / visit the viewer may see (only loaded for service and builder companies). */
  last_contact?: LastContact | null
}

const kindOf = (c: Customer) => (c.bought ? 'customer' : 'prospect')
const baseColumns: ColumnDef<Customer, any>[] = [
  { accessorKey: 'name', header: 'Name', cell: (c) => c.getValue() || 'N/A', meta: { mobile: 'title' } },
  { accessorKey: 'phone', header: 'Phone', cell: (c) => c.getValue() || '—' },
  { accessorKey: 'email', header: 'Email', cell: (c) => c.getValue() || '—', meta: { mobile: 'hide' } },
  { accessorKey: 'address_text', header: 'Address', cell: (c) => c.getValue() || '—' },
  { enableGlobalFilter: false, id: 'kind', header: 'Type', accessorFn: kindOf, cell: (c) => (c.getValue() === 'customer' ? 'Customer' : 'Prospect') },
]
const baseFilters: TableFilter<Customer>[] = [
  { key: 'kind', label: 'Type', options: [{ value: 'customer', label: 'Customers' }, { value: 'prospect', label: 'Prospects' }], accessor: kindOf },
]
const SYSTEM_VIEWS: TableView[] = [
  { id: 'sys:customers', name: 'Customers (bought)', state: { sorting: [{ id: 'name', desc: false }], search: '', filters: { kind: 'customer' } } },
  { id: 'sys:prospects', name: 'Prospects (not sold yet)', state: { sorting: [{ id: 'name', desc: false }], search: '', filters: { kind: 'prospect' } } },
  { id: 'sys:everyone', name: 'Everyone', state: { sorting: [{ id: 'name', desc: false }], search: '', filters: {} } },
]

interface Props {
  customers: Customer[]
  /** The company's work categories (on and off); the Category column and filter show only when it has any in use or on. */
  categories?: Category[]
  query: string
  isAdmin?: boolean
  /** Company uses service plans: add the Recurring / One-time column and filter. */
  showRecurring?: boolean
  /** Rows open the Customer File (/c/<id>) — set where it is the company's customer page. Off = the older account page. */
  customerFile?: boolean
  /** Show "Link / Create Customer" (links customers to projects and deals; companies that price from a roof). Off: the empty list says "Add your first customer". */
  showLinkTools?: boolean
  /** Add the sortable "Last contact" column (service and builder companies). */
  showLastContact?: boolean
  /** The number tiles above the list (lib/customer-tiles.ts). */
  tiles?: StatTile[]
  /** A tile opened the list on this view (?view=): a system view id. */
  view?: string
  /** Opened from the Won tile: the list holds only customers whose deal was won in that window (a chip says so and clears it). */
  wonWindow?: 'won_week' | 'won_prev' | null
  /** Opened from a Gopher suggestion: the list holds only the customers it counted around this place. */
  areaName?: string | null
  /** Page actions from the server page ("New customer + plan" where service plans are on). */
  headerActions?: ReactNode
}

// A prospect (never bought, no plan) is neither: '' shows a dash and matches no Plan filter.
const planKindOf = (c: Customer) => (c.recurring ? 'recurring' : c.bought ? 'one_time' : '')
const planKindColumn: ColumnDef<Customer, any> = { enableGlobalFilter: false, id: 'plan_kind', header: 'Plan', accessorFn: planKindOf, cell: (c) => (c.getValue() === 'recurring' ? 'Recurring' : c.getValue() === 'one_time' ? 'One-time' : '—') }
// Sorts by the ISO time (a customer with no logged contact sorts as the oldest); shows "Nov 12 · call by Jake".
const lastContactColumn: ColumnDef<Customer, any> = { enableGlobalFilter: false, id: 'last_contact', header: 'Last contact', accessorFn: (c: Customer) => c.last_contact?.at ?? '', cell: (c) => describeLastContact(c.row.original.last_contact), meta: { mobile: 'hide' } }
const planKindFilter: TableFilter<Customer> = { key: 'plan_kind', label: 'Plan', options: [{ value: 'recurring', label: 'Recurring' }, { value: 'one_time', label: 'One-time' }], accessor: planKindOf }
const RECURRING_VIEWS: TableView[] = [
  { id: 'sys:recurring', name: 'Recurring (active plan)', state: { sorting: [{ id: 'name', desc: false }], search: '', filters: { plan_kind: 'recurring' } } },
  { id: 'sys:one-time', name: 'One-time (no plan)', state: { sorting: [{ id: 'name', desc: false }], search: '', filters: { plan_kind: 'one_time' } } },
]

/** Category column + filter: its own words, "Not set" for blank. Only offered when some category is on or in use. */
function withCategory(categories: Category[], customers: Customer[]) {
  const used = new Set(customers.map((c) => c.category).filter(Boolean) as string[])
  const options = orderedCategories(categories).filter((c) => c.active || used.has(c.slug))
  if (options.length === 0) return { columns: baseColumns, filters: baseFilters }
  const valueOf = (c: Customer) => c.category || 'none'
  return {
    columns: [
      ...baseColumns,
      { enableGlobalFilter: false, id: 'category', header: 'Category', accessorFn: (c: Customer) => categoryLabel(c.category, categories) || 'Not set' } as ColumnDef<Customer, any>,
    ],
    filters: [
      ...baseFilters,
      { key: 'category', label: 'Category', options: [...options.map((c) => ({ value: c.slug, label: c.label })), { value: 'none', label: 'Not set' }], accessor: valueOf },
    ] as TableFilter<Customer>[],
  }
}

export default function CustomersPageClient({ customers, categories = [], query, isAdmin = false, showRecurring = false, customerFile = false, showLinkTools = true, showLastContact = false, tiles = [], view, wonWindow = null, areaName = null, headerActions }: Props) {
  const withCat = withCategory(categories, customers)
  const columns = [...withCat.columns, ...(showRecurring ? [planKindColumn] : []), ...(showLastContact ? [lastContactColumn] : [])]
  const filters = showRecurring ? [...withCat.filters, planKindFilter] : withCat.filters
  const systemViews = showRecurring ? [...SYSTEM_VIEWS, ...RECURRING_VIEWS] : SYSTEM_VIEWS
  const router = useRouter()
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isBackfilling, setIsBackfilling] = useState(false)
  const [backfillResult, setBackfillResult] = useState<string | null>(null)

  const handleBackfill = async () => {
    if (!(await confirmDialog({ title: 'This will scan all projects and jobs without a linked customer and attempt to link them. Continue?' }))) {
      return
    }
    
    setIsBackfilling(true)
    setBackfillResult(null)
    
    try {
      const res = await fetch('/api/admin/backfill-customers', { method: 'POST' })
      const data = await res.json()
      
      if (res.ok) {
        setBackfillResult(data.message)
        router.refresh()
      } else {
        setBackfillResult(`Error: ${data.error}`)
      }
    } catch (err) {
      setBackfillResult('Failed to run backfill')
    } finally {
      setIsBackfilling(false)
    }
  }

  return (
    <>
      <PageHeader
        title="Customers"
        actions={
          <>
            {headerActions}
            {isAdmin && (
              <button
                onClick={handleBackfill}
                disabled={isBackfilling}
                className="bg-gray-600 text-white px-4 py-2 rounded-md hover:bg-gray-700 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 text-sm"
              >
                {isBackfilling ? 'Running...' : 'Backfill Missing Links'}
              </button>
            )}
          </>
        }
        primary={showLinkTools ? <Button onClick={() => setIsModalOpen(true)}>Link / Create Customer</Button> : undefined}
      />
      {wonWindow || areaName ? (
        <p className="mb-3 text-sm text-gray-800" data-testid="won-window-chip">
          <span className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-gray-300 bg-white px-3 py-1 font-medium">
            {areaName ? `Recent work around ${areaName}` : wonWindow === 'won_week' ? 'Won this week' : 'Won the same days last week'}
            <a href={customerViewPath('customers')} aria-label="Remove this filter" className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center text-lg leading-none">×</a>
          </span>
        </p>
      ) : null}
      {tiles.length > 0 ? <section aria-label="Customers at a glance" className="mb-4"><StatTiles tiles={tiles} /></section> : null}

      {backfillResult && (
        <div className={`mb-4 p-3 rounded-md text-sm ${backfillResult.startsWith('Error') ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>
          {backfillResult}
        </div>
      )}

      <DataTable
        key={view ?? ''}
        columns={columns}
        data={customers}
        tableKey="customers"
        getRowId={(c) => c.id}
        getRowHref={(c) => customerHref(c.id, customerFile)}
        searchPlaceholder="Search name, phone, email or address"
        filters={filters}
        systemViews={systemViews}
        defaultViewId={view ?? (query || !showLinkTools ? 'sys:everyone' : 'sys:customers')}
        initialSearch={query}
        initialSorting={[{ id: 'name', desc: false }]}
        empty={showLinkTools
          ? { title: 'No customers match', body: 'Customers appear when an inspection is booked; the Customers view shows people who have bought.' }
          : customers.length === 0 && !query
            ? { title: 'Add your first customer', body: 'Use + New customer above to add who and where. They show up here.' }
            : { title: 'No customers match', body: 'Try another name, phone or address, or switch to Everyone.' }}
      />

      <LinkCreateCustomerModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
      />
    </>
  )
}
