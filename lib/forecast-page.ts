/**
 * Reports -> Forecast: everything the page draws, read once (server only; the route is the gate). One forecast for the whole app: the
 * likely finish is lib/sold-outlook.ts, the rates are lib/goals-forecast.ts, the open deals are lib/forecast-rows.ts. Money is worked
 * out here and in those files, never typed in.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadContractedValue, planContractValue, planYear } from '@/lib/dashboard-role-loaders'
import { buildForecastRows, liveRows, loadForecastDealList, quietRows, saidNoRow, startForecastReads, type ForecastRow, type ForecastShape } from '@/lib/forecast-rows'
import { loadForecastSplit, type ForecastSplit } from '@/lib/forecast-split-db'
import { workdays, type Pace, type StageKey } from '@/lib/forecast-plan'
import { learnFunnel, learnQuotes, quoteRecords, type LearnedFunnel, type LearnedStep, type NamedSpan } from '@/lib/goals-forecast'
import { SOLD_HISTORY_MS, buildForecastHistory, fetchMonthlyGoalRows, loadSavedGoals, sitOutcomesOf, soldRowsOf } from '@/lib/goals-scorecard'
import { addGoalMonths } from '@/lib/goals-period'
import { readOrgFeatureSettings } from '@/lib/org-features'
import { doorRepeatMinutes, loadBoardDoors } from '@/lib/door-counts'
import { INSPECTION_SET_APPOINTMENT_TYPE_OR } from '@/lib/inspection-set-metrics'
import { resolveOrgProfile, type ResolvedOrgProfile } from '@/lib/org-profile'
import { goalDollars, goalFor, lastDayOf as lastDay, monthName, periodSpan, readSavedGoals, type Goal, type PeriodKey, type SavedGoals } from '@/lib/revenue-goal'
import { addDaysYmd, daysBetweenYmd } from '@/lib/payroll-week-schedule'
import { isOneOffPlan, recurringPlanInForceOn, type ServicePlan } from '@/lib/service-plans'
import { loadServicePlans } from '@/lib/service-plans-db'
import { lookBack, soldOutlook, type LookBack, type SoldOutlook, type SoldRow } from '@/lib/sold-outlook'
import { orgDb } from '@/lib/supabase/org-db'
import { orgTimeZone, ymdInZone, zonedInstant } from '@/lib/timezone'

const DAY = 86_400_000
/** What a company that is not a roofer needs in the last year to get the door-to-door page: doors, AND inspections set from them. */
const MIN_DOORS = 100
const MIN_SETS = 10
const MIN_AVERAGE = 10

export type PeriodView = SoldOutlook & { label: string; start: string; end: string; goal: Goal; /** Mon-Fri after today. */ workdays: number }
export type MonthRow = { month: string; sold: number; sales: number; doors: number; sets: number; sits: number; quotes: number }
export type AverageSale = { value: number | null; sales: number; days: number | null; before: { value: number; sales: number } | null; move: LearnedStep['move']; best: { value: number; sales: number; label: string } | null }

type PlanCount = { plans: number; perMonth: number }
export type RecurringView = PlanCount & { started?: PlanCount; ended?: PlanCount }

/** Plans that began and stopped since the month began, by their own dates (`recurringPlanInForceOn`), each at its value over a full
 * year. A plan replaced by another of the same trade at the same place (a new price, a new template) neither started nor ended. */
export function planMoves(plans: readonly ServicePlan[], monthStart: string, today: string): { started: PlanCount; ended: PlanCount } {
  const dayBefore = addDaysYmd(monthStart, -1)
  const sum = (list: ServicePlan[], day: string): PlanCount => ({
    plans: list.length,
    perMonth: Math.round(list.reduce((t, p) => {
      const { from, to } = planYear(p, day)
      // A plan that began this month is valued as if it had run the whole year; one that ended, as if it had gone on.
      return t + planContractValue({ ...p, status: 'active', start_date: p.start_date > from ? from : p.start_date, end_date: null, paused_until: null }, from, to).value
    }, 0) / 12),
  })
  const started = plans.filter((p) => recurringPlanInForceOn(p, today) === true && recurringPlanInForceOn(p, dayBefore) === false)
  const ended = plans.filter((p) => recurringPlanInForceOn(p, dayBefore) === true && recurringPlanInForceOn(p, today) === false).filter((old) => {
    const next = started.findIndex((p) => p.customer_id === old.customer_id && p.property_id === old.property_id && p.trade === old.trade)
    if (next >= 0) started.splice(next, 1)
    return next < 0
  })
  return { started: sum(started, today), ended: sum(ended, dayBefore) }
}

