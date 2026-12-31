/**
 * The role cards' numbers (lib/dashboard-cards.ts catalog entries whose loader is one of the names below). Every number comes
 * from a source that already exists — a Today queue loader (lib/today.ts), the cost ledger, the time clock reads, the plan
 * schedule helpers, the report runner — and a failed read is a dash, never a false 0. This file only SHAPES them into cards.
 * Called from `loadDashboardCardData` (lib/dashboard-cards-server.ts), one card at a time, so a card that is not on the
 * viewer's list never runs its loader.
 */
import { SPARK_WEEKS, weeklySeries } from '@/lib/home-actions'
import { chunks } from '@/lib/id-chunks'
import { tradesOnJob } from '@/lib/job-trades'
import { loadJobTradeFacts } from '@/lib/job-trades-db'
import { isPaidUp, jobGroup, OPEN_GROUP_KEYS, STAGE_STATUS } from '@/lib/ops-groups'
import { loadBoardPayments } from '@/lib/ops-board-money'
import { categoryScopeOf, recordScopeOf } from '@/lib/category-scope'
import { monthGoalsFromWeekly, readDashboardRoleSettings, type DashboardRoleSettings, type IncentiveGoalRow } from '@/lib/dashboard-roles'
import { assertGoalsAdminAccess } from '@/lib/goals-admin-access'
import { getOrgMonthlyGoal } from '@/lib/goals-scorecard'
import { boardColumnForStatus, boardColumnStatuses, jobStatusConfig, JOB_STATUS_KEY } from '@/lib/job-status'
import { categoryColor, hueColor, statusColor } from '@/lib/color-code'
import { crewLastDay } from '@/lib/job-trades'
import { REP_LIKE_CUSTOMER_RECORD_ROLES, isRepLikeCustomerRecordRole } from '@/lib/permissions'
import { dealIsOpen } from '@/lib/pipeline-stage'
import { loadViewerStageDeals } from '@/lib/pipeline-stage-db'
import { ReportAccessError, runReport } from '@/lib/reporting/run'
import { fetchPeriodMetricRows, getContactDispositionIdSet, summarizePeriodRows, type PeriodMetricRows } from '@/lib/reporting/period-metrics'
import { isMissingColumn } from '@/lib/supabase/errors'
import { formatDateInTimezone, zonedInstant } from '@/lib/timezone'
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  formatCardValue,
  type CardData,
  type DashboardCard,
  type GoalData,
  type LeaderboardData,
  type ListData,
  type ListRow,
  type ChartData,
  type ChartSegment,
  type DrillRow,
  type PerformanceData,
  type PulseData,
  type TileData,
} from '@/lib/dashboard-cards'
import { loadFinancialPerformance } from '@/lib/financial-performance-server'
import { loadTodaysCrews } from '@/lib/today-crews'
import type { DashboardWindow } from '@/lib/dashboard-cards-server'
import type { FilterSpan } from '@/lib/dashboard-filters'
import { loadOrgTrades, orderedTrades, tradeLabel, MIXED_JOB_TYPE } from '@/lib/org-trades'
import { jobCancellationReasonLabel } from '@/lib/job-status'
import { collectionInvoiceFields, jobRevenueDollars, loadBilledByInvoice, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { roundMoney } from '@/lib/money'
import { jobDirectCost, ledgerSummaryFor, loadJobCostLedger } from '@/lib/job-cost-ledger'
import type { OrgFeatures } from '@/lib/org-features'
import { loadQuickBooksStuckQueue } from '@/lib/quickbooks/activity'
import type { ReportContext, ReportResult } from '@/lib/reporting/run'
import { COST_STATE_LABEL, costsEntered } from '@/lib/job-cost-state'
import type { ReportSpec } from '@/lib/reporting/report-spec'
import { memberMonths, type PausePeriod } from '@/lib/service-packages'
import { addGoalMonths } from '@/lib/goals-period'
import { lastDayOf } from '@/lib/revenue-goal'
import { addDaysYmd, daysBetweenYmd, isOneOffPlan, planPriceOn, planVisitDates, visitPrice, ymdInZone, type ServicePlan } from '@/lib/service-plans'
import { loadCompletedServiceVisits, loadPausePeriods, sortVisits, loadVisits, loadVisitStatusRows, type PlansLoad, type VisitView } from '@/lib/service-plans-db'
import { loadReadyToBill, type UnpaidServiceInvoice } from '@/lib/service-billing-db'
import { orgDb } from '@/lib/supabase/org-db'
import { selectIn } from '@/lib/supabase-fetch-all-pages'
import { applyTodayProfile, loadOrgProfile, type ResolvedOrgProfile } from '@/lib/org-profile'
import { loadClockState, loadWorkSecondsByJob, loadWorkSecondsByStop } from '@/lib/time-tracking-db'
import {
  listUnsignedProposals,
  loadCarriedOverVisitsQueue,
  loadCloserQueues,
  loadOpsQueues,
  loadServiceVisitQueues,
  loadOwnerExceptions,
  loadUnassignedVisitsQueue,
  type Queue,
} from '@/lib/today'

type Viewer = { userId: string; audiences: ReadonlySet<string>; financials: boolean; books?: boolean; ledSubIds: string[] | null }

export type RoleCtx = {
  admin: SupabaseClient
  orgId: string
  profile: { id: string; org_id: string; role: string; team_id?: string | null; region_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null }
  viewer: Viewer
  features: OrgFeatures | null
  win: DashboardWindow
  now: Date
  /** Also draw trend lines (home screens) / the dashboard's deeper charts. */
  compare?: boolean
  charts?: boolean
  /** The tiles that draw a trend line (Today's four); left out = every one that can. */
  sparks?: ReadonlySet<string>
  /** Visits sitting on today in the company's zone, no access notes, narrowed to the viewer's crews unless they are owner / office. */
  visitsToday: () => Promise<VisitView[]>
  plans: () => Promise<PlansLoad>
  unpaid: () => Promise<{ rows: UnpaidServiceInvoice[]; capped: boolean } | null>
  /** The report runner for this week, with the viewer's own scope. */
  runWeek: (spec: ReportSpec) => Promise<ReportResult>
  runSpec: (spec: ReportSpec) => Promise<ReportResult>
  /** The report runner for this calendar month (company zone), with the viewer's own scope. */
  runMonth: (spec: ReportSpec) => Promise<ReportResult>
  reportCtx: () => Promise<ReportContext>
  /** The viewer's own report scope (what Reports shows them), not narrowed to their own deals: company money cards (Financial performance). */
  viewerReportCtx?: () => Promise<ReportContext>
  /** The company's role-dashboard settings (goal type per role). Left out = the defaults. */
  roleSettings?: DashboardRoleSettings
  /** Last week's Sunday 00:00 up to this moment's time last week, as instants in the company's zone (right on clock-change days). */
  lastWeekSoFar: () => { start: string; end: string }
  /** The page filters (lib/dashboard-filters.ts). Absent / null = none. */
  filters?: { division: { slug: string; label: string } | null; span: FilterSpan | null } | null
  /** This card's window is the page filter's dates (it honors them and a date filter is on). */
  datesFiltered?: (cardKey: string) => boolean
  /** The job board's rows, each read once per page for every card that counts jobs (stages, progress, distribution). */
  openJobs?: () => Promise<JobLite[]>
  doneJobs?: () => Promise<JobLite[]>
}

type GroupJob = Parameters<typeof jobGroup>[0]

/** A job as the chart cards and Jobs by stage need it. */
export type JobLite = { id: string; job_number: string | null; status: string; job_type: string | null; address_text: string | null; scheduled_date: string | null; completed_at: string | null; started_at?: string | null; materials_status?: string | null; sale_amount?: number | null; allow_close_with_balance?: boolean | null; close_balance_by?: string | null }
/** Open jobs now (the board's open columns, cancelled and on hold never) and jobs finished in `days` (the page's dates, else this month). */
export type JobsInPlay = { open: JobLite[]; done: JobLite[]; days: { from: string; to: string }; ownDates: boolean }
const JOB_LITE_COLS = 'id, job_number, status, job_type, address_text, scheduled_date, completed_at'
const OPEN_JOB_STATUSES = ['sold', 'materials', 'scheduled', 'in_progress']
/** The board's stages (lib/ops-groups.ts) take every job but these, a status they do not know included (To schedule). */
const NOT_ON_BOARD = '(cancelled,collected)'
const BOARD_JOB_COLS = `${JOB_LITE_COLS}, started_at, materials_status, sale_amount, allow_close_with_balance, close_balance_by`
const DONE_JOB_STATUSES = ['complete', 'collected']

/** The company days the finished jobs are counted over: the page's dates, else this calendar month. */
export function jobsDoneDays(win: DashboardWindow, span: FilterSpan | null): { from: string; to: string } {
  return span ? { from: span.from, to: span.to } : { from: win.monthStart, to: win.monthEnd }
}

/** Jobs on the board that are not closed out, in one read for every card that counts them (up to 20,000). Throws on a read error (a card says "Couldn't load"). */
export async function loadOpenJobs(admin: SupabaseClient, orgId: string): Promise<JobLite[]> {
  const db = orgDb(admin, orgId)
  return readAll<JobLite>((from, to) => db.from('production_jobs').select(BOARD_JOB_COLS).not('status', 'in', NOT_ON_BOARD).order('id').range(from, to), 20000)
}

/** Jobs finished in the company days `span` covers (this month when none), as instants in the company's zone. */
export async function loadDoneJobs(admin: SupabaseClient, orgId: string, win: DashboardWindow, span: FilterSpan | null): Promise<JobLite[]> {
  const db = orgDb(admin, orgId)
  const days = jobsDoneDays(win, span)
  const fromIso = zonedInstant(days.from, '00:00', win.timeZone).toISOString()
  const toIso = new Date(zonedInstant(addDaysYmd(days.to, 1), '00:00', win.timeZone).getTime() - 1).toISOString()
  return readAll<JobLite>((from, to) => db.from('production_jobs').select(JOB_LITE_COLS).in('status', DONE_JOB_STATUSES).gte('completed_at', fromIso).lte('completed_at', toIso).order('id').range(from, to), 20000)
}

const ROW_CAP = 8
const MY_DAY_CAP = 40
const usd = (n: number) => formatCardValue('money', n)
const isOwner = (v: Viewer) => v.audiences.has('owner')
const hours1 = (secs: number) => Math.round((secs / 3600) * 10) / 10

function tile(card: DashboardCard, goal: number | null, value: number | null, extra: { sub?: string; unavailable?: string } = {}): TileData {
  return { kind: 'tile', key: card.key, label: card.label, display: card.display as TileData['display'], value, goal, group: card.group, ...(extra.sub ? { sub: extra.sub } : {}), ...(extra.unavailable ? { unavailable: extra.unavailable } : {}) }
}
function listCard(card: DashboardCard, rows: ListRow[], count: number, empty: string, extra: { sub?: string; clock?: boolean } = {}): ListData {
  return { kind: 'list', key: card.key, label: card.label, count, rows, empty, failed: false, group: card.group, ...(extra.sub ? { sub: extra.sub } : {}), ...(extra.clock ? { clock: true } : {}) }
}
const queueRows = (q: Queue | undefined, tone?: 'warn'): ListRow[] => (q?.items ?? []).map((i) => ({ id: `${q?.id}:${i.id}`, title: i.title, detail: i.detail, href: i.href, ...(tone ? { tone } : {}) }))

/** Rows read in pages (never cut off at the 1,000-row default); throws on any read error so a card shows a dash. */
async function readAll<T>(make: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>, max = 5000): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; from < max; from += 1000) {
    const { data, error } = await make(from, from + 999)
    if (error) throw error
    out.push(...((data ?? []) as T[]))
    if ((data ?? []).length < 1000) break
  }
  return out
}

