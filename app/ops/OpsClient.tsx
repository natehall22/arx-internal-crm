'use client'

import { useState, useMemo, useCallback, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Nav from '@/components/Nav'
import JobPanel from '@/components/ops/JobPanel'
import { openInPanel, useSidePanelUrl } from '@/components/ui/side-panel'
import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import type { ClientOrgProfile } from '@/lib/org-profile'
import { manageSubsLabel, scheduleTitle } from '@/lib/industry-profiles'
import Link from 'next/link'
import { jobDirectCost } from '@/lib/job-cost-ledger'
import { handoffPreviewForJobBoard } from '@/lib/project-review'
import { CANCELLED_JOB_STATUS, jobCancellationReasonLabel, resumeStatusForJob } from '@/lib/job-status'
import type { JobStatus, OpsBoardJob } from '@/lib/ops-board-types'
import { toast } from '@/components/ui/toast'
import { StatTiles } from '@/components/ui/stat-tiles'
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

function formatJobTypeLabel(jobType: string): string {
  return jobType
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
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
  const [filterType, setFilterType] = useState<string>('all')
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

  const jobTypeOptions = useMemo(() => {
    const preferredOrder = ['roofing', 'siding', 'windows', 'mixed']
    const seen = new Set(jobs.map((job) => job.job_type).filter(Boolean))
    return Array.from(seen).sort((a, b) => {
      const aIndex = preferredOrder.indexOf(a)
      const bIndex = preferredOrder.indexOf(b)
      if (aIndex !== -1 || bIndex !== -1) {
        if (aIndex === -1) return 1
        if (bIndex === -1) return -1
        return aIndex - bIndex
      }
      return a.localeCompare(b)
    })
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
        if (filterType !== 'all' && job.job_type !== filterType) return false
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

  const stats = useMemo(
    () => ({ totalValue: canViewCompanyTotals ? searched.filter((j) => j.status !== 'collected').reduce((sum, j) => sum + (j.sale_amount || 0), 0) : 0 }),
    [searched, canViewCompanyTotals]
  )
  const knownGrossProfit = useMemo(() => {
    if (!canViewProfitability) return null
    return searched
      .filter((j) => j.status !== 'collected' && Boolean(j.job_costs?.hasMaterials && j.job_costs?.hasLabor))
      .reduce((sum, j) => sum + ((j.sale_amount || 0) - jobDirectCost(j.job_costs, j.dealer_fee_amount)), 0)
  }, [searched, canViewProfitability])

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

  const jump = useCallback((key: WorkGroupKey) => {
    if (key === 'done') setDoneOpen(true)
    setTimeout(() => document.getElementById(`work-group-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  }, [])
  // A link like /ops?stage=to_collect jumps straight to that stage.
  const startStage = searchParams?.get('stage')
  useEffect(() => {
    if (startStage && ['to_schedule', 'scheduled', 'in_progress', 'to_collect', 'done'].includes(startStage)) jump(startStage as WorkGroupKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const chip = (on: boolean) => `look-chip ${on ? 'look-chip-on ' : ''}min-h-[44px] rounded-lg border px-4 py-2 text-base font-medium ${on ? 'border-brand-700 bg-brand-700 text-white' : 'border-gray-400 bg-white text-gray-800'}`

  return (
    <div className="min-h-screen bg-gray-100">
      <Nav />
      <JobPanel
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

      <div className="max-w-[1800px] mx-auto px-4 py-6">
        <div className="look-header flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
          <div>
            <h1 className="look-h1 text-2xl font-bold text-gray-900">{terms.productionBoard}</h1>
            <p className="text-gray-800 text-base">Track each {terms.job.toLowerCase()} from sold through payment</p>
            {catchUpFailed && (
              <p role="status" className="mt-1 text-sm text-amber-950">The where-it-stands lines couldn&apos;t load. Refresh to try again.</p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href={scheduleHref}
              className="look-btn-secondary inline-flex min-h-[44px] items-center px-4 py-2 border border-gray-400 bg-white rounded-lg hover:bg-gray-50 text-base font-medium text-gray-800"
            >
              🔨 {scheduleTitle(terms)}
            </Link>
            {orgFeatures.servicePlans && (
              <Link
                href="/ops/schedule?view=visits"
                className="look-btn-secondary inline-flex min-h-[44px] items-center px-4 py-2 border border-gray-400 bg-white rounded-lg hover:bg-gray-50 text-base font-medium text-gray-800"
              >
                Visits →
              </Link>
            )}
            <Link
              href="/ops/schedule?view=calendar"
              className="look-btn-secondary inline-flex min-h-[44px] items-center px-4 py-2 border border-gray-400 bg-white rounded-lg hover:bg-gray-50 text-base font-medium text-gray-800"
            >
              📅 Calendar View
            </Link>
            {/* Points at subs, not crews. The in-house crew path is retired and installs go to subcontractors. */}
            <Link
              href="/admin/subs"
              className="look-btn-secondary inline-flex min-h-[44px] items-center px-4 py-2 border border-gray-400 bg-white rounded-lg hover:bg-gray-50 text-base font-medium text-gray-800"
            >
              👷 {manageSubsLabel(terms)}
            </Link>
          </div>
        </div>

        <StageStrip tiles={strip} onJump={jump} />

        {(canViewCompanyTotals || (canViewProfitability && knownGrossProfit !== null)) && (
          <StatTiles
            className="mb-4"
            tiles={[
              ...(canViewCompanyTotals ? [{ label: 'Pipeline value', value: `$${(stats.totalValue / 1000).toFixed(0)}k` }] : []),
              ...(canViewProfitability && knownGrossProfit !== null ? [{ label: 'Gross profit (known)', value: `$${knownGrossProfit.toLocaleString()}` }] : []),
            ]}
          />
        )}

        {forecastKey ? (
          <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-gray-800" data-testid="forecast-chip">
            <span className="inline-flex min-h-[44px] items-center rounded-full border border-gray-300 bg-white px-3 py-1 font-medium">{forecastReady && forecastIds ? forecastIds.label : forecastRowLabel(forecastKey)}</span>
            <Link href="/ops" className="inline-flex min-h-[44px] items-center font-medium underline">Show all jobs</Link>
            <Link href="/reports?tab=forecast" className="inline-flex min-h-[44px] items-center font-medium underline">Back to the forecast</Link>
            {forecastFailed ? <span>Could not load this list. Showing every job instead.</span> : null}
            {!forecastReady ? <span role="status">Loading the jobs in this row…</span> : null}
          </p>
        ) : null}
        {/* Sticky: on a phone the filters stay in reach while the list scrolls. */}
        <div data-testid="work-filters" className="sticky top-0 z-20 -mx-4 mb-4 border-b bg-gray-100 px-4 py-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <input
              id="ops-job-search"
              name="ops-job-search"
              type="text"
              placeholder="Search by job number, address, or customer..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full min-h-[44px] flex-1 px-4 py-2 border border-gray-400 rounded-lg text-base"
            />
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setMineOnly((v) => !v)} aria-pressed={mineOnly} className={chip(mineOnly)}>Mine</button>
              <button type="button" onClick={() => setStuckOnly((v) => !v)} aria-pressed={stuckOnly} className={chip(stuckOnly)}>Stuck</button>
              <button type="button" onClick={() => setHoldOnly((v) => !v)} aria-pressed={holdOnly} className={chip(holdOnly)}>On hold</button>
              <select
                id="ops-job-type-filter"
                name="ops-job-type-filter"
                aria-label="Type"
                value={filterType}
                onChange={(e) => setFilterType(e.target.value)}
                className="min-h-[44px] px-3 py-2 border border-gray-400 rounded-lg text-base"
              >
                <option value="all">All Types</option>
                {jobTypeOptions.map((jobType) => (
                  <option key={jobType} value={jobType}>
                    {formatJobTypeLabel(jobType)}
                  </option>
                ))}
              </select>
              {categoryOptions.length > 0 && (
                <select
                  id="ops-job-category-filter"
                  name="ops-job-category-filter"
                  aria-label="Category"
                  value={filterCategory}
                  onChange={(e) => setFilterCategory(e.target.value)}
                  className="min-h-[44px] px-3 py-2 border border-gray-400 rounded-lg text-base"
                >
                  <option value="all">All categories</option>
                  {categoryOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                  <option value="none">Not set</option>
                </select>
              )}
            </div>
          </div>
        </div>

        <WorkList groups={groups} ctx={listCtx} doneOpen={doneOpen} onDoneToggle={setDoneOpen} doneOlder={doneOlder} />

        {cancelledJobs.length > 0 && (
          <details className="mt-6 bg-white rounded-lg border p-4">
            <summary className="cursor-pointer select-none text-lg font-semibold text-[#2c2c2a]">
              Cancelled Jobs <span className="text-sm font-normal text-gray-600">({cancelledJobs.length})</span>
            </summary>
            <ul className="mt-3 divide-y">
              {cancelledJobs.map((job) => (
                <li key={job.id} className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-4">
                  <div className="min-w-0">
                    <p className="text-sm text-[#2c2c2a]">
                      <span className="font-mono">{job.job_number}</span>
                      {' · '}
                      {job.customer?.name || '-'}
                    </p>
                    <p className="text-xs text-gray-600 truncate">{job.address_text}</p>
                    <p className="text-sm text-rose-800 mt-0.5">
                      {jobCancellationReasonLabel(job.cancellation_reason)}
                      {job.cancellation_notes ? <span className="text-[#2c2c2a]"> — {job.cancellation_notes}</span> : null}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 text-xs text-gray-600">
                    {job.cancelled_at && <span>{new Date(job.cancelled_at).toLocaleDateString()}</span>}
                    <Link href={`/ops/jobs/${job.id}`} onClick={openInPanel(() => panel.open(job.id))} className="text-brand-800 hover:underline font-medium">
                      View
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  )
}
