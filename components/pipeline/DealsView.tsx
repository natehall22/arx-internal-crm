'use client'

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { customersWonPath, dealTickerTiles, dealTileLabel, isDealTile, type PipelineStats } from '@/lib/pipeline-tiles'
import { matchesInOtherTabs } from '@/lib/pipeline-stage'
import { customerViewPath } from '@/lib/customer-tiles'
import { FORECAST_PERIODS, forecastRowLabel, isForecastRowKey } from '@/lib/forecast-row-keys'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import DealPanel from '@/components/pipeline/DealPanel'
import { useSidePanelUrl } from '@/components/ui/side-panel'
import { panelUrl, parsePanelState, withoutPanelParams } from '@/lib/side-panel'
import { dealTypeLabel } from '@/lib/org-profile'
import OpportunitiesTable from '@/components/opportunities/OpportunitiesTable'
import InsideSalesFollowUpDrawer from '@/components/opportunities/InsideSalesFollowUpDrawer'
import {
  DEFAULT_INSPECTION_OUTCOMES,
  sortInspectionOutcomes,
  type InspectionOutcomeConfigRow,
} from '@/lib/inspection-outcomes'
import {
  applyOpportunityListFilters,
  buildOpportunityListQuery,
  EMPTY_OPPORTUNITY_LIST_FILTERS,
  filtersFromSearchParams,
  type OpportunityListFilters,
} from '@/lib/opportunity-list-filters'
import { type OpportunityListRow as Opportunity } from '@/components/opportunities/opportunity-list-shared'
import PhoneLink from '@/components/PhoneLink'
import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import { t } from '@/lib/org-profile'
import { insideSalesFeatureTabs } from '@/lib/inside-sales-follow-up'

type InsideSalesActivity = {
  id: string
  type: string
  body: string | null
  created_at: string
  users?: { full_name?: string | null } | { full_name?: string | null }[] | null
}

type InsideSalesItem = {
  id: string
  status: string | null
  address_text: string | null
  project_type: string | null
  inspection_notes: string | null
  follow_up_at: string | null
  customerName: string
  customerPhone: string | null
  followUpKind: 'didnt_sit' | 'handoff' | 'knockback' | 'storm'
  knockback_reason?: string | null
  followUpOutcomeLabel?: string | null
  followUpStatus: string | null
  callableNow: boolean
  eligibleAtIso: string | null
  adminHandoffDelayDays: number | null
  assignedToName: string | null
  closerName: string | null
  activities: InsideSalesActivity[]
  story?: string
  objective?: string
  attemptCount?: number
  lastAttemptAt?: string | null
  daysInQueue?: number | null
  overdueDays?: number | null
}

