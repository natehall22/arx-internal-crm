/**
 * Today's "Financial performance" card (owner decision 2026-12-22, from Evan's demo): actual vs target over the week, month or
 * quarter, for one of three measures. Pure and client-safe: this file only lays out numbers the server already read.
 *
 * Every dollar comes from an existing one-definition source, read by the ONE report runner (lib/financial-performance-server.ts):
 *   sold      = the Sales report (`rpt_sales.amount`, the "Sold this month" card's spec: agreements + signed change orders), by the day it was signed;
 *   collected = the Revenue report (`rpt_revenue.collected`: the job_payments ledger, refunds off), by its day;
 *   profit    = the Jobs report's profit before commission on jobs FINISHED with some cost logged (the Profit and margin card's
 *               population), by the day each job was finished.
 * Target = the company's monthly goal (`org_monthly_goals.revenue_target`, Settings → Goals), for sold only. No other goal store.
 * Days are the company's calendar days (YYYY-MM-DD), so nothing here can be shifted by a clock change.
 */
import type { CardGroup } from '@/lib/dashboard-cards'
import { addDaysYmd } from '@/lib/service-plans'
import { TODAY_RANGE_LABEL, daysInMonth, rangeSpan, spanLabel, type DaySpan, type TodayRange } from '@/lib/today-ranges'

export const PERF_METRICS = ['sold', 'collected', 'profit'] as const
export type PerfMetric = (typeof PERF_METRICS)[number]
export const PERF_METRIC_LABEL: Record<PerfMetric, string> = { sold: 'Sold', collected: 'Collected', profit: 'Gross profit' }
export const PERF_METRIC_NOTE: Record<PerfMetric, string> = {
  sold: 'Signed agreements and signed change orders, by the day signed',
  collected: 'Payments received, refunds taken off',
  profit: 'Profit before commission on jobs finished with costs logged',
}
/** The shared ranges (lib/today-ranges.ts) this card offers: everything but Today. */
export const PERF_PERIODS = ['week', 'month', 'quarter', 'year'] as const satisfies readonly TodayRange[]
export type PerfPeriod = (typeof PERF_PERIODS)[number]
export const PERF_PERIOD_LABEL: Record<PerfPeriod, string> = TODAY_RANGE_LABEL

/** A period as company days: first and last day (inclusive). */
export type PerfSpan = DaySpan

export type PerfSeries = {
  /** The period's total so far (every day of the period that has a row). */
  total: number
  /** Running total at the end of each point; null after today (the line stops). */
  actual: Array<number | null>
  /** Running target at the end of each point, for the whole period; null = no target for this measure / period. */
  target: Array<number> | null
  /** The target up to today, and for the whole period (null = none). */
  targetToDate: number | null
  targetTotal: number | null
}

/** One measure over one period: what the card draws, and what GET /api/today/performance answers for any other pick. */
export type PerfView = {
  period: PerfPeriod
  metric: PerfMetric
  span: PerfSpan
  /** "Dec 1 – Dec 31". */
  rangeLabel: string
  /** One point per day (week, month), per week (quarter) or per month (year): its last day and a short label. */
  points: Array<{ end: string; label: string }>
  /** Index of the point holding today (-1 = today is outside the period). */
  todayIndex: number
  /** null = this measure could not be read (shown as "Couldn’t load", never as $0). */
  series: PerfSeries | null
  /** The runner stopped at its row limit: the total may be short (said on the card). */
  truncated: boolean
}

/** The card as the page draws it first (Month, Revenue sold); every other pick loads on tap. */
export type PerformanceData = {
  kind: 'performance'
  key: string
  label: string
  initial: PerfView
  /** The company has no job costs, so gross profit is not one of the measures. */
  noProfit?: true
  /** Where the monthly goal is typed in, for people who may change it (shown when there is no target). */
  setTargetHref?: string
  group?: CardGroup
  /** The page filters this card cannot take, said under its name (it has its own periods). */
  filterNote?: string
}

export const PERF_DEFAULT = { period: 'month', metric: 'sold' } as const satisfies { period: PerfPeriod; metric: PerfMetric }
export const isPerfPeriod = (v: unknown): v is PerfPeriod => typeof v === 'string' && (PERF_PERIODS as readonly string[]).includes(v)
export const isPerfMetric = (v: unknown): v is PerfMetric => typeof v === 'string' && (PERF_METRICS as readonly string[]).includes(v)

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const dayLabel = (ymd: string) => `${MON[Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8, 10))}`
const weekday = (ymd: string) => new Date(`${ymd}T00:00:00Z`).getUTCDay()
export { daysInMonth }

/** The calendar quarter holding `today` (company day): the shared range helper. Pure. */
export const quarterSpan = (today: string): PerfSpan => rangeSpan('quarter', today)

/** Every day from start to end inclusive. Pure. */
export function daysOf(span: PerfSpan): string[] {
  const out: string[] = []
  for (let d = span.start; d <= span.end && out.length < 367; d = addDaysYmd(d, 1)) out.push(d)
  return out
}