/* ------------------------------------------------------------------------ *
 * Pure helpers (unit-tested)
 * ------------------------------------------------------------------------ */

/**
 * What a plan bills between two days, from the plan's own schedule and price rules (planVisitDates / planPriceOn / visitPrice):
 * per visit = each planned visit's price; per month = the plan price for every month with at least one visit (the invoicing
 * rule); per year = the yearly price once. Per-hour plans and plans with no price are not counted (`counted: false`).
 */
function nextMonth(ym: string): string {
  const y = Number(ym.slice(0, 4))
  const m = Number(ym.slice(5, 7))
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}

export function planContractValue(p: ServicePlan, from: string, to: string, pauses: readonly PausePeriod[] = []): { value: number; counted: boolean } {
  if (p.billing_basis === 'per_hour') return { value: 0, counted: false }
  const dates = planVisitDates(p, from, to)
  if (p.billing_basis === 'per_visit') {
    const prices = dates.map((d) => visitPrice(p, d))
    return { value: prices.reduce<number>((t, x) => t + (x ?? 0), 0), counted: prices.some((x) => x != null) || dates.length === 0 }
  }
  if (p.billing_basis === 'per_month') {
    // A membership package bills every month it covers (the 1st inside the window), visits or not — the same rule as Ready to bill.
    const isPackage = !!p.included_services?.length
    const months = isPackage
      ? memberMonths(p, from.slice(8, 10) === '01' || from <= p.start_date ? from.slice(0, 7) : nextMonth(from.slice(0, 7)), to.slice(0, 7), pauses)
      : Array.from(new Set(dates.map((d) => d.slice(0, 7))))
    const prices = months.map((m) => planPriceOn(p, `${m}-01`))
    return { value: prices.reduce<number>((t, x) => t + (x ?? 0), 0), counted: prices.some((x) => x != null) || months.length === 0 }
  }
  // per_year
  if (dates.length === 0) return { value: 0, counted: true }
  const price = planPriceOn(p, dates[0])
  return { value: price ?? 0, counted: price != null }
}

export const AGING_BUCKETS = [
  { id: 'current', label: 'Not due yet' },
  { id: 'd1', label: '1–30 days late' },
  { id: 'd31', label: '31–60 days late' },
  { id: 'd61', label: '61–90 days late' },
  { id: 'd90', label: 'Over 90 days late' },
] as const

/** Which age bucket an invoice is in: no due date or not yet due = current. Days are the company's calendar days. */
export function agingBucketId(dueAt: string | null, today: string): (typeof AGING_BUCKETS)[number]['id'] {
  if (!dueAt) return 'current'
  const late = daysBetweenYmd(dueAt.slice(0, 10), today)
  if (late <= 0) return 'current'
  if (late <= 30) return 'd1'
  if (late <= 60) return 'd31'
  if (late <= 90) return 'd61'
  return 'd90'
}

/** Plans that ended (or end within 60 days) with no other active plan for the same customer and property. */
export function plansToRenew(plans: readonly ServicePlan[], today: string): ServicePlan[] {
  const from = addDaysYmd(today, -60)
  const to = addDaysYmd(today, 60)
  const active = plans.filter((p) => p.status === 'active')
  return plans
    .filter((p) => !!p.end_date && p.end_date >= from && p.end_date <= to && (p.status === 'ended' || p.status === 'active'))
    .filter((p) => !active.some((a) => a.id !== p.id && a.customer_id === p.customer_id && a.property_id === p.property_id && (!a.end_date || a.end_date > to)))
    .sort((a, b) => (a.end_date ?? '').localeCompare(b.end_date ?? '') || a.id.localeCompare(b.id))
}

/* ------------------------------------------------------------------------ *
 * The loaders
 * ------------------------------------------------------------------------ */

export async function loadRoleCard(ctx: RoleCtx, card: DashboardCard, goal: number | null): Promise<CardData | null> {
  const src = card.source
  if (src.kind !== 'loader') return null
  const m = src.measure
  // A person limited to some work categories gets no company-wide dashboard numbers or lists: they are not split by category, so
  // they are hidden (never shown unfiltered). Only the crew's own day stays (crew links are not category-limited).
  if (categoryScopeOf(ctx.profile).limited && src.loader !== 'crewDay') return null
  switch (src.loader) {
    case 'revenuePerCrewHour': return revenuePerCrewHour(ctx, card, goal)
    case 'contractedRecurring': return contractedRecurring(ctx, card, goal)
    case 'cancellations': return cancellations(ctx, card, goal)
    case 'jobHours': return jobHours(ctx, card, goal)
    case 'projects': return projects(ctx, card, goal, m)
    case 'office': return office(ctx, card, m)
    case 'sales': return sales(ctx, card, goal, m)
    case 'crewDay': return crewDay(ctx, card, goal, m)
    case 'billing': return billing(ctx, card, goal, m)
    case 'renewals': return renewals(ctx, card, goal, m)
    case 'goals': return monthGoal(ctx, card)
    case 'needsYou': return needsYou(ctx, card)
    case 'jobsBoard': return jobsBoard(ctx, card, goal, m)
    case 'deals': return dealsByStage(ctx, card)
    case 'profit': return profitMonth(ctx, card)
    case 'performance': return financialPerformance(ctx, card)
    case 'pulse': return operationsPulse(ctx, card)
    default: return null
  }
}

/** Visit prices ÷ clocked hours, this week. Only per-visit-priced visits that have clocked time count in BOTH numbers. */
async function revenuePerCrewHour(ctx: RoleCtx, card: DashboardCard, goal: number | null): Promise<TileData> {
  const { win } = ctx
  const done = await loadCompletedServiceVisits(ctx.admin, ctx.orgId, win.fromIso, new Date(Date.parse(win.toIso) + 1).toISOString())
  const priced = done.filter((v) => v.price != null && v.price > 0)
  const seconds = priced.length ? await loadWorkSecondsByStop(ctx.admin, ctx.orgId, { fromIso: win.fromIso, toIso: win.toIso, workOrderIds: priced.map((v) => v.visitId) }) : new Map<string, number>()
  if (!seconds) return tile(card, goal, null, { unavailable: 'The time clock is not set up yet.' })
  let value = 0
  let secs = 0
  let counted = 0
  for (const v of priced) {
    const s = seconds.get(v.visitId) ?? 0
    if (s <= 0) continue
    value += v.price as number
    secs += s
    counted += 1
  }
  if (secs <= 0) return tile(card, goal, null, { unavailable: 'No clocked hours on priced visits this week yet.' })
  return tile(card, goal, Math.round(value / (secs / 3600)), { sub: `${usd(value)} over ${hours1(secs)} person-hours · ${counted} of ${done.length} finished visits counted (monthly-priced and unclocked visits are not)` })
}

/** Twelve whole calendar months, this one first: 365 days from the middle of a month touch thirteen, and a monthly plan would count thirteen times. */
export const contractYear = (today: string): { from: string; to: string } => ({ from: `${today.slice(0, 7)}-01`, to: lastDayOf(addGoalMonths(today.slice(0, 7), 11)) })

/**
 * A plan's year from a day on. Billed by the month: twelve calendar months, that one first. Billed by the visit or the year: 365 days, so a
 * visit already done is not in it.
 */
export const planYear = (p: Pick<ServicePlan, 'billing_basis'>, day: string): { from: string; to: string } => (p.billing_basis === 'per_month' ? contractYear(day) : { from: day, to: addDaysYmd(day, 364) })

/** What active recurring plans bill over the 12 months from this month ({@link planYear}), the ONE reading of it. A one-off visit is not recurring; a plan whose last day has passed is over, even before the nightly job says so. null = the pauses could not be read. */
export async function loadContractedValue(admin: SupabaseClient, orgId: string, plans: readonly ServicePlan[], today: string, timeZone: string): Promise<{ total: number; counted: number; hourly: number; unpriced: number } | null> {
  let total = 0
  let counted = 0
  let hourly = 0
  let unpriced = 0
  const active = plans.filter((x) => x.status === 'active' && !isOneOffPlan(x) && (!x.end_date || x.end_date >= today))
  const pkgIds = active.filter((x) => x.billing_basis === 'per_month' && x.included_services?.length).map((x) => x.id)
  const pauses = pkgIds.length ? await loadPausePeriods(admin, orgId, pkgIds, timeZone) : new Map<string, PausePeriod[]>()
  if (!pauses) return null
  for (const p of active) {
    if (p.billing_basis === 'per_hour') { hourly += 1; continue }
    const { from, to } = planYear(p, today)
    const r = planContractValue(p, from, to, pauses.get(p.id) ?? [])
    if (!r.counted) { unpriced += 1; continue }
    total += r.value
    counted += 1
  }
  return { total, counted, hourly, unpriced }
}

/** Active plans' contracted value over the 12 months from this month. */
async function contractedRecurring(ctx: RoleCtx, card: DashboardCard, goal: number | null): Promise<TileData> {
  const { ready, plans } = await ctx.plans()
  const v = ready ? await loadContractedValue(ctx.admin, ctx.orgId, plans, ctx.win.today, ctx.win.timeZone) : null
  if (!v) return tile(card, goal, null)
  const { total, counted, hourly, unpriced } = v
  const notes = [hourly ? `${hourly} per-hour plan${hourly === 1 ? '' : 's'} not counted` : null, unpriced ? `${unpriced} with no price not counted` : null].filter(Boolean)
  return tile(card, goal, Math.round(total), { sub: [`about ${usd(total / 12)} a month · ${counted} plan${counted === 1 ? '' : 's'}`, ...notes].join(' · ') })
}