export default function DealsView() {
  /** Storm alerts switched off (Settings → Features): no Storm filter or count card (same rule as /inside-sales). */
  const orgFeaturesNow = useOrgFeatures()
  const featureTabs = insideSalesFeatureTabs(orgFeaturesNow)
  const orgWords = useOrgProfile()
  const inspectionWord = t(orgWords, 'inspection')
  // The Project Type filter is roofing-only (the API says; until it answers, the profile does).
  const [projectTypeFilterApi, setProjectTypeFilterApi] = useState<boolean | null>(null)
  const showProjectType = projectTypeFilterApi ?? orgWords.id === 'roofing'
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [opportunities, setOpportunities] = useState<Opportunity[]>([])
  // Stage tabs (lib/pipeline-stage.ts): on only when the server says so; each deal then carries its stage. Off = every deal, as before.
  const [stageTabs, setStageTabs] = useState(false)
  // The server says whether THIS person's won deals live on the Customers page (whole-company scope + may open it); otherwise they stay in this list.
  const [wonToCustomers, setWonToCustomers] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showFilters, setShowFilters] = useState(false)
  const [insideSalesItems, setInsideSalesItems] = useState<InsideSalesItem[]>([])
  const [insideSalesLoading, setInsideSalesLoading] = useState(true)
  const [insideSalesError, setInsideSalesError] = useState<string | null>(null)
  const [insideSalesAccessChecked, setInsideSalesAccessChecked] = useState(false)
  const [canViewInsideSalesTab, setCanViewInsideSalesTab] = useState(false)
  const [canSelfAssignInsideSales, setCanSelfAssignInsideSales] = useState(false)
  const [inspectionOutcomeRows, setInspectionOutcomeRows] = useState<InspectionOutcomeConfigRow[]>(() =>
    sortInspectionOutcomes([...DEFAULT_INSPECTION_OUTCOMES], { includeInactive: true })
  )

  const filters = useMemo(() => filtersFromSearchParams(searchParams), [searchParams])
  const [searchInput, setSearchInput] = useState(filters.q)
  const activeView = searchParams.get('view') === 'inside_sales' ? 'inside_sales' : 'all'
  // What is ON SCREEN in the table (its own filter state; the URL only holds what the page was opened with).
  // Tagged with the address it was reported under: state from an older address (another tab, a cleared filter) is ignored, so
  // clicking the Opportunities tab from Customers + Won can't read the old 'won' and bounce back.
  const addressKey = withoutPanelParams(searchParams.toString())
  const [reported, setReported] = useState<{ key: string; f: OpportunityListFilters } | null>(null)
  const tableFilters = reported && reported.key === addressKey ? reported.f : null
  const setTableFilters = useCallback((f: OpportunityListFilters) => setReported({ key: addressKey, f }), [addressKey])
  const shownStatus = tableFilters ? tableFilters.status : (searchParams.get('status') ?? '')
  // A ticker tile (/opportunities?tile=waiting) opens THIS list on exactly the deals it counted, whatever tab they sit in (a quote sent
  // this week may be won since): the ids come from the same SQL as the number (public.pipeline_deal_tile_ids).
  const tileParam = searchParams.get('tile')
  const tile = isDealTile(tileParam) ? tileParam : null
  const [stats, setStats] = useState<PipelineStats | null>(null)
  const [tileIds, setTileIds] = useState<{ tile: string; ids: Set<string> | null } | null>(null)
  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const r = await fetch('/api/pipeline/stats?view=deals', { cache: 'no-store' })
        const d = r.ok ? await r.json() : null
        if (live) setStats(d?.stats ?? null)
      } catch {
        if (live) setStats(null)
      }
    })()
    return () => { live = false }
  }, [])
  useEffect(() => {
    if (!tile) { setTileIds(null); return }
    let live = true
    void (async () => {
      try {
        const r = await fetch(`/api/pipeline/stats?view=deals&tile=${tile}`, { cache: 'no-store' })
        const d = r.ok ? await r.json() : null
        if (live) setTileIds({ tile, ids: Array.isArray(d?.ids) ? new Set<string>(d.ids) : null })
      } catch {
        if (live) setTileIds({ tile, ids: null })
      }
    })()
    return () => { live = false }
  }, [tile])
  const tileRef = useRef<string | null>(tile)
  tileRef.current = tile
  // A Reports -> Forecast row (/opportunities?forecast=<row>&period=quarter) opens THIS list on exactly the deals that row counted:
  // the ids come from the same rows the forecast numbers use (lib/forecast-rows.ts), whatever tab the deals sit in.
  const forecastParam = searchParams.get('forecast')
  const forecastKey = !tile && isForecastRowKey(forecastParam) ? forecastParam : null
  const periodParam = searchParams.get('period')
  const forecastPeriod = (FORECAST_PERIODS as readonly string[]).includes(String(periodParam)) ? String(periodParam) : 'quarter'
  const forecastRef = useRef<{ row: string; period: string } | null>(null)
  forecastRef.current = forecastKey ? { row: forecastKey, period: forecastPeriod } : null
  const [forecastIds, setForecastIds] = useState<{ id: string; ids: Set<string> | null; label: string; unlinked: number; unlinkedAppts: number; jobs: number } | null>(null)
  const forecastId = forecastKey ? `${forecastKey}|${forecastPeriod}` : null
  useEffect(() => {
    if (!forecastKey) { setForecastIds(null); return }
    let live = true
    const id = `${forecastKey}|${forecastPeriod}`
    void (async () => {
      try {
        const r = await fetch(`/api/reports/forecast/ids?row=${encodeURIComponent(forecastKey)}&period=${forecastPeriod}`, { cache: 'no-store' })
        const d = r.ok ? await r.json() : null
        const ok = d && d.kind === 'deals' && Array.isArray(d.ids)
        if (live) setForecastIds({ id, ids: ok ? new Set<string>(d.ids) : null, label: ok ? String(d.label) : forecastRowLabel(forecastKey), unlinked: ok ? Number(d.unlinkedJobs) || 0 : 0, unlinkedAppts: ok ? Number(d.unlinkedAppointments) || 0 : 0, jobs: ok ? Number(d.jobCount) || 0 : 0 })
      } catch {
        if (live) setForecastIds({ id, ids: null, label: forecastRowLabel(forecastKey), unlinked: 0, unlinkedAppts: 0, jobs: 0 })
      }
    })()
    return () => { live = false }
  }, [forecastKey, forecastPeriod])
  const forecastReady = forecastId !== null && forecastIds?.id === forecastId
  const forecastFailed = forecastReady && forecastIds?.ids === null
  const forecastActive = forecastReady && !forecastFailed
  const tileReady = tile !== null && tileIds?.tile === tile
  const tileFailed = tileReady && tileIds?.ids === null
  const tileActive = tileReady && !tileFailed
  const stageOpportunities = useMemo(() => {
    if (tileActive) return opportunities.filter((o) => tileIds!.ids!.has(o.id))
    if (forecastActive) return opportunities.filter((o) => forecastIds!.ids!.has(o.id))
    // Stage tabs: the Opportunities tab holds the deals with a sent quote (won deals are customers, on the Customers page).
    return stageTabs ? opportunities.filter((o) => (o as Opportunity & { list_stage?: string }).list_stage === 'opportunity') : opportunities
  }, [opportunities, stageTabs, tileActive, tileIds, forecastActive, forecastIds])

  useEffect(() => {
    setSearchInput(filters.q)
  }, [filters.q])

  const activeFilters = useMemo(
    () => ({ ...filters, q: searchInput }),
    [filters, searchInput]
  )
  const deferredFilters = useDeferredValue(activeFilters)

  // An old link or bookmark (/opportunities?status=won) goes where won deals live now: the Customers page, on its bought customers.
  const wantsWon = searchParams.get('status') === 'won'
  useEffect(() => {
    if (wonToCustomers && wantsWon) router.replace(customerViewPath('customers'))
  }, [wonToCustomers, wantsWon, router])

  // Records matching the filters that sit in another tab: said out loud, never silently hidden.
  const otherTabs = useMemo(() => {
    if (!stageTabs || loading || error || tile || forecastKey) return null
    const here = new Set(stageOpportunities)
    const rest = opportunities.filter((o) => !here.has(o))
    // Only when a filter or a search is ON (the table's own state): with none, every sibling deal would "match".
    const f = tableFilters ?? filters
    if (!(f.q || f.status || f.inspection_outcome || (showProjectType && f.project_type))) return null
    const matching = applyOpportunityListFilters(rest as never[], showProjectType ? f : { ...f, project_type: '' }) as Array<{ list_stage?: string | null }>
    const counts = matchesInOtherTabs(matching, 'opportunity')
    return counts.lead + counts.won > 0 ? counts : null
  }, [stageTabs, loading, error, tile, forecastKey, opportunities, stageOpportunities, tableFilters, filters, showProjectType])

  // The banner's links (never an empty banner). The Customers link carries the typed search.
  const typedSearch = (tableFilters ?? filters).q
  const otherTabLinks = useMemo(
    () =>
      otherTabs
        ? [
            wonToCustomers && otherTabs.won > 0 ? { n: otherTabs.won, label: 'Customers', href: customerViewPath('customers', typedSearch) } : null,
            otherTabs.lead > 0 ? { n: otherTabs.lead, label: 'Leads', href: '/leads' } : null,
          ].filter((x): x is { n: number; label: string; href: string } => x !== null)
        : [],
    [otherTabs, wonToCustomers, typedSearch]
  )

  const outcomeLookup = useMemo(() => {
    const map = new Map<string, InspectionOutcomeConfigRow>()
    for (const row of inspectionOutcomeRows) {
      map.set(row.id, row)
      map.set(row.id.toLowerCase(), row)
    }
    return map
  }, [inspectionOutcomeRows])

  const loadOpportunities = async () => {
    setLoading(true)
    setError(null)

    try {
      const response = await fetch('/api/opportunities?full=true', {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        setError(data.error || 'Failed to load opportunities')
        setOpportunities([])
        return
      }

      const { opportunities: opps, projectTypeFilter, pipeline: pipelineInfo } = await response.json()
      setOpportunities(opps || [])
      setStageTabs(Boolean(pipelineInfo?.tabs))
      setWonToCustomers(Boolean(pipelineInfo?.tabs && pipelineInfo?.wonToCustomers))
      setProjectTypeFilterApi(typeof projectTypeFilter === 'boolean' ? projectTypeFilter : null)
    } catch (err) {
      console.error('Error loading opportunities:', err)
      setError('Failed to load opportunities')
      setOpportunities([])
    } finally {
      setLoading(false)
    }
  }

  const loadInsideSales = useCallback(async () => {
    setInsideSalesLoading(true)
    setInsideSalesError(null)

    try {
      const response = await fetch(`/api/opportunities/inside-sales?_t=${Date.now()}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      })

      if (response.status === 403) {
        setCanViewInsideSalesTab(false)
        setCanSelfAssignInsideSales(false)
        setInsideSalesItems([])
        return
      }

      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to load inside sales queue')
      }

      const data = await response.json()
      setCanViewInsideSalesTab(Boolean(data.canView))
      setCanSelfAssignInsideSales(Boolean(data.canSelfAssign))
      const rawItems = Array.isArray(data.items) ? data.items : []
      setInsideSalesItems(
        rawItems.map((item: any) => ({
          ...item,
          callableNow: item.callableNow !== false,
          eligibleAtIso: item.eligibleAtIso ?? null,
          adminHandoffDelayDays:
            typeof item.adminHandoffDelayDays === 'number' ? item.adminHandoffDelayDays : null,
        }))
      )
    } catch (err) {
      console.error('Error loading inside sales queue:', err)
      setInsideSalesError(err instanceof Error ? err.message : 'Failed to load inside sales queue')
      setCanViewInsideSalesTab(true)
      setInsideSalesItems([])
    } finally {
      setInsideSalesAccessChecked(true)
      setInsideSalesLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/inspections/outcomes?include_inactive=1', {
          credentials: 'same-origin',
        })
        if (!res.ok) return
        const data = await res.json()
        if (!cancelled && Array.isArray(data.outcomes)) {
          setInspectionOutcomeRows(data.outcomes)
        }
      } catch {
        // keep defaults
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    loadOpportunities()
  }, [])

  useEffect(() => {
    loadInsideSales()
  }, [loadInsideSales])

  useEffect(() => {
    if (insideSalesAccessChecked && activeView === 'inside_sales' && !canViewInsideSalesTab) {
      const next = new URLSearchParams(searchParams.toString())
      next.delete('view')
      router.replace(next.toString() ? `${pathname}?${next.toString()}` : pathname, { scroll: false })
    }
  }, [activeView, canViewInsideSalesTab, insideSalesAccessChecked, pathname, router, searchParams])

  const pushFiltersToUrl = useCallback(
    (nextFilters: OpportunityListFilters, opts?: { dropTile?: boolean }) => {
      const query = buildOpportunityListQuery(nextFilters)
      const next = query ? new URLSearchParams(query) : new URLSearchParams()
      if (activeView === 'inside_sales') next.set('view', 'inside_sales')
      // A tile stays on while the person searches or filters inside it; only its chip (or Clear filters) takes it off.
      if (!opts?.dropTile && tileRef.current) next.set('tile', tileRef.current)
      if (!opts?.dropTile && forecastRef.current) { next.set('forecast', forecastRef.current.row); next.set('period', forecastRef.current.period) }
      // The open deal stays open while the list behind it is searched or filtered.
      router.replace(panelUrl(pathname, next.toString(), parsePanelState(new URLSearchParams(window.location.search))), { scroll: false })
    },
    [activeView, pathname, router]
  )

  useEffect(() => {
    if (searchInput === filters.q) return
    const timer = setTimeout(() => {
      pushFiltersToUrl({ ...filters, q: searchInput })
    }, 300)
    return () => clearTimeout(timer)
  }, [searchInput, filters, pushFiltersToUrl])

  const panel = useSidePanelUrl()

  const filteredInsideSalesItems = useMemo(() => {
    const query = deferredFilters.q.trim().toLowerCase()
    const status = deferredFilters.status.trim().toLowerCase()
    const projectType = showProjectType ? deferredFilters.project_type.trim().toLowerCase() : ''
    const queueTypeRaw = deferredFilters.inspection_outcome.trim().toLowerCase()
    const queueType =
      queueTypeRaw === 'insurance' ? 'handoff' : queueTypeRaw

    return insideSalesItems.filter((item) => {
      if (query) {
        const matchesQuery = [
          item.customerName,
          item.customerPhone,
          item.address_text,
          item.assignedToName,
          item.closerName,
        ].some((value) => String(value || '').toLowerCase().includes(query))
        if (!matchesQuery) return false
      }

      if (status && String(item.status || '').toLowerCase() !== status) return false
      if (projectType && String(item.project_type || '').toLowerCase() !== projectType) return false

      if (queueTypeRaw === 'callable') {
        if (!item.callableNow) return false
      } else if (queueTypeRaw === 'waiting_rep') {
        if (item.callableNow) return false
      } else {
        if (queueType && queueType !== 'none' && item.followUpKind !== queueType) return false
        if (queueType === 'none') return false
      }

      return true
    })
  }, [deferredFilters, insideSalesItems, showProjectType])

  const setFilter = (key: 'status' | 'inspection_outcome' | 'project_type', value: string) => {
    pushFiltersToUrl({ ...filters, [key]: value, q: searchInput })
  }

  const clearFilters = () => {
    setSearchInput('')
    pushFiltersToUrl(EMPTY_OPPORTUNITY_LIST_FILTERS, { dropTile: true })
  }

  const setView = (view: 'all' | 'inside_sales') => {
    const next = new URLSearchParams(searchParams.toString())
    if (view === 'inside_sales') {
      next.set('view', 'inside_sales')
    } else {
      next.delete('view')
    }
    router.replace(next.toString() ? `${pathname}?${next.toString()}` : pathname, { scroll: false })
  }

  const hasActiveFilters =
    activeFilters.q || activeFilters.status || activeFilters.inspection_outcome || (showProjectType && activeFilters.project_type)
  // Built from the deferred filters, not the live input: these strings go into every
  // row's href, and a new href on each keystroke re-fires next/link prefetch for every
  // visible row. Deferred also keeps them in sync with the list actually on screen.
  const insideSalesDetailQueryString = useMemo(() => {
    const next = new URLSearchParams()
    next.set('view', 'inside_sales')
    if (deferredFilters.q) next.set('q', deferredFilters.q)
    if (deferredFilters.status) next.set('status', deferredFilters.status)
    if (deferredFilters.inspection_outcome) next.set('inspection_outcome', deferredFilters.inspection_outcome)
    if (deferredFilters.project_type) next.set('project_type', deferredFilters.project_type)
    return next.toString()
  }, [deferredFilters])

  const insideSalesCounts = useMemo(() => {
    const counts = {
      total: insideSalesItems.length,
      readyToCall: 0,
      didntSit: 0,
      handoff: 0,
      knockback: 0,
      storm: 0,
    }
    for (const item of insideSalesItems) {
      if (item.callableNow) counts.readyToCall += 1
      if (item.followUpKind === 'didnt_sit') counts.didntSit += 1
      else if (item.followUpKind === 'handoff') counts.handoff += 1
      else if (item.followUpKind === 'knockback') counts.knockback += 1
      else if (item.followUpKind === 'storm') counts.storm += 1
    }
    return counts
  }, [insideSalesItems])

  // Empty list while the tiles count deals that live elsewhere (a signed deal is a customer): say so, with the link, instead of "no match".
  const wonThisWeek = stats?.won_week ?? 0
  const emptyOpportunities =
    wonToCustomers && !tileActive && !forecastKey && !loading && stageOpportunities.length === 0 && !hasActiveFilters && wonThisWeek > 0
      ? {
          title: 'No open opportunities',
          body: `${wonThisWeek} won this week. Won deals move to Customers.`,
          action: (
            <Button asChild variant="secondary" className="min-h-tap">
              <Link href={customersWonPath('won_week')}>See them in Customers</Link>
            </Button>
          ),
        }
      : undefined
  const dealTiles: StatTile[] = dealTickerTiles(stats, t(orgWords, 'proposal'), { wonToCustomers })

  return (
    <>
      <div>
        <StatTiles tiles={dealTiles} className="mb-4" />
        <div className="flex justify-between items-center mb-4">
          <div>
            <p className="text-gray-700 text-sm">
              {activeView === 'inside_sales' ? (
                <>
                  {filteredInsideSalesItems.length} below · {insideSalesCounts.readyToCall} ready for calls · waiting
                  leads after that (already sorted)
                </>
              ) : (
                `${stageOpportunities.length} ${forecastKey ? 'deals in this row' : tileActive ? (stageOpportunities.length === 1 ? 'deal' : 'deals') : 'opportunities'}`
              )}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setView('all')}
                className={`min-h-[44px] rounded-full px-4 py-2 text-sm font-medium ${
                  activeView === 'all' ? 'bg-gray-900 text-white' : 'border border-gray-200 bg-white text-gray-700'
                }`}
              >
                All Opportunities
              </button>
              {insideSalesAccessChecked && canViewInsideSalesTab && (
                <button
                  type="button"
                  onClick={() => setView('inside_sales')}
                  className={`min-h-[44px] rounded-full px-4 py-2 text-sm font-medium ${
                    activeView === 'inside_sales'
                      ? 'bg-amber-500 text-white'
                      : 'border border-gray-200 bg-white text-gray-700'
                  }`}
                >
                  Inside Sales ({insideSalesCounts.readyToCall}/{insideSalesCounts.total})
                </button>
              )}
            </div>
          </div>
          <button
            onClick={() => setShowFilters(!showFilters)}
            className={`min-h-[44px] md:hidden items-center ${activeView === 'inside_sales' ? 'flex' : 'hidden'} gap-1.5 px-3 py-2 bg-white border rounded-lg text-sm text-gray-700 shadow-sm`}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2a1 1 0 01-.293.707L13 13.414V19a1 1 0 01-.553.894l-4 2A1 1 0 017 21v-7.586L3.293 6.707A1 1 0 013 6V4z" />
            </svg>
            Filters
            {hasActiveFilters && <span className="w-2 h-2 rounded-full bg-brand-700 ml-0.5" />}
          </button>
        </div>

        <div className={`bg-white shadow rounded-lg p-4 mb-4 sm:mb-6 ${showFilters ? 'block' : 'hidden'} md:block ${activeView === 'inside_sales' ? '' : '!hidden'}`}>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4">
            <div className="sm:col-span-2 lg:col-span-1">
              <label className="block text-xs font-medium text-gray-700 mb-1">Search</label>
              <input
                type="text"
                placeholder={activeView === 'inside_sales' ? 'Name, phone, address...' : 'Name, address...'}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Status</label>
              <select
                value={filters.status}
                onChange={(e) => setFilter('status', e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white"
              >
                <option value="">All statuses</option>
                <option value="open">Open</option>
                <option value="in_progress">In Progress</option>
                {activeView !== 'inside_sales' && (
                  <>
                    <option value="negotiation">Negotiation</option>
                    <option value="won">Won</option>
                    <option value="lost">Lost</option>
                  </>
                )}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                {activeView === 'inside_sales' ? 'Queue Type' : `${inspectionWord} Result`}
              </label>
              <select
                value={filters.inspection_outcome}
                onChange={(e) => setFilter('inspection_outcome', e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white"
              >
                {activeView === 'inside_sales' ? (
                  <>
                    <option value="">Everything in queue</option>
                    <option value="callable">Ready for me (past wait)</option>
                    <option value="waiting_rep">Still with rep</option>
                    <option value="didnt_sit">Didn&apos;t sit only</option>
                    <option value="handoff">{inspectionWord} handoff only</option>
                    {orgFeaturesNow.canvassing && <option value="knockback">Knockback only</option>}
                    {featureTabs.showStorm && <option value="storm">Storm only (est.)</option>}
                  </>
                ) : (
                  <>
                    <option value="">All Results</option>
                    <option value="none">No {inspectionWord} Yet</option>
                    {filters.inspection_outcome &&
                      filters.inspection_outcome !== 'none' &&
                      !inspectionOutcomeRows.some((o) => o.id === filters.inspection_outcome) && (
                        <option value={filters.inspection_outcome}>
                          {filters.inspection_outcome.replace(/_/g, ' ')} (legacy)
                        </option>
                      )}
                    {inspectionOutcomeRows.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                        {o.active === false ? ' — inactive' : ''}
                      </option>
                    ))}
                  </>
                )}
              </select>
            </div>
            {showProjectType && (
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Project Type</label>
              <select
                value={filters.project_type}
                onChange={(e) => setFilter('project_type', e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white"
              >
                <option value="">All Types</option>
                <option value="roofing">Roofing</option>
                <option value="siding">Siding</option>
                <option value="windows">Windows</option>
                <option value="mixed">Mixed</option>
              </select>
            </div>
            )}
            <div className="flex items-end">
              {hasActiveFilters && (
                <button
                  onClick={clearFilters}
                  className="w-full sm:w-auto px-4 py-2 text-sm text-gray-600 hover:text-gray-900 border border-gray-300 rounded-lg hover:bg-gray-50"
                >
                  Clear Filters
                </button>
              )}
            </div>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg text-red-700">
            {error}
          </div>
        )}

        {activeView === 'inside_sales' && insideSalesError && (
          <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg text-red-700">
            {insideSalesError}
          </div>
        )}

        <div className="bg-white shadow rounded-lg overflow-hidden">
          {activeView === 'inside_sales' ? (
            insideSalesLoading ? (
              <div className="p-8 text-center text-gray-700">Loading inside sales queue...</div>
            ) : filteredInsideSalesItems.length > 0 ? (
              <div className="p-4 sm:p-6 space-y-4">
                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 shadow-sm">
                    <p className="text-sm font-medium text-emerald-800">Ready for calls</p>
                    <p className="mt-2 text-3xl font-bold text-emerald-950">{insideSalesCounts.readyToCall}</p>
                    <p className="mt-1 text-xs text-emerald-800">Sorted with ready leads first</p>
                  </div>
                  <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
                    <p className="text-sm font-medium text-gray-700">Total in queue</p>
                    <p className="mt-2 text-3xl font-bold text-gray-900">{insideSalesCounts.total}</p>
                  </div>
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 shadow-sm">
                    <p className="text-sm font-medium text-amber-800">Didn&apos;t sit</p>
                    <p className="mt-2 text-3xl font-bold text-amber-950">{insideSalesCounts.didntSit}</p>
                  </div>
                  <div className="rounded-xl border border-cyan-200 bg-cyan-50 p-4 shadow-sm">
                    <p className="text-sm font-medium text-cyan-800">Inspection handoff</p>
                    <p className="mt-2 text-3xl font-bold text-cyan-950">{insideSalesCounts.handoff}</p>
                  </div>
                  <div className="rounded-xl border border-orange-200 bg-orange-50 p-4 shadow-sm">
                    <p className="text-sm font-medium text-orange-800">Knockback</p>
                    <p className="mt-2 text-3xl font-bold text-orange-950">{insideSalesCounts.knockback}</p>
                  </div>
                  {featureTabs.showStorm && (
                  <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 shadow-sm">
                    <p className="text-sm font-medium text-sky-800">Storm (est.)</p>
                    <p className="mt-2 text-3xl font-bold text-sky-950">{insideSalesCounts.storm}</p>
                  </div>
                  )}
                </div>

                {filteredInsideSalesItems.map((item) => {
                  const kindLabel =
                    item.followUpKind === 'knockback'
                      ? (item.knockback_reason?.replace(/_/g, ' ') || 'Knockback').replace(/\b\w/g, (c) => c.toUpperCase())
                      : item.followUpKind === 'storm'
                        ? 'Storm follow-up (est.)'
                        : item.followUpKind === 'handoff'
                          ? item.followUpOutcomeLabel || 'Inspection handoff'
                          : "Didn't Sit"
                  const kindClasses =
                    item.followUpKind === 'knockback'
                      ? 'bg-orange-100 text-orange-800'
                      : item.followUpKind === 'storm'
                        ? 'bg-sky-100 text-sky-900'
                        : item.followUpKind === 'handoff'
                          ? 'bg-cyan-100 text-cyan-800'
                          : 'bg-amber-100 text-amber-800'
                  const statusPretty = String(item.followUpStatus || 'new').replace(/_/g, ' ')

                  return (
                    <div key={item.id} className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
                      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${kindClasses}`}>
                              {kindLabel}
                              <span className="font-normal opacity-90"> · {statusPretty}</span>
                            </span>
                            {item.callableNow && typeof item.overdueDays === 'number' && item.overdueDays > 0 ? (
                              <span className="rounded-full bg-red-600 px-2.5 py-1 text-xs font-bold text-white">
                                Overdue {item.overdueDays} day{item.overdueDays === 1 ? '' : 's'}
                              </span>
                            ) : item.callableNow ? (
                              <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-900">
                                Ready for calls
                              </span>
                            ) : item.eligibleAtIso ? (
                              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-800">
                                Opens{' '}
                                {new Date(item.eligibleAtIso).toLocaleString(undefined, {
                                  month: 'short',
                                  day: 'numeric',
                                  hour: 'numeric',
                                  minute: '2-digit',
                                })}
                              </span>
                            ) : (
                              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                                Waiting on rep
                              </span>
                            )}
                          </div>
                          <h2 className="mt-3 text-lg font-semibold text-gray-900">{item.customerName}</h2>
                          <p className="mt-1 text-sm text-gray-600">{item.address_text || 'No address'}</p>
                          {item.story && (
                            <p className="mt-2 text-sm text-gray-800">
                              {item.story}{' '}
                              {item.objective && (
                                <span className="font-semibold text-gray-900">→ {item.objective}</span>
                              )}
                            </p>
                          )}
                          <p className="mt-1 text-xs font-medium text-gray-700">
                            {[
                              typeof item.attemptCount === 'number'
                                ? item.attemptCount === 0
                                  ? 'Never called'
                                  : `${item.attemptCount} attempt${item.attemptCount === 1 ? '' : 's'}`
                                : null,
                              typeof item.daysInQueue === 'number' ? `in queue ${item.daysInQueue}d` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        </div>
                        <div className="grid gap-3 text-sm sm:grid-cols-2 lg:min-w-[320px]">
                          <div>
                            <p className="text-xs font-medium uppercase tracking-wide text-gray-600">Phone</p>
                            <p className="mt-1 font-medium text-gray-900">
                              <PhoneLink value={item.customerPhone} empty="No phone" className="text-brand-800 hover:text-brand-900 hover:underline" />
                            </p>
                          </div>
                          <div>
                            <p className="text-xs font-medium uppercase tracking-wide text-gray-600">Assigned</p>
                            <p className="mt-1 font-medium text-gray-900">{item.assignedToName || 'Unassigned'}</p>
                          </div>
                          <div>
                            <p className="text-xs font-medium uppercase tracking-wide text-gray-600">Closer</p>
                            <p className="mt-1 font-medium text-gray-900">{item.closerName || '—'}</p>
                          </div>
                          <div>
                            <p className="text-xs font-medium uppercase tracking-wide text-gray-600">
                              When to call
                            </p>
                            {typeof item.overdueDays === 'number' && item.overdueDays > 0 ? (
                              <p className="mt-1 font-semibold text-red-700">
                                Overdue by {item.overdueDays} day{item.overdueDays === 1 ? '' : 's'}
                              </p>
                            ) : (
                              <p className="mt-1 font-medium text-gray-900">
                                {!item.callableNow && item.eligibleAtIso
                                  ? `Opens ${new Date(item.eligibleAtIso).toLocaleString(undefined, {
                                      month: 'short',
                                      day: 'numeric',
                                      hour: 'numeric',
                                      minute: '2-digit',
                                    })}`
                                  : item.follow_up_at
                                    ? new Date(item.follow_up_at).toLocaleString(undefined, { month: 'numeric', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
                                    : item.adminHandoffDelayDays != null
                                      ? `${item.adminHandoffDelayDays}-day admin wait from inspection`
                                      : 'Now'}
                              </p>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-start">
                        <div className="min-w-0 flex-1">
                          <InsideSalesFollowUpDrawer
                            opportunityId={item.id}
                            customerName={item.customerName}
                            customerPhone={item.customerPhone}
                            followUpKind={item.followUpKind}
                            handoffOutcomeLabel={item.followUpOutcomeLabel ?? null}
                            knockbackReason={item.knockback_reason ?? null}
                            assignedToName={item.assignedToName}
                            statusLabel={String(item.followUpStatus || 'new').replace(/_/g, ' ')}
                            nextFollowUpAt={item.follow_up_at}
                            closerNotes={item.inspection_notes}
                            callableNow={item.callableNow}
                            eligibleAtIso={item.eligibleAtIso}
                            adminHandoffDelayDays={item.adminHandoffDelayDays}
                            onFollowUpCompleted={loadInsideSales}
                            visible
                            canManage
                            canSelfAssign={canSelfAssignInsideSales}
                            activities={item.activities}
                          />
                        </div>
                        <Link
                          href={`/opportunities/${item.id}${insideSalesDetailQueryString ? `?${insideSalesDetailQueryString}` : ''}`}
                          className="inline-flex shrink-0 items-center self-start rounded-lg px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 hover:text-gray-800"
                        >
                          Full record →
                        </Link>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="p-8 text-center text-gray-700">
                {hasActiveFilters ? 'No inside sales follow-ups match your filters.' : 'No active inside sales follow-ups.'}
              </div>
            )
          ) : (
            <div className="p-3 sm:p-4">
              {otherTabLinks.length > 0 ? (
                <p className="mb-3 text-sm text-gray-800" data-testid="other-tab-matches">
                  {otherTabLinks.map((t2, i) => (
                    <span key={t2.label}>
                      {i > 0 ? ' · ' : ''}
                      {t2.n} {t2.n === 1 ? 'deal' : 'deals'} in another tab:{' '}
                      <Link href={t2.href} className="font-medium underline">{t2.label}</Link>
                    </span>
                  ))}
                </p>
              ) : null}
              {tile ? (
                <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-gray-800" data-testid="tile-chip">
                  <span className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-gray-300 bg-white px-3 py-1 font-medium">
                    {dealTileLabel(tile, t(orgWords, 'proposal'))}
                    <button type="button" aria-label="Remove this filter" className="min-h-[44px] min-w-[44px] text-lg leading-none" onClick={() => pushFiltersToUrl({ ...filters, q: searchInput }, { dropTile: true })}>×</button>
                  </span>
                  {tileFailed ? <span>Could not load this list. Showing the usual tab instead.</span> : null}
                </p>
              ) : null}
              {forecastKey ? (
                <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-gray-800" data-testid="forecast-chip">
                  <span className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-gray-300 bg-white px-3 py-1 font-medium">
                    {forecastReady && forecastIds ? forecastIds.label : forecastRowLabel(forecastKey)}
                    <button type="button" aria-label="Remove this filter" className="min-h-[44px] min-w-[44px] text-lg leading-none" onClick={() => pushFiltersToUrl({ ...filters, q: searchInput }, { dropTile: true })}>×</button>
                  </span>
                  <Link href="/reports?tab=forecast" className="inline-flex min-h-[44px] items-center font-medium underline">Back to the forecast</Link>
                  {forecastFailed ? <span>Could not load this list. Showing the usual tab instead.</span> : null}
                  {forecastActive && forecastIds && forecastIds.jobs > 0 && forecastIds.jobs !== forecastIds.ids!.size ? <span>{forecastIds.jobs} {forecastIds.jobs === 1 ? 'job' : 'jobs'} on {forecastIds.ids!.size} {forecastIds.ids!.size === 1 ? 'deal' : 'deals'}</span> : null}
                  {forecastActive && forecastIds && forecastIds.unlinked > 0 ? <span>{forecastIds.unlinked} {forecastIds.unlinked === 1 ? 'job in this row has' : 'jobs in this row have'} no deal record to show.</span> : null}
                  {forecastActive && forecastIds && forecastIds.unlinkedAppts > 0 ? <span>{forecastIds.unlinkedAppts} {forecastIds.unlinkedAppts === 1 ? 'appointment has' : 'appointments have'} no deal record.</span> : null}
                  {forecastActive && forecastIds && opportunities.length >= 1000 ? <span>Only the first 1,000 deals load, so this list may be missing some.</span> : null}
                  {forecastActive && forecastIds && opportunities.length < 1000 && forecastIds.ids!.size > stageOpportunities.length ? <span>{forecastIds.ids!.size - stageOpportunities.length} not shown (outside your deals).</span> : null}
                </p>
              ) : null}
              <OpportunitiesTable
              onOpen={panel.open}
                key={`${filters.status}|${filters.inspection_outcome}|${filters.project_type}|${tileActive ? tile : forecastActive ? forecastId : wonToCustomers ? 'opportunity' : ''}`}
                tab={wonToCustomers && !tileActive && !forecastActive ? 'opportunity' : null}
                onFilterState={setTableFilters}
                opportunities={stageOpportunities}
                loading={loading || (tile !== null && !tileReady) || (forecastKey !== null && !forecastReady)}
                outcomeRows={inspectionOutcomeRows}
                outcomeLookup={outcomeLookup}
                initial={filters}
                empty={emptyOpportunities}
              />
            </div>
          )}
        </div>
      </div>
      {activeView === 'all' ? (
        <DealPanel
          dealId={panel.id}
          deal={panel.id ? (opportunities.find((o) => o.id === panel.id) ?? null) : null}
          loading={loading}
          tab={panel.tab}
          onTabChange={panel.setTab}
          onClose={panel.close}
          guard={panel.guard}
          outcomeLookup={outcomeLookup}
          inspectionWord={inspectionWord}
          typeLabel={(() => { const d = opportunities.find((o) => o.id === panel.id); return d ? dealTypeLabel(orgWords, d.project_type) || null : null })()}
        />
      ) : null}
    </>
  )
}
