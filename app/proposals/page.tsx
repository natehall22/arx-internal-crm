'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import type { ColumnDef } from '@tanstack/react-table'

import Nav from '@/components/Nav'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { DataTable, type TableFilter, type TableView } from '@/components/ui/data-table'
import { PageHeader } from '@/components/ui/page-header'
import { StatTiles } from '@/components/ui/stat-tiles'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { toast } from '@/components/ui/toast'
import { StatusPill } from '@/components/ui/badge'
import { formatDate, formatMoney } from '@/lib/format'
import { acceptedSoFar, acceptedValueAllTime, computeProposalStats, proposalTiles, proposalViewFromParam, sentSoFar } from '@/lib/proposal-tiles'
import type { TickerWindows } from '@/lib/ticker-windows'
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
  users?: { full_name: string }
}

const OPEN = new Set(['draft', 'sent', 'viewed'])
const groupOf = (p: Proposal) => (p.status === 'accepted' ? 'accepted' : OPEN.has(p.status) ? 'open' : 'closed')
const NEWEST = [{ id: 'created', desc: true }]

const FILTERS: TableFilter<Proposal>[] = [
  { key: 'group', label: 'Stage', hidden: true, options: [{ value: 'open', label: 'Open' }, { value: 'accepted', label: 'Accepted' }, { value: 'closed', label: 'Declined / expired' }], accessor: groupOf },
  { key: 'status', label: 'Status', options: ['draft', 'sent', 'viewed', 'accepted', 'declined', 'expired'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })), accessor: (p) => p.status },
]
const SYSTEM_VIEWS: TableView[] = [
  { id: 'sys:open', name: 'Open (draft, sent, viewed)', state: { sorting: NEWEST, search: '', filters: { group: 'open' } } },
  { id: 'sys:sent', name: 'Sent, waiting on the customer', state: { sorting: NEWEST, search: '', filters: { status: 'sent' } } },
  { id: 'sys:drafts', name: 'Drafts (not sent yet)', state: { sorting: NEWEST, search: '', filters: { status: 'draft' } } },
  { id: 'sys:accepted', name: 'Accepted', state: { sorting: NEWEST, search: '', filters: { group: 'accepted' } } },
  { id: 'sys:closed', name: 'Declined / expired', state: { sorting: NEWEST, search: '', filters: { group: 'closed' } } },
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
      const { proposals: rows, role, current_user_id: uid, windows: w, show_money: money, show_financials: fin } = await response.json()
      setWindows(w ?? null)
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

  const columns = useMemo<ColumnDef<Proposal, any>[]>(
    () => [
      {
        id: 'number',
        header: word,
        accessorFn: (p) => `${p.proposal_number} ${p.customer_name} ${p.customer_address}`,
        cell: (c) => {
          const p = c.row.original
          return (
            <span>
              <span className="font-semibold">{p.proposal_number}</span> · {p.customer_name}
              <span className="block text-ui-sm text-ink-muted">{p.customer_address}</span>
            </span>
          )
        },
        meta: { mobile: 'title' },
      },
      { accessorKey: 'title', header: 'Title', meta: { mobile: 'hide' } },
      { accessorKey: 'status', header: 'Status', cell: (c) => <StatusPill domain="proposal" value={c.getValue()} /> },
      { accessorKey: 'total', header: 'Total', cell: (c) => formatMoney(Number(c.getValue()) || 0), meta: { align: 'right' } },
      { id: 'created', header: 'Created', accessorFn: (p) => p.created_at, cell: (c) => formatDate(c.getValue()) },
      { id: 'by', header: 'By', accessorFn: (p) => p.users?.full_name ?? '', meta: { mobile: 'hide' } },
    ],
    [word]
  )

  const pieces = useMemo(() => weekPieces(windows, word), [windows, word])
  const filters = useMemo(() => [...FILTERS, ...pieces.filters], [pieces])
  const systemViews = useMemo(() => [...SYSTEM_VIEWS, ...pieces.views], [pieces])
  // Counted from the very rows the list holds, so a tile and the view it opens can never disagree.
  const acceptedValue = useMemo(() => acceptedValueAllTime(proposals), [proposals])
  const tiles = useMemo(() => proposalTiles(windows && !loading && !error ? computeProposalStats(proposals, windows) : null, word, showMoney), [windows, loading, error, proposals, word, showMoney])
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6">
        <PageHeader title={`${word}s`} subtitle={`Create and manage customer ${word.toLowerCase()}s`} actions={<NewQuoteActions word={word} />} />
        {error ? <p role="alert" className="text-ui-base text-danger">{error}</p> : null}
        <section aria-label={`${word}s at a glance`}><StatTiles tiles={tiles} /></section>
        {showFinancials && !loading && !error ? <p className="text-ui-base text-ink-muted">{`Accepted value, all time: ${formatMoney(acceptedValue)}`}</p> : null}
        <DataTable
          rowFix={(p) => `quote:${p.id}`}
          key={`${view ?? ''}:${windows ? 'ready' : 'wait'}`}
          columns={columns}
          data={proposals}
          loading={loading}
          tableKey="proposals"
          getRowId={(p) => p.id}
          getRowHref={(p) => `/proposals/${p.id}`}
          searchPlaceholder="Search customer, address or number"
          filters={filters}
          systemViews={systemViews}
          defaultViewId={view && systemViews.some((v) => v.id === view) ? view : 'sys:open'}
          initialSorting={NEWEST}
          rowActions={(p) =>
            currentUserId && userCanDeleteProposal({ status: p.status, createdBy: p.created_by, currentUserId, role: userRole }) ? (
              <Button variant="ghost" size="sm" onClick={() => handleDelete(p)} disabled={deletingId === p.id} aria-label={`Delete ${word.toLowerCase()} ${p.proposal_number}`}>
                {deletingId === p.id ? 'Deleting…' : 'Delete'}
              </Button>
            ) : null
          }
          empty={{ title: `No ${word.toLowerCase()}s match`, body: 'Try another view, or build one.', action: <Button asChild><Link href="/proposals/builder">{`New ${word.toLowerCase()}`}</Link></Button> }}
        />
      </main>
    </div>
  )
}

export default function ProposalsPage() {
  return (
    <Suspense fallback={null}>
      <ProposalsPageInner />
    </Suspense>
  )
}
