'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import type { ColumnDef } from '@tanstack/react-table'
import { leadOwnerLabel } from '@/lib/lead-owner-display'
import { Button } from '@/components/ui/button'
import { StatusPill } from '@/components/ui/badge'
import { StatTiles } from '@/components/ui/stat-tiles'
import { LEAD_WHEN_KEYS, isLeadWhen, leadTickerTiles, leadWhenLabel, type PipelineStats } from '@/lib/pipeline-tiles'
import { DataTable, type TableFilter, type TableView } from '@/components/ui/data-table'
import { formatPhone } from '@/lib/format'
import { useOrgCategories } from '@/hooks/useOrgCategories'
import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import { appointmentsWord } from '@/lib/industry-profiles'
import NewCustomerPlan from '@/components/service-plans/NewCustomerPlan'
import { activeCategories, categoryLabel } from '@/lib/categories'

type Lead = {
  id: string
  homeowner_name: string | null
  email: string | null
  phone: string | null
  address_text: string | null
  status: string
  source: string | null
  source_type: string | null
  channel: string | null
  campaign_id: string | null
  lead_source_id: string | null
  category?: string | null
  owner_user_id: string | null
  owner_display_name?: string | null
  created_at: string
  users: { full_name: string } | null
  campaigns: { name: string } | null
  lead_sources: { name: string } | null
  opportunity_id: string | null
  /** A stage-LEAD deal this person has no lead row for (see lib/pipeline-stage.ts): the row opens the deal. */
  deal_only?: boolean
}

type PipelineDeal = {
  id: string
  name: string | null
  phone: string | null
  email: string | null
  address_text: string | null
  status: string
  owner_name: string | null
  created_at: string
}

type Campaign = {
  id: string
  name: string
}

type LeadSource = {
  id: string
  name: string
}

type User = {
  id: string
  full_name: string
}

type Pagination = {
  page: number
  limit: number
  total: number
  totalPages: number
  hasMore: boolean
}

type Props = {
  profile: {
    id: string
    org_id: string
    role: string
  }
  canViewInbound: boolean
  campaigns: Campaign[]
  leadSources: LeadSource[]
  users: User[]
}

const ITEMS_PER_PAGE = 50