/** Plans staff ended this month (history rows) + jobs cancelled this month with their recorded reasons. */
async function cancellations(ctx: RoleCtx, card: DashboardCard, goal: number | null): Promise<TileData> {
  const { win } = ctx
  const db = orgDb(ctx.admin, ctx.orgId)
  let plans = 0
  if (ctx.features?.servicePlans !== false) {
    const { data, error } = await db.from('service_plan_changes').select('plan_id').eq('action', 'ended').gte('changed_at', win.monthStartIso).lt('changed_at', win.nextMonthStartIso).limit(5000)
    if (error) throw error
    plans = new Set(((data ?? []) as Array<{ plan_id: string | null }>).map((r) => r.plan_id).filter(Boolean)).size
  }
  const { data: jobs, error: jobsError } = await db.from('production_jobs').select('cancellation_reason').eq('status', 'cancelled').gte('cancelled_at', win.monthStartIso).lt('cancelled_at', win.nextMonthStartIso).limit(5000)
  if (jobsError) throw jobsError
  const by = new Map<string, number>()
  for (const j of (jobs ?? []) as Array<{ cancellation_reason: string | null }>) by.set(jobCancellationReasonLabel(j.cancellation_reason), (by.get(jobCancellationReasonLabel(j.cancellation_reason)) ?? 0) + 1)
  const reasons = Array.from(by.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([why, n]) => `${why} ${n}`).join(' · ')
  const jobCount = ((jobs ?? []) as unknown[]).length
  const parts = [ctx.features?.servicePlans !== false ? `${plans} plan${plans === 1 ? '' : 's'} ended by staff (no reason is recorded)` : null, jobCount ? `${jobCount} job${jobCount === 1 ? '' : 's'} cancelled: ${reasons}` : null].filter(Boolean)
  return tile(card, goal, plans + jobCount, parts.length ? { sub: parts.join(' · ') } : {})
}

type JobRow = { id: string; job_number: string | null; address_text: string | null; sale_amount: number | string | null; dealer_fee_amount?: number | string | null; estimated_hours?: number | string | null }
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

/** Clocked hours on jobs that carry estimated hours (set with hourly billing), against the estimate. */
async function jobHours(ctx: RoleCtx, card: DashboardCard, goal: number | null): Promise<TileData> {
  const db = orgDb(ctx.admin, ctx.orgId)
  const { data, error } = await db.from('production_jobs').select('id, estimated_hours').in('status', ['scheduled', 'in_progress']).not('estimated_hours', 'is', null).limit(500)
  if (error) throw error // a failed read is a dash, never "no estimated hours"
  const jobs = ((data ?? []) as Array<{ id: string; estimated_hours: number | string | null }>).filter((j) => (num(j.estimated_hours) ?? 0) > 0)
  if (jobs.length === 0) return tile(card, goal, null, { unavailable: 'No job in progress has estimated hours yet.' })
  const seconds = await loadWorkSecondsByJob(ctx.admin, ctx.orgId, { fromIso: '2000-01-01T00:00:00.000Z', toIso: new Date(ctx.now.getTime() + 86_400_000).toISOString(), jobIds: jobs.map((j) => j.id) })
  if (!seconds) return tile(card, goal, null, { unavailable: 'The time clock is not set up yet.' })
  const est = jobs.reduce((t, j) => t + (num(j.estimated_hours) ?? 0), 0)
  const actual = jobs.reduce((t, j) => t + (seconds.get(j.id) ?? 0), 0) / 3600
  const over = jobs.filter((j) => (seconds.get(j.id) ?? 0) / 3600 > (num(j.estimated_hours) ?? 0)).length
  return tile(card, goal, Math.round(actual * 10) / 10, { sub: `of ${Math.round(est * 10) / 10} h estimated across ${jobs.length} job${jobs.length === 1 ? '' : 's'}${over ? ` · ${over} over` : ''}` })
}

async function projects(ctx: RoleCtx, card: DashboardCard, goal: number | null, measure: string): Promise<CardData> {
  const db = orgDb(ctx.admin, ctx.orgId)
  // Division (page filter): the job's trade slug (`job_type`); a job of several trades ("mixed") is in no single division.
  const division = ctx.filters?.division?.slug ?? null
  if (measure === 'active') {
    let q = db.from('production_jobs').select('id', { count: 'exact', head: true }).eq('status', 'in_progress')
    if (division) q = q.eq('job_type', division)
    const { count, error } = await q
    if (error) throw error
    return tile(card, goal, count ?? 0)
  }
  if (measure === 'backlog') {
    const rows = await readAll<{ sale_amount: number | string | null }>((from, to) => {
      const q = db.from('production_jobs').select('sale_amount').in('status', ['sold', 'materials', 'scheduled'])
      return (division ? q.eq('job_type', division) : q).order('id').range(from, to)
    })
    const priced = rows.filter((r) => num(r.sale_amount) != null)
    const total = priced.reduce((t, r) => t + (num(r.sale_amount) ?? 0), 0)
    return tile(card, goal, Math.round(total), { sub: `${rows.length} job${rows.length === 1 ? '' : 's'} sold, not started${rows.length > priced.length ? ` · ${rows.length - priced.length} with no price` : ''}` })
  }
  if (measure === 'changeOrders') {
    const { data, error } = await db.from('job_change_orders').select('id, original_amount, updated_total, job:production_jobs(status)').eq('status', 'completed').gte('signed_at', ctx.win.monthStartIso).lt('signed_at', ctx.win.nextMonthStartIso).limit(5000)
    if (error) throw error
    const rows = ((data ?? []) as unknown as Array<{ original_amount: number | string; updated_total: number | string; job: { status: string } | Array<{ status: string }> | null }>).filter((r) => {
      const j = Array.isArray(r.job) ? r.job[0] : r.job
      return j?.status !== 'cancelled'
    })
    const added = rows.reduce((t, r) => t + ((num(r.updated_total) ?? 0) - (num(r.original_amount) ?? 0)), 0)
    return tile(card, goal, Math.round(added), { sub: `${rows.length} signed this month` })
  }
  // costVsEstimate: jobs in progress, newest first. One ledger read, one budget read, one time read for ALL of them.
  const jobs = await readAll<JobRow>((from, to) => db.from('production_jobs').select('id, job_number, address_text, sale_amount, dealer_fee_amount, estimated_hours').eq('status', 'in_progress').order('updated_at', { ascending: false }).order('id').range(from, Math.min(to, 11)), 12)
  const ids = jobs.map((j) => j.id)
  const lb: LeaderboardData = {
    kind: 'leaderboard', key: card.key, label: card.label, failed: false, group: card.group, empty: 'No jobs in progress.',
    columns: [{ key: 'est', label: 'Est. cost', format: 'money' }, { key: 'cost', label: 'Actual cost', format: 'money' }, { key: 'eh', label: 'Est. hours', format: 'hours' }, { key: 'ah', label: 'Clocked hours', format: 'hours' }, { key: 'margin', label: 'Margin so far', format: 'percent' }],
    rows: [],
  }
  if (ids.length === 0) return lb
  const [facts, ledger, budgetLines, seconds] = await Promise.all([
    loadJobInvoiceFacts(ctx.admin, ids),
    loadJobCostLedger(ctx.admin, ctx.orgId, ids),
    selectIn<{ job_id: string; amount: number | string }>(ids, (part, from, to) => db.from('job_budget_lines').select('job_id, amount').in('job_id', part).order('id').range(from, to)).catch(() => []),
    ctx.features?.timeTracking === false ? Promise.resolve(null) : loadWorkSecondsByJob(ctx.admin, ctx.orgId, { fromIso: '2000-01-01T00:00:00.000Z', toIso: new Date(ctx.now.getTime() + 86_400_000).toISOString(), jobIds: ids }).catch(() => null),
  ])
  const budget = new Map<string, number>()
  for (const b of budgetLines) budget.set(b.job_id, (budget.get(b.job_id) ?? 0) + (num(b.amount) ?? 0))
  lb.rows = jobs.map((j) => {
    const summary = ledgerSummaryFor(ledger, j.id)
    // No costs entered is "no cost recorded yet", never a $0 cost and a 100% margin (lib/job-cost-state.ts).
    const cost = !costsEntered(summary.total) ? null : jobDirectCost(summary, j.dealer_fee_amount)
    // Billed by the hour = what was invoiced; a lot = contract plus billed extras (the reports' own price).
    const sale = jobRevenueDollars(j.sale_amount, facts.get(j.id))
    const margin = cost !== null && sale > 0 ? Math.round(((sale - cost) / sale) * 100) : null
    const secs = seconds ? seconds.get(j.id) ?? 0 : null
    return { id: j.id, name: `Job ${j.job_number ?? ''}${j.address_text ? ` · ${j.address_text}` : ''}`.trim(), values: [budget.has(j.id) ? budget.get(j.id)! : null, cost, num(j.estimated_hours), secs === null ? null : hours1(secs), margin] }
  })
  return lb
}

/* ---------------------------------- office ---------------------------------- */

async function office(ctx: RoleCtx, card: DashboardCard, measure: string): Promise<CardData> {
  if (measure === 'crewsToday') {
    const visits = await ctx.visitsToday()
    const crews = new Map<string, { name: string; left: number; done: number; skipped: number }>()
    for (const v of visits.filter((x) => x.status !== 'cancelled')) {
      const key = v.subId ?? (v.userId ? `u:${v.userId}` : 'none')
      const c = crews.get(key) ?? { name: v.subName ?? v.userName ?? 'No crew assigned', left: 0, done: 0, skipped: 0 }
      if (v.status === 'scheduled') c.left += 1
      else if (v.status === 'completed') c.done += 1
      else if (v.status === 'skipped') c.skipped += 1
      crews.set(key, c)
    }
    return {
      kind: 'leaderboard', key: card.key, label: card.label, failed: false, group: card.group, empty: 'No visits scheduled today.',
      columns: [{ key: 'left', label: 'Left', format: 'count' }, { key: 'done', label: 'Done', format: 'count' }, { key: 'skipped', label: 'Skipped', format: 'count' }],
      rows: Array.from(crews.entries()).sort((a, b) => b[1].left - a[1].left || a[1].name.localeCompare(b[1].name)).map(([id, c]) => ({ id, name: c.name, values: [c.left, c.done, c.skipped] })),
    }
  }
  if (measure === 'visitsLeft') {
    // The old Today tile: Today's own visit list ("todays-visits"), counted: a closer's own visits only. A failed read throws: a dash, never a false 0.
    const q = (await loadServiceVisitQueues(ctx.admin, ctx.orgId, ctx.now, recordScopeOf(ctx.profile))).find((x) => x.id === 'todays-visits')
    return tile(card, null, q ? q.count : null)
  }
  if (measure === 'notAssigned') {
    // Today's "Not assigned" (2026-12-22): the SAME lists Today shows, counted — a service company's visits this week with no crew,
    // otherwise sold jobs with no date (loadOpsQueues' "Jobs to schedule", lots included). A failed read throws: the card shows a dash.
    if (ctx.features?.servicePlans === true) {
      const q = await loadUnassignedVisitsQueue(ctx.admin, ctx.orgId, ctx.now, 0)
      return tile(card, null, q.count, { sub: 'Visits this week with no crew' })
    }
    const [q] = await loadOpsQueues(ctx.admin, ctx.orgId, { only: 'jobs-to-schedule' })
    return tile(card, null, q?.count ?? 0, { sub: 'Sold, no date yet' })
  }
  // crewsToday is the only office card left as a card (a per-crew table of numbers). The to-do lists it used to carry
  // (visits left from earlier days, skipped visits, unassigned visits and jobs, calls to return) are Today's own queues.
  throw new Error(`unknown office measure: ${measure}`)
}