export type ForecastPage = {
  shape: ForecastShape
  today: string
  canSaveGoal: boolean
  periods: Record<PeriodKey, PeriodView>
  next: { month: string; label: string; goal: Goal; workdays: number; likely: number | null }
  months: MonthRow[]
  steps: LearnedStep[]
  signDays: LearnedFunnel['signDays']
  averageSale: AverageSale
  pace: Partial<Record<StageKey, Pace>>
  /** This month's likely finish, tested on past months with as many days left. */
  lookBack: LookBack | null
  /** Inspections of the last year (older than a week) whose result nobody saved, those of the last week still to be saved, and sales with no inspection saved. */
  gaps: { noResult: number; booked: number; notInYet: number; salesNoSit: number; sales: number }
  /** Recurring plan work, which is never part of Sold: what is active, and what started and ended this month. */
  recurring: RecurringView | null
  /** What is sold, by customer type and new or existing account, and builder work that is not in Sold. Left out by an older server. */
  split?: ForecastSplit
  deals: { live: ForecastRow[]; quiet: ForecastRow[]; saidNo: ForecastRow | null }
}

/** The calendar quarters of the last year with at least 45 days of this company's records in them. */
function quarterSpans(today: string, firstDay: string | null, zone: string): (NamedSpan & { workdays: number; start: string; end: string })[] {
  if (!firstDay) return []
  const out = []
  let first = periodSpan('quarter', today).months[0]
  for (let i = 0; i < 4; i++, first = addGoalMonths(first, -3)) {
    const start = `${first}-01` > firstDay ? `${first}-01` : firstDay
    const quarterEnd = lastDay(addGoalMonths(first, 2))
    const end = quarterEnd < today ? quarterEnd : today
    if (end < start || daysBetweenYmd(start, end) < 44) continue
    const short = (m: string) => monthName(m).slice(0, 3)
    out.push({ label: `${short(first)} to ${short(addGoalMonths(first, 2))}${first.slice(0, 4) === today.slice(0, 4) ? '' : ` ${first.slice(0, 4)}`}`, startMs: zonedInstant(start, '00:00', zone).getTime(), endMs: zonedInstant(addDaysYmd(end, 1), '00:00', zone).getTime(), workdays: workdays(start, end), start, end })
  }
  return out
}

export function averageSale(rows: readonly SoldRow[], today: string, quarters: { label: string; start: string; end: string }[]): AverageSale {
  // Dollars include signed change orders; the count never does.
  const over = (from: string, to: string) => {
    const r = rows.filter((x) => x.day >= from && x.day <= to)
    const sales = r.filter((x) => x.sale).length
    const value = sales ? r.reduce((t, x) => t + x.amount, 0) / sales : 0
    // How far single sales swing around the average, for telling a change from chance.
    const spread = sales > 1 ? r.filter((x) => x.sale).reduce((t, x) => t + (x.amount - value) ** 2, 0) / (sales - 1) : 0
    return { sales, value, spread }
  }
  const all = over('0000-01-01', today)
  const best = quarters.map((q) => { const { value, sales } = over(q.start, q.end); return { value, sales, label: q.label } }).filter((q) => q.sales >= MIN_AVERAGE).sort((a, b) => b.value - a.value)[0] ?? null
  for (const days of [90, 180]) {
    const from = addDaysYmd(today, 1 - days)
    const now = over(from, today)
    if (now.sales < MIN_AVERAGE) continue
    const before = over('0000-01-01', addDaysYmd(from, -1))
    const compare = before.sales >= MIN_AVERAGE
    const noise = compare ? Math.sqrt(now.spread / now.sales + before.spread / before.sales) * 1.28 : 0
    const diff = now.value - before.value
    return { value: now.value, sales: now.sales, days, before: compare ? { value: before.value, sales: before.sales } : null, move: !compare ? null : Math.abs(diff) <= noise ? 'same' : diff > 0 ? 'up' : 'down', best }
  }
  return { value: all.sales >= 3 ? all.value : null, sales: all.sales, days: null, before: null, move: null, best }
}

