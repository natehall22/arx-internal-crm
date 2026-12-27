'use client'

import { AddressLines } from '@/components/ui/address-lines'
import { stripCountry } from '@/lib/places-address'
import { LoadFailed } from '@/components/ui/empty-state'
import { useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import NewCustomerPlan from '@/components/service-plans/NewCustomerPlan'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { ColumnDef } from '@tanstack/react-table'
import { PageHeader } from '@/components/ui/page-header'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { customerViewPath } from '@/lib/customer-tiles'
import { Button } from '@/components/ui/button'
import { DataTable, type TableApi, type TableFilter, type TableView } from '@/components/ui/data-table'
import { Badge } from '@/components/ui/badge'
import { MoreMenu } from '@/components/ui/more-menu'
import { CallButton } from '@/components/PhoneLink'
import { alertClass, HUE_CLASS } from '@/lib/color-code'
import { formatCents, formatPhone } from '@/lib/format'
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
  /** What sent invoices still owe (cents); only on rows for someone who may see invoice money. */
  owes_cents?: number
  /** Added this month (company calendar). */
  is_new?: boolean
  /** Newest logged call / text / email / visit the viewer may see (only loaded for service and builder companies). */
  last_contact?: LastContact | null
}

const kindOf = (c: Customer) => (c.bought ? 'customer' : 'prospect')
const owes = (c: Customer) => (c.owes_cents ? formatCents(c.owes_cents) : '')
const contactOf = (c: Customer) => [c.phone ? formatPhone(c.phone) : null, c.email].filter(Boolean).join(' · ')
const prospectMark = (c: Customer) => (c.bought ? null : <Badge className={HUE_CLASS.gray.pill}>Prospect</Badge>)
const baseColumns: ColumnDef<Customer, any>[] = [
  {
    id: 'name',
    header: 'Name',
    // Name first so sorting is by name; the search also finds the phone and email shown under it.
    accessorFn: (c) => `${c.name ?? ''} ${c.phone ?? ''} ${c.email ?? ''}`,
    cell: (c) => {
      const row = c.row.original
      return (
        <span>
          <span className="flex flex-wrap items-center gap-2"><span className="line-clamp-2">{row.name || 'No name'}</span>{prospectMark(row)}</span>
          <span className="block min-w-[10rem] text-ui-sm font-normal text-ink [overflow-wrap:anywhere]">{contactOf(row) || 'No phone or email'}</span>
        </span>
      )
    },
    meta: { mobile: 'title', mobileCell: (c: Customer) => c.name || 'No name' },
  },
  { accessorKey: 'address_text', header: 'Address', cell: (c) => <span className="block min-w-[7rem]"><AddressLines value={c.getValue() as string} /></span>, meta: { mobile: 'line', mobileCell: (c: Customer) => <span className="block whitespace-normal">{stripCountry(c.address_text ?? '') || (contactOf(c) ? <span className="flex flex-wrap gap-x-3">{c.phone ? <span>{formatPhone(c.phone)}</span> : null}{c.email ? <span className="break-all">{c.email}</span> : null}</span> : 'No address')}</span> } },
]
// Filters with no dropdown of their own: the view picker and the tiles set them.
const yes = [{ value: 'yes', label: 'Yes' }]
const baseFilters: TableFilter<Customer>[] = [
  { key: 'kind', label: 'Type', hidden: true, options: [{ value: 'customer', label: 'Customers' }, { value: 'prospect', label: 'Prospects' }], accessor: kindOf },
  { key: 'owe', label: 'Owes money', hidden: true, options: yes, accessor: (c) => (c.owes_cents ? 'yes' : '') },
  { key: 'fresh', label: 'New this month', hidden: true, options: yes, accessor: (c) => (c.is_new ? 'yes' : '') },
]
/** A tile is one of these choices; tapping it swaps the choice and keeps the search and the category. */
const NO_TILE = { kind: '', plan_kind: '', owe: '', fresh: '' }
const TILE_FILTER: Record<string, Partial<typeof NO_TILE>> = { customers: { kind: 'customer' }, prospects: { kind: 'prospect' }, plans: { plan_kind: 'recurring' }, owe: { owe: 'yes' }, new: { fresh: 'yes' } }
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
  /** This person may start a customer (with a plan, where service plans are on). Never a rep. */
  canStart?: boolean
  /** The list could not be read: say so instead of showing an empty list. */
  listFailed?: boolean
}

