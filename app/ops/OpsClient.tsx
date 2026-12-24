'use client'

import { useRef, useState, useMemo, useCallback, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import JobPanel from '@/components/ops/JobPanel'
import { openInPanel, useSidePanelUrl } from '@/components/ui/side-panel'
import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import type { ClientOrgProfile } from '@/lib/org-profile'
import { manageSubsLabel } from '@/lib/industry-profiles'
import Link from 'next/link'
import { jobDirectCost } from '@/lib/job-cost-ledger'
import { handoffPreviewForJobBoard } from '@/lib/project-review'
import { CANCELLED_JOB_STATUS, jobCancellationReasonLabel, resumeStatusForJob } from '@/lib/job-status'
import type { JobStatus, OpsBoardJob } from '@/lib/ops-board-types'
import { toast } from '@/components/ui/toast'
import { PageShell } from '@/components/ui/page-shell'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { MoreMenu } from '@/components/ui/more-menu'
import { Chip, FilterBar } from '@/components/ui/filter-bar'
import { Select } from '@/components/ui/field'
import { ListCard, ListRow } from '@/components/ui/list'
import { StageStrip } from '@/components/ops/StageStrip'
import { WorkList, type WorkListContext } from '@/components/ops/WorkList'
import { effectiveOwnerId } from '@/lib/job-catch-up'
import { WORK_BOARD_TARGET_DEFAULTS, groupWorkJobs, isRecentDone, isStuck, jobGroup, workClock, type WorkBoardTargets, type WorkGroupKey } from '@/lib/ops-groups'
import { orderedCategories, type Category } from '@/lib/categories'
import { FORECAST_PERIODS, forecastRowLabel, isForecastRowKey } from '@/lib/forecast-row-keys'

/** Board category filter: 'all', a slug, or 'none' (not set) — on the job's effective category. */
function matchesCategoryFilter(job: OpsBoardJob, filter: string): boolean {
  if (filter === 'all') return true
  return filter === 'none' ? !job.effective_category : job.effective_category === filter
}

interface OpsClientProps {
  initialJobs: OpsBoardJob[]
  orgId: string
  canViewProfitability: boolean
  /** `reports:financials`: company totals (the Pipeline Value tile). Decided on the server. */
  canViewCompanyTotals?: boolean
  /** `money:record`: what the customer has paid (the job page's billing gate). Decided on the server. */
  canViewJobBilling?: boolean
  /** Job catch-up (org setting). Absent = off: no "where it stands" lines, and "stuck" comes from age / a missing date or crew only. */
  catchUp?: { enabled: boolean; stuckDays: number; failed?: boolean; viewerId?: string }
  /** The company's industry profile resolved on the server (lib/org-profile.ts), so the heading paints first time. */
  orgProfile?: ClientOrgProfile | null
  /** The company's work categories, for the Category filter. */
  categories?: Category[]
  /** Who is looking (for "Mine"). */
  viewerId?: string | null
  /** Active office / production people + the company's default job owner (Settings → Job setup → Work board). */
  jobOwners?: { people: Array<{ id: string; name: string }>; /** Named owners who are not in the picker (no longer active). */ others?: Array<{ id: string; name: string }>; defaultOwnerId: string | null }
  /** May change a job's owner (jobs:edit). */
  canEditJobs?: boolean
  /** May edit customers (the PATCH /api/customers/[id] permission): the job panel offers "Add phone". */
  canEditCustomer?: boolean
  /** "Stuck after N days" per stage (orgs.settings.workBoardTargets); left out = the defaults. */
  workBoardTargets?: WorkBoardTargets
  /** The company's time zone (orgs.timezone): "days in stage" and "today" are its calendar days. */
  timeZone?: string
  /** Job checklists are on (service plans on and the database update in): the job panel gets a Checklist tab. */
  checklists?: boolean
}

function matchesActiveSearch(job: OpsBoardJob, query: string): boolean {
  if (!query) return true
  const search = query.toLowerCase()
  const handoff = handoffPreviewForJobBoard(job.project ?? null)
  return (
    job.job_number.toLowerCase().includes(search) ||
    job.address_text.toLowerCase().includes(search) ||
    !!(job.customer?.name && job.customer.name.toLowerCase().includes(search)) ||
    (handoff ? handoff.toLowerCase().includes(search) : false)
  )
}

export default function OpsClient({
  initialJobs,
  orgId,
  canViewProfitability: canViewJobFinancialsProp,
  canViewCompanyTotals = false,
  canViewJobBilling = false,
  catchUp,
  orgProfile,
  categories = [],
  viewerId = null,
  jobOwners = { people: [], others: [], defaultOwnerId: null },
  canEditJobs = false,
  canEditCustomer = false,
  workBoardTargets = WORK_BOARD_TARGET_DEFAULTS,
  timeZone = 'UTC',
  checklists = false,
}: OpsClientProps) {
  // The company's words (industry profile, lib/org-profile.ts; server-resolved by the page so the first paint is right).
  const terms = useOrgProfile(orgProfile).terms
  const orgFeatures = useOrgFeatures()
  const catchUpOn = catchUp?.enabled === true
  // Same notice as the first render when a refresh couldn't build the lines.
  const [catchUpFailed, setCatchUpFailed] = useState(catchUp?.failed === true)
  const router = useRouter()
  const searchParams = useSearchParams()
  const [jobs, setJobs] = useState<OpsBoardJob[]>(initialJobs)
  // A company that is not roofing has the step per job (`needs_materials`, from what was sold): when no job on the board needs
  // one, there is no column either. Roofing / any job needing one: unchanged.
  const materialsOn = orgFeatures.materialOrdering && !(jobs.length > 0 && jobs.every((j) => j.needs_materials === false))
  // A link can open the board on one trade (/ops?trade=roofing, from the Dashboard's division filter); a trade no job has = all.
  const startTrade = searchParams?.get('trade') ?? null
  const [filterType, setFilterType] = useState<string>(() => (startTrade && initialJobs.some((j) => j.trades?.some((t) => t.slug === startTrade)) ? startTrade : 'all'))
  const [filterCategory, setFilterCategory] = useState<string>('all')
  const [searchQuery, setSearchQuery] = useState('')
  // Chips (a link from Today can open the board with one on: /ops?filter=stuck).
  const startFilter = searchParams?.get('filter')
  const [mineOnly, setMineOnly] = useState(startFilter === 'mine')
  const [stuckOnly, setStuckOnly] = useState(startFilter === 'stuck')
  const [holdOnly, setHoldOnly] = useState(startFilter === 'hold')
  const [doneOpen, setDoneOpen] = useState(false)
  // A Reports -> Forecast row (/ops?forecast=retail_signed&period=quarter) opens the board on exactly the jobs that row counted: the
  // ids come from the same rows the forecast numbers use (lib/forecast-rows.ts).
  const forecastParam = searchParams?.get('forecast') ?? null
  const forecastKey = isForecastRowKey(forecastParam) ? forecastParam : null
  const periodParam = searchParams?.get('period') ?? ''
  const forecastPeriod = (FORECAST_PERIODS as readonly string[]).includes(periodParam) ? periodParam : 'quarter'
  const forecastId = forecastKey ? `${forecastKey}|${forecastPeriod}` : null
  const [forecastIds, setForecastIds] = useState<{ id: string; ids: Set<string> | null; label: string } | null>(null)
  useEffect(() => {
    if (!forecastKey) { setForecastIds(null); return }
    let live = true
    const id = `${forecastKey}|${forecastPeriod}`
    void (async () => {
      try {
        const r = await fetch(`/api/reports/forecast/ids?row=${encodeURIComponent(forecastKey)}&period=${forecastPeriod}`, { cache: 'no-store' })
        const d = r.ok ? await r.json() : null
        const ok = d && d.kind === 'jobs' && Array.isArray(d.ids)
        if (live) setForecastIds({ id, ids: ok ? new Set<string>(d.ids) : null, label: ok ? String(d.label) : forecastRowLabel(forecastKey) })
      } catch {
        if (live) setForecastIds({ id, ids: null, label: forecastRowLabel(forecastKey) })
      }
    })()
    return () => { live = false }
  }, [forecastKey, forecastPeriod])
  const forecastReady = forecastId !== null && forecastIds?.id === forecastId
  const forecastFailed = forecastReady && forecastIds?.ids === null
  const forecastIdSet = forecastReady && !forecastFailed ? forecastIds!.ids : null
  // Collected jobs live in the Done fold: a forecast list shows them all.
  useEffect(() => { if (forecastIdSet) setDoneOpen(true) }, [forecastIdSet])
  const [people, setPeople] = useState(jobOwners.people)
  const clock = useMemo(() => workClock(new Date(), timeZone), [timeZone])

  const loadData = useCallback(async () => {
    const response = await fetch(catchUpOn ? '/api/ops/jobs?catch_up=1' : '/api/ops/jobs')
    if (!response.ok) return
    const { jobs: jobsData, catch_up_failed: refreshFailed } = await response.json()
    if (catchUpOn) setCatchUpFailed(refreshFailed === true)

    const transformedJobs = (jobsData || []).map((job: Record<string, unknown>) => {
      const rawProject = Array.isArray(job.project) ? job.project[0] : job.project
      const rawCustomer = Array.isArray(job.customer) ? job.customer[0] : job.customer
      
      // Try to get customer from: 1) direct customer link, 2) project's customer, 3) project's lead
      let customer = rawCustomer
      if (!customer && rawProject) {
        const projectCustomer = Array.isArray(rawProject.customers) ? rawProject.customers[0] : rawProject.customers
        const projectLead = Array.isArray(rawProject.leads) ? rawProject.leads[0] : rawProject.leads
        
        if (projectCustomer) {
          customer = projectCustomer
        } else if (projectLead) {
          customer = {
            id: projectLead.id,
            name: projectLead.homeowner_name,
            phone: projectLead.phone,
          }
        }
      }

      return {
        ...job,
        assigned_crew: Array.isArray(job.assigned_crew) ? job.assigned_crew[0] : job.assigned_crew,
        assigned_sub: Array.isArray(job.assigned_sub) ? job.assigned_sub[0] : job.assigned_sub,
        customer: customer,
        salesperson: Array.isArray(job.salesperson) ? job.salesperson[0] : job.salesperson,
        project: rawProject,
      } as OpsBoardJob
    })
    // Keep what the page added on the server (owner, collected / invoice facts, category ...): a refresh only brings the plain job columns.
    setJobs((prev) => {
      const before = new Map(prev.map((j) => [j.id, j]))
      return transformedJobs.map((j: OpsBoardJob) => ({ ...(before.get(j.id) ?? {}), ...j }) as OpsBoardJob)
    })
  }, [catchUpOn])

  const canViewProfitability = canViewJobFinancialsProp && canViewCompanyTotals

  const cancelledJobs = useMemo(
    () =>
      jobs
        .filter((job) => job.status === CANCELLED_JOB_STATUS)
        .sort((a, b) => String(b.cancelled_at ?? '').localeCompare(String(a.cancelled_at ?? ''))),
    [jobs]
  )

  // Trade filter: the trades on the listed jobs, under the company's own labels (a two-trade job matches both).
  const jobTypeOptions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const job of jobs) for (const t of job.trades ?? []) seen.set(t.slug, t.label)
    return Array.from(seen, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))
  }, [jobs])

  // Category filter: the company's categories that are on or in use on a job; hidden when there is nothing to pick.
  const categoryOptions = useMemo(() => {
    const used = new Set(jobs.map((j) => j.effective_category).filter(Boolean) as string[])
    return orderedCategories(categories).filter((c) => c.active || used.has(c.slug)).map((c) => ({ value: c.slug, label: c.label }))
  }, [categories, jobs])

  // Every job but cancelled ones, under the search / type / category filters. The groups, the strip and the chips all start here.
  const searched = useMemo(
    () =>
      jobs.filter((job) => {
        if (job.status === CANCELLED_JOB_STATUS) return false
        if (forecastKey && !(forecastIdSet && forecastIdSet.has(job.id)) && !forecastFailed) return false
        if (filterType !== 'all' && !job.trades?.some((t) => t.slug === filterType)) return false
        if (!matchesCategoryFilter(job, filterCategory)) return false
        return matchesActiveSearch(job, searchQuery)
      }),
    [jobs, filterType, filterCategory, searchQuery, forecastKey, forecastIdSet, forecastFailed]
  )

  // Chips narrow the list. "Mine" = the job's owner, else the company's default owner. "Stuck" = the one rule in lib/ops-groups.ts.
  const chipped = useMemo(
    () =>
      searched.filter((job) => {
        if (mineOnly && (!viewerId || effectiveOwnerId(job, jobOwners.defaultOwnerId) !== viewerId)) return false
        if (holdOnly && job.status !== 'on_hold') return false
        if (stuckOnly && !isStuck(job as never, jobGroup(job as never, materialsOn), clock, workBoardTargets)) return false
        return true
      }),
    [searched, mineOnly, holdOnly, stuckOnly, viewerId, jobOwners.defaultOwnerId, materialsOn, clock, workBoardTargets]
  )

  // Done shows the last 30 days; a search reaches every closed job.
  const searching = searchQuery.trim() !== '' || forecastIdSet !== null
  const groups = useMemo(() => {
    const all = groupWorkJobs(chipped, materialsOn, { clock, targets: workBoardTargets })
    return all.map((g) => (g.key === 'done' && !searching ? { ...g, jobs: g.jobs.filter((j) => isRecentDone(j, clock)) } : g))
  }, [chipped, materialsOn, clock, workBoardTargets, searching])
  const doneOlder = useMemo(() => (searching ? 0 : groupWorkJobs(chipped, materialsOn).find((g) => g.key === 'done')!.jobs.filter((j) => !isRecentDone(j, clock)).length), [chipped, materialsOn, clock, searching])

  const strip = useMemo(
    () =>
      groups.map((g) => ({
        key: g.key,
        count: g.jobs.length,
        stuck: g.key === 'done' ? null : g.jobs.filter((j) => isStuck(j as never, g.key, clock, workBoardTargets)).length,
      })),
    [groups, clock, workBoardTargets]
  )

  const openSales = useMemo(
    () => (canViewCompanyTotals ? searched.filter((j) => j.status !== 'collected').reduce((sum, j) => sum + (j.sale_amount || 0), 0) : 0),
    [searched, canViewCompanyTotals]
  )
  const costedJobs = useMemo(
    () => (canViewProfitability ? searched.filter((j) => j.status !== 'collected' && Boolean(j.job_costs?.hasMaterials && j.job_costs?.hasLabor)) : null),
    [searched, canViewProfitability]
  )
  // A money figure only when there is a number to show: nothing sold or nothing costed yet = nothing.
  const dollars = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`
  const money: Array<{ label: string; value: string }> = []
  if (canViewCompanyTotals && openSales) {
    money.push({ label: 'Pipeline value', value: dollars(openSales) })
  }
  if (costedJobs?.length) {
    const profit = costedJobs.reduce((sum, j) => sum + ((j.sale_amount || 0) - jobDirectCost(j.job_costs, j.dealer_fee_amount)), 0)
    money.push({ label: 'Gross profit (known)', value: dollars(profit) })
  }

  const openJobCrews = useCallback(
    (job: OpsBoardJob) => {
      router.push(`/ops/jobs/${job.id}#job-trades`)
    },
    [router]
  )

  const updateJobStatus = useCallback(async (jobId: string, newStatus: JobStatus) => {
    const current = jobs.find((j) => j.id === jobId)
    const updates: Record<string, unknown> = { status: newStatus }
    // Never overwrite a real start/finish date (e.g. resuming a paused job that had already started).
    if (newStatus === 'in_progress' && !current?.started_at) {
      updates.started_at = new Date().toISOString()
    } else if (newStatus === 'complete' && !current?.completed_at) {
      updates.completed_at = new Date().toISOString()
    }

    const response = await fetch(`/api/ops/jobs/${jobId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    })

    if (!response.ok) {
      let message = 'Could not update job status'
      try {
        const err = await response.json()
        if (err?.error && typeof err.error === 'string') message = err.error
      } catch {
        /* ignore */
      }
      toast(message)
    }

    await loadData()
  }, [jobs, loadData])

  const changeOwner = useCallback(
    async (jobId: string, userId: string | null) => {
      const before = jobs.find((j) => j.id === jobId)?.owner_user_id ?? null
      setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, owner_user_id: userId } : j)))
      const res = await fetch(`/api/ops/jobs/${jobId}/owner`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId }) })
      if (!res.ok) {
        setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, owner_user_id: before } : j)))
        const err = await res.json().catch(() => null)
        toast.error(err?.error || 'Could not change the owner')
      }
    },
    [jobs]
  )

  const panel = useSidePanelUrl()
  const panelJob = panel.id ? (jobs.find((j) => j.id === panel.id) ?? null) : null
  const panelOwnerId = panelJob ? effectiveOwnerId(panelJob, jobOwners.defaultOwnerId) : null

  const scheduleHref = orgFeatures.servicePlans ? '/ops/schedule?view=board' : '/ops/schedule'
  const listCtx: WorkListContext = {
    filtering: searching || mineOnly || holdOnly || stuckOnly,
    clock,
    targets: workBoardTargets,
    owners: { people, others: jobOwners.others, defaultOwnerId: jobOwners.defaultOwnerId, canEdit: canEditJobs, onChange: (id, u) => void changeOwner(id, u) },
    onSchedule: openJobCrews,
    onResume: (job) => void updateJobStatus(job.id, resumeStatusForJob(job)),
    scheduleHref,
    onOpen: panel.open,
  }

  // The stage tab that is picked; null = All.
  const [stage, setStage] = useState<WorkGroupKey | null>(null)
  const jump = useCallback((key: WorkGroupKey | null) => {
    setStage(key)
    setDoneOpen(key === 'done')
  }, [])
  const stageGroups = stage ? groups.filter((g) => g.key === stage) : groups
  const filterCount = [mineOnly, stuckOnly, holdOnly, filterType !== 'all', filterCategory !== 'all'].filter(Boolean).length
  // The filter row has no box of its own; it takes the page's color only once it is stuck over the list.
  const filtersRef = useRef<HTMLDivElement>(null)
  const [stuckTop, setStuckTop] = useState(false)
  useEffect(() => {
    const el = filtersRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const watch = new IntersectionObserver(([e]) => setStuckTop(e.intersectionRatio < 1 && e.boundingClientRect.top < 1), { threshold: [1] })
    watch.observe(el)
    return () => watch.disconnect()
  }, [jobs.length])
  const clearFilters = () => { setMineOnly(false); setStuckOnly(false); setHoldOnly(false); setFilterType('all'); setFilterCategory('all') }
  const shownCount = stageGroups.reduce((n, g) => n + (g.key === 'done' && !stage ? 0 : g.jobs.length), 0)
  // A link like /ops?stage=to_collect jumps straight to that stage.
  const startStage = searchParams?.get('stage')
  useEffect(() => {
    if (startStage && ['to_schedule', 'scheduled', 'in_progress', 'to_collect', 'done'].includes(startStage)) jump(startStage as WorkGroupKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <PageShell width="list" className="sm:gap-5">
      <JobPanel
        canEditJobs={canEditJobs}
        canEditCustomer={canEditCustomer}
        jobId={panel.id}
        job={panelJob}
        tab={panel.tab}
        onTabChange={panel.setTab}
        onClose={panel.close}
        guard={panel.guard}
        ownerName={panelOwnerId ? ([...people, ...(jobOwners.others ?? [])].find((p) => p.id === panelOwnerId)?.name ?? 'Former user') : null}
        canViewCosts={canViewJobFinancialsProp}
        canViewBilling={canViewJobBilling}
        checklists={checklists}
      />

        <PageHeader
          title={terms.jobs}
          className="pb-0"
          meta={catchUpFailed ? <p role="status" className="text-amber-900">The where-it-stands lines couldn&apos;t load. Refresh to try again.</p> : null}
          // Schedule, its Visits and Calendar views are one tap away in the menu; crews & subs is not in the menu.
          // Points at subs, not crews. The in-house crew path is retired and installs go to subcontractors.
          more={<MoreMenu items={[{ key: 'subs', label: manageSubsLabel(terms), href: '/admin/subs' }]} />}
        />

        {/* Stage tabs with the money as one quiet line: at the right end of the row on a wide screen, under it on a phone. */}
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-1 sm:border-b sm:border-surface-line">
          <div className="min-w-0 max-w-full">
            <StageStrip tiles={strip} onJump={jump} selected={stage} />
          </div>
          {money.length > 0 ? (
            <p data-testid="money-line" className="flex flex-wrap gap-x-4 text-ui-sm text-ink sm:ml-auto sm:py-2">
              {money.map((m) => <span key={m.label}>{m.label} <span className="font-semibold tabular-nums">{m.value}</span></span>)}
            </p>
          ) : null}
        </div>

        {forecastKey ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-ink" data-testid="forecast-chip">
            <span className="inline-flex min-h-[44px] items-center rounded-full border border-surface-line bg-surface px-3 py-1 font-medium">{forecastReady && forecastIds ? forecastIds.label : forecastRowLabel(forecastKey)}</span>
            <Link href="/ops" className="inline-flex min-h-[44px] items-center font-medium underline">Show all jobs</Link>
            <Link href="/reports?tab=forecast" className="inline-flex min-h-[44px] items-center font-medium underline">Back to the forecast</Link>
            {forecastFailed ? <span>Could not load this list. Showing every job instead.</span> : null}
            {!forecastReady ? <span role="status">Loading the jobs in this row…</span> : null}
          </p>
        ) : null}
        {/* The search box stays in reach while the list scrolls; on a phone the other filters sit behind "Filters" beside it. */}
        {jobs.length > 0 ? (
        <div ref={filtersRef} data-testid="work-filters" className={`sticky -top-px z-20 -mx-4 -my-2 px-4 py-2 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8 [&:has([data-sheet-open])]:z-50 ${stuckTop ? 'bg-[var(--theme-page,#f6f5f2)]' : ''}`}>
          <FilterBar
            search={searchQuery}
            onSearch={setSearchQuery}
            searchId="ops-job-search"
            searchPlaceholder="Name or address"
            searchClassName="sm:max-w-sm"
            collapse={{ count: filterCount, done: `Show ${shownCount} ${shownCount === 1 ? 'job' : 'jobs'}`, onClear: clearFilters }}
          >
            <div className="grid grid-cols-3 gap-2 sm:flex">
              <Chip on={mineOnly} onClick={() => setMineOnly((v) => !v)}>Mine</Chip>
              <Chip on={stuckOnly} onClick={() => setStuckOnly((v) => !v)}>Stuck</Chip>
              <Chip on={holdOnly} onClick={() => setHoldOnly((v) => !v)}>On hold</Chip>
            </div>
            <div className="flex gap-2 sm:ml-auto">
              <Select id="ops-job-type-filter" name="ops-job-type-filter" aria-label="Type" value={filterType} onChange={(e) => setFilterType(e.target.value)} className="min-w-0 flex-1 sm:w-44">
                <option value="all">All types</option>
                {jobTypeOptions.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
              {categoryOptions.length > 0 && (
                <Select id="ops-job-category-filter" name="ops-job-category-filter" aria-label="Category" value={filterCategory} onChange={(e) => setFilterCategory(e.target.value)} className="min-w-0 flex-1 sm:w-48">
                  <option value="all">All categories</option>
                  {categoryOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                  <option value="none">Not set</option>
                </Select>
              )}
            </div>
          </FilterBar>
        </div>
        ) : null}

        <WorkList groups={stageGroups} onClearFilters={filterCount > 0 || searching ? () => { clearFilters(); setSearchQuery('') } : undefined} ctx={listCtx} doneOpen={doneOpen} onDoneToggle={setDoneOpen} doneOlder={stage && stage !== 'done' ? 0 : doneOlder} />

        {cancelledJobs.length > 0 && (
          <details>
            <summary className="min-h-tap cursor-pointer select-none py-2 text-ui-lg font-semibold text-ink">
              Cancelled {terms.jobs} <span className="text-ui-sm font-semibold tabular-nums">{cancelledJobs.length}</span>
            </summary>
            <ListCard className="mt-2">
              {cancelledJobs.map((job) => (
                <ListRow
                  key={job.id}
                  onClick={(e) => { if (!(e.target as HTMLElement).closest('a, button')) panel.open(job.id) }}
                  title={job.customer?.name || '—'}
                  actions={
                    <Button asChild variant="secondary" size="sm">
                      <Link href={`/ops/jobs/${job.id}`} onClick={openInPanel(() => panel.open(job.id))}>View</Link>
                    </Button>
                  }
                >
                  <p className="break-words tabular-nums">{job.job_number} · {job.address_text}</p>
                  <p className="break-words text-ink">
                    {job.cancelled_at ? `${new Date(job.cancelled_at).toLocaleDateString()} · ` : ''}
                    {jobCancellationReasonLabel(job.cancellation_reason)}
                    {job.cancellation_notes ? ` — ${job.cancellation_notes}` : ''}
                  </p>
                </ListRow>
              ))}
            </ListCard>
          </details>
        )}
    </PageShell>
  )
}