const goalMonths = (today: string) => Array.from(new Set([...periodSpan('year', today).months, addGoalMonths(today.slice(0, 7), 1)]))
function goalsOf(today: string, rows: { month: unknown; revenue_target: unknown }[], saved: SavedGoals): ForecastGoals {
  const byMonth = new Map<string, number>()
  for (const g of rows) { const v = goalDollars(g.revenue_target); if (v !== null) byMonth.set(String(g.month).slice(0, 7), v) }
  const of = (k: PeriodKey) => goalFor(k, periodSpan(k, today).months, byMonth, saved)
  return { month: of('month'), quarter: of('quarter'), year: of('year'), next: goalFor('month', [addGoalMonths(today.slice(0, 7), 1)], byMonth, saved) }
}
export type ForecastGoals = Record<PeriodKey | 'next', Goal>
/** Only the goals: what changes on the page after one is saved. */
export async function loadForecastGoals(admin: SupabaseClient, orgId: string, today: string): Promise<ForecastGoals> {
  const [rows, saved] = await Promise.all([fetchMonthlyGoalRows(admin, orgId, goalMonths(today)), loadSavedGoals(admin, orgId)])
  return goalsOf(today, rows, saved)
}

/** The door times of the last year, read when first asked for and once. */
export function yearOfDoors(admin: SupabaseClient, orgId: string, now: Date, repeatMinutes?: number): () => Promise<string[]> {
  let read: Promise<string[]> | null = null
  return () => (read ??= loadBoardDoors(admin, orgId, { start: new Date(now.getTime() - 365 * DAY), end: now }, { repeatMinutes }).then((doors) => doors.map((d) => d.at).sort()))
}

/** How this company sells. A roofer: doors and inspections. Anyone else: by quote, unless they really knock doors AND book inspections. */
export async function loadForecastShape(admin: SupabaseClient, orgId: string, profile: Pick<ResolvedOrgProfile, 'id' | 'features'>, now: Date, yearOfDoors: () => Promise<unknown[]>): Promise<ForecastShape> {
  if (profile.id === 'roofing') return 'field'
  if (!profile.features.canvassing) return 'quotes'
  const from = new Date(now.getTime() - 365 * DAY).toISOString()
  const { count, error } = await orgDb(admin, orgId).from('scheduled_appointments').select('id', { count: 'exact', head: true }).or(INSPECTION_SET_APPOINTMENT_TYPE_OR).neq('status', 'cancelled').gte('scheduled_for', from)
  if (error) throw error
  if ((count ?? 0) < MIN_SETS) return 'quotes'
  return (await yearOfDoors()).length >= MIN_DOORS ? 'field' : 'quotes'
}

/** The company's own row: its settings and its clock. */
export async function readCompany(admin: SupabaseClient, orgId: string): Promise<{ settings: Record<string, unknown>; timezone: unknown }> {
  const { data, error } = await admin.from('orgs').select('settings, timezone').eq('id', orgId).single()
  if (error) throw error
  return { settings: (data?.settings ?? {}) as Record<string, unknown>, timezone: data?.timezone }
}

/** The open deals alone (the list a row opens): the same shape and the same rows as the page, without the rest of it. */
export async function loadForecastDeals(admin: SupabaseClient, orgId: string, viewerId: string, now = new Date()): Promise<ForecastPage['deals']> {
  const settings = readCompany(admin, orgId).then((c) => c.settings)
  const deals = loadForecastDealList(admin, orgId, startForecastReads(admin, orgId), viewerId, now.getTime(), settings)
  const shapeRead = readOrgFeatureSettings(admin, orgId).then((f) => loadForecastShape(admin, orgId, resolveOrgProfile(f, f.entitlements), now, yearOfDoors(admin, orgId, now)))
  const [list, shape] = await Promise.all([deals, shapeRead])
  const rows = buildForecastRows(list, { shape, now: now.getTime(), averageSale: null })
  return { live: liveRows(rows), quiet: quietRows(rows), saidNo: saidNoRow(rows) }
}

