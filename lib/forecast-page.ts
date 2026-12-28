/**
 * Reports -> Forecast: everything the page draws, read once (server only; the route is the gate). One forecast for the whole app: the
 * likely finish is lib/sold-outlook.ts, the rates are lib/goals-forecast.ts, the open deals are lib/forecast-rows.ts. Money is worked
 * out here and in those files, never typed in.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadContractedValue } from '@/lib/dashboard-role-loaders'
import { liveRows, loadForecastRows, quietRows, type ForecastRow, type ForecastShape } from '@/lib/forecast-rows'
import { workdays, type Pace, type StageKey } from '@/lib/forecast-plan'
import { learnFunnel, learnQuotes, type LearnedFunnel, type LearnedStep, type NamedSpan } from '@/lib/goals-forecast'
import { buildForecastHistory, fetchMonthlyGoalRows, fetchSignedContracts, loadSitOutcomeSet } from '@/lib/goals-scorecard'
import { addGoalMonths } from '@/lib/goals-period'
import { readOrgFeatureSettings } from '@/lib/org-features'
import { resolveOrgProfile } from '@/lib/org-profile'
import { addDaysYmd, daysBetweenYmd } from '@/lib/payroll-week-schedule'
import { isChangeOrderSaleRow } from '@/lib/reporting/sale-rows'
import { loadServicePlans } from '@/lib/service-plans-db'
import { lookBack, soldOutlook, type LookBack, type SoldOutlook, type SoldRow } from '@/lib/sold-outlook'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { orgDb } from '@/lib/supabase/org-db'
import { orgTimeZone, ymdInZone, zonedInstant } from '@/lib/timezone'

const DAY = 86_400_000
/** Doors in the last year before a company that is not a roofer is shown the door-to-door page. */
const MIN_DOORS = 100
const MIN_AVERAGE = 10