/** Leads can be tens of thousands of canvass pins, so paging, search and filters run on the server (/api/leads). */
export default function LeadsClient({ profile, canViewInbound, campaigns, leadSources, users }: Props) {
  const [leads, setLeads] = useState<Lead[]>([])
  const [loading, setLoading] = useState(true)
  const [total, setTotal] = useState(0)
  // Stage tabs: the server turns them on for people who work the whole pipeline (everyone else sees the list exactly as before).
  const [pipelineTabs, setPipelineTabs] = useState(false)
  const [pipelineDeals, setPipelineDeals] = useState<PipelineDeal[]>([])
  const [pipelineDealsFailed, setPipelineDealsFailed] = useState(false)
  // A ticker tile opens this list on its status (/leads?status=new) or its window (/leads?when=new_week): the same filters the table's own controls set.
  const sp = useSearchParams()
  const presetStatus = sp.get('status') || ''
  const presetWhen = isLeadWhen(sp.get('when')) ? (sp.get('when') as string) : ''
  const preset = useMemo(() => ({ ...(presetStatus ? { status: presetStatus } : {}), ...(presetWhen ? { when: presetWhen } : {}) }), [presetStatus, presetWhen])
  const [query, setQuery] = useState<{ page: number; search: string; filters: Record<string, string> }>({ page: 1, search: '', filters: preset })
  const firstPreset = useRef(true)
  useEffect(() => {
    if (firstPreset.current) { firstPreset.current = false; return }
    setQuery({ page: 1, search: '', filters: preset })
  }, [preset])
  const [stats, setStats] = useState<PipelineStats | null>(null)
  useEffect(() => {
    let live = true
    // ONE aggregate call (public.pipeline_lead_stats): the week's numbers, in the same scope as the list under them.
    void (async () => {
      try {
        const r = await fetch('/api/pipeline/stats?view=leads', { cache: 'no-store' })
        const d = r.ok ? await r.json() : null
        if (live) setStats(d?.stats ?? null)
      } catch {
        if (live) setStats(null)
      }
    })()
    return () => { live = false }
  }, [])
  const categories = useOrgCategories()
  // Companies not priced from a roof (lawn, cleaning) start every new caller from one "+ New customer" sheet.
  // Roofing's stage "inspection" shows the company's own visit word elsewhere (value unchanged; roofing reads "inspection" as before).
  const orgTerms = useOrgProfile().terms
  const inspectionWord = orgTerms.inspection.toLowerCase()
  const apptsWord = appointmentsWord(orgTerms.inspection)
  const startAll = !useOrgFeatures().squaresPricing
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [debounced, setDebounced] = useState(query)

  // Debounce typing; page / filter changes go through at once.
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setDebounced(query), 300)
    return () => { if (timer.current) clearTimeout(timer.current) }
  }, [query])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams({ page: String(debounced.page), limit: String(ITEMS_PER_PAGE), stage: 'lead' })
      const f = debounced.filters
      if (f.status) params.set('status', f.status)
      if (isLeadWhen(f.when)) params.set('when', f.when)
      if (debounced.search) params.set('search', debounced.search)
      if (f.campaign) params.set('campaign_id', f.campaign)
      if (f.source) params.set('source_id', f.source)
      if (f.owner) params.set('owner_id', f.owner)
      if (f.category) params.set('category', f.category)
      if (f.channel === 'inbound' || f.channel === 'outbound') params.set('channel', f.channel)
      const response = await fetch(`/api/leads?${params.toString()}`)
      if (!response.ok) {
        setLeads([])
        setTotal(0)
        return
      }
      const data = await response.json()
      let rows: Lead[] = data.leads || []
      if (!canViewInbound) rows = rows.filter((lead) => lead.channel === 'outbound' || !lead.channel || lead.owner_user_id === profile.id)
      setLeads(rows)
      setTotal(data.pagination?.total ?? rows.length)
      setPipelineTabs(Boolean(data.pipeline?.tabs))
      setPipelineDeals(Array.isArray(data.pipeline?.deals) ? data.pipeline.deals : [])
      setPipelineDealsFailed(Boolean(data.pipeline?.dealsFailed))
    } catch (error) {
      console.error('Error loading leads:', error)
      setLeads([])
      setTotal(0)
    } finally {
      setLoading(false)
    }
  }, [debounced, canViewInbound, profile.id])
  useEffect(() => { void load() }, [load])

  // Deals still at the LEAD stage that this person has no lead row for: first page, only when no filter is on (a filter is about lead
  // fields a deal does not have); the search box matches them by name, phone, email or address.
  const dealsHereOnly = pipelineTabs && (debounced.page !== 1 || Object.values(debounced.filters).some(Boolean))
  const searchedDeals = useMemo(() => {
    const q = debounced.search.trim().toLowerCase()
    return pipelineDeals.filter((d) => !q || [d.name, d.phone, d.email, d.address_text].some((v) => (v ?? '').toLowerCase().includes(q)))
  }, [pipelineDeals, debounced.search])
  // Never silently dropped: when a filter or a later page is on, say how many deals are not in this view.
  const dealsNotShown = dealsHereOnly ? searchedDeals.length : 0
  const dealRows = useMemo<Lead[]>(() => {
    if (!pipelineTabs || dealsHereOnly) return []
    return searchedDeals
      .map((d) => ({
        id: d.id, homeowner_name: d.name, email: d.email, phone: d.phone, address_text: d.address_text, status: d.status, source: null, source_type: null,
        channel: null, campaign_id: null, lead_source_id: null, owner_user_id: null, owner_display_name: d.owner_name, created_at: d.created_at,
        users: null, campaigns: null, lead_sources: null, opportunity_id: d.id, deal_only: true,
      }))
  }, [pipelineTabs, dealsHereOnly, searchedDeals])
  const rows = useMemo(() => [...dealRows, ...leads], [dealRows, leads])

  const columns = useMemo<ColumnDef<Lead, any>[]>(() => {
    const cols: ColumnDef<Lead, any>[] = [
      {
        id: 'lead',
        header: 'Lead',
        enableSorting: false,
        cell: (c) => {
          const l = c.row.original
          return (
            <span>
              <span className="font-semibold">{l.homeowner_name || 'N/A'}</span>
              <span className="block text-ui-sm text-ink-muted">{l.phone ? formatPhone(l.phone) : l.email || 'No contact'}</span>
            </span>
          )
        },
        meta: { mobile: 'title' },
      },
      { id: 'address', header: 'Address', enableSorting: false, accessorFn: (l) => l.address_text ?? '', cell: (c) => <span className="block max-w-[14rem] truncate">{(c.getValue() as string) || 'N/A'}</span> },
      { id: 'status', header: 'Status', enableSorting: false, accessorFn: (l) => l.status, cell: (c) => (c.row.original.deal_only ? <span className="capitalize">{String(c.getValue()).replace(/_/g, ' ')}</span> : <StatusPill domain="lead" value={c.getValue()} />) },
    ]
    if (canViewInbound) cols.push({ id: 'channel', header: 'Channel', enableSorting: false, accessorFn: (l) => l.channel ?? '', cell: (c) => (c.getValue() ? <span className="capitalize">{c.getValue()}</span> : '—'), meta: { mobile: 'hide' } })
    if (categories && categories.length > 0) cols.push({ id: 'category', header: 'Category', enableSorting: false, accessorFn: (l) => l.category ?? '', cell: (c) => (c.getValue() ? categoryLabel(c.getValue() as string, categories) : '—'), meta: { mobile: 'hide' } })
    cols.push(
      {
        id: 'source',
        header: 'Source',
        enableSorting: false,
        accessorFn: (l) => l.lead_sources?.name || l.source || '',
        cell: (c) => {
          const l = c.row.original
          return (
            <span>
              {(c.getValue() as string) || '—'}
              {l.campaigns?.name ? <span className="block text-ui-sm text-ink-muted">{l.campaigns.name}</span> : null}
            </span>
          )
        },
        meta: { mobile: 'hide' },
      },
      { id: 'owner', header: 'Owner', enableSorting: false, accessorFn: (l) => leadOwnerLabel(l) },
      {
        id: 'opp',
        header: 'Opportunity',
        enableSorting: false,
        accessorFn: (l) => l.opportunity_id ?? '',
        cell: (c) => (c.getValue() ? <Link href={`/opportunities/${c.getValue()}`} className="font-semibold underline underline-offset-2">Open</Link> : '—'),
        meta: { mobile: 'hide' },
      }
    )
    return cols
  }, [canViewInbound, categories])

  const filters = useMemo<TableFilter<Lead>[]>(() => {
    const f: TableFilter<Lead>[] = [
      { key: 'status', label: 'Status', options: ['new', 'contacted', 'appointment', 'inspection', 'estimate_sent', 'won', 'lost'].map((v) => ({ value: v, label: v === 'inspection' ? inspectionWord : v.replace(/_/g, ' ') })) },
    ]
    if (canViewInbound) f.push({ key: 'channel', label: 'Channel', options: [{ value: 'inbound', label: 'Inbound' }, { value: 'outbound', label: 'Outbound' }] })
    if (canViewInbound && campaigns.length > 0) f.push({ key: 'campaign', label: 'Campaign', options: campaigns.map((c) => ({ value: c.id, label: c.name })) })
    if (canViewInbound && leadSources.length > 0) f.push({ key: 'source', label: 'Source', options: leadSources.map((s) => ({ value: s.id, label: s.name })) })
    if (categories && activeCategories(categories).length > 0) f.push({ key: 'category', label: 'Category', options: activeCategories(categories).map((c) => ({ value: c.slug, label: c.label })) })
    if (users.length > 0) f.push({ key: 'owner', label: 'Owner', options: [{ value: 'unassigned', label: 'Unassigned' }, ...users.map((u) => ({ value: u.id, label: u.full_name }))] })
    // A ticker tile's window (hidden: no dropdown, a removable chip while it is on).
    f.push({ key: 'when', label: 'Window', hidden: true, options: LEAD_WHEN_KEYS.map((k) => ({ value: k, label: leadWhenLabel(k, apptsWord) })) })
    return f
  }, [canViewInbound, campaigns, leadSources, users, categories, inspectionWord, apptsWord])

  const systemViews = useMemo<TableView[]>(() => {
    const views: TableView[] = [{ id: 'sys:new', name: 'New leads', state: { sorting: [], search: '', filters: { status: 'new' } } }]
    if (users.length > 0) views.push({ id: 'sys:unassigned', name: 'Unassigned', state: { sorting: [], search: '', filters: { owner: 'unassigned' } } })
    if (canViewInbound) {
      views.push({ id: 'sys:inbound', name: 'Inbound', state: { sorting: [], search: '', filters: { channel: 'inbound' } } })
      views.push({ id: 'sys:outbound', name: 'Outbound', state: { sorting: [], search: '', filters: { channel: 'outbound' } } })
    }
    return views
  }, [canViewInbound, users.length])

  return (
    <div className="flex flex-col gap-4">
      <StatTiles memoryPrefix="leads" tiles={leadTickerTiles(stats, apptsWord)} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui-base text-ink-muted">{(total + dealRows.length).toLocaleString()} leads</p>
        {dealsNotShown > 0 ? <p className="text-ui-base text-ink">{dealsNotShown.toLocaleString()} {dealsNotShown === 1 ? 'deal' : 'deals'} not shown here (a filter or a later page is on). Clear the filters and go to page 1 to see {dealsNotShown === 1 ? 'it' : 'them'}.</p> : null}
        {pipelineDealsFailed ? <p className="text-ui-base text-ink">Some deals could not be loaded here. Open Opportunities to see them.</p> : null}
        {startAll ? <NewCustomerPlan size="md" /> : <Button asChild><Link href="/leads/new">New lead</Link></Button>}
      </div>
      <DataTable
        key={`${presetStatus}|${presetWhen}`}
        initialFilters={Object.keys(preset).length > 0 ? preset : undefined}
        columns={columns}
        data={rows}
        loading={loading}
        tableKey="leads"
        getRowId={(l) => l.id}
        getRowHref={(l) => (l.deal_only ? `/opportunities/${l.id}` : `/leads/${l.id}`)}
        searchPlaceholder="Search name, email, phone or address"
        filters={filters}
        systemViews={systemViews}
        server={{ total, page: query.page, pageSize: ITEMS_PER_PAGE, onQuery: (q) => setQuery({ page: q.page, search: q.search, filters: q.filters }) }}
        empty={{ title: 'No leads found', body: 'Try clearing a filter or another view.' }}
      />
    </div>
  )
}