// A prospect (never bought, no plan) is neither: '' shows a dash and matches no Plan filter.
const planKindOf = (c: Customer) => (c.recurring ? 'recurring' : c.bought ? 'one_time' : '')
const planKindColumn: ColumnDef<Customer, any> = { enableGlobalFilter: false, id: 'plan_kind', header: 'Plan', accessorFn: planKindOf, cell: (c) => <span className="whitespace-nowrap">{c.getValue() === 'recurring' ? 'Recurring' : c.getValue() === 'one_time' ? 'One-time' : '—'}</span>, meta: { desktop: 'wide', mobile: 'pill', mobileCell: (c: Customer) => (c.recurring ? <span>Recurring</span> : null) } }
// Category and Plan fold under 1400px: all seven columns do not fit beside the menu (both stay filters).
// Sorts by the ISO time (a customer with no logged contact sorts as the oldest); shows "Nov 12 · call by Jake".
const lastContactColumn: ColumnDef<Customer, any> = { enableGlobalFilter: false, id: 'last_contact', header: 'Last contact', accessorFn: (c: Customer) => c.last_contact?.at ?? '', cell: (c) => <span className="block min-w-[7rem]">{describeLastContact(c.row.original.last_contact)}</span>, meta: { mobile: 'hide' } }
// The amber pill, with the amount: rows carry a balance only for someone who may see invoice money.
const owesColumn: ColumnDef<Customer, any> = { enableGlobalFilter: false, id: 'owes', header: 'Balance', accessorFn: (c: Customer) => c.owes_cents ?? 0, cell: (c) => (owes(c.row.original) ? <Badge className={`whitespace-nowrap ${alertClass('warning').pill}`}>Owes {owes(c.row.original)}</Badge> : '—'), meta: { mobile: 'pill', mobileCell: (c: Customer) => (owes(c) ? <Badge className={`whitespace-nowrap ${alertClass('warning').pill}`}>Owes {owes(c)}</Badge> : null) } }
const planKindFilter: TableFilter<Customer> = { key: 'plan_kind', label: 'Plan', hidden: true, options: [{ value: 'recurring', label: 'Recurring' }, { value: 'one_time', label: 'One-time' }], accessor: planKindOf }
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
      { enableGlobalFilter: false, id: 'category', header: 'Category', accessorFn: (c: Customer) => categoryLabel(c.category, categories) || 'Not set', meta: { desktop: 'wide', mobile: 'pill', mobileCell: (c: Customer) => (c.category ? <span>{categoryLabel(c.category, categories)}</span> : null) } } as ColumnDef<Customer, any>,
    ],
    filters: [
      ...baseFilters,
      { key: 'category', label: 'Category', options: [...options.map((c) => ({ value: c.slug, label: c.label })), { value: 'none', label: 'Not set' }], accessor: valueOf },
    ] as TableFilter<Customer>[],
  }
}

