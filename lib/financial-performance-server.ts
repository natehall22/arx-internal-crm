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
import { PERF_PERIODS, buildPerformance, monthsOf, type PerfMetric, type PerfPeriod, type PerfSpan, type PerformanceData } from '@/lib/financial-performance'
import { fetchMonthlyGoalRows } from '@/lib/goals-scorecard'
import { addDaysYmd } from '@/lib/service-plans'
import { runReport, type ReportContext } from '@/lib/reporting/run'
import type { ReportSpec } from '@/lib/reporting/report-spec'
import { zonedInstant } from '@/lib/timezone'
import { rangeSpan, unionSpan } from '@/lib/today-ranges'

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
      { column: 'cost_total', op: 'gt', value: 0 },
    ],
  }),
}

/** This week (the company's Sunday–Saturday), this month and this quarter, as company days. */
export function performanceSpans(win: DashboardWindow): Record<PerfPeriod, PerfSpan> {
  return Object.fromEntries(PERF_PERIODS.map((p) => [p, rangeSpan(p, win.today)])) as Record<PerfPeriod, PerfSpan>
}

/** By-day totals for one measure over [start, end] (company days). Throws on a failed read (the caller shows "Couldn’t load"). */
export async function loadPerfDaily(admin: SupabaseClient, ctx: ReportContext, metric: PerfMetric, range: PerfSpan, timeZone: string): Promise<Map<string, number>> {
  const startIso = zonedInstant(range.start, '00:00', timeZone).toISOString()
  const endIso = new Date(zonedInstant(addDaysYmd(range.end, 1), '00:00', timeZone).getTime() - 1).toISOString()
  const spec = PERF_SPECS[metric]({ startIso, endIso })
  const r = metric === 'profit'
    // Finished-job population: the window is on completed_at (the filters), not the view's sale date.
    ? await runReport(admin, ctx, spec, { day: { timeZone, column: 'completed_at' } })
    : await runReport(admin, ctx, spec, { day: { timeZone }, bounds: metric === 'collected' ? { start: range.start, end: range.end } : { start: startIso, end: endIso } })
  const out = new Map<string, number>()
  for (const row of r.rows) {
    const day = String(row.group)
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) out.set(day, Number(row.value) || 0)
  }
  return out
}

export async function loadFinancialPerformance(
  admin: SupabaseClient,
  args: { orgId: string; ctx: ReportContext; win: DashboardWindow; key: string; label: string; setTargetHref?: string }
): Promise<PerformanceData> {
  const spans = performanceSpans(args.win)
  // One read per measure covers every period: the year, plus a week that runs into the next or previous year. The runner adds up
  // by day as it pages (one number per day comes back), the same way every report card is read.
  const range: PerfSpan = unionSpan(PERF_PERIODS.map((p) => spans[p]))
  const months = Array.from(new Set([...monthsOf(spans.week), ...monthsOf(spans.year)]))
  const read = (m: PerfMetric) => loadPerfDaily(admin, args.ctx, m, range, args.win.timeZone).catch((e) => { console.error('financial performance: read failed', m, e); return null })
  const [sold, collected, profit, goals] = await Promise.all([
    read('sold'),
    read('collected'),
    read('profit'),
    fetchMonthlyGoalRows(admin, args.orgId, months).then((rows) => {
      const out = new Map<string, number | null>(months.map((m) => [m, null]))
      for (const g of rows) {
        const n = Number(g.revenue_target)
        out.set(String(g.month).slice(0, 7), g.revenue_target !== null && Number.isFinite(n) && n > 0 ? n : null)
      }
      return out
    }, (e) => { console.error('financial performance: goals failed', e); return null }),
  ])
  return buildPerformance({ key: args.key, label: args.label, today: args.win.today, spans, daily: { sold, collected, profit }, goals, setTargetHref: args.setTargetHref })
}