/** Months a span touches ('YYYY-MM'). Pure. */
export function monthsOf(span: PerfSpan): string[] {
  return Array.from(new Set(daysOf(span).map((d) => d.slice(0, 7))))
}

/** The points of a period: days for a week or month; for a quarter, Sunday-to-Saturday weeks cut to the quarter; for a year, months. Pure. */
export function periodPoints(period: PerfPeriod, span: PerfSpan): Array<{ end: string; label: string }> {
  const days = daysOf(span)
  if (period === 'week') return days.map((d) => ({ end: d, label: DOW[weekday(d)] }))
  if (period === 'month') return days.map((d) => ({ end: d, label: String(Number(d.slice(8, 10))) }))
  if (period === 'year') return monthsOf(span).map((m) => ({ end: `${m}-${String(daysInMonth(m)).padStart(2, '0')}`, label: MON[Number(m.slice(5, 7)) - 1] }))
  const out: Array<{ end: string; label: string }> = []
  let first = days[0]
  for (const d of days) {
    if (weekday(d) === 6 || d === span.end) { out.push({ end: d, label: dayLabel(first) }); first = addDaysYmd(d, 1) }
  }
  return out
}

/**
 * One period of one measure. `daily` = the runner's by-day totals (company days). `goals` = the monthly goal per 'YYYY-MM' (null or
 * missing = not set): the target accrues each day as that month's goal ÷ its days, and is shown only when EVERY month the period
 * touches has a goal (a half-set target would read as a miss). Pure.
 */
export function buildSeries(period: PerfPeriod, span: PerfSpan, today: string, daily: ReadonlyMap<string, number>, goals: ReadonlyMap<string, number | null> | null): PerfSeries {
  const points = periodPoints(period, span)
  const days = daysOf(span)
  const months = monthsOf(span)
  const hasTarget = !!goals && months.every((m) => { const g = goals.get(m); return typeof g === 'number' && g > 0 })
  const cents = (n: number) => Math.round(n * 100) / 100
  let run = 0
  let runTarget = 0
  let total = 0
  let targetToDate: number | null = hasTarget ? 0 : null
  const byEnd = new Map<string, { actual: number; target: number }>()
  for (const d of days) {
    const v = daily.get(d) ?? 0
    run += v
    total += v
    if (hasTarget) {
      runTarget += (goals!.get(d.slice(0, 7)) as number) / daysInMonth(d.slice(0, 7))
      if (d <= today) targetToDate = runTarget
    }
    byEnd.set(d, { actual: run, target: runTarget })
  }
  return {
    total: cents(total),
    // A point that starts after today has no actual yet; the point holding today shows the running total through today.
    actual: points.map((p, i) => {
      const first = i === 0 ? span.start : addDaysYmd(points[i - 1].end, 1)
      if (first > today) return null
      return cents(byEnd.get(p.end <= today ? p.end : today)?.actual ?? 0)
    }),
    target: hasTarget ? points.map((p) => cents(byEnd.get(p.end)!.target)) : null,
    targetToDate: targetToDate === null ? null : cents(targetToDate),
    targetTotal: hasTarget ? cents(runTarget) : null,
  }
}

/** "Dec 1 – Dec 31" (one month), "Nov 29 – Dec 5": the shared label. Pure. */
export const rangeLabel = (span: PerfSpan): string => spanLabel(span)

/** One measure over one period from the server's reads. `daily` null = the measure failed to load. Pure. */
export function buildPerfView(input: { period: PerfPeriod; metric: PerfMetric; today: string; span: PerfSpan; daily: ReadonlyMap<string, number> | null; goals: ReadonlyMap<string, number | null> | null; truncated?: boolean }): PerfView {
  const { period, metric, span, today } = input
  const points = periodPoints(period, span)
  return {
    period, metric, span, rangeLabel: rangeLabel(span), points,
    todayIndex: points.findIndex((x) => x.end >= today && today >= span.start),
    series: input.daily ? buildSeries(period, span, today, input.daily, metric === 'sold' ? input.goals : null) : null,
    truncated: input.truncated === true,
  }
}

/** Whole dollars, for the headline and the chart's labels. Pure. */
export function perfMoney(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
}

/** The line under the headline: target to date and for the period, and whether the actual is ahead. Code only. Pure. */
export function paceLine(s: PerfSeries): { text: string; tone: 'good' | 'warn' | 'neutral' } | null {
  if (s.targetToDate === null || s.targetTotal === null) return null
  const goal = `Target ${perfMoney(s.targetTotal)}`
  if (s.targetToDate <= 0) return { text: goal, tone: 'neutral' }
  const pct = Math.round((s.total / s.targetToDate) * 100)
  return s.total >= s.targetToDate
    ? { text: `${goal} · ${pct}% of target to date`, tone: 'good' }
    : { text: `${goal} · ${pct}% of target to date (${perfMoney(s.targetToDate)})`, tone: 'warn' }
}