/* ---------------------------------- sales ----------------------------------- */

const daysWaiting = (iso: string, today: string, tz: string): number => Math.max(0, daysBetweenYmd(ymdInZone(new Date(iso), tz), today))

/** The weekly sales goal set for this person (their own settings row, else their team's, else their region's). null = none set. */
export async function resolveWeeklySalesGoal(admin: SupabaseClient, orgId: string, p: { id: string; team_id?: string | null; region_id?: string | null }): Promise<number | null> {
  const db = orgDb(admin, orgId)
  const read = async (q: PromiseLike<{ data: unknown; error: unknown }>): Promise<number | null | undefined> => {
    const { data, error } = await q
    if (error || !data) return undefined
    const rows = (Array.isArray(data) ? data : [data]) as Array<{ settings?: { goals?: { sales?: unknown } } | null }>
    if (rows.length === 0) return undefined
    const g = Number(rows[0].settings?.goals?.sales)
    return Number.isFinite(g) && g > 0 ? g : null
  }
  const mine = await read(db.from('dashboard_settings').select('settings').eq('user_id', p.id).limit(1))
  if (mine !== undefined) return mine
  if (p.team_id) {
    const team = await read(db.from('dashboard_settings').select('settings').eq('team_id', p.team_id).is('user_id', null).limit(1))
    if (team !== undefined) return team
  }
  if (p.region_id) {
    const region = await read(db.from('dashboard_settings').select('settings').eq('region_id', p.region_id).is('team_id', null).is('user_id', null).limit(1))
    if (region !== undefined) return region
  }
  return null
}

/**
 * Sent quotes still waiting on a customer: Today's own list (lib/today.ts listUnsignedProposals), every quote for an owner, the
 * person's own for everyone else. ONE read per page: "Quotes waiting on a customer" and "Quotes out (not signed)" share it, so
 * the two cards can never disagree.
 */
const unsignedRead = new WeakMap<RoleCtx, ReturnType<typeof listUnsignedProposals>>()
function unsignedQuotes(ctx: RoleCtx): ReturnType<typeof listUnsignedProposals> {
  let p = unsignedRead.get(ctx)
  if (!p) { p = listUnsignedProposals(ctx.admin, ctx.orgId, isOwner(ctx.viewer) ? {} : { createdBy: ctx.viewer.userId }); unsignedRead.set(ctx, p) }
  return p
}

/** This week's and the same days last week's period rows, read once per page (several week cards share them). */
const weekRowsRead = new WeakMap<RoleCtx, Promise<{ cur: Awaited<ReturnType<typeof fetchPeriodMetricRows>>; prev: Awaited<ReturnType<typeof fetchPeriodMetricRows>> | null }>>()
const NO_ROWS: PeriodMetricRows = { doors: [], sets: [], sits: [], sales: [], calendar: [] }
const eightWeekRead = new WeakMap<RoleCtx, Map<keyof PeriodMetricRows, Promise<PeriodMetricRows>>>()
/** The last eight weeks of ONE of the board's lists (never the doors: no week card counts them), read once, only for a card that draws a line. */
function eightWeekRows(ctx: RoleCtx, list: keyof PeriodMetricRows) {
  const reads = eightWeekRead.get(ctx) ?? new Map<keyof PeriodMetricRows, Promise<PeriodMetricRows>>()
  eightWeekRead.set(ctx, reads)
  let p = reads.get(list)
  if (!p) {
    const from = zonedInstant(addDaysYmd(ctx.win.today, -(SPARK_WEEKS * 7 - 1)), '00:00', ctx.win.timeZone).toISOString()
    p = fetchPeriodMetricRows(ctx.admin, { orgId: ctx.orgId, startIso: from, endIso: ctx.win.todayToIso, only: [list] })
    reads.set(list, p)
  }
  return p
}

/** The rows that happened on the company days [from, to]. */
function rowsBetween(rows: PeriodMetricRows, from: string, to: string, timeZone: string): PeriodMetricRows {
  const keep = <T extends { at: string }>(list: T[]) => list.filter((r) => { const d = ymdInZone(new Date(r.at), timeZone); return d >= from && d <= to })
  return { doors: keep(rows.doors), sets: keep(rows.sets), sits: keep(rows.sits), sales: keep(rows.sales), calendar: keep(rows.calendar) }
}

function weekPeriodRows(ctx: RoleCtx) {
  let p = weekRowsRead.get(ctx)
  if (!p) {
    const last = ctx.lastWeekSoFar()
    p = Promise.all([
      fetchPeriodMetricRows(ctx.admin, { orgId: ctx.orgId, startIso: ctx.win.fromIso, endIso: ctx.win.toIso }),
      fetchPeriodMetricRows(ctx.admin, { orgId: ctx.orgId, startIso: last.start, endIso: last.end }).catch((e) => { console.error('dashboard: last week failed', e); return null }),
    ]).then(([cur, prev]) => ({ cur, prev }))
    weekRowsRead.set(ctx, p)
  }
  return p
}

async function sales(ctx: RoleCtx, card: DashboardCard, goal: number | null, measure: string): Promise<CardData> {
  const { win, viewer } = ctx
  const owner = isOwner(viewer)
  // A salesperson sees their own quotes and their own prices; an owner sees every quote and amounts only with financials.
  const showMoney = owner ? viewer.financials : true
  if (measure === 'quotesOut') {
    const rows = await unsignedQuotes(ctx)
    const total = rows.reduce((t, r) => t + (num(r.total) ?? 0), 0)
    return listCard(
      card,
      rows.slice(0, ROW_CAP).map((r) => {
        const days = daysWaiting(r.sent_at, win.today, win.timeZone)
        return { id: r.id, title: r.customer_name || 'Quote', detail: [r.proposal_number ? `#${r.proposal_number}` : null, showMoney && num(r.total) != null ? usd(num(r.total) as number) : null, `${days} day${days === 1 ? '' : 's'}`].filter(Boolean).join(' · '), href: `/proposals/${r.id}`, ...(days >= 7 ? { tone: 'warn' as const } : {}) }
      }),
      rows.length,
      'Nothing is waiting on a customer.',
      { sub: rows.length && showMoney ? `${usd(total)} waiting in total · oldest first` : rows.length ? 'oldest first' : undefined }
    )
  }
  if (measure === 'quotesTotal') {
    // Open pipeline (owner, 2026-12-17) = the dollars on sent, not-yet-signed quotes: the same rows and the same total as
    // "Quotes waiting on a customer". A quote with no price is counted, never added as $0.
    const rows = await unsignedQuotes(ctx)
    if (rows.length === 0) return tile(card, goal, 0, { sub: 'No quotes waiting on a customer.' })
    const priced = rows.filter((r) => num(r.total) != null)
    const total = priced.reduce((t, r) => t + (num(r.total) as number), 0)
    const n = `${rows.length} quote${rows.length === 1 ? '' : 's'} out, not signed`
    const unpriced = rows.length - priced.length
    if (!showMoney) return tile(card, goal, null, { unavailable: n })
    if (priced.length === 0) return tile(card, goal, null, { sub: `${n} · none has a price` })
    return tile(card, goal, Math.round(total * 100) / 100, { sub: unpriced ? `${n} · ${unpriced} with no price` : n })
  }
  if (measure.startsWith('week:')) {
    // The field-sales week (the numbers Today showed before 2026-12-22): the board's own counts, this week vs the same days last
    // week, the company's Sunday–Saturday. Owner = the company; anyone else = their own (closer lane, like the old Today tiles).
    const metric = measure.slice(5) as 'sits' | 'sales' | 'inspectionsSet' | 'calendar'
    const { cur, prev } = await weekPeriodRows(ctx)
    // Office saw the company's sales on Today before 2026-12-22 (its only tile): office and owners count the company.
    const scope = owner || viewer.audiences.has('office') ? null : new Set([ctx.profile.id])
    const opts = { setterLane: false, contactDispositionIdSet: getContactDispositionIdSet(undefined) }
    const value = summarizePeriodRows(cur, scope, opts)[metric]
    const previous = prev ? summarizePeriodRows(prev, scope, opts)[metric] : null
    // Today's line: the same count for each of the last eight weeks (the dashboard's grid tiles draw none, so it reads none).
    const spark = ctx.compare && !ctx.charts && (!ctx.sparks || ctx.sparks.has(card.key))
      ? await eightWeekRows(ctx, metric === 'inspectionsSet' ? 'sets' : metric).then((rows) => weeklySeries(Array.from({ length: SPARK_WEEKS }, (_, ago) => {
          const day = addDaysYmd(ctx.win.today, -7 * ago)
          return { day, value: summarizePeriodRows(rowsBetween(rows, addDaysYmd(day, -6), day, ctx.win.timeZone), scope, opts)[metric] }
        }), ctx.win.today), (e) => { console.error('dashboard: eight weeks failed', e); return undefined })
      : undefined
    return { ...tile(card, goal, value), previous, vs: 'vs same days last week', ...(spark ? { spark } : {}) }
  }
  if (measure === 'winRateMonth') {
    // Win rate (owner, 2026-12-17) = won ÷ (won + lost) for deals CLOSED this calendar month in the company's zone.
    //  - Won = sales this month, one per deal: the board's own rule (fetchPeriodMetricRows / summarizePeriodRows, the same count
    //    the scoreboard and Sisu show).
    //  - Lost = deals marked lost this month by `opportunities.closed_at` (migration 202612170100; stamped by the database).
    //  - ONE attribution rule for both sides: a person's own deal is one they CLOSED or SET (sales: closer_user_id / setter_user_id;
    //    lost deals: owner_user_id, the deal's closer, / setter_user_id). An owner sees the company.
    //  - A rate only for a month fully covered by dating: lost deals are dated from the first stamp (the migration's apply, or the
    //    backfill's oldest date). A month that starts before that, or no stamp at all, is a dash with the note, never a number
    //    (the first win after the migration must not read 100% for the rest of the month).
    // A person limited to some work categories gets no role card at all (loadRoleCard returns null before this runs): these
    // counts are not split by category, so the card fails closed for them rather than showing company numbers.
    const rows = await fetchPeriodMetricRows(ctx.admin, { orgId: ctx.orgId, startIso: win.monthStartIso, endIso: win.nextMonthStartIso })
    const won = summarizePeriodRows(rows, owner ? null : new Set([viewer.userId]), { setterLane: false, contactDispositionIdSet: getContactDispositionIdSet(null) }).sales
    let lostQ = orgDb(ctx.admin, ctx.orgId).from('opportunities').select('id', { count: 'exact', head: true }).eq('status', 'lost').gte('closed_at', win.monthStartIso).lt('closed_at', win.nextMonthStartIso)
    if (!owner) {
      // The id goes into a PostgREST filter string: only a plain UUID may.
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(viewer.userId)) throw new Error('Invalid user id')
      lostQ = lostQ.or(`owner_user_id.eq.${viewer.userId},setter_user_id.eq.${viewer.userId}`)
    }
    const firstQ = orgDb(ctx.admin, ctx.orgId).from('opportunities').select('closed_at').not('closed_at', 'is', null).order('closed_at', { ascending: true }).limit(1)
    const [{ count, error }, first] = await Promise.all([lostQ, firstQ])
    if ((error && isMissingColumn(error, 'closed_at')) || (first.error && isMissingColumn(first.error, 'closed_at'))) {
      return tile(card, goal, null, { sub: `${won} won this month · lost deals are not dated yet, so no rate` })
    }
    if (error) throw error
    if (first.error) throw first.error
    const datedFrom = ((first.data ?? []) as Array<{ closed_at: string | null }>)[0]?.closed_at ?? null
    const datedMs = datedFrom ? Date.parse(datedFrom) : NaN
    if (!Number.isFinite(datedMs)) return tile(card, goal, null, { sub: `${won} won this month · lost deals are not dated yet, so no rate` })
    if (datedMs > Date.parse(win.monthStartIso)) {
      return tile(card, goal, null, { sub: `${won} won this month · lost deals dated from ${formatDateInTimezone(datedFrom as string, win.timeZone)}, so a rate starts next month` })
    }
    const lost = count ?? 0
    const closed = won + lost
    if (closed === 0) return tile(card, goal, null, { sub: 'No deals closed this month yet' })
    return tile(card, goal, (won / closed) * 100, { sub: `${won} of ${closed} closed this month` })
  }
  if (measure === 'wonLost') {
    const r = await ctx.runSpec({ dataset: 'opportunities', mode: 'summary', groupBy: 'status', metric: { kind: 'count' }, date: { preset: '30d' }, filters: [], sortDesc: true })
    const by = (s: string) => Number(r.rows.find((x) => String(x.group) === s)?.value ?? 0)
    const won = by('won')
    const lost = by('lost')
    const open = r.rows.reduce((t, x) => t + (Number(x.value) || 0), 0) - won - lost
    return tile(card, goal, won, { sub: `${lost} lost · ${open} still open · deals opened in the last 30 days` })
  }
  if (measure === 'apptsToday') {
    // Today's own list (lib/today.ts loadCloserQueues: appointments still ahead today), the same rows and links.
    const q = (await asToday(ctx, await loadCloserQueues(ctx.admin, ctx.orgId, viewer.userId, ctx.now, { money: false }))).find((x) => x.id === 'today-appointments')
    // The card is named like Today's list ("Today's estimate visits" for a service company).
    return { ...listCard(card, queueRows(q), q?.count ?? 0, q?.empty || 'No more appointments today.'), ...(q?.title ? { label: q.title } : {}) }
  }
  if (measure === 'goal') {
    const [r, target] = await Promise.all([ctx.runWeek({ dataset: 'sales', mode: 'summary', groupBy: null, metric: { kind: 'count' }, date: { preset: '7d' }, filters: [], sortDesc: true }), resolveWeeklySalesGoal(ctx.admin, ctx.orgId, ctx.profile)])
    return { ...tile(card, target, r.summary?.value ?? 0, target ? {} : { sub: 'No weekly sales goal is set for you yet (Dashboard settings).' }) }
  }
  // quotesSent: counted from the day each quote was sent (proposals.sent_at, stamped when it is emailed or marked sent)
  let q = orgDb(ctx.admin, ctx.orgId).from('proposals').select('id, total').gte('sent_at', win.fromIso).lte('sent_at', win.toIso).limit(1000)
  if (!owner) q = q.eq('created_by', viewer.userId)
  const { data, error } = await q
  if (error) throw error
  const rows = (data ?? []) as Array<{ total: number | string | null }>
  const total = rows.reduce((t, r) => t + (num(r.total) ?? 0), 0)
  return tile(card, goal, rows.length, rows.length && showMoney ? { sub: `${usd(total)} quoted${rows.length >= 1000 ? ' (first 1,000)' : ''}` } : {})
}