export type PeriodKey = 'month' | 'quarter' | 'year'
/** Where a goal comes from: that month's own row, the standing number saved on this page before goals were by month, or months added up. */
export type Goal = { dollars: number; from: 'month' | 'saved' | 'added_up' } | null
export type PeriodView = SoldOutlook & { label: string; start: string; end: string; goal: Goal; /** Mon-Fri after today. */ workdays: number }
export type MonthRow = { month: string; sold: number; sales: number; doors: number; sets: number; sits: number; quotes: number }
export type AverageSale = { value: number | null; sales: number; days: number | null; before: { value: number; sales: number } | null; best: { value: number; sales: number; label: string } | null }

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
  lookBack: LookBack[]
  /** Booked inspections of the last year whose result nobody saved, and sales with no inspection saved. */
  gaps: { noResult: number; booked: number; salesNoSit: number; sales: number }
  /** Recurring plan work, which is never part of Sold. */
  recurring: { plans: number; perMonth: number } | null
  deals: { live: ForecastRow[]; quiet: ForecastRow[] }
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const monthName = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`
const lastDay = (month: string) => addDaysYmd(`${addGoalMonths(month, 1)}-01`, -1)

export function periodSpan(period: PeriodKey, today: string): { start: string; end: string; label: string; months: string[] } {
  const y = today.slice(0, 4)
  const m = Number(today.slice(5, 7))
  const first = period === 'month' ? m : period === 'year' ? 1 : Math.floor((m - 1) / 3) * 3 + 1
  const count = period === 'month' ? 1 : period === 'quarter' ? 3 : 12
  const months = Array.from({ length: count }, (_, i) => `${y}-${String(first + i).padStart(2, '0')}`)
  return { start: `${months[0]}-01`, end: lastDay(months[count - 1]), months, label: period === 'month' ? monthName(months[0]) : period === 'year' ? y : `Q${(first + 2) / 3} ${y}` }
}

/**
 * ONE goal store: `org_monthly_goals`, one row a month (it also holds the door, set, sit and sales targets). The numbers saved on this
 * page before that (`orgs.settings.revenue_goals`) are still read where a month has no row, and never written again. A quarter or a
 * year is its months added up, unless nobody set its months and an older quarter / year number was saved.
 */
export function goalFor(period: PeriodKey, months: readonly string[], byMonth: ReadonlyMap<string, number>, saved: Partial<Record<PeriodKey, unknown>>): Goal {
  const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null)
  if (period === 'month') {
    const own = byMonth.get(months[0])
    if (own) return { dollars: own, from: 'month' }
    const standing = num(saved.month)
    return standing === null ? null : { dollars: standing, from: 'saved' }
  }
  const older = num(saved[period])
  if (older !== null && !months.every((m) => byMonth.has(m))) return { dollars: older, from: 'saved' }
  const each = months.map((m) => byMonth.get(m) ?? num(saved.month))
  return each.some((v) => v === null) ? null : { dollars: each.reduce<number>((t, v) => t + (v ?? 0), 0), from: 'added_up' }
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

function averageSale(rows: readonly SoldRow[], today: string, quarters: { label: string; start: string; end: string }[]): AverageSale {
  // Dollars include signed change orders; the count never does.
  const over = (from: string, to: string) => {
    const r = rows.filter((x) => x.day >= from && x.day <= to)
    const sales = r.filter((x) => x.sale).length
    return { sales, value: sales ? r.reduce((t, x) => t + x.amount, 0) / sales : 0 }
  }
  const all = over('0000-01-01', today)
  const best = quarters.map((q) => ({ ...over(q.start, q.end), label: q.label })).filter((q) => q.sales >= MIN_AVERAGE).sort((a, b) => b.value - a.value)[0] ?? null
  for (const days of [90, 180]) {
    const from = addDaysYmd(today, 1 - days)
    const now = over(from, today)
    if (now.sales < MIN_AVERAGE) continue
    const before = over('0000-01-01', addDaysYmd(from, -1))
    return { ...now, days, before: before.sales >= MIN_AVERAGE ? before : null, best }
  }
  return { value: all.sales >= 3 ? all.value : null, sales: all.sales, days: null, before: null, best }
}

export async function loadForecastPage(admin: SupabaseClient, orgId: string, viewer: { id: string; canSaveGoal: boolean }, now = new Date()): Promise<ForecastPage> {
  // The one plan and profile reader; it throws, and so does this: a guess at the kind of company would draw the wrong page.
  const [{ data: org, error }, features] = await Promise.all([admin.from('orgs').select('settings, timezone').eq('id', orgId).single(), readOrgFeatureSettings(admin, orgId)])
  if (error) throw error
  const settings = (org?.settings ?? {}) as Record<string, unknown>
  const profile = resolveOrgProfile(features, features.entitlements)
  const zone = orgTimeZone(org?.timezone)
  const today = ymdInZone(now, zone)
  const nowIso = now.toISOString()
  const yearAgo = new Date(now.getTime() - 365 * DAY).toISOString()

  const months = { month: periodSpan('month', today), quarter: periodSpan('quarter', today), year: periodSpan('year', today) }
  const nextMonth = addGoalMonths(months.month.months[0], 1)
  const field = profile.id === 'roofing' || profile.features.canvassing
  const [sold, history, quoteRows, goalRows, plans] = await Promise.all([
    fetchSignedContracts(admin, orgId, new Date(now.getTime() - 730 * DAY).toISOString(), nowIso),
    field ? loadSitOutcomeSet(admin, orgId).then((ids) => buildForecastHistory(admin, orgId, yearAgo, nowIso, ids, { payments: false })) : null,
    fetchSupabaseAllPages<{ id: string; status: string | null; sent_at: string | null; accepted_at: string | null }>((a, b) => orgDb(admin, orgId).from('proposals').select('id, status, sent_at, accepted_at').order('id').range(a, b)),
    fetchMonthlyGoalRows(admin, orgId, Array.from(new Set([...months.year.months, nextMonth]))),
    profile.features.servicePlans ? loadServicePlans(admin, orgId) : null,
  ])
  const shape: ForecastShape = history && (profile.id === 'roofing' || history.doors.length >= MIN_DOORS) ? 'field' : 'quotes'

  const rows: SoldRow[] = sold.map((r) => ({ day: ymdInZone(new Date(r.customer_signed_at), zone), amount: Number(r.project_cost || 0), sale: !isChangeOrderSaleRow(r) }))
  const sent = quoteRows.flatMap((q) => {
    const at = q.sent_at ?? q.accepted_at
    return at && at < nowIso ? [{ at, converted: !!q.accepted_at || q.status === 'accepted' }] : []
  })

  // ── Goals ──
  const byMonth = new Map<string, number>()
  for (const g of goalRows) if (Number(g.revenue_target) > 0) byMonth.set(String(g.month).slice(0, 7), Number(g.revenue_target))
  const saved = (settings.revenue_goals ?? {}) as Partial<Record<PeriodKey, unknown>>
  const tomorrow = addDaysYmd(today, 1)
  const view = (k: PeriodKey): PeriodView => {
    const { start, end, label } = months[k]
    return { ...soldOutlook(rows, { start, end, today }), start, end, label, goal: goalFor(k, months[k].months, byMonth, saved), workdays: workdays(tomorrow, end) }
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
  const dealRows = await loadForecastRows(admin, orgId, { shape, viewerId: viewer.id, averageSale: average.value, now })

  const past = shape === 'field' ? history!.sets.filter((s) => s.at < nowIso) : []
  const satDeals = new Set(shape === 'field' ? history!.sits.map((s) => s.opportunityId) : [])
  // The Contracted recurring revenue card's own number: the next 12 months, as a month.
  const recurring = plans?.ready && plans.plans.some((p) => p.status === 'active') ? await loadContractedValue(admin, orgId, plans.plans, today, addDaysYmd(today, 364), zone) : null

  const nextDays = daysBetweenYmd(`${nextMonth}-01`, lastDay(nextMonth)) + 1
  return {
    shape,
    today,
    canSaveGoal: viewer.canSaveGoal,
    periods,
    next: { month: nextMonth, label: monthName(nextMonth), goal: goalFor('month', [nextMonth], byMonth, saved), workdays: workdays(`${nextMonth}-01`, lastDay(nextMonth)), likely: periods.month.why === 'few_sales' || periods.month.why === 'short_history' ? null : periods.month.pacePerDay * nextDays },
    months: monthRows,
    ...learned,
    averageSale: average,
    pace,
    lookBack: [10, 20].flatMap((d) => lookBack(rows, today, d) ?? []),
    gaps: { noResult: past.filter((s) => s.noResult).length, booked: past.length, salesNoSit: shape === 'field' ? history!.sales.filter((s) => !s.opportunityId || !satDeals.has(s.opportunityId)).length : 0, sales: shape === 'field' ? history!.sales.length : 0 },
    recurring: recurring && recurring.counted > 0 ? { plans: recurring.counted, perMonth: Math.round(recurring.total / 12) } : null,
    deals: { live: liveRows(dealRows), quiet: quietRows(dealRows) },
  }
}

