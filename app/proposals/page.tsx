'use client'

import { LoadFailed } from '@/components/ui/empty-state'
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import type { ColumnDef } from '@tanstack/react-table'

import { MoreHorizontal } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { DataTable, type TableApi, type TableFilter, type TableView } from '@/components/ui/data-table'
import { MoreMenu } from '@/components/ui/more-menu'
import { PageShell } from '@/components/ui/page-shell'
import { alertClass } from '@/lib/color-code'
import { cn } from '@/lib/cn'
import { PageHeader } from '@/components/ui/page-header'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { toast } from '@/components/ui/toast'
import { StatusPill } from '@/components/ui/badge'
import { formatDate, formatMoney } from '@/lib/format'
import { acceptedSoFar, acceptedValueAllTime, computeProposalStats, daysSince, isWaiting, proposalTiles, proposalViewFromParam, sentSoFar } from '@/lib/proposal-tiles'
import type { TickerWindows } from '@/lib/ticker-windows'
import { stripCountry } from '@/lib/places-address'
import { useOrgProfile } from '@/hooks/useOrgFeatures'
import { userCanDeleteProposal } from '@/lib/proposal-delete-access'
import NewQuoteActions from '@/components/proposals/NewQuoteActions'

interface Proposal {
  id: string
  proposal_number: string
  customer_name: string
  customer_address: string
  title: string
  status: string
  total: number
  created_at: string
  sent_at: string | null
  accepted_at?: string | null
  created_by?: string | null
  /** Its deal is already won or lost. */
  deal_closed?: boolean
  users?: { full_name: string }
}

const OPEN = new Set(['draft', 'sent', 'viewed'])
const groupOf = (p: Proposal) => (p.status === 'accepted' ? 'accepted' : OPEN.has(p.status) ? 'open' : 'closed')
const NEWEST = [{ id: 'created', desc: true }]
/** The stage is one choice: a tile swaps it and leaves everything else alone. */
const NO_STAGE = { group: '', status: '', waiting: '', sentwk: '', accwk: '' }
const TILE_FILTER: Record<string, Partial<typeof NO_STAGE>> = { sent: { sentwk: 'yes' }, drafts: { status: 'draft' }, waiting: { waiting: 'yes' }, accepted: { accwk: 'yes' } }

const FILTERS: TableFilter<Proposal>[] = [
  { key: 'group', label: 'Stage', hidden: true, options: [{ value: 'open', label: 'Open' }, { value: 'accepted', label: 'Accepted' }, { value: 'closed', label: 'Declined / expired' }], accessor: groupOf },
  { key: 'status', label: 'Status', hidden: true, options: ['draft', 'sent', 'viewed', 'accepted', 'declined', 'expired'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })), accessor: (p) => p.status },
  { key: 'waiting', label: 'Waiting on the customer', hidden: true, options: [{ value: 'yes', label: 'Yes' }], accessor: (p) => (isWaiting(p) ? 'yes' : '') },
]
const SYSTEM_VIEWS: TableView[] = [
  { id: 'sys:open', name: 'Open (draft, sent, viewed)', state: { sorting: NEWEST, search: '', filters: { group: 'open' } } },
  { id: 'sys:sent', name: 'Sent, waiting on the customer', state: { sorting: NEWEST, search: '', filters: { waiting: 'yes' } } },
  { id: 'sys:viewed', name: 'Viewed, no answer yet', state: { sorting: NEWEST, search: '', filters: { status: 'viewed' } } },
  { id: 'sys:drafts', name: 'Drafts (not sent yet)', state: { sorting: NEWEST, search: '', filters: { status: 'draft' } } },
  { id: 'sys:accepted', name: 'Accepted', state: { sorting: NEWEST, search: '', filters: { group: 'accepted' } } },
  { id: 'sys:closed', name: 'Declined / expired', state: { sorting: NEWEST, search: '', filters: { group: 'closed' } } },
  { id: 'sys:declined', name: 'Declined only', state: { sorting: NEWEST, search: '', filters: { status: 'declined' } } },
  { id: 'sys:expired', name: 'Expired only', state: { sorting: NEWEST, search: '', filters: { status: 'expired' } } },
]

/** Views and filters the ticker opens: they need the company's week, so they exist only once the week is known. */
function weekPieces(w: TickerWindows | null, word: string) {
  if (!w) return { filters: [] as TableFilter<Proposal>[], views: [] as TableView[] }
  const filters: TableFilter<Proposal>[] = [
    { key: 'sentwk', label: 'Sent this week', hidden: true, options: [{ value: 'yes', label: 'Yes' }], accessor: (p) => (sentSoFar(p, w) ? 'yes' : '') },
    { key: 'accwk', label: 'Accepted this week', hidden: true, options: [{ value: 'yes', label: 'Yes' }], accessor: (p) => (acceptedSoFar(p, w) ? 'yes' : '') },
  ]
  const views: TableView[] = [
    { id: 'sys:sent_week', name: `${word}s sent this week`, state: { sorting: NEWEST, search: '', filters: { sentwk: 'yes' } } },
    { id: 'sys:accepted_week', name: 'Accepted this week', state: { sorting: NEWEST, search: '', filters: { accwk: 'yes' } } },
  ]
  return { filters, views }
}