/* ----------------------------------- crew ----------------------------------- */

/** The viewer's crews' stops today in route order, with the same loader the crew phone page and the day sheet read (loadVisits). No money anywhere. */
const myDayRead = new WeakMap<RoleCtx, Promise<VisitView[] | null>>()
/** One read per page for all three My-day cards (stops, stops left, hours): the cards share the context, so they share the read. */
export function myDayVisits(ctx: RoleCtx): Promise<VisitView[] | null> {
  let p = myDayRead.get(ctx)
  if (!p) { p = readMyDayVisits(ctx); myDayRead.set(ctx, p) }
  return p
}

async function readMyDayVisits(ctx: RoleCtx): Promise<VisitView[] | null> {
  const subIds = ctx.viewer.ledSubIds
  if (!subIds || subIds.length === 0) return null
  const per = await Promise.all(subIds.map((subId) => loadVisits(ctx.admin, ctx.orgId, { from: ctx.win.today, to: ctx.win.today, subId, accessNotes: true })))
  return sortVisits(per.flat().filter((v) => v.status !== 'cancelled'))
}

async function crewDay(ctx: RoleCtx, card: DashboardCard, goal: number | null, measure: string): Promise<CardData> {
  const visits = await myDayVisits(ctx)
  const none = 'You are not on a crew yet — ask the office to add you.'
  if (visits === null) return measure === 'stops' ? listCard(card, [], 0, none) : tile(card, goal, null, { unavailable: none })
  const left = visits.filter((v) => v.status === 'scheduled')
  const done = visits.length - left.length
  if (measure === 'left') return tile(card, goal, left.length, { sub: `of ${visits.length} today · ${done} done` })
  if (measure === 'hours') {
    // The paid day (day clock ∪ stops ∪ travel, breaks out), the same number the day clock card shows under its button, for the people the viewer's clock covers.
    const state = await loadClockState(ctx.admin, { via: 'signed_in', orgId: ctx.orgId, userId: ctx.viewer.userId }).catch((): null => null)
    if (!state || !state.ready) return tile(card, goal, null, { unavailable: 'The time clock is not set up yet.' })
    const secs = state.people.reduce((t, p) => t + (p.paidTodaySeconds ?? 0), 0)
    return tile(card, goal, hours1(secs), { sub: 'paid person-hours so far today (the whole day, breaks out) · visits have no planned time to compare against' })
  }
  const rows: ListRow[] = visits.slice(0, MY_DAY_CAP).map((v, i) => {
    const isDone = v.status !== 'scheduled'
    const what = v.step !== 'service' && v.stepLabel ? `${v.stepLabel} — ${v.planName}` : v.planName
    const first = (v.customerName ?? '').trim().split(/\s+/)[0]
    const detail = [isDone ? (v.status === 'skipped' ? 'Skipped' : 'Done') : null, what, first || null, v.officeNotes, v.accessNotes ? `Gate / access: ${v.accessNotes}` : null].filter(Boolean).join(' · ')
    return { id: v.id, title: `${v.routePosition ?? i + 1}. ${v.address ?? what}`, detail, done: isDone, ...(isDone ? {} : { clockStopId: v.id }) }
  })
  return listCard(card, rows, left.length, 'No stops on your crew’s day.', { sub: `${left.length} left · ${done} done`, clock: ctx.features?.timeTracking === true })
}

/* ---------------------------------- billing --------------------------------- */

async function billing(ctx: RoleCtx, card: DashboardCard, goal: number | null, measure: string): Promise<CardData> {
  if (measure === 'aging') {
    const loaded = await ctx.unpaid()
    if (!loaded) return { kind: 'leaderboard', key: card.key, label: card.label, columns: [], rows: [], empty: '', failed: true, group: card.group }
    const sums = new Map<string, { n: number; cents: number }>(AGING_BUCKETS.map((b) => [b.id, { n: 0, cents: 0 }]))
    for (const r of loaded.rows) {
      const s = sums.get(agingBucketId(r.dueAt, ctx.win.today))!
      s.n += 1
      s.cents += r.balanceCents
    }
    return {
      kind: 'leaderboard', key: card.key, label: loaded.capped ? `${card.label} (oldest checked)` : card.label, failed: false, group: card.group, empty: 'No unpaid invoices.',
      columns: [{ key: 'n', label: 'Invoices', format: 'count' }, { key: 'owed', label: 'Owed', format: 'money' }],
      rows: loaded.rows.length === 0 ? [] : AGING_BUCKETS.map((b) => ({ id: b.id, name: b.label, values: [sums.get(b.id)!.n, sums.get(b.id)!.cents / 100] })),
    }
  }
  if (measure === 'unbilled') {
    const r = await loadReadyToBill(ctx.admin, ctx.orgId, { now: ctx.now })
    if (!r.ready) return tile(card, goal, null)
    const cents = r.units.reduce((t, u) => t + u.amountCents, 0)
    return tile(card, goal, cents / 100, { sub: `${r.units.length} to bill${r.notBillable.length ? ` · ${r.notBillable.length} cannot be billed yet (no price, yearly or hourly)` : ''}` })
  }
  // qb: records the CRM could not send without a person (integration_outbox needs_you)
  const q = await loadQuickBooksStuckQueue(ctx.admin, ctx.orgId)
  return listCard(card, queueRows(q ?? undefined, 'warn'), q?.count ?? 0, 'Everything has reached QuickBooks.')
}

/* --------------------------------- off-season --------------------------------- */

async function renewals(ctx: RoleCtx, card: DashboardCard, goal: number | null, measure: string): Promise<CardData> {
  const { ready, plans } = await ctx.plans()
  if (!ready) return measure === 'renewals' ? { ...listCard(card, [], 0, ''), failed: true } : tile(card, goal, null)
  if (measure === 'nextSeason') {
    const upcoming = plans.filter((p) => p.status === 'active' && p.start_date > ctx.win.today)
    const money = ctx.viewer.financials
    const total = upcoming.reduce((t, p) => { const { from, to } = planYear(p, p.start_date); return t + planContractValue(p, from, to).value }, 0)
    return tile(card, goal, upcoming.length, upcoming.length && money ? { sub: `${usd(total)} over their first 12 months` } : {})
  }
  const due = plansToRenew(plans, ctx.win.today)
  const ids = Array.from(new Set(due.slice(0, ROW_CAP).map((p) => p.customer_id)))
  const names = new Map<string, string>()
  if (ids.length) {
    const { data } = await orgDb(ctx.admin, ctx.orgId).from('customers').select('id, name').in('id', ids)
    for (const c of (data ?? []) as Array<{ id: string; name: string | null }>) names.set(c.id, c.name || 'Customer')
  }
  return listCard(card, due.slice(0, ROW_CAP).map((p) => ({ id: p.id, title: names.get(p.customer_id) ?? 'Customer', detail: `${p.name} · ${p.status === 'ended' ? 'ended' : 'ends'} ${p.end_date}`, href: `/customers/${p.customer_id}` })), due.length, 'Every ending plan has been renewed.')
}