export async function loadForecastPage(admin: SupabaseClient, orgId: string, viewer: { id: string; canSaveGoal: boolean }, now = new Date()): Promise<ForecastPage> {
  // The deal reads need nothing first, so they go out with the company's own row; every wait below runs beside them.
  const reads = startForecastReads(admin, orgId)
  const companyRead = readCompany(admin, orgId)
  const dealsRead = loadForecastDealList(admin, orgId, reads, viewer.id, now.getTime(), companyRead.then((c) => c.settings))
  dealsRead.catch(() => undefined)
  // The one plan and profile reader; it throws, and so does this: a guess at the kind of company would draw the wrong page.
  const [{ settings, timezone }, features] = await Promise.all([companyRead, readOrgFeatureSettings(admin, orgId)])
  const profile = resolveOrgProfile(features, features.entitlements)
  const zone = orgTimeZone(timezone)
  const today = ymdInZone(now, zone)
  const nowIso = now.toISOString()
  const yearAgo = new Date(now.getTime() - 365 * DAY).toISOString()

  const months = { month: periodSpan('month', today), quarter: periodSpan('quarter', today), year: periodSpan('year', today) }
  const nextMonth = addGoalMonths(months.month.months[0], 1)
  const doors = yearOfDoors(admin, orgId, now, doorRepeatMinutes(settings))
  const shape = await loadForecastShape(admin, orgId, profile, now, doors)
  const soldFrom = now.getTime() - SOLD_HISTORY_MS
  const inHistory = (r: { customer_signed_at: string }) => { const t = Date.parse(r.customer_signed_at); return t >= soldFrom && t < now.getTime() }
  const plansRead = profile.features.servicePlans ? loadServicePlans(admin, orgId).then((r) => (r.ready ? r.plans : [])) : Promise.resolve([] as ServicePlan[])
  // The Contracted recurring revenue card's own number: the 12 months from this month, as a month.
  const recurringRead = async (): Promise<RecurringView | null> => {
    const plans = (await plansRead).filter((p) => !isOneOffPlan(p))
    const value = plans.some((p) => p.status === 'active') ? await loadContractedValue(admin, orgId, plans, today, zone) : { counted: 0, total: 0 }
    const moves = planMoves(plans, months.month.start, today)
    return value && (value.counted > 0 || moves.ended.plans > 0) ? { plans: value.counted, perMonth: Math.round(value.total / 12), ...moves } : null
  }
  const [sales, history, quoteRows, goalRows, recurring, deals, split] = await Promise.all([
    reads.sales,
    shape === 'field' ? buildForecastHistory(admin, orgId, yearAgo, nowIso, sitOutcomesOf(settings), { payments: false, reads: { doors: doors(), visits: reads.visits, deals: reads.deals, updates: reads.results, contracts: reads.sales } }) : null,
    reads.quotes,
    fetchMonthlyGoalRows(admin, orgId, goalMonths(today)),
    recurringRead(),
    dealsRead,
    reads.sales.then((all) => loadForecastSplit(admin, orgId, { reads, signed: all.filter(inHistory), settings, zone, today, spans: months, roofing: profile.id === 'roofing', projectTools: profile.features.projectTools, plans: plansRead })),
  ])
  const rows = soldRowsOf(sales.filter(inHistory), zone)

  const sent = quoteRecords(quoteRows, nowIso)

  // ── Goals ──
  const goals = goalsOf(today, goalRows, readSavedGoals(settings))
  const tomorrow = addDaysYmd(today, 1)
  const view = (k: PeriodKey): PeriodView => {
    const { start, end, label } = months[k]
    return { ...soldOutlook(rows, { start, end, today }), start, end, label, goal: goals[k], workdays: workdays(tomorrow, end) }
  }
  const periods = { month: view('month'), quarter: view('quarter'), year: view('year') }

  // ── Trend and pace ──
  const firstOf = (days: (string | undefined)[]) => days.filter((d): d is string => !!d).sort()[0] ?? null
  const day = (iso: string | undefined) => (iso ? ymdInZone(new Date(iso), zone) : undefined)
  const times = {
    doors: shape === 'field' ? history!.doors : [],
    sets: shape === 'field' ? history!.sets.map((s) => s.at) : [],
    sits: shape === 'field' ? history!.sits.map((s) => s.at) : [],
    quotes: shape === 'quotes' ? sent.map((q) => q.at) : [],
  }
  const lists = Object.fromEntries(Object.entries(times).map(([k, v]) => [k, v.map((iso) => Date.parse(iso)).sort((a, b) => a - b)])) as Record<keyof typeof times, number[]>
  const within = (list: number[], from: number, to: number) => list.reduce((n, t) => (t >= from && t < to ? n + 1 : n), 0)
  const firstDay = firstOf([rows.map((r) => r.day).sort()[0], ...Object.values(lists).map((l) => (l.length ? day(new Date(l[0]).toISOString()) : undefined))])
  const monthRows: MonthRow[] = []
  if (firstDay) {
    const yearBack = addGoalMonths(today.slice(0, 7), -11)
    for (let m = firstDay.slice(0, 7) > yearBack ? firstDay.slice(0, 7) : yearBack; m <= today.slice(0, 7); m = addGoalMonths(m, 1)) {
      const [from, to] = [`${m}-01`, `${addGoalMonths(m, 1)}-01`].map((d) => zonedInstant(d, '00:00', zone).getTime())
      const mine = rows.filter((r) => r.day.slice(0, 7) === m)
      monthRows.push({ month: m, sold: mine.reduce((t, r) => t + r.amount, 0), sales: mine.filter((r) => r.sale).length, doors: within(lists.doors, from, to), sets: within(lists.sets, from, to), sits: within(lists.sits, from, to), quotes: within(lists.quotes, from, to) })
    }
  }
  const quarters = quarterSpans(today, firstDay, zone)
  const paceFrom = firstDay && firstDay > addDaysYmd(today, -89) ? firstDay : addDaysYmd(today, -89)
  const paceDays = Math.max(1, workdays(paceFrom, today))
  const paceOf = (list: number[]): Pace => {
    const best = quarters.map((q) => ({ perDay: within(list, q.startMs, q.endMs) / Math.max(1, q.workdays), label: q.label })).sort((a, b) => b.perDay - a.perDay)[0] ?? null
    return { now: within(list, zonedInstant(paceFrom, '00:00', zone).getTime(), now.getTime()) / paceDays, best }
  }
  const pace: ForecastPage['pace'] = {
    sales: { now: rows.filter((r) => r.sale && r.day >= paceFrom).length / paceDays, best: null },
    ...(shape === 'field' ? { doors: paceOf(lists.doors), sets: paceOf(lists.sets), sits: paceOf(lists.sits) } : { quotes: paceOf(lists.quotes) }),
  }

  const learned = shape === 'field' ? learnFunnel(history!, now, quarters) : { steps: [learnQuotes(sent, now, quarters)], signDays: { now: null, before: null } }
  const average = averageSale(rows, today, quarters)
  const dealRows = buildForecastRows(deals, { shape, now: now.getTime(), averageSale: average.value })

  // A result is often saved a few days late: the last week is "not in yet", never "never saved".
  const weekAgo = new Date(now.getTime() - 7 * DAY).toISOString()
  const visits = shape === 'field' ? history!.sets.filter((s) => s.at < nowIso) : []
  const past = visits.filter((s) => s.at < weekAgo)
  const satDeals = new Set(shape === 'field' ? history!.sits.map((s) => s.opportunityId) : [])

  return {
    shape,
    today,
    canSaveGoal: viewer.canSaveGoal,
    periods,
    next: { month: nextMonth, label: monthName(nextMonth), goal: goals.next, workdays: workdays(`${nextMonth}-01`, lastDay(nextMonth)), likely: soldOutlook(rows, { start: `${nextMonth}-01`, end: lastDay(nextMonth), today }).likely },
    months: monthRows,
    ...learned,
    averageSale: average,
    pace,
    lookBack: periods.month.likely === null ? null : lookBack(rows, today, periods.month.daysLeft + 1),
    gaps: { noResult: past.filter((s) => s.noResult).length, booked: past.length, notInYet: visits.filter((s) => s.at >= weekAgo && s.noResult).length, salesNoSit: shape === 'field' ? history!.sales.filter((s) => !s.opportunityId || !satDeals.has(s.opportunityId)).length : 0, sales: shape === 'field' ? history!.sales.length : 0 },
    recurring,
    split,
    deals: { live: liveRows(dealRows), quiet: quietRows(dealRows), saidNo: saidNoRow(dealRows) },
  }
}