function ProposalsPageInner() {
  const router = useRouter()
  const view = proposalViewFromParam(useSearchParams().get('view'))
  const [windows, setWindows] = useState<TickerWindows | null>(null)
  const [calendar, setCalendar] = useState<{ today: string; zone: string } | null>(null)
  const [showMoney, setShowMoney] = useState(false)
  const [showFinancials, setShowFinancials] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // The company's word for it (lawn: "Quote"; roofing keeps "Proposal").
  const word = useOrgProfile().terms.proposal
  const [proposals, setProposals] = useState<Proposal[]>([])
  const [currentUserId, setCurrentUserId] = useState('')
  const [userRole, setUserRole] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [shown, setShown] = useState(0)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await fetch('/api/proposals')
      if (!response.ok) {
        if (response.status === 401) {
          router.push('/login')
          return
        }
        const data = await response.json().catch(() => ({}))
        setError(data.error || `Failed to load ${word.toLowerCase()}s`)
        setProposals([])
        return
      }
      const { proposals: rows, role, current_user_id: uid, windows: w, show_money: money, show_financials: fin, today, time_zone: zone } = await response.json()
      setWindows(w ?? null)
      setCalendar(today && zone ? { today, zone } : null)
      setShowMoney(money === true)
      setShowFinancials(fin === true)
      setProposals(rows || [])
      setUserRole(role || '')
      setCurrentUserId(typeof uid === 'string' ? uid : '')
    } catch (err) {
      console.error('Error loading proposals:', err)
      setError(`Failed to load ${word.toLowerCase()}s`)
      setProposals([])
    } finally {
      setLoading(false)
    }
  }, [router, word])
  useEffect(() => { void load() }, [load])

  const handleDelete = useCallback(async (p: Proposal) => {
    if (!(await confirmDialog({ title: `Delete ${word.toLowerCase()} ${p.proposal_number}? This cannot be undone.`, destructive: true }))) return
    setDeletingId(p.id)
    try {
      const response = await fetch(`/api/proposals/${p.id}`, { method: 'DELETE' })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        toast.error(data.error || `Failed to delete ${word.toLowerCase()}`)
        return
      }
      setProposals((prev) => prev.filter((x) => x.id !== p.id))
    } catch (err) {
      console.error('Error deleting proposal:', err)
      toast.error(`Failed to delete ${word.toLowerCase()}`)
    } finally {
      setDeletingId(null)
    }
  }, [word])

  const sentAgo = useCallback((p: Proposal) => {
    if (!calendar || !p.sent_at || !['sent', 'viewed'].includes(p.status)) return null
    const days = daysSince(p.sent_at, calendar.today, calendar.zone)
    if (days === null) return null
    return { days, text: days === 0 ? 'Sent today' : days === 1 ? 'Sent yesterday' : `Sent ${days} days ago` }
  }, [calendar])

  const columns = useMemo<ColumnDef<Proposal, any>[]>(
    () => {
      const age = (p: Proposal, short = false) => {
        const sent = sentAgo(p)
        let text = sent?.text ?? null
        // On a phone the pill beside it already says "Sent".
        if (text && short && p.status === 'sent') text = text.replace(/^Sent (.)/, (_, c: string) => c.toUpperCase())
        // Amber once it has waited three days; before that, or on a deal already won or lost, it is just a fact.
        return sent && text ? <span className={cn('whitespace-nowrap text-ui-sm font-semibold', sent.days >= 3 && isWaiting(p) ? alertClass('warning').ink : 'text-ink')}>{text}</span> : null
      }
      return [
        {
          id: 'number',
          header: word,
          accessorFn: (p) => `${p.proposal_number} ${p.customer_name} ${p.customer_address}`,
          cell: (c) => {
            const p = c.row.original
            return (
              <span>
                <span className="line-clamp-2 min-w-[17rem]"><span className="font-semibold">{p.proposal_number}</span> · {p.customer_name}</span>
                <span className="block text-ui-sm font-normal text-ink">{stripCountry(p.customer_address ?? '')}</span>
              </span>
            )
          },
          // A phone says the amount on the name's line, so the address has the whole width under it.
          meta: { mobile: 'title', mobileCell: (p: Proposal) => <span className="flex items-start justify-between gap-3"><span className="line-clamp-2 min-w-0">{p.customer_name}</span><span className="shrink-0 tabular-nums">{formatMoney(Number(p.total) || 0)}</span></span> },
        },
        { accessorKey: 'title', header: 'Title', meta: { mobile: 'line', desktop: 'wide', mobileCell: (p: Proposal) => <span className="block whitespace-normal">{stripCountry(p.customer_address ?? '')}</span> } },
        {
          accessorKey: 'status',
          header: 'Status',
          cell: (c) => <span className="flex items-center gap-x-2 whitespace-nowrap"><StatusPill domain="proposal" value={c.getValue()} />{age(c.row.original)}</span>,
          meta: { mobile: 'pill', mobileCell: (p: Proposal) => <><StatusPill domain="proposal" value={p.status} />{age(p, true) ?? <span>{formatDate(p.created_at)}</span>}<span className="whitespace-nowrap">{p.proposal_number}</span></> },
        },
        { accessorKey: 'total', header: 'Total', cell: (c) => formatMoney(Number(c.getValue()) || 0), meta: { align: 'right', mobile: 'hide' } },
        { id: 'created', header: 'Created', accessorFn: (p) => p.created_at, cell: (c) => <span className="whitespace-nowrap">{formatDate(c.getValue())}</span> },
        { id: 'by', header: 'By', accessorFn: (p) => p.users?.full_name ?? '', cell: (c) => <span className="whitespace-nowrap">{c.getValue() as string}</span>, meta: { mobile: 'hide', desktop: 'wide' } },
      ]
    },
    [word, sentAgo]
  )

  const pieces = useMemo(() => weekPieces(windows, word), [windows, word])
  const filters = useMemo(() => [...FILTERS, ...pieces.filters], [pieces])
  const systemViews = useMemo(() => [...SYSTEM_VIEWS, ...pieces.views], [pieces])
  const acceptedValue = useMemo(() => acceptedValueAllTime(proposals), [proposals])

  // Counted from the very rows the list holds (under its search), so a tile and the list it opens can never disagree.
  const tiles = (api: TableApi<Proposal>): StatTile[] => {
    const stats = windows ? computeProposalStats(api.matching(NO_STAGE), windows) : null
    return proposalTiles(stats, word, showMoney).map((t) => {
      const patch = { ...NO_STAGE, ...TILE_FILTER[t.key!] }
      // Under a search a week-on-week change or a dollar total would be about a handful of rows: say what the number is instead.
      const narrowed = api.search ? { compare: undefined, hint: 'with your filters' } : null
      return { ...t, ...narrowed, keepHint: !narrowed && t.key === 'accepted' && showMoney, phoneOrder: t.key === 'waiting' ? -1 : undefined, selected: api.selected(patch), onClick: () => api.pick(patch) }
    })
  }
  const lower = word.toLowerCase()
  const newQuote = <NewQuoteActions word={word} />

  return (
    <PageShell width="list">
      <PageHeader
        title={`${word}s`}
        className="pb-0"
        inline
        meta={loading ? null : error ? <span>{`${word}s: —`}</span> : proposals.length === 0 ? null : (
          <span className="flex flex-wrap gap-x-4 text-ui-base text-ink">
            <span>{`${shown.toLocaleString('en-US')} ${shown === 1 ? lower : `${lower}s`}`}</span>
            {showFinancials && acceptedValue > 0 ? <span>Accepted, all time <span className="font-semibold tabular-nums">{formatMoney(acceptedValue)}</span></span> : null}
          </span>
        )}
        primary={newQuote}
      />
      {error ? (
        <LoadFailed what={`${lower}s`} onRetry={() => void load()} />
      ) : (
        <DataTable
          rowFix={(p) => `quote:${p.id}`}
          key={`${view ?? ''}:${windows ? 'ready' : 'wait'}`}
          columns={columns}
          data={proposals}
          loading={loading}
          tableKey="proposals"
          noun={[lower, `${lower}s`]}
          above={(api) => (api.blank ? null : <section aria-label={`${word}s at a glance`}><StatTiles tiles={tiles(api)} /></section>)}
          onShown={setShown}
          getRowId={(p) => p.id}
          getRowHref={(p) => `/proposals/${p.id}`}
          searchPlaceholder="Name or address"
          filters={filters}
          systemViews={systemViews}
          defaultViewId={view && systemViews.some((v) => v.id === view) ? view : 'sys:open'}
          initialSorting={NEWEST}
          rowActions={(p) =>
            currentUserId && userCanDeleteProposal({ status: p.status, createdBy: p.created_by, currentUserId, role: userRole }) ? (
              <MoreMenu
                icon={<MoreHorizontal className="h-5 w-5" strokeWidth={1.75} />}
                label={`More for ${lower} ${p.proposal_number}`}
                items={[{ key: 'delete', label: deletingId === p.id ? 'Deleting…' : `Delete ${lower}`, disabled: deletingId === p.id, onSelect: () => void handleDelete(p) }]}
              />
            ) : null
          }
          empty={proposals.length === 0
            ? { title: `No ${lower}s yet`, body: `Every ${lower} you build shows up here.` }
            : { title: `No ${lower}s match`, body: 'Try another view or clear the search.' }}
        />
      )}
    </PageShell>
  )
}

export default function ProposalsPage() {
  return (
    <Suspense fallback={null}>
      <ProposalsPageInner />
    </Suspense>
  )
}