export default function CustomersPageClient({ customers, categories = [], query, isAdmin = false, showRecurring = false, customerFile = false, showLinkTools = true, showLastContact = false, tiles = [], view, wonWindow = null, areaName = null, canStart = false, listFailed = false }: Props) {
  const withCat = withCategory(categories, customers)
  const anyOwes = customers.some((c) => c.owes_cents)
  const columns = [...withCat.columns, ...(showRecurring ? [planKindColumn] : []), ...(anyOwes ? [owesColumn] : []), ...(showLastContact ? [lastContactColumn] : [])]
  const filters = showRecurring ? [...withCat.filters, planKindFilter] : withCat.filters
  const systemViews = showRecurring ? [...SYSTEM_VIEWS, ...RECURRING_VIEWS] : SYSTEM_VIEWS
  const router = useRouter()
  const startPlan = useRef<(() => void) | null>(null)
  const [planLabel, setPlanLabel] = useState<string | null>(null)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isBackfilling, setIsBackfilling] = useState(false)
  const [backfillResult, setBackfillResult] = useState<string | null>(null)
  const [shown, setShown] = useState<number | null>(null)
  const [kind, setKind] = useState('')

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

  // The server says which tiles this person gets (and whether the owing count is a floor, "N+", or could not load); the numbers are counted
  // here, from the rows on screen under the search and category.
  const countTiles = (api: TableApi<Customer>): StatTile[] => {
    const prospects: StatTile = { key: 'prospects', label: 'Prospects', value: 0, hint: 'not sold yet', href: customerViewPath('prospects') }
    const given = tiles.length ? [tiles[0], prospects, ...tiles.slice(1)] : []
    return given.map((t) => {
      const patch = { ...NO_TILE, ...TILE_FILTER[t.key!] }
      const n = api.matching(patch).length
      return {
        ...t,
        money: false as const,
        value: t.value === null ? null : typeof t.value === 'string' && t.value.endsWith('+') ? `${n.toLocaleString('en-US')}+` : n,
        // Owing filters this list; Billing stays one tap away under the chip.
        href: t.key === 'owe' ? undefined : t.href,
        selected: api.selected(patch),
        onClick: () => api.pick(patch),
      }
    })
  }
  const noun: [string, string] = kind === 'customer' ? ['customer', 'customers'] : kind === 'prospect' ? ['prospect', 'prospects'] : ['person', 'people']

  return (
    <>
      <PageHeader
        title="Customers"
        className="pb-0"
        meta={listFailed ? <span>Customers: —</span> : shown === null || customers.length === 0 ? null : <span className="text-ui-base text-ink">{`${shown.toLocaleString('en-US')} ${shown === 1 ? noun[0] : noun[1]}`}</span>}
        inline
        more={isAdmin ? <MoreMenu items={[{ key: 'backfill', label: isBackfilling ? 'Running...' : 'Backfill Missing Links', disabled: isBackfilling, onSelect: () => void handleBackfill() }]} /> : undefined}
        actions={canStart ? <NewCustomerPlan size="md" iconOnPhone={!showLinkTools} variant={showLinkTools ? 'secondary' : undefined} className={showLinkTools ? 'max-sm:hidden' : undefined} startRef={startPlan} onAvailable={setPlanLabel} /> : undefined}
        primary={showLinkTools ? (
          <>
            <Button className="max-sm:hidden" onClick={() => setIsModalOpen(true)}>Add customer</Button>
            {/* A phone has room for one plus: it offers both ways to add. */}
            <div className="sm:hidden">
              {canStart && planLabel ? (
                <MoreMenu primary label="Add" phoneIcon={<Plus className="h-5 w-5" strokeWidth={2} />} items={[
                  { key: 'add', label: 'Add customer', onSelect: () => setIsModalOpen(true) },
                  { key: 'plan', label: planLabel, onSelect: () => startPlan.current?.() },
                ]} />
              ) : (
                <Button className="min-w-tap px-0" aria-label="Add customer" onClick={() => setIsModalOpen(true)}><Plus aria-hidden="true" className="h-5 w-5" strokeWidth={2} /></Button>
              )}
            </div>
          </>
        ) : undefined}
      />
      {wonWindow || areaName ? (
        <p className="text-ui-sm text-ink" data-testid="won-window-chip">
          <span className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-surface-line bg-surface px-3 py-1 font-medium">
            {areaName ? `Recent work around ${areaName}` : wonWindow === 'won_week' ? 'Won this week' : 'Won the same days last week'}
            <a href={customerViewPath('customers')} aria-label="Remove this filter" className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center text-lg leading-none">×</a>
          </span>
        </p>
      ) : null}

      {backfillResult && (
        <p role="status" className={`rounded-card border border-surface-line p-3 text-ui-sm ${backfillResult.startsWith('Error') ? alertClass('problem').pill : alertClass('success').pill}`}>
          {backfillResult}
        </p>
      )}

      {listFailed ? (
        <LoadFailed what="customers" onRetry={() => router.refresh()} />
      ) : (
        <DataTable
          key={view ?? ''}
          columns={columns}
          data={customers}
          tableKey="customers"
          noun={noun}
          onShown={setShown}
          onStateChange={(state) => setKind(state.filters?.kind ?? '')}
          above={(api) => (api.blank || tiles.length === 0 ? null : (
            <section aria-label="Customers at a glance" className="flex flex-col gap-2">
              <StatTiles tiles={countTiles(api)} fill />
              {api.chosen.owe ? <Link href="/billing" className="inline-flex min-h-tap items-center self-start text-ui-sm font-semibold text-ink underline underline-offset-2">Open billing</Link> : null}
            </section>
          ))}
          getRowId={(c) => c.id}
          getRowHref={(c) => customerHref(c.id, customerFile)}
          rowActions={(c) => <CallButton value={c.phone} name={c.name} />}
          searchPlaceholder="Name, phone or address"
          filters={filters}
          systemViews={systemViews}
          defaultViewId={view ?? (query || !showLinkTools ? 'sys:everyone' : 'sys:customers')}
          initialSearch={query}
          initialSorting={[{ id: 'name', desc: false }]}
          empty={showLinkTools && customers.length === 0 && !query
            ? { title: 'No customers yet', body: 'Customers appear when an inspection is booked.' }
            : showLinkTools
            ? { title: 'No customers match', body: 'Customers appear when an inspection is booked; the Customers view shows people who have bought.' }
            : customers.length === 0 && !query
              ? { title: 'Add your first customer', body: 'Use + New customer above to add who and where. They show up here.' }
              : { title: 'No customers match', body: 'Try another name, phone or address, or switch to Everyone.' }}
        />
      )}

      <LinkCreateCustomerModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
      />
    </>
  )
}
