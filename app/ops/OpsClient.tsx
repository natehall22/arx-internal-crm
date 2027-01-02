'use client'

import { useRef, useState, useMemo, useCallback, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import JobPanel from '@/components/ops/JobPanel'
import { lotLabel } from '@/lib/properties'
import LotScheduleLauncher, { type ScheduleTarget } from '@/components/ops/LotScheduleLauncher'
import { openInPanel, useSidePanelUrl } from '@/components/ui/side-panel'
import { CalendarDays, Eye, MoreHorizontal, X } from 'lucide-react'
import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import type { ClientOrgProfile } from '@/lib/org-profile'
import { manageSubsLabel } from '@/lib/industry-profiles'
import Link from 'next/link'
import { outstandingCents } from '@/lib/job-collection'
import { jobDirectCost } from '@/lib/job-cost-ledger'
import { jobCostState } from '@/lib/job-cost-state'
import { handoffPreviewForJobBoard } from '@/lib/project-review'
import { CANCELLED_JOB_STATUS, boardJobCollection, jobCancellationReasonLabel, resumeStatusForJob } from '@/lib/job-status'
import type { JobStatus, OpsBoardJob } from '@/lib/ops-board-types'
import { toast } from '@/components/ui/toast'
import { PageShell } from '@/components/ui/page-shell'
import { PageHeader } from '@/components/ui/page-header'
import { Button } from '@/components/ui/button'
import { MoreMenu, usePhoneKnown } from '@/components/ui/more-menu'
import { useBoxColors } from '@/components/ui/box-symbol'
import { ProjectsPhoneTop, type PhoneBox } from '@/components/ops/ProjectsPhoneTop'
import { Chip, FilterBar } from '@/components/ui/filter-bar'
import { Segmented } from '@/components/ui/segmented'
import { MiniBars } from '@/components/ui/mini-bars'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { Select } from '@/components/ui/field'
import { ListCard, ListRow } from '@/components/ui/list'
import { ROLLED_FILTER_OPTIONS, rolledBucket } from '@/lib/work-order-rolls'
import { WorkList, type WorkListContext } from '@/components/ops/WorkList'
import { EmptyStart } from '@/components/ui/empty-start'
import { effectiveOwnerId } from '@/lib/job-catch-up'
import { WORK_BOARD_TARGET_DEFAULTS, WORK_GROUPS, groupWorkJobs, isRecentDone, isStuck, jobGroup, whenBucket, whenLabels, WHEN_KEYS, workClock, type WhenKey, type WorkBoardTargets, type WorkGroupKey, STAGE_STATUS } from '@/lib/ops-groups'
import { statusClass } from '@/lib/color-code'
import { orderedCategories, type Category } from '@/lib/categories'

/** Board category filter: 'all', a slug, or 'none' (not set) — on the job's effective category. */
function matchesCategoryFilter(job: OpsBoardJob, filter: string): boolean {
  if (filter === 'all') return true
  return filter === 'none' ? !job.effective_category : job.effective_category === filter
}

/** Category colors on, before the screen width is known: a phone waits (nothing is shown there), a computer draws as usual. */
function HiddenUntilWidthKnown({ when, children }: { when: boolean; children: React.ReactNode }) {
  return when ? <div className="contents max-sm:invisible" data-testid="width-unknown">{children}</div> : <>{children}</>
}

interface OpsClientProps {
  initialJobs: OpsBoardJob[]
  orgId: string
  /** Jobs on today by the Today page's rule (category colors on only); null / left out = not read. */
  initialTodayJobIds?: string[] | null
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
  /** The Developments page opens for this person (property tools on, not limited to some categories). */
  canOpenDevelopments?: boolean
  /** May edit customers (the PATCH /api/customers/[id] permission): the job panel offers "Add phone". */
  canEditCustomer?: boolean
  /** "Stuck after N days" per stage (orgs.settings.workBoardTargets); left out = the defaults. */
  workBoardTargets?: WorkBoardTargets
  /** The company's time zone (orgs.timezone): "days in stage" and "today" are its calendar days. */
  timeZone?: string
  /** Job checklists are on (service plans on and the database update in): the job panel gets a Checklist tab. */
  checklists?: boolean
  /** The company's trades in color order (lib/job-trades-db.ts), for the trade dots. */
  tradeList?: Array<{ slug: string; label: string }>
  /** Board or List, as this person left it. */
  initialView?: 'board' | 'list'
  /** Where a new sale starts, for people who may make one: the empty board's button. */
  quoteHref?: string | null
  /** The state of the company's saved office address; null = none saved. */
  homeState?: string | null
  /** The day the company's week starts on (orgs.settings.scheduling.weekStartDay). */
  weekStartDay?: number
  /** The jobs could not all be read: say so, never an empty or short board. */
  loadFailed?: boolean
  /** Payments could not be read: what is owed shows as a dash. */
  paymentsFailed?: boolean
}

function matchesActiveSearch(job: OpsBoardJob, query: string): boolean {
  if (!query) return true
  const search = query.toLowerCase()
  const handoff = handoffPreviewForJobBoard(job.project ?? null)
  return (
    job.job_number.toLowerCase().includes(search) ||
    job.address_text.toLowerCase().includes(search) ||
    !!(job.customer?.name && job.customer.name.toLowerCase().includes(search)) ||
    (handoff ? handoff.toLowerCase().includes(search) : false) ||
    // A builder's lot: "Lot 12" or the development's name.
    !!(job.development && `${lotLabel({ community: job.development.name, lot: job.development.lot })}`.toLowerCase().includes(search))
  )
}

export default function OpsClient({
  initialJobs,
  initialTodayJobIds = null,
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
  canOpenDevelopments = false,
  canEditCustomer = false,
  workBoardTargets = WORK_BOARD_TARGET_DEFAULTS,
  timeZone = 'UTC',
  checklists = false,
  tradeList,
  initialView = 'board',
  quoteHref = null,
  homeState = null,
  weekStartDay,
  loadFailed = false,
  paymentsFailed: initialPaymentsFailed = false,
}: OpsClientProps) {
  // The company's words (industry profile, lib/org-profile.ts; server-resolved by the page so the first paint is right).
  const terms = useOrgProfile(orgProfile).terms
  const words = { job: terms.job.toLowerCase(), jobs: terms.jobs.toLowerCase() }
  const [paymentsFailed, setPaymentsFailed] = useState(initialPaymentsFailed)
  const orgFeatures = useOrgFeatures()
  // Category colors with symbols (one company switch): adds the phone layout below. Off = this page as it was.
  const softColors = useBoxColors()
  // null until the browser says: the list is not shown on a phone before then, so it never swaps long cards for short ones.
  const phoneKnown = usePhoneKnown()
  const phone = phoneKnown === true
  const [todayIds, setTodayIds] = useState<string[] | null>(initialTodayJobIds)
  const [todayOnly, setTodayOnly] = useState(false)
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
  const [filterRolled, setFilterRolled] = useState('all')
  // Chips (a link from Today can open the board with one on: /ops?filter=stuck).
  const startFilter = searchParams?.get('filter')
  const [mineOnly, setMineOnly] = useState(startFilter === 'mine')
  const [stuckOnly, setStuckOnly] = useState(startFilter === 'stuck')
  const [holdOnly, setHoldOnly] = useState(startFilter === 'hold')
  const [doneOpen, setDoneOpen] = useState(false)
  // When the work is booked: the menu and the week bars set the same filter.
  const [when, setWhen] = useState<WhenKey | 'all'>('all')
  // Focus: no menu, only the jobs (a wall screen or a meeting), as on the Dashboard.
  const [focus, setFocus] = useState(searchParams?.get('focus') === '1')
  const [people, setPeople] = useState(jobOwners.people)
  const [view, setView] = useState<'board' | 'list'>(initialView)
  // Remembered per person on this device; a cookie so the server draws the right one first (no flash).
  const changeView = (next: 'board' | 'list') => {
    setView(next)
    document.cookie = `ops_view_${viewerId ?? ''}=${next}; path=/; max-age=31536000; samesite=lax`
  }
  const clock = useMemo(() => workClock(new Date(), timeZone, weekStartDay), [timeZone, weekStartDay])

  const loadData = useCallback(async () => {
    const query = [catchUpOn ? 'catch_up=1' : '', softColors ? 'today=1' : ''].filter(Boolean).join('&')
    const response = await fetch(query ? `/api/ops/jobs?${query}` : '/api/ops/jobs')
    if (!response.ok) return false
    const { jobs: jobsData, catch_up_failed: refreshFailed, payments_failed: moneyFailed, today_job_ids: todayNow } = await response.json()
    if (todayNow) setTodayIds(todayNow)
    setPaymentsFailed(moneyFailed === true)
    if (catchUpOn) setCatchUpFailed(refreshFailed === true)

    // Same rows as the page's (one loader). A field left off could not be read this time: keep what was there.
    setJobs((prev) => {
      const before = new Map(prev.map((j) => [j.id, j]))
      return ((jobsData || []) as OpsBoardJob[]).map((j) => ({ ...(before.get(j.id) ?? {}), ...j }) as OpsBoardJob)
    })
    return true
  }, [catchUpOn, softColors])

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
        if (filterType !== 'all' && !job.trades?.some((t) => t.slug === filterType)) return false
        if (!matchesCategoryFilter(job, filterCategory)) return false
        if (filterRolled !== 'all' && rolledBucket(job.roll_count) !== filterRolled) return false
        return matchesActiveSearch(job, searchQuery)
      }),
    [jobs, filterType, filterCategory, filterRolled, searchQuery]
  )

  // Chips narrow the list. "Mine" = the job's owner, else the company's default owner. "Stuck" = the one rule in lib/ops-groups.ts.
  // Everything but the date: the week chart draws its weeks from this, so picking a week does not take the others away.
  const undated = useMemo(
    () =>
      searched.filter(
        (job) => (!mineOnly || (!!viewerId && effectiveOwnerId(job, jobOwners.defaultOwnerId) === viewerId)) && (!holdOnly || job.status === 'on_hold')
      ),
    [searched, mineOnly, holdOnly, viewerId, jobOwners.defaultOwnerId]
  )
  // The header's "Costs not entered" / "Costs but no price yet" counts, tapped: only those jobs on the board.
  const [costFilter, setCostFilter] = useState<'no_costs' | 'no_price' | null>(null)
  // Every active filter. The header, the tiles and the chart count this; the columns and the list show it (less "Stuck", a tile).
  const filtered = useMemo(() => (when === 'all' ? undated : undated.filter((job) => whenBucket(job.scheduled_date, clock) === when)), [undated, when, clock])
  const chipped = useMemo(
    () => (stuckOnly ? filtered.filter((job) => isStuck(job as never, jobGroup(job as never, materialsOn), clock, workBoardTargets)) : filtered),
    [filtered, stuckOnly, materialsOn, clock, workBoardTargets]
  )

  // The ONE classification (lib/ops-groups.ts): "open" = in an open column, for the header as for the board.
  const headerGroups = useMemo(() => groupWorkJobs(filtered, materialsOn), [filtered, materialsOn])
  const openJobs = useMemo(() => headerGroups.filter((g) => g.key !== 'done').flatMap((g) => g.jobs), [headerGroups])
  const openSales = canViewCompanyTotals ? openJobs.reduce((sum, j) => sum + (j.sale_amount || 0), 0) : 0
  // Profit by the ONE rule for known costs (lib/job-cost-state.ts), the same figures as Profit by job in Reports: a job with no costs
  // (or no price) has no profit yet and is counted instead. A job whose costs could not be read is left out of both.
  const profitJobs = (canViewProfitability ? openJobs.filter((j) => j.job_costs) : []).map((j) => {
    const price = j.job_price ?? j.sale_amount ?? 0
    return { id: j.id, state: jobCostState({ status: j.status, costs: j.job_costs!.total, price }), price, profit: price - jobDirectCost(j.job_costs, j.dealer_fee_amount) }
  })
  // A money figure only when there is a number to show: nothing sold or nothing costed yet = nothing.
  const dollars = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`
  const money: Array<{ label: string; value: string; gap?: 'no_costs' | 'no_price' }> = []
  if (canViewCompanyTotals && openSales) {
    money.push({ label: 'Pipeline value', value: dollars(openSales) })
  }
  for (const [state, label] of [['running', 'Profit so far'], ['finished', 'Profit, finished']] as const) {
    const known = profitJobs.filter((j) => j.state === state)
    if (known.length) money.push({ label, value: dollars(known.reduce((sum, j) => sum + j.profit, 0)) })
  }
  const withoutCosts = profitJobs.filter((j) => j.state === 'no_costs').length
  if (withoutCosts) money.push({ label: 'Costs not entered', gap: 'no_costs', value: `${withoutCosts} ${withoutCosts === 1 ? words.job : words.jobs}` })
  const withoutPrice = profitJobs.filter((j) => j.state === 'no_price').length
  if (withoutPrice) money.push({ label: 'Costs but no price yet', gap: 'no_price', value: `${withoutPrice} ${withoutPrice === 1 ? words.job : words.jobs}` })

  const gapIds = costFilter ? new Set(profitJobs.filter((j) => j.state === costFilter).map((j) => j.id)) : null
  const inGap = <T extends { id: string }>(list: T[]) => (gapIds ? list.filter((j) => gapIds.has(j.id)) : list)
  const inToday = <T extends { id: string }>(list: T[]) => (todayOnly && todayIds ? list.filter((j) => todayIds.includes(j.id)) : list)
  const listed = inToday(inGap(chipped))
  // The tiles count what the list can show, the cost filter included; the header's own figures and its two counts do not move.
  const tileGroups = gapIds ? groupWorkJobs(inGap(filtered), materialsOn) : headerGroups

  // Done shows the last 30 days; a search reaches every closed job.
  const searching = searchQuery.trim() !== ''
  const groups = useMemo(() => {
    const all = groupWorkJobs(listed, materialsOn, { clock, targets: workBoardTargets })
    return all.map((g) => (g.key === 'done' && !searching ? { ...g, jobs: g.jobs.filter((j) => isRecentDone(j, clock)) } : g))
  }, [listed, materialsOn, clock, workBoardTargets, searching])
  const doneOlder = useMemo(() => (searching ? 0 : groupWorkJobs(listed, materialsOn).find((g) => g.key === 'done')!.jobs.filter((j) => !isRecentDone(j, clock)).length), [listed, materialsOn, clock, searching])

  // Schedule: with edit rights, the job's one unscheduled crew is booked right here; anything else happens on the job page.
  const [scheduling, setScheduling] = useState<ScheduleTarget | null>(null)
  const openJobCrews = useCallback(
    (job: OpsBoardJob) => {
      if (canEditJobs) setScheduling({ jobId: job.id, lotName: job.development ? `${lotLabel({ lot: job.development.lot }) ?? job.address_text} · ${job.development.name}` : job.customer?.name || job.job_number })
      else router.push(`/ops/jobs/${job.id}#job-trades`)
    },
    [router, canEditJobs]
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

  const listCtx: WorkListContext = {
    homeState,
    filtering: searching || costFilter !== null || mineOnly || holdOnly || stuckOnly || todayOnly || when !== 'all',
    ...(softColors && phone ? { phoneCards: true } : {}),
    clock,
    targets: workBoardTargets,
    owners: { people, others: jobOwners.others, defaultOwnerId: jobOwners.defaultOwnerId, canEdit: canEditJobs, onChange: (id, u) => void changeOwner(id, u) },
    onSchedule: openJobCrews,
    onResume: (job) => void updateJobStatus(job.id, resumeStatusForJob(job)),
    tradeList: tradeList ?? jobTypeOptions.map((t) => ({ slug: t.value, label: t.label })),
    showTotals: canViewCompanyTotals,
    showCostGaps: canViewJobFinancialsProp,
    paymentsFailed,
    scheduleHref: orgFeatures.servicePlans ? '/ops/schedule?view=board' : '/ops/schedule',
    words,
    canOpenDevelopments,
    rolls: orgFeatures.lateRolls,
    onOpen: panel.open,
  }

  // The one stage being looked at (a tile, or a link like /ops?stage=to_collect); null = every stage.
  const [stage, setStage] = useState<WorkGroupKey | null>(null)
  const jump = useCallback((key: WorkGroupKey | null) => {
    setStage(key)
    setDoneOpen(key === 'done')
  }, [])
  const filterCount = [mineOnly, holdOnly, when !== 'all', filterType !== 'all', filterCategory !== 'all', filterRolled !== 'all'].filter(Boolean).length

  const filtering = filterCount > 0 || costFilter !== null || stuckOnly || todayOnly || stage !== null || searchQuery !== ''
  // The tiles count every filter but each other, so tapping one never zeroes the rest.
  const inStage = (key: WorkGroupKey) => tileGroups.find((g) => g.key === key)!.jobs
  const pickStage = (key: WorkGroupKey) => () => { setStuckOnly(false); setTodayOnly(false); jump(stage === key ? null : key) }
  const stuckCount = tileGroups.reduce((n, g) => n + g.jobs.filter((j) => isStuck(j as never, g.key, clock, workBoardTargets)).length, 0)
  const dueCents = canViewCompanyTotals ? inStage('to_collect').reduce((sum, j) => sum + outstandingCents(boardJobCollection(j)), 0) : 0
  const stageTile = (key: WorkGroupKey, label: string, hint: string, icon: string): StatTile => ({ key, label, hint, icon, value: inStage(key).length, onClick: pickStage(key), selected: stage === key })
  const collectCount = inStage('to_collect').length
  const labels = whenLabels(clock)
  // The bars are how you pick a week, so they always count every date (the big number follows the menu): picking one week never makes
  // the others read 0 or stop being buttons. Empty weeks at the end say nothing.
  const weeks = groupWorkJobs(inGap(undated), materialsOn).find((g) => g.key === 'scheduled')!.jobs.map((j) => whenBucket(j.scheduled_date, clock))
  const bars = WHEN_KEYS.slice(0, Math.max(...WHEN_KEYS.map((k, i) => (weeks.includes(k) || when === k ? i + 1 : 0))))
    .filter((k) => (k !== 'none' && k !== 'past') || weeks.includes(k))
    .map((k) => {
      const count = weeks.filter((b) => b === k).length
      return { key: k, label: labels[k].short, count, title: `${labels[k].long}: ${count} scheduled`, color: k === 'past' ? statusClass('attention').solid : statusClass('scheduled').solid, selected: when === k }
    })
  const weekBars = (
    <MiniBars
      label={`Scheduled ${words.jobs} by week`}
      className="w-full"
      bars={bars}
      onPick={(k) => {
        const off = when === k && stage === 'scheduled'
        setStuckOnly(false)
        setTodayOnly(false)
        setWhen(off ? 'all' : (k as WhenKey))
        jump(off ? null : 'scheduled')
      }}
    />
  )
  // A tile with nothing to say is left out (never a 0 or a $0), unless it is the filter that is on.
  const tiles: StatTile[] = [
    inStage('to_schedule').length || stage === 'to_schedule' ? { ...stageTile('to_schedule', 'To schedule', 'Sold, no date', 'schedule'), tone: 'warn' as const } : null,
    weeks.length || stage === 'scheduled' ? { ...stageTile('scheduled', 'Scheduled', 'Booked jobs', 'appointments'), extra: bars.length > 1 ? weekBars : undefined } : null,
    inStage('in_progress').length || stage === 'in_progress' ? stageTile('in_progress', 'In progress', 'Under way', 'jobs') : null,
    stuckCount || stuckOnly ? { key: 'stuck', label: 'Stuck', hint: 'Needs you', icon: 'stuck', value: stuckCount, tone: 'bad' as const, onClick: () => { jump(null); setTodayOnly(false); setStuckOnly((v) => !v) }, selected: stuckOnly } : null,
    collectCount || stage === 'to_collect'
      ? dueCents > 0
        ? { key: 'to_collect', label: 'To collect', hint: `Balance on ${collectCount} finished`, keepHint: true, icon: 'money', money: true as const, value: `$${Math.round(dueCents / 100).toLocaleString('en-US')}`, onClick: pickStage('to_collect'), selected: stage === 'to_collect' }
        : stageTile('to_collect', 'To collect', 'Finished, not paid', 'money')
      : null,
  ].filter((t): t is NonNullable<typeof t> => t !== null) as StatTile[]
  // A phone leads with what needs doing: To schedule, Stuck, To collect, then the rest.
  const PHONE_ORDER: Record<string, number> = { to_schedule: 1, stuck: 2, to_collect: 3, scheduled: 4, in_progress: 5 }
  // Payments unread: what is owed is unknown, so it is a dash.
  const collectTile = tiles.findIndex((t) => t.key === 'to_collect')
  if (paymentsFailed && canViewCompanyTotals && collectTile >= 0) tiles[collectTile] = { key: 'to_collect', label: 'To collect', hint: `Balance on ${collectCount} finished`, keepHint: true, icon: 'money', money: true, value: null, onClick: pickStage('to_collect'), selected: stage === 'to_collect' }
  for (const t of tiles) t.phoneOrder = PHONE_ORDER[t.key ?? '']
  // A stage no tile stands for (Scheduled, Done: from a link) gets its own way out.
  const linkedStage = stage && !tiles.some((t) => t.key === stage) ? WORK_GROUPS.find((g) => g.key === stage)! : null
  const openCount = openJobs.length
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
  // Done counts once it is open; a search whose only matches are closed opens it (below).
  const shownCount = groups.filter((g) => !stage || g.key === stage).reduce((n, g) => n + (g.key === 'done' && !stage && !doneOpen ? 0 : g.jobs.length), 0)
  const onlyInDone = searchQuery.trim() !== '' && !stage && groups.every((g) => g.key === 'done' || g.jobs.length === 0) && groups.some((g) => g.key === 'done' && g.jobs.length > 0)
  useEffect(() => { if (onlyInDone) setDoneOpen(true) }, [onlyInDone, searchQuery])
  const clearFilters = () => { setCostFilter(null); setTodayOnly(false); setStage(null); setWhen('all'); setMineOnly(false); setStuckOnly(false); setHoldOnly(false); setFilterType('all'); setFilterCategory('all'); setFilterRolled('all') }
  // A link like /ops?stage=to_collect jumps straight to that stage.
  const startStage = searchParams?.get('stage')
  useEffect(() => {
    if (startStage && ['to_schedule', 'scheduled', 'in_progress', 'to_collect', 'done'].includes(startStage)) jump(startStage as WorkGroupKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Category colors on, phone: six boxes over the same stages and filters as the computer's tiles.
  const phoneOnlyWrap = 'max-sm:hidden sm:contents'
  const todayCount = todayIds === null ? null : tileGroups.reduce((n, g) => n + g.jobs.filter((j) => todayIds.includes(j.id)).length, 0)
  const stageBox = (key: WorkGroupKey, label: string, meaning: PhoneBox['meaning']): PhoneBox => ({ key, label, meaning, value: inStage(key).length, selected: stage === key, onPick: pickStage(key) })
  // Without company totals the box is the count, as the computer's tile is.
  const collectUnknown = paymentsFailed && canViewCompanyTotals
  const phoneBoxes: PhoneBox[] = !softColors || loadFailed || jobs.length === 0 ? [] : [
    { key: 'stuck', label: 'Stuck', meaning: 'late', value: stuckCount, selected: stuckOnly, onPick: () => { jump(null); setTodayOnly(false); setStuckOnly((v) => !v) } },
    stageBox('to_schedule', 'To schedule', 'waiting'),
    {
      key: 'today', label: `Today's ${words.jobs}`, meaning: 'today', value: todayCount, selected: todayOnly,
      onPick: () => {
        // Today's read failed: filtering on it would hide everything, so the tap reads again.
        if (todayIds === null) return void loadData().catch(() => false)
        const on = !todayOnly
        setStuckOnly(false)
        jump(null)
        setTodayOnly(on)
        // A job finished today sits under Done: open it so the count and the list agree.
        if (on && tileGroups.find((g) => g.key === 'done')!.jobs.some((j) => todayIds?.includes(j.id))) setDoneOpen(true)
      },
    },
    stageBox('in_progress', 'In progress', 'progress'),
    stageBox('scheduled', 'Scheduled', 'booked'),
    // What is owed is company money: without it `dueCents` is 0 and the box counts the jobs.
    { ...stageBox('to_collect', 'To collect', 'owed'), ...(collectUnknown ? { value: null } : dueCents > 0 ? { value: dueCents, money: true } : {}) },
  ]
  const jobsWord = (n: number) => (n === 1 ? words.job : words.jobs)
  const pickGap = (gap: 'no_costs' | 'no_price') => () => { setStuckOnly(false); setTodayOnly(false); jump(null); setCostFilter((v) => (v === gap ? null : gap)) }
  const missing = [
    { key: 'no_costs', count: withoutCosts, words: 'missing costs', selected: costFilter === 'no_costs', onPick: pickGap('no_costs') },
    { key: 'no_price', count: withoutPrice, words: 'missing price', selected: costFilter === 'no_price', onPick: pickGap('no_price') },
  ].filter((m) => m.count > 0)
  const moreMenu = <MoreMenu phoneIcon={<MoreHorizontal className="h-5 w-5" strokeWidth={1.75} />} items={[{ key: 'subs', label: manageSubsLabel(terms), href: '/admin/subs' }]} />
  const header = (
        <PageHeader
          title={terms.jobs}
          className="pb-0"
          meta={
            <>
              {!loadFailed && (openCount > 0 || money.length > 0) ? (
                <p data-testid="money-line" className="flex flex-wrap items-center gap-x-4 text-ui-base text-ink">
                  <span>{openCount} open {openCount === 1 ? words.job : words.jobs}</span>
                  {money.map((m) => (m.gap ? (
                    <button key={m.label} type="button" aria-pressed={costFilter === m.gap} onClick={() => { setStuckOnly(false); setTodayOnly(false); jump(null); setCostFilter((v) => (v === m.gap ? null : m.gap!)) }} className="inline-flex min-h-tap items-center gap-1 rounded-ui text-left underline underline-offset-4">
                      {m.label} <span className="font-semibold tabular-nums">{m.value}</span>
                    </button>
                  ) : <span key={m.label}>{m.label} <span className="font-semibold tabular-nums">{m.value}</span></span>))}
                </p>
              ) : null}
              {paymentsFailed && !loadFailed ? <p role="status" className="text-amber-900">Payments couldn&apos;t load. Refresh to try again.</p> : null}
              {catchUpFailed ? <p role="status" className="text-amber-900">The where-it-stands lines couldn&apos;t load. Refresh to try again.</p> : null}
            </>
          }
          inline
          actions={
            <>
            {/* A phone (and a company with no jobs yet) gets the calendar alone; it has one list, so no Board / List. */}
            <Button asChild variant="secondary" size="icon" className={jobs.length > 0 ? 'lg:hidden' : undefined}>
              <Link href="/ops/schedule?view=month" aria-label="Calendar" title="Calendar"><CalendarDays aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} /></Link>
            </Button>
            {jobs.length > 0 ? (
              <>
                {/* Calendar is the EXISTING schedule month view, one tap; Board and List are remembered. */}
                <Segmented
                  className="hidden lg:inline-flex"
                  label="View"
                  value={view}
                  onChange={(v) => { if (v !== 'calendar') changeView(v) }}
                  items={[{ value: 'board' as const, label: 'Board' }, { value: 'list' as const, label: 'List' }, { value: 'calendar' as const, label: 'Calendar', href: '/ops/schedule?view=month' }]}
                />
                {focus ? (
                  <Button variant="secondary" onClick={() => setFocus(false)}><X aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />Exit focus</Button>
                ) : (
                  <Button variant="secondary" size="icon" className="hidden lg:inline-flex" aria-label="Focus mode" title="Focus mode" onClick={() => setFocus(true)}><Eye aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} /></Button>
                )}
              </>
            ) : null}
            </>
          }
          // Crews & subs is not in the menu. Points at subs, not crews: the in-house crew path is retired.
          more={moreMenu}
        />
  )

  return (
    <PageShell width="list" nav={!focus} className="!gap-3 lg:!pt-4">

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
        canViewCosts={canViewJobFinancialsProp && orgFeatures.jobCosts}
        canViewBilling={canViewJobBilling}
        checklists={checklists}
      />
      {scheduling ? <LotScheduleLauncher target={scheduling} onClose={() => setScheduling(null)} onSaved={() => { setScheduling(null); void loadData().catch(() => false).then((ok) => { if (!ok) toast('Booked. Refresh to see it.') }) }} /> : null}

        {softColors ? (
          <>
            <ProjectsPhoneTop
              heading={!loadFailed && jobs.length > 0 ? `${openCount} open ${jobsWord(openCount)}` : terms.jobs}
              totalsLabel={`${terms.job} totals`}
              totals={money.filter((m) => !m.gap)}
              more={<>{focus ? <Button variant="secondary" size="icon" aria-label="Exit focus" onClick={() => setFocus(false)}><X aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} /></Button> : null}{moreMenu}</>}
              boxes={phoneBoxes}
              missing={missing}
            />
            {phone && paymentsFailed && !loadFailed ? <p role="status" className="text-ui-sm text-amber-900">Payments couldn&apos;t load. Refresh to try again.</p> : null}
            {phone && catchUpFailed ? <p role="status" className="text-ui-sm text-amber-900">The where-it-stands lines couldn&apos;t load. Refresh to try again.</p> : null}
            <div className={phoneOnlyWrap}>{header}</div>
          </>
        ) : header}

        {loadFailed ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-ui-base text-ink">
            <p>Your {words.jobs} couldn&apos;t load.</p>
            <Button variant="secondary" onClick={() => window.location.reload()}>Try again</Button>
          </div>
        ) : jobs.length === 0 ? (
          <EmptyStart
            title={`No ${words.jobs} yet`}
            intro={`A ${words.job} is sold work: the address, the date, the crew and the money in one place. It shows up here when a sale is signed.`}
            steps={['Add the customer and send a quote.', 'They sign it.', `The ${words.job} appears here, ready to schedule.`]}
            action={quoteHref ? { href: quoteHref, label: 'New quote' } : { href: '/today', label: 'Go to Today' }}
            tips={[
              { title: 'Book the date', body: `Schedule on the ${words.job} card picks the day and the crew. Calendar shows the month.` },
              { title: 'Get paid', body: `Finished ${words.jobs} wait under To collect until the money is in.` },
            ]}
          />
        ) : null}
        {tiles.length === 0 ? null : softColors ? <div className={phoneOnlyWrap}><StatTiles tiles={tiles} /></div> : <StatTiles tiles={tiles} />}

        {/* The search box stays in reach while the list scrolls; on a phone the other filters sit behind "Filters" beside it. */}
        {jobs.length > 0 ? (
        <div ref={filtersRef} data-testid="work-filters" className={`sticky -top-px z-20 -mx-4 -my-2 px-4 py-2 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8 [&:has([data-sheet-open])]:z-50 ${stuckTop ? 'bg-[var(--theme-page,#f6f5f2)]' : ''}`}>
          <FilterBar
            search={searchQuery}
            onSearch={setSearchQuery}
            searchId="ops-job-search"
            searchPlaceholder="Name or address"
            searchClassName="sm:!max-w-[15rem]"
            collapse={{ count: filterCount, done: `Show ${shownCount} ${shownCount === 1 ? words.job : words.jobs}`, onClear: clearFilters, inline: false }}
          >
            <div className="grid grid-cols-2 gap-2 sm:contents">
              <Chip on={mineOnly} onClick={() => setMineOnly((v) => !v)}>Mine</Chip>
              <Chip on={holdOnly} onClick={() => setHoldOnly((v) => !v)}>On hold</Chip>
            </div>
            {/* From 640px these sit in the one wrapping row with the search: a narrow page starts a new line at the left, never off the side. */}
            <div className="flex flex-col gap-2 sm:contents">
              <Select id="ops-job-when-filter" name="ops-job-when-filter" aria-label="Dates" value={when} onChange={(e) => setWhen(e.target.value as WhenKey | 'all')} className="min-w-0 sm:w-auto sm:min-w-32">
                <option value="all">Any date</option>
                {WHEN_KEYS.map((k) => <option key={k} value={k}>{labels[k].long}</option>)}
              </Select>
              <Select id="ops-job-type-filter" name="ops-job-type-filter" aria-label="Type" value={filterType} onChange={(e) => setFilterType(e.target.value)} className="min-w-0 flex-1 sm:w-auto sm:min-w-32 sm:max-w-[16rem] sm:flex-none">
                <option value="all">All types</option>
                {jobTypeOptions.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
              {categoryOptions.length > 0 && (
                <Select id="ops-job-category-filter" name="ops-job-category-filter" aria-label="Category" value={filterCategory} onChange={(e) => setFilterCategory(e.target.value)} className="min-w-0 flex-1 sm:w-auto sm:min-w-40 sm:max-w-[16rem] sm:flex-none">
                  <option value="all">All categories</option>
                  {categoryOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                  <option value="none">Not set</option>
                </Select>
              )}
              {orgFeatures.lateRolls ? (
                <Select id="ops-job-rolled-filter" name="ops-job-rolled-filter" aria-label="Rolled" value={filterRolled} onChange={(e) => setFilterRolled(e.target.value)} className="min-w-0 flex-1 sm:w-auto sm:min-w-36 sm:flex-none">
                  <option value="all">Rolled or not</option>
                  {ROLLED_FILTER_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </Select>
              ) : null}
              {filtering ? (
                <>
                <p data-testid="showing-count" role="status" className="hidden self-center whitespace-nowrap text-ui-sm font-semibold text-ink sm:block">Showing {shownCount}</p>
                <Button variant="secondary" className="hidden sm:inline-flex" onClick={() => { clearFilters(); setSearchQuery('') }}>
                  <X aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />Reset filters
                </Button>
                </>
              ) : null}
            </div>
          </FilterBar>
        </div>
        ) : null}

        {costFilter ? (
          <p className="flex flex-wrap items-center gap-2 text-ui-base text-ink" data-testid="cost-filter">
            <span className="font-semibold">Only: {costFilter === 'no_costs' ? 'Costs not entered' : 'Costs but no price yet'}</span>
            <Button variant="secondary" size="sm" onClick={() => setCostFilter(null)}>Show every {words.job}</Button>
          </p>
        ) : null}
        {linkedStage ? (
          <p className="flex flex-wrap items-center gap-2 text-ui-base text-ink">
            <span className={`inline-flex min-h-7 items-center rounded-full border px-3 font-medium ${statusClass(STAGE_STATUS[linkedStage.key]).pill}`}>Only {linkedStage.label}</span>
            <Button variant="secondary" size="sm" onClick={() => jump(null)}>Show every stage</Button>
          </p>
        ) : null}
        {jobs.length > 0 ? <HiddenUntilWidthKnown when={softColors && phoneKnown === null}><WorkList stuck={stuckTop} view={softColors && phone ? 'board' : view} only={stage} groups={groups} onClearFilters={filterCount > 0 || costFilter || searching || stuckOnly || todayOnly || stage ? () => { clearFilters(); setSearchQuery('') } : undefined} ctx={listCtx} doneOpen={doneOpen} onDoneToggle={setDoneOpen} doneOlder={stage && stage !== 'done' ? 0 : doneOlder} /></HiddenUntilWidthKnown> : null}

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