/* ------------------------------- role dashboards ------------------------------- */

const SALES_COUNT: ReportSpec = { dataset: 'sales', mode: 'summary', groupBy: null, metric: { kind: 'count' }, date: { preset: 'all' }, filters: [], sortDesc: true }
const SALES_DOLLARS: ReportSpec = { ...SALES_COUNT, metric: { kind: 'sum', column: 'amount' } }

/**
 * The month's goal. Sold so far = the Sales report this month (count, and dollars when the viewer may see sale amounts); the
 * goal = the owner's company goal (`org_monthly_goals`, Settings → Goals) for an owner, or the person's own Sisu goal
 * (`user_incentive_goals`, weekly, prorated by day) for a rep. Owners also get the reps' goals added up against the company goal.
 */
async function monthGoal(ctx: RoleCtx, card: DashboardCard): Promise<GoalData> {
  const { viewer, win } = ctx
  const company = isOwner(viewer)
  const settings = ctx.roleSettings ?? readDashboardRoleSettings(null)
  const goalType = company ? settings.ownerGoalType : settings.salesGoalType
  const [count, dollars, check, mineRows] = await Promise.all([
    ctx.runMonth(SALES_COUNT),
    // Sale amounts are fenced by the runner (an owner without reports:financials): the card then shows sales only.
    ctx.runMonth(SALES_DOLLARS).catch((e) => { if (e instanceof ReportAccessError) return null; throw e }),
    company ? loadGoalCheck(ctx.admin, ctx.orgId, win.monthStart, win.monthEnd) : Promise.resolve(null),
    company ? Promise.resolve(null) : readIncentiveGoals(ctx.admin, ctx.orgId, win.monthStart, win.monthEnd, [viewer.userId]),
  ])
  const mine = mineRows ? monthGoalsFromWeekly(mineRows, win.monthStart, new Set([viewer.userId])) : null
  return {
    kind: 'goal', key: card.key, label: card.label, group: card.group, goalType,
    whose: company ? 'company' : 'mine',
    sales: { value: count.summary?.value ?? 0, goal: check ? check.company.sales : mine?.sales ?? null },
    dollars: dollars ? { value: dollars.summary?.value ?? 0, goal: check ? check.company.dollars : mine?.dollars ?? null } : null,
    // The owner's check of reps' goals against the company goal; dollar goals only for someone who may see dollars.
    ...(check ? { reps: { ...check.reps, dollars: dollars ? check.reps.dollars : null } } : {}),
    ...(company && assertGoalsAdminAccess(ctx.profile.role) ? { setHref: '/admin/goals' } : {}),
  }
}

/** Sisu goals in effect at any time in the month (one read; the proration picks the row in effect each day). Throws on a read error. */
export async function readIncentiveGoals(admin: SupabaseClient, orgId: string, monthStart: string, monthEnd: string, userIds: string[] | null): Promise<IncentiveGoalRow[]> {
  let q = orgDb(admin, orgId).from('user_incentive_goals').select('user_id, weekly_sales_target, weekly_revenue_target, weekly_inspections_target, effective_from, effective_to').lte('effective_from', monthEnd).or(`effective_to.is.null,effective_to.gte.${monthStart}`)
  if (userIds) q = q.in('user_id', userIds)
  const { data, error } = await q.order('id').limit(5000)
  if (error) throw error
  return (data ?? []) as IncentiveGoalRow[]
}

/**
 * The company's monthly goal (the owner's `org_monthly_goals` row, Settings → Goals) and what the ACTIVE reps' own goals
 * (`user_incentive_goals`, weekly, prorated by day; closers and sales reps only) add up to for the same month. Read-only; nothing is split or written.
 * Used by the goal card and by Settings → Dashboard settings (owners / admins only: the callers gate it).
 */
export async function loadGoalCheck(admin: SupabaseClient, orgId: string, monthStart: string, monthEnd: string): Promise<{ company: { dollars: number | null; sales: number | null }; reps: { dollars: number | null; sales: number | null; people: number } }> {
  const [goal, rows] = await Promise.all([getOrgMonthlyGoal(admin, orgId, monthStart.slice(0, 7)), readIncentiveGoals(admin, orgId, monthStart, monthEnd, null)])
  const ids = Array.from(new Set(rows.map((r) => r.user_id)))
  const active = new Set<string>()
  if (ids.length) {
    // Reps only (closers and sales reps, REP_LIKE_CUSTOMER_RECORD_ROLES): a manager's, setter's or owner's own goal does not
    // cover the company goal. Active today only.
    const { data, error } = await orgDb(admin, orgId).from('users').select('id, role').in('id', ids).eq('active', true).in('role', Array.from(REP_LIKE_CUSTOMER_RECORD_ROLES))
    if (error) throw error
    for (const u of (data ?? []) as Array<{ id: string; role: string | null }>) if (isRepLikeCustomerRecordRole(u.role)) active.add(u.id)
  }
  const pos = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== undefined && Number.isFinite(n) && n > 0 ? n : null }
  return { company: { dollars: pos(goal?.revenue_target), sales: pos(goal?.sales_target) }, reps: monthGoalsFromWeekly(rows, monthStart, active) }
}

/** Today's lists, counted: the same loaders Today draws (owner exceptions / the ops queues), one row per list with something in it. */
/** The company's industry profile, read once per page (the cards share the context). */
const orgProfileRead = new WeakMap<RoleCtx, Promise<ResolvedOrgProfile>>()
function orgProfileOf(ctx: RoleCtx): Promise<ResolvedOrgProfile> {
  let p = orgProfileRead.get(ctx)
  if (!p) { p = loadOrgProfile(ctx.admin, ctx.orgId); orgProfileRead.set(ctx, p) }
  return p
}
/** Today's queues in the company's words and without the lists its profile hides: the SAME rule as the Today screen (applyTodayProfile). Roofing: unchanged. */
async function asToday(ctx: RoleCtx, queues: Queue[]): Promise<Queue[]> {
  const p = await orgProfileOf(ctx)
  return applyTodayProfile(queues, p.today, p.terms)
}

async function needsYou(ctx: RoleCtx, card: DashboardCard): Promise<ListData> {
  const { admin, orgId, now, viewer } = ctx
  let queues: Queue[]
  if (isOwner(viewer)) {
    queues = await loadOwnerExceptions(admin, orgId, now, { money: viewer.financials })
  } else {
    const service = ctx.features?.servicePlans === true
    const [ops, carried, unassigned] = await Promise.all([
      loadOpsQueues(admin, orgId),
      service ? loadCarriedOverVisitsQueue(admin, orgId, now) : Promise.resolve(null),
      service ? loadUnassignedVisitsQueue(admin, orgId, now) : Promise.resolve(null),
    ])
    queues = [...ops, ...(carried ? [carried] : []), ...(unassigned ? [unassigned] : [])]
  }
  queues = await asToday(ctx, queues)
  const failed = (q: Queue) => q.count === 0 && q.empty.includes('couldn’t load')
  const live = queues.filter((q) => q.count > 0 || failed(q))
  const rows = live.map((q) => ({ id: q.id, title: q.title, detail: failed(q) ? 'Couldn’t load this list' : '', href: '/today', ...(failed(q) ? {} : { value: q.count }), tone: 'warn' as const }))
  return listCard(card, rows, live.reduce((t, q) => t + q.count, 0), 'Nothing needs you right now.')
}

/** The job board, counted (production_jobs; cancelled never counts). Division (page filter) = the job's trade slug (`job_type`). */
async function jobsBoard(ctx: RoleCtx, card: DashboardCard, goal: number | null, measure: string): Promise<CardData> {
  const db = orgDb(ctx.admin, ctx.orgId)
  const division = ctx.filters?.division?.slug ?? null
  if (measure === 'today') {
    // On today: starting today, or a crew booked over two calendar days that started yesterday (crewLastDay, the crew span rule).
    const yesterday = addDaysYmd(ctx.win.today, -1)
    let q = db.from('production_jobs').select('id, scheduled_date, install_days').in('scheduled_date', [yesterday, ctx.win.today]).in('status', ['scheduled', 'in_progress'])
    if (division) q = q.eq('job_type', division)
    const { data, error } = await q.limit(2000)
    if (error) throw error
    const on = ((data ?? []) as Array<{ scheduled_date: string | null; install_days: number | string | null }>).filter((j) => j.scheduled_date === ctx.win.today || (crewLastDay(j) ?? '') >= ctx.win.today)
    return tile(card, goal, on.length)
  }
  if (measure === 'doneWeek') {
    // This week, or the page's dates when a date filter is on (company days as instants, through the time-zone database).
    const span = ctx.datesFiltered?.(card.key) && ctx.filters?.span ? ctx.filters.span : null
    const fromIso = span ? zonedInstant(span.from, '00:00', ctx.win.timeZone).toISOString() : ctx.win.fromIso
    const toIso = span ? new Date(zonedInstant(addDaysYmd(span.to, 1), '00:00', ctx.win.timeZone).getTime() - 1).toISOString() : ctx.win.toIso
    let q = db.from('production_jobs').select('id', { count: 'exact', head: true }).in('status', DONE_JOB_STATUSES).gte('completed_at', fromIso).lte('completed_at', toIso)
    if (division) q = q.eq('job_type', division)
    const { count, error } = await q
    if (error) throw error
    return tile(card, goal, count ?? 0)
  }
  // Open jobs are read once per page (Jobs by stage, both charts); finished jobs only when a chart needs them.
  const span = ctx.filters?.span ?? null
  const boardRows = await (ctx.openJobs ?? (() => loadOpenJobs(ctx.admin, ctx.orgId)))()
  const openRows = boardRows.filter((j) => OPEN_JOB_STATUSES.includes(j.status))
  const doneRows = measure === 'progress' || measure === 'divisions' ? await (ctx.doneJobs ?? (() => loadDoneJobs(ctx.admin, ctx.orgId, ctx.win, span)))() : []
  const inPlay: JobsInPlay = { open: openRows, done: doneRows, days: jobsDoneDays(ctx.win, span), ownDates: !span }
  const materialsOn = ctx.features?.materialOrdering !== false
  if (measure === 'divisions') return workDistribution(ctx, card, inPlay, boardRows, materialsOn)
  const inDivision = (j: JobLite) => !division || j.job_type === division
  const open = inPlay.open.filter(inDivision)
  if (measure === 'progress') {
    // The board's own trade rule (a roof-and-gutters job is under Gutters too), not the job's one `job_type`.
    const onTrade = division ? await jobsOnTrade(ctx, [...boardRows, ...inPlay.done], division) : null
    const picked = (j: JobLite) => !onTrade || onTrade.has(j.id)
    return productionProgress(ctx, card, boardRows.filter(picked), inPlay.done.filter(picked), inPlay, materialsOn)
  }
  // stages: the board's open columns (the same column rule as the board, lib/job-status.ts), finished jobs left out.
  const columns = boardColumnStatuses(materialsOn).filter((s) => s !== 'complete')
  const counts = new Map<string, number>(columns.map((c) => [c, 0]))
  for (const r of open) {
    const col = boardColumnForStatus(r.status, materialsOn)
    if (col && counts.has(col)) counts.set(col, (counts.get(col) ?? 0) + 1)
  }
  return {
    kind: 'leaderboard', key: card.key, label: card.label, group: card.group, failed: false, bars: true, empty: 'No open jobs.',
    columns: [{ key: 'n', label: 'Jobs', format: 'count' }],
    rows: open.length === 0 ? [] : columns.map((c) => ({ id: c, name: jobStatusConfig(c).label, values: [counts.get(c) ?? 0] })),
  }
}

