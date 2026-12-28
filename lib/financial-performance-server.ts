/**
 * The Financial performance card's reads (lib/financial-performance.ts lays them out). Server only. Every dollar is read by the
 * ONE report runner with the viewer's own report scope and money fence, from the same specs the existing cards use:
 *   sold      → "Sold this month" (`dollars-sold-month`): rpt_sales, sum of amount;
 *   collected → "Collected this month" (`collected-month`): rpt_revenue, sum of collected;
 *   profit    → "Profit and margin" (`profit-month`): rpt_jobs profit before commission, finished jobs (completed_at), not cancelled,
 *               some cost logged.
 * Only the grouping differs (by the company's day, `@day`), so each period's total equals that card's number for the same days.
 * The target is the company's monthly goal (Settings → Goals), read in one query for every month the periods touch.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { DashboardWindow } from '@/lib/dashboard-cards-server'
import { PERF_DEFAULT, PERF_PERIODS, buildPerfView, monthsOf, type PerfMetric, type PerfPeriod, type PerfSpan, type PerfView, type PerformanceData } from '@/lib/financial-performance'
import { fetchMonthlyGoalRows } from '@/lib/goals-scorecard'
import { addDaysYmd } from '@/lib/service-plans'
import { runReport, type ReportContext } from '@/lib/reporting/run'
import { COST_STATE_LABEL } from '@/lib/job-cost-state'
import type { ReportSpec } from '@/lib/reporting/report-spec'
import { zonedInstant } from '@/lib/timezone'
import { rangeSpan } from '@/lib/today-ranges'

const SUMMARY = { mode: 'summary', date: { preset: 'all' }, sortDesc: true } as const

/** The specs, written once: the same dataset, metric and filters as the card each measure mirrors (parity-tested). */
export const PERF_SPECS: Record<PerfMetric, (range: { startIso: string; endIso: string }) => ReportSpec> = {
  sold: () => ({ ...SUMMARY, dataset: 'sales', groupBy: '@day', metric: { kind: 'sum', column: 'amount' }, filters: [] }),
  collected: () => ({ ...SUMMARY, dataset: 'revenue', groupBy: '@day', metric: { kind: 'sum', column: 'collected' }, filters: [] }),
  profit: (r) => ({
    ...SUMMARY, dataset: 'jobs', groupBy: '@day', metric: { kind: 'sum', column: 'profit_before_commission' },
    filters: [
      { column: 'completed_at', op: 'gte', value: r.startIso },
      { column: 'completed_at', op: 'lte', value: r.endIso },
      { column: 'status', op: 'neq', value: 'cancelled' },
      { column: 'cost_state', op: 'eq', value: COST_STATE_LABEL.finished },
    ],
  }),
}

/** This week (the company's Sunday–Saturday), this month and this quarter, as company days. */
export function performanceSpans(win: DashboardWindow): Record<PerfPeriod, PerfSpan> {
  return Object.fromEntries(PERF_PERIODS.map((p) => [p, rangeSpan(p, win.today)])) as Record<PerfPeriod, PerfSpan>
}

/** By-day totals for one measure over [start, end] (company days). Throws on a failed read (the caller shows "Couldn’t load"). */
export async function loadPerfDaily(admin: SupabaseClient, ctx: ReportContext, metric: PerfMetric, range: PerfSpan, timeZone: string): Promise<{ daily: Map<string, number>; truncated: boolean }> {
  const startIso = zonedInstant(range.start, '00:00', timeZone).toISOString()
  const endIso = new Date(zonedInstant(addDaysYmd(range.end, 1), '00:00', timeZone).getTime() - 1).toISOString()
  const spec = PERF_SPECS[metric]({ startIso, endIso })
  const r = metric === 'profit'
    // Finished-job population: the window is on completed_at (the filters), not the view's sale date.
    ? await runReport(admin, ctx, spec, { day: { timeZone, column: 'completed_at' } })
    : await runReport(admin, ctx, spec, { day: { timeZone }, bounds: metric === 'collected' ? { start: range.start, end: range.end } : { start: startIso, end: endIso } })
  if (r.truncated) console.error('financial performance: the runner stopped at its row limit', metric, range)
  const daily = new Map<string, number>()
  for (const row of r.rows) {
    const day = String(row.group)
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) daily.set(day, Number(row.value) || 0)
  }
  return { daily, truncated: r.truncated }
}

/** The monthly goal (Settings → Goals) per 'YYYY-MM' in one query; null = could not be read (no target is drawn). */
async function loadGoals(admin: SupabaseClient, orgId: string, months: string[]): Promise<Map<string, number | null> | null> {
  try {
    const out = new Map<string, number | null>(months.map((m) => [m, null]))
    for (const g of await fetchMonthlyGoalRows(admin, orgId, months)) {
      const n = Number(g.revenue_target)
      out.set(String(g.month).slice(0, 7), g.revenue_target !== null && Number.isFinite(n) && n > 0 ? n : null)
    }
    return out
  } catch (e) {
    console.error('financial performance: goals failed', e)
    return null
  }
}

/**
 * ONE measure over ONE period (the card's first draw, and every later pick through GET /api/today/performance): one report read for
 * that span only, plus the goals for its months when the measure is sold.
 */
export async function loadPerfView(admin: SupabaseClient, args: { orgId: string; ctx: ReportContext; win: DashboardWindow; period: PerfPeriod; metric: PerfMetric }): Promise<PerfView> {
  const span = rangeSpan(args.period, args.win.today)
  const [read, goals] = await Promise.all([
    loadPerfDaily(admin, args.ctx, args.metric, span, args.win.timeZone).catch((e) => { console.error('financial performance: read failed', args.metric, e); return null }),
    args.metric === 'sold' ? loadGoals(admin, args.orgId, monthsOf(span)) : Promise.resolve(null),
  ])
  return buildPerfView({ period: args.period, metric: args.metric, today: args.win.today, span, daily: read?.daily ?? null, goals, truncated: read?.truncated })
}

/** The card for Today: the default pick only (Month, Revenue sold). */
export async function loadFinancialPerformance(
  admin: SupabaseClient,
  args: { orgId: string; ctx: ReportContext; win: DashboardWindow; key: string; label: string; setTargetHref?: string }
): Promise<PerformanceData> {
  const initial = await loadPerfView(admin, { ...args, ...PERF_DEFAULT })
  return { kind: 'performance', key: args.key, label: args.label, initial, ...(args.ctx.features?.jobCosts === false ? { noProfit: true as const } : {}), ...(args.setTargetHref ? { setTargetHref: args.setTargetHref } : {}) }
}