/** How many records a chart's status or slice lists in its pop-up; the rest are counted and linked. */
export const DRILL_CAP = 25
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const shortDay = (ymd: string | null | undefined) => (ymd && /^\d{4}-\d{2}-\d{2}/.test(ymd) ? `${MONTH_ABBR[Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8, 10))}` : null)

/** A job as one row of a pop-up list: the address first (what people know a job by), then its number, stage and date. */
/** `stage` = the Jobs board's word for where the job sits; without it the job's own status is named. */
export function jobDrillRow(j: JobLite, timeZone: string, stage?: string): DrillRow {
  const done = DONE_JOB_STATUSES.includes(j.status)
  const when = done ? (j.completed_at ? `finished ${shortDay(ymdInZone(new Date(j.completed_at), timeZone))}` : 'finished') : j.scheduled_date ? `scheduled ${shortDay(j.scheduled_date)}` : 'no date yet'
  const word = stage ?? (done ? null : jobStatusConfig(j.status).label)
  // "Scheduled · scheduled Dec 30" says it once.
  const said = word && when.startsWith(`${word.toLowerCase()} `) ? [`${word} ${when.slice(word.length + 1)}`] : [word, when]
  const detail = [j.job_number ? `#${j.job_number}` : null, ...said, j.status === 'on_hold' ? 'On hold' : null].filter(Boolean).join(' · ')
  return { id: `job:${j.id}`, title: j.address_text?.trim() || (j.job_number ? `#${j.job_number}` : 'No address'), detail, href: `/ops/jobs/${j.id}` }
}

function segment(id: string, label: string, color: string, rows: DrillRow[], allHref?: string): ChartSegment {
  return { id, label, color, count: rows.length, rows: rows.slice(0, DRILL_CAP), more: Math.max(0, rows.length - DRILL_CAP), ...(allHref ? { allHref } : {}) }
}

const finishedWhen = (inPlay: JobsInPlay, span: FilterSpan | null | undefined) => (inPlay.ownDates || !span ? 'this month' : `in ${span.label}`)

/** The jobs the board's trade filter would list for `trade` ({@link tradesOnJob}: crews, signed scope, then the job's type). Throws on a failed read. */
async function jobsOnTrade(ctx: RoleCtx, jobs: readonly JobLite[], trade: string): Promise<Set<string>> {
  const db = orgDb(ctx.admin, ctx.orgId)
  const ids = Array.from(new Set(jobs.map((j) => j.id)))
  const orgTrades = await loadOrgTrades(ctx.admin, ctx.orgId)
  const scope = new Map<string, string | null>()
  const [facts] = await Promise.all([
    loadJobTradeFacts(ctx.admin, ctx.orgId, ids, orgTrades),
    Promise.all(chunks(ids).map(async (part) => {
      const { data, error } = await db.from('production_jobs').select('id, project:projects(scope_of_work)').in('id', part)
      if (error) throw error
      for (const r of (data ?? []) as unknown as Array<{ id: string; project?: { scope_of_work?: string | null } | Array<{ scope_of_work?: string | null }> | null }>) {
        scope.set(r.id, (Array.isArray(r.project) ? r.project[0] : r.project)?.scope_of_work ?? null)
      }
    })),
  ])
  return new Set(jobs.filter((j) => tradesOnJob({ ...facts.get(j.id), jobType: j.job_type, scopeText: scope.get(j.id) }, orgTrades).includes(trade)).map((j) => j.id))
}

type BoardStages = { stageOf: Map<string, ReturnType<typeof jobGroup>>; words: Map<string, string> }

/**
 * Where the Jobs board puts each job and the word it uses there, "Paid — close out" included (the board's own paid rule and
 * facts, asked only about finished jobs). Words only, never an amount. A failed payment read leaves "To collect".
 */
async function boardStages(ctx: RoleCtx, board: readonly JobLite[], materialsOn: boolean): Promise<BoardStages> {
  const complete = board.filter((j) => j.status === 'complete').map((j) => j.id)
  // A finished job with no price is still to collect when it is billed by invoice: only those are asked about.
  const [byInvoice, payments, invoices] = await Promise.all([
    loadBilledByInvoice(ctx.admin, board.filter((j) => j.status === 'complete' && !(Number(j.sale_amount) > 0)).map((j) => j.id)),
    complete.length ? loadBoardPayments(ctx.admin, complete).catch(() => null) : null,
    complete.length ? loadJobInvoiceFacts(ctx.admin, complete).catch(() => null) : null,
  ])
  const stageOf: BoardStages['stageOf'] = new Map()
  const words: BoardStages['words'] = new Map()
  for (const j of board) {
    const group = jobGroup({
      status: j.status as GroupJob['status'], scheduled_date: j.scheduled_date, assigned_crew: null, assigned_sub: null, catch_up: null,
      started_at: j.started_at ?? null, materials_status: (j.materials_status ?? null) as GroupJob['materials_status'], sale_amount: j.sale_amount ?? null,
      // Any number says "billed by invoice" to the grouping; no amount is read or shown.
      tm_invoiced_cents: byInvoice.has(j.id) ? 0 : null,
    }, materialsOn)
    stageOf.set(j.id, group)
    if (!group || group === 'done') continue
    const invoice = collectionInvoiceFields(invoices?.get(j.id))
    const paid = group === 'to_collect' && !!payments && !!invoices && isPaidUp({
      sale_amount: j.sale_amount ?? null, collected_cents: payments.collected[j.id] ?? 0, invoice_tax_cents: invoice.invoiceTaxCents,
      tm_invoiced_cents: invoice.timeAndMaterialsInvoicedCents, tm_pending: invoice.timeAndMaterialsPending,
      allow_close_with_balance: j.allow_close_with_balance ?? null, close_balance_by: j.close_balance_by ?? null,
    })
    words.set(j.id, paid ? 'Paid — close out' : STAGE_WORDS[group])
  }
  return { stageOf, words }
}

/**
 * Production progress: the open jobs by stage, in the Jobs board's own groups (lib/ops-groups.ts, so Scheduled reads the same
 * number there and here), and apart from them the jobs finished in the dates (this month when none). Counts only, never amounts.
 */
async function productionProgress(ctx: RoleCtx, card: DashboardCard, board: JobLite[], done: JobLite[], inPlay: JobsInPlay, materialsOn: boolean): Promise<ChartData> {
  // "See them all" opens the board on the division picked here.
  const division = ctx.filters?.division?.slug ?? null
  const allHref = division ? `/ops?trade=${division}` : '/ops'
  const { stageOf, words } = await boardStages(ctx, board, materialsOn)
  const sortOpen = (a: JobLite, b: JobLite) => (a.scheduled_date ?? '9999').localeCompare(b.scheduled_date ?? '9999') || (a.job_number ?? '').localeCompare(b.job_number ?? '')
  const sortDone = (a: JobLite, b: JobLite) => (b.completed_at ?? '').localeCompare(a.completed_at ?? '')
  const segments = OPEN_GROUP_KEYS.map((key) => {
    const jobs = board.filter((j) => stageOf.get(j.id) === key).sort(key === 'to_collect' ? sortDone : sortOpen)
    return segment(key, STAGE_WORDS[key], statusColor(STAGE_STATUS[key]), jobs.map((j) => jobDrillRow(j, ctx.win.timeZone, words.get(j.id))), allHref)
  })
  const total = segments.reduce((t, s) => t + s.count, 0)
  const when = finishedWhen(inPlay, ctx.filters?.span)
  const finished = segment('finished', `Finished ${when}`, statusColor(JOB_STATUS_KEY.complete), [...done].sort(sortDone).map((j) => jobDrillRow(j, ctx.win.timeZone)), allHref)
  return {
    kind: 'chart', chart: 'progress', key: card.key, label: card.label, group: card.group, failed: false, total, segments, finished,
    sub: 'Open jobs by stage, as on the Jobs board. Tap a stage to see its jobs.',
    center: { value: total, text: total === 1 ? 'open job' : 'open jobs' },
    empty: division || ctx.filters?.span ? 'No jobs match these filters.' : 'No open or finished jobs yet. Jobs show here once a quote is signed.',
  }
}
const STAGE_WORDS: Record<(typeof OPEN_GROUP_KEYS)[number], string> = { to_schedule: 'To schedule', scheduled: 'Scheduled', in_progress: 'In progress', to_collect: 'To collect' }

/**
 * Work distribution: open jobs, jobs finished in the dates and (service companies) visits in the dates, by division (the company's
 * trades, in their own order; every active trade listed, even at 0). A job of several trades is "Several trades"; a job or visit
 * with no known trade is "No division" — never dropped. The page's division is marked, not filtered (this card IS the split).
 */
async function workDistribution(ctx: RoleCtx, card: DashboardCard, inPlay: JobsInPlay, board: readonly JobLite[], materialsOn: boolean): Promise<ChartData> {
  const [{ words }, trades, visits] = await Promise.all([
    boardStages(ctx, board, materialsOn),
    loadOrgTrades(ctx.admin, ctx.orgId),
    ctx.features?.servicePlans === true ? loadVisitStatusRows(ctx.admin, ctx.orgId, { from: inPlay.days.from, to: inPlay.days.to }) : Promise.resolve([]),
  ])
  const label = (slug: string | null) => (!slug ? 'No division' : slug === MIXED_JOB_TYPE ? 'Several trades' : tradeLabel(slug, trades))
  const rows = new Map<string, DrillRow[]>()
  const push = (slug: string | null, r: DrillRow) => { const k = slug || NO_DIVISION; const list = rows.get(k) ?? []; list.push(r); rows.set(k, list) }
  const jobs = [...inPlay.open, ...inPlay.done].sort((a, b) => (a.address_text ?? '').localeCompare(b.address_text ?? ''))
  for (const j of jobs) push(j.job_type, jobDrillRow(j, ctx.win.timeZone, words.get(j.id)))
  for (const v of visits) {
    if (v.status === 'cancelled') continue
    const status = v.status === 'completed' ? 'done' : v.status === 'skipped' ? 'skipped' : 'scheduled'
    push(v.trade, { id: `visit:${v.id}`, title: `${label(v.trade)} visit`, detail: [shortDay(v.scheduledDate), status].filter(Boolean).join(' · '), href: v.customerId ? `/customers/${v.customerId}` : null })
  }
  const order = orderedTrades(trades).filter((t) => t.active || rows.has(t.slug)).map((t) => t.slug)
  for (const k of Array.from(rows.keys())) if (!order.includes(k) && k !== MIXED_JOB_TYPE && k !== NO_DIVISION) order.push(k)
  if (rows.has(MIXED_JOB_TYPE)) order.push(MIXED_JOB_TYPE)
  if (rows.has(NO_DIVISION)) order.push(NO_DIVISION)
  const segments = order.map((k) => segment(k, label(k === NO_DIVISION ? null : k), k === NO_DIVISION ? hueColor('gray') : k === MIXED_JOB_TYPE ? hueColor('slate') : categoryColor('trade', k, trades).solid, rows.get(k) ?? []))
  const total = segments.reduce((t, s) => t + s.count, 0)
  return {
    kind: 'chart', chart: 'distribution', key: card.key, label: card.label, group: card.group, failed: false, total, segments,
    selected: ctx.filters?.division?.slug ?? null,
    sub: `${inPlay.ownDates || !ctx.filters?.span ? 'Open jobs and this month’s finished work' : `Open jobs and finished work in ${ctx.filters.span.label}`}${ctx.features?.servicePlans === true ? ', with visits' : ''}, by division.`,
    center: { value: total, text: ctx.features?.servicePlans === true ? [`${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'}`, total > jobs.length ? `${total - jobs.length} ${total - jobs.length === 1 ? 'visit' : 'visits'}` : ''].filter(Boolean).join(' · ') : total === 1 ? 'job' : 'jobs' },
    empty: 'No work in these dates yet.',
  }
}
const NO_DIVISION = '__none'

/** Open deals by the pipeline's own stage rule (lib/pipeline-stage-db.ts): no quote yet vs quoted (presented or not) and unsigned. */
async function dealsByStage(ctx: RoleCtx, card: DashboardCard): Promise<LeaderboardData> {
  // A salesperson (managers included) sees their OWN deals here, like every other sales card: the deal scope is asked for as a rep
  // ('self'), which only ever narrows (the team view is the scoreboard). An owner sees the company.
  const asViewer = isOwner(ctx.viewer) ? ctx.profile : { ...ctx.profile, role: 'sales_rep', is_super_admin: false }
  const deals = await loadViewerStageDeals(ctx.admin, asViewer as never)
  // Open = OPEN_DEAL_STATUSES (`open` and `in_progress`, moving to close): the one list the forecast reads too.
  const open = deals.filter((d) => dealIsOpen(d.status))
  const quoted = open.filter((d) => d.quoted).length
  return {
    kind: 'leaderboard', key: card.key, label: card.label, group: card.group, failed: false, bars: true, empty: 'No open deals.',
    columns: [{ key: 'n', label: 'Deals', format: 'count' }],
    rows: open.length === 0 ? [] : [
      { id: 'lead', name: 'No quote yet', values: [open.length - quoted] },
      { id: 'quote', name: 'Quoted, not signed', values: [quoted] },
    ],
  }
}

/**
 * The margin for each of the last six months (the dashboard's chart): the same population and ratio as the card (profit before
 * commission ÷ sale price), read once by the day the job was finished. A month with no costed job is empty; under two months
 * with a margin there is no chart.
 */
async function marginHistory(ctx: RoleCtx): Promise<Array<{ label: string; margin: number | null }> | undefined> {
  const months: string[] = [ctx.win.today.slice(0, 7)]
  while (months.length < 6) months.unshift(addDaysYmd(`${months[0]}-01`, -1).slice(0, 7))
  const spec: ReportSpec = {
    dataset: 'jobs', mode: 'summary', groupBy: '@day', metric: { kind: 'sum', column: 'profit_before_commission' }, alsoSum: ['job_price'], date: { preset: 'all' }, sortDesc: true,
    filters: [
      { column: 'completed_at', op: 'gte', value: zonedInstant(`${months[0]}-01`, '00:00', ctx.win.timeZone).toISOString() },
      { column: 'completed_at', op: 'lte', value: new Date(Date.parse(ctx.win.nextMonthStartIso) - 1).toISOString() },
      { column: 'status', op: 'neq', value: 'cancelled' },
      { column: 'cost_state', op: 'eq', value: COST_STATE_LABEL.finished },
    ],
  }
  const r = await runReport(ctx.admin, await ctx.reportCtx(), spec, { day: { timeZone: ctx.win.timeZone, column: 'completed_at' } })
  if (r.truncated) return undefined
  const out = months.map((m) => {
    let profit = 0
    let sold = 0
    for (const row of r.rows) {
      if (String(row.group).slice(0, 7) !== m) continue
      profit += Number(row.value) || 0
      sold += Number(row.sum_job_price) || 0
    }
    return { label: new Date(`${m}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }), margin: sold > 0 ? profit / sold : null }
  })
  return out.filter((x) => x.margin !== null).length >= 2 ? out : undefined
}

/**
 * Profit and margin on jobs FINISHED this month (the Jobs report, rpt_jobs: sold - lender fee - job costs = profit before
 * commission; margin = the runner's ratio). A finished job with no cost logged at all would read as 100% margin, so it is left
 * out and counted on the card. No money math here: the view and the runner compute every number.
 */
async function profitMonth(ctx: RoleCtx, card: DashboardCard): Promise<TileData> {
  const window = [
    { column: 'completed_at', op: 'gte' as const, value: ctx.win.monthStartIso },
    { column: 'completed_at', op: 'lte' as const, value: new Date(Date.parse(ctx.win.nextMonthStartIso) - 1).toISOString() },
    { column: 'status', op: 'neq' as const, value: 'cancelled' },
  ]
  const spec: ReportSpec = { dataset: 'jobs', mode: 'summary', groupBy: null, metric: { kind: 'sum', column: 'profit_before_commission' }, alsoSum: ['job_price', 'cost_total'], alsoRatio: ['margin'], date: { preset: 'all' }, filters: [...window, { column: 'cost_state', op: 'eq', value: COST_STATE_LABEL.finished }], sortDesc: true }
  const [costed, byState] = await Promise.all([
    ctx.runSpec(spec),
    ctx.runSpec({ dataset: 'jobs', mode: 'summary', groupBy: 'cost_state', metric: { kind: 'count' }, date: { preset: 'all' }, filters: window, sortDesc: true }),
  ])
  const row = (costed.rows[0] ?? {}) as Record<string, unknown>
  const n = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)
  const jobs = Number(row.rows ?? costed.scanned ?? 0) || 0
  const inState = (label: string) => Number(byState.rows.find((r) => r.group === label)?.value ?? 0) || 0
  const noCosts = inState(COST_STATE_LABEL.no_costs)
  const noPrice = inState(COST_STATE_LABEL.no_price)
  const left = noCosts + noPrice
  const margin = n(row.ratio_margin)
  const givenUp = jobs ? roundMoney((n(row.sum_job_price) ?? 0) - (n(row.sum_cost_total) ?? 0) - (n(row.value) ?? 0)) : 0
  const sub = [
    // Margin here = profit before commission ÷ sale price INCLUDING sales tax (rpt_jobs), not the division P&L margin (pre-tax,
    // KR-101); the card says so.
    jobs ? `${margin === null ? '—' : `${Math.round(margin)}%`} margin (profit ÷ sale price incl. sales tax)` : null,
    `${jobs} job${jobs === 1 ? '' : 's'} finished this month`,
    noCosts ? `${noCosts} with no costs entered left out` : null,
    noPrice ? `${noPrice} with costs but no price left out` : null,
  ].filter(Boolean).join(' · ')
  const history = ctx.charts ? await marginHistory(ctx).catch((e) => { console.error('dashboard: margin history failed', e); return undefined }) : undefined
  return {
    ...tile(card, null, jobs ? n(costed.summary?.value ?? row.value) ?? 0 : left ? null : 0, { sub, ...(left ? { unavailable: noCosts ? `No costs entered yet on ${noCosts} finished job${noCosts === 1 ? '' : 's'}` : `No price yet on ${noPrice} finished job${noPrice === 1 ? '' : 's'}` } : {}) }),
    ...(history ? { history } : {}),
    ownersOnly: true,
    // The same ratio the subtitle already prints (the Jobs report). The dial does not recompute it.
    dialShare: margin === null ? null : margin / 100,
    parts: [
      { key: 'sold', label: 'Price of finished jobs', value: jobs ? n(row.sum_job_price) : 0, display: 'money' },
      { key: 'cost', label: 'Job costs', value: jobs ? n(row.sum_cost_total) : 0, display: 'money' },
      // Money given up on jobs closed short (already off the runner's profit): what is left between the three figures.
      ...(givenUp > 0 ? [{ key: 'not-collected', label: 'Not collected', value: givenUp, display: 'money' as const }] : []),
    ],
  }
}

/**
 * Financial performance (Today, reports:financials only — the catalog's money fence, re-checked by the runner on every read): sold,
 * collected and gross profit by the company's day, from the same specs as Sold this month / Collected this month / Profit and margin,
 * with the viewer's own report scope. Target = the company's monthly goal. lib/financial-performance-server.ts.
 */
async function financialPerformance(ctx: RoleCtx, card: DashboardCard): Promise<PerformanceData | null> {
  // reports:financials, and owners or office only (a salesperson with reports:financials does not get company money here).
  if (!ctx.viewer.financials || !(ctx.viewer.audiences.has('owner') || ctx.viewer.audiences.has('office'))) return null
  const reportCtx = await (ctx.viewerReportCtx ?? ctx.reportCtx)()
  return loadFinancialPerformance(ctx.admin, {
    orgId: ctx.orgId, ctx: reportCtx, win: ctx.win, key: card.key, label: card.label,
    ...(assertGoalsAdminAccess(ctx.profile.role) && ctx.features?.fullReports !== false ? { setTargetHref: '/admin/goals' } : {}),
  })
}

/**
 * Operations pulse (Today): today's work by status and each crew booking, read by Today's crews (the one "who is working where
 * today" reader, lib/today-crews.ts). Owners and office only (the catalog's audience); a work-category-limited person never gets it
 * (loadRoleCard returns null for them above: the schedule is company-wide). No money.
 */
async function operationsPulse(ctx: RoleCtx, card: DashboardCard): Promise<PulseData> {
  const r = await loadTodaysCrews(ctx.admin, ctx.orgId, { servicePlans: ctx.features?.servicePlans === true }, ctx.now, { timeZone: ctx.win.timeZone })
  return { kind: 'pulse', key: card.key, label: card.label, rows: r.rows, total: r.total, counts: r.counts, ...(r.next ? { next: r.next } : {}) }
}
