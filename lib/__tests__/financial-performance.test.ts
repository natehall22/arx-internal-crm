/** @jest-environment node */
// Today's Financial performance card (2026-12-22, from Evan's demo): periods, running totals, the monthly-goal target, the
// company-day bucketing (March and November clock changes), parity with the existing cards, and who may load it.
const goals = new Map<string, number | null>()
jest.mock('@/lib/goals-scorecard', () => ({ fetchMonthlyGoalRows: async (_a: unknown, _o: string, months: string[]) => months.filter((m) => goals.has(m)).map((m) => ({ month: `${m}-01`, revenue_target: goals.get(m) })) }))
const loadTodaysCrews = jest.fn()
jest.mock('@/lib/today-crews', () => ({ loadTodaysCrews: (...a: unknown[]) => loadTodaysCrews(...a) }))

import { dashboardCardByKey, type DashboardCard, type PerformanceData, type TileData } from '@/lib/dashboard-cards'
import { cardBounds, dashboardWindow } from '@/lib/dashboard-cards-server'
import { loadRoleCard, type RoleCtx } from '@/lib/dashboard-role-loaders'
import { buildSeries, paceLine, periodPoints, quarterSpan } from '@/lib/financial-performance'
import { PERF_SPECS, loadFinancialPerformance, loadPerfDaily, loadPerfView } from '@/lib/financial-performance-server'
import { addDaysYmd } from '@/lib/service-plans'
import { zonedInstant } from '@/lib/timezone'
import { rangeSpan } from '@/lib/today-ranges'
import { runReport, type ReportContext } from '@/lib/reporting/run'
import type { ReportSpec } from '@/lib/reporting/report-spec'

/** A tiny PostgREST stand-in for the report runner: eq / neq / gt / gte / lte on strings and numbers, ordered pages. */
function fakeAdmin(tables: Record<string, Array<Record<string, unknown>>>) {
  return {
    from(view: string) {
      const preds: Array<(r: Record<string, unknown>) => boolean> = []
      const cmp = (a: unknown, b: unknown) => (typeof a === 'number' || typeof b === 'number' ? Number(a) - Number(b) : String(a ?? '') < String(b ?? '') ? -1 : String(a ?? '') > String(b ?? '') ? 1 : 0)
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (k: string, v: unknown) => { preds.push((r) => r[k] === v); return q },
        neq: (k: string, v: unknown) => { preds.push((r) => r[k] !== v); return q },
        is: () => q,
        in: (k: string, v: unknown[]) => { preds.push((r) => v.includes(r[k])); return q },
        gt: (k: string, v: unknown) => { preds.push((r) => r[k] !== null && r[k] !== undefined && cmp(r[k], v) > 0); return q },
        gte: (k: string, v: unknown) => { preds.push((r) => r[k] !== null && r[k] !== undefined && cmp(r[k], v) >= 0); return q },
        lte: (k: string, v: unknown) => { preds.push((r) => r[k] !== null && r[k] !== undefined && cmp(r[k], v) <= 0); return q },
        order: () => q,
        range: async (from: number, to: number) => ({ data: (tables[view] ?? []).filter((r) => preds.every((p) => p(r))).slice(from, to + 1), error: null }),
      }
      return q
    },
  }
}

const ORG = 'o1'
const ctx: ReportContext = { orgId: ORG, userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null }
const TZ = 'America/New_York'

describe('periods and running totals (pure)', () => {
  it('quarters and quarter points: Sunday–Saturday weeks cut to the quarter', () => {
    expect(quarterSpan('2026-12-22')).toEqual({ start: '2026-10-01', end: '2026-12-31' })
    expect(quarterSpan('2027-02-28')).toEqual({ start: '2027-01-01', end: '2027-03-31' })
    const pts = periodPoints('quarter', { start: '2026-10-01', end: '2026-12-31' })
    expect(pts[0]).toEqual({ end: '2026-10-03', label: 'Oct 1' })
    expect(pts[pts.length - 1]).toEqual({ end: '2026-12-31', label: 'Dec 27' })
    expect(periodPoints('week', { start: '2026-12-20', end: '2026-12-26' }).map((p) => p.label)).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])
  })

  it('running actual stops after today; the target accrues each month’s goal by day and runs to the end', () => {
    const daily = new Map([['2026-12-01', 100], ['2026-12-03', 50]])
    const s = buildSeries('month', { start: '2026-12-01', end: '2026-12-31' }, '2026-12-03', daily, new Map([['2026-12', 3100]]))
    expect(s.total).toBe(150)
    expect(s.actual.slice(0, 4)).toEqual([100, 100, 150, null])
    expect(s.target![0]).toBe(100)
    expect(s.target![30]).toBe(3100)
    expect(s.targetToDate).toBe(300)
    expect(paceLine(s)).toEqual({ text: 'Target $3,100 · 50% of target to date ($300)', tone: 'warn' })
  })

  it('no target unless every month the period touches has a goal (a half-set target would read as a miss)', () => {
    const week = { start: '2026-11-29', end: '2026-12-05' }
    expect(buildSeries('week', week, '2026-12-01', new Map(), new Map([['2026-12', 3100]])).target).toBeNull()
    expect(buildSeries('week', week, '2026-12-01', new Map(), null).targetTotal).toBeNull()
    const both = buildSeries('week', week, '2026-12-01', new Map(), new Map([['2026-11', 3000], ['2026-12', 3100]]))
    expect(both.targetTotal).toBe(700) // 2 Nov days × $100 + 5 Dec days × $100
    expect(paceLine(buildSeries('week', week, '2026-12-01', new Map(), null))).toBeNull()
  })
})

describe('company-day bucketing (by-day report)', () => {
  const admin = fakeAdmin({
    rpt_sales: [
      // November change: 00:30 EDT Nov 1 and 23:30 EST Nov 1 are both Nov 1; 00:30 EST Nov 2 is Nov 2.
      { org_id: ORG, contract_id: 'a', signed_at: '2026-11-01T04:30:00.000Z', amount: 10, closer_user_id: 'u' },
      { org_id: ORG, contract_id: 'b', signed_at: '2026-11-02T04:30:00.000Z', amount: 20, closer_user_id: 'u' },
      { org_id: ORG, contract_id: 'c', signed_at: '2026-11-02T05:30:00.000Z', amount: 40, closer_user_id: 'u' },
      // March change: 23:30 EST Mar 7 (Mar 8 04:30Z) is Mar 7; 23:30 EDT Mar 8 (Mar 9 03:30Z) is Mar 8.
      { org_id: ORG, contract_id: 'd', signed_at: '2026-03-08T04:30:00.000Z', amount: 1, closer_user_id: 'u' },
      { org_id: ORG, contract_id: 'e', signed_at: '2026-03-09T03:30:00.000Z', amount: 2, closer_user_id: 'u' },
      { org_id: 'other', contract_id: 'x', signed_at: '2026-11-01T15:00:00.000Z', amount: 999, closer_user_id: 'u' },
    ],
  })
  it('November: an evening sale after the clock goes back stays on its own day; other companies never count', async () => {
    const d = (await loadPerfDaily(admin as never, ctx, 'sold', { start: '2026-10-31', end: '2026-11-02' }, TZ)).daily
    expect(Object.fromEntries(d)).toEqual({ '2026-11-01': 30, '2026-11-02': 40 })
  })
  it('March: the day the clock goes forward', async () => {
    const d = (await loadPerfDaily(admin as never, ctx, 'sold', { start: '2026-03-07', end: '2026-03-08' }, TZ)).daily
    expect(Object.fromEntries(d)).toEqual({ '2026-03-07': 1, '2026-03-08': 2 })
  })
  it('a by-day report needs the company zone (never UTC days by accident)', async () => {
    await expect(runReport(admin as never, ctx, { dataset: 'sales', mode: 'summary', groupBy: '@day', metric: { kind: 'count' }, date: { preset: 'all' }, filters: [], sortDesc: true })).rejects.toThrow('time zone')
  })
})

describe('parity: each measure’s month total equals the existing card for the same month', () => {
  const now = new Date('2026-12-22T15:00:00Z')
  const win = dashboardWindow(now, TZ)
  const tables = {
    rpt_sales: [
      { org_id: ORG, contract_id: 's1', signed_at: '2026-12-01T05:00:00.000Z', amount: 12000, closer_user_id: 'u' }, // first instant of Dec (EST)
      { org_id: ORG, contract_id: 's2', signed_at: '2026-12-22T14:00:00.000Z', amount: 8000.55, closer_user_id: 'u' },
      { org_id: ORG, contract_id: 's3', signed_at: '2026-12-01T04:59:59.000Z', amount: 5, closer_user_id: 'u' }, // Nov 30 evening
      { org_id: ORG, contract_id: 's4', signed_at: '2026-11-03T15:00:00.000Z', amount: 700, closer_user_id: 'u' },
    ],
    rpt_revenue: [
      { org_id: ORG, revenue_id: 'r1', event_date: '2026-12-02', collected: 3000, billed: 0 },
      { org_id: ORG, revenue_id: 'r2', event_date: '2026-12-21', collected: -250, billed: 0 },
      { org_id: ORG, revenue_id: 'r3', event_date: '2026-11-30', collected: 900, billed: 0 },
    ],
    rpt_jobs: [
      { org_id: ORG, job_id: 'j1', sale_date: '2026-08-01', completed_at: '2026-12-05T17:00:00.000Z', status: 'complete', cost_total: 6000, profit_before_commission: 4000, sale_amount: 10000, salesperson_id: 'u' },
      { org_id: ORG, job_id: 'j2', sale_date: '2026-12-01', completed_at: '2026-12-10T17:00:00.000Z', status: 'complete', cost_total: 0, profit_before_commission: 9000, sale_amount: 9000, salesperson_id: 'u' }, // no cost: left out
      { org_id: ORG, job_id: 'j3', sale_date: '2026-12-01', completed_at: '2026-12-11T17:00:00.000Z', status: 'cancelled', cost_total: 100, profit_before_commission: -100, sale_amount: 0, salesperson_id: 'u' },
      { org_id: ORG, job_id: 'j4', sale_date: '2026-09-01', completed_at: '2026-10-20T17:00:00.000Z', status: 'complete', cost_total: 100, profit_before_commission: 900, sale_amount: 1000, salesperson_id: 'u' },
    ],
  }
  const admin = fakeAdmin(tables)
  const reportCard = (key: string, range: 'week' | 'month' = 'month') => {
    const src = dashboardCardByKey(key)!.source as { kind: 'report'; spec: ReportSpec }
    return runReport(admin as never, ctx, src.spec, { bounds: cardBounds(win, src.spec.dataset, range) }).then((r) => r.summary?.value ?? 0)
  }
  const roleCtx = (over: Partial<RoleCtx> = {}): RoleCtx => ({
    admin: admin as never, orgId: ORG, profile: { id: 'u1', org_id: ORG, role: 'admin' }, viewer: { userId: 'u1', audiences: new Set(['owner']), financials: true, ledSubIds: null },
    features: null, win, now, visitsToday: async () => [], plans: async () => ({ ready: true, plans: [] }) as never, unpaid: async () => null,
    runWeek: (s) => runReport(admin as never, ctx, s), runSpec: (s) => runReport(admin as never, ctx, s), runMonth: (s) => runReport(admin as never, ctx, s, { bounds: cardBounds(win, s.dataset, 'month') }),
    reportCtx: async () => ctx, lastWeekSoFar: () => ({ start: '', end: '' }), ...over,
  })

  const view = (period: 'week' | 'month' | 'quarter' | 'year', metric: 'sold' | 'collected' | 'profit', db: unknown = admin) => loadPerfView(db as never, { orgId: ORG, ctx, win, period, metric })
  /** The runner with a card's own spec over [start, end] in the card's bounds form (instants for timestamps, days for day columns). */
  const cardOver = async (key: string, span: { start: string; end: string }) => {
    const src = dashboardCardByKey(key)!.source as { kind: 'report'; spec: ReportSpec }
    const day = src.spec.dataset === 'revenue'
    const bounds = day ? span : { start: zonedInstant(span.start, '00:00', TZ).toISOString(), end: new Date(zonedInstant(addDaysYmd(span.end, 1), '00:00', TZ).getTime() - 1).toISOString() }
    return (await runReport(admin as never, ctx, src.spec, { bounds })).summary?.value ?? 0
  }

  it('the page reads only the first pick (Month, Revenue sold): one report read, no other measure', async () => {
    goals.clear()
    const seen: string[] = []
    const spy = { from: (v: string) => { seen.push(v); return admin.from(v) } }
    const perf = await loadFinancialPerformance(spy as never, { orgId: ORG, ctx, win, key: 'financial-performance', label: 'Financial performance' })
    expect(perf.initial).toMatchObject({ period: 'month', metric: 'sold', span: { start: '2026-12-01', end: '2026-12-31' } })
    expect(Array.from(new Set(seen))).toEqual(['rpt_sales'])
  })

  it('month: sold = Sold this month, collected = Collected this month, gross profit = Profit and margin', async () => {
    goals.clear()
    expect((await view('month', 'sold')).series!.total).toBe(await reportCard('dollars-sold-month'))
    expect((await view('month', 'sold')).series!.total).toBe(20000.55)
    expect((await view('month', 'collected')).series!.total).toBe(await reportCard('collected-month'))
    const profit = (await loadRoleCard(roleCtx(), dashboardCardByKey('profit-month')!, null)) as TileData
    expect((await view('month', 'profit')).series!.total).toBe(profit.value)
    expect((await view('month', 'sold')).series!.target).toBeNull()
  })

  it.each(['week', 'quarter', 'year'] as const)('%s: each measure equals the runner with the card’s own spec and bounds form over the same days', async (period) => {
    goals.clear()
    const span = rangeSpan(period, win.today)
    if (period === 'week') expect(span).toEqual({ start: win.from, end: win.weekEnd })
    expect((await view(period, 'sold')).series!.total).toBe(period === 'week' ? await reportCard('dollars-sold-week', 'week') : await cardOver('dollars-sold-month', span))
    expect((await view(period, 'collected')).series!.total).toBe(period === 'week' ? await reportCard('collected-week', 'week') : await cardOver('collected-month', span))
    // Profit: the Profit and margin spec (finished, not cancelled, some cost) over the same completion days.
    const profitSpec = PERF_SPECS.profit({ startIso: zonedInstant(span.start, '00:00', TZ).toISOString(), endIso: new Date(zonedInstant(addDaysYmd(span.end, 1), '00:00', TZ).getTime() - 1).toISOString() })
    const runner = (await runReport(admin as never, ctx, { ...profitSpec, groupBy: null })).summary?.value ?? 0
    expect((await view(period, 'profit')).series!.total).toBe(runner)
    if (period === 'year') {
      const y = await view('year', 'sold')
      expect(y.points.map((p) => p.label)).toEqual(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'])
      expect(y.series!.actual[10]).toBe(705)
      expect(runner).toBe(4900)
    }
  })

  it('the target is the monthly goal (sold only); a failed measure is “couldn’t load”, never $0; a capped read says so', async () => {
    goals.clear()
    goals.set('2026-12', 31000)
    const m = await view('month', 'sold')
    expect(m.series!.targetTotal).toBe(31000)
    expect(m.series!.targetToDate).toBe(22000)
    expect((await view('month', 'profit')).series!.target).toBeNull()
    const broken = { from: (v: string) => (v === 'rpt_revenue' ? { select: () => { throw new Error('down') } } : admin.from(v)) }
    expect((await view('month', 'collected', broken)).series).toBeNull()
    // The quarter and year touch months with no goal: no target there.
    expect((await view('quarter', 'sold')).series!.target).toBeNull()
    expect((await view('year', 'sold')).series!.target).toBeNull()
    expect(m.truncated).toBe(false)
    const many = fakeAdmin({ rpt_sales: Array.from({ length: 50001 }, (_, i) => ({ org_id: ORG, contract_id: `c${i}`, signed_at: '2026-12-02T15:00:00.000Z', amount: 1, closer_user_id: 'u' })) })
    expect((await view('month', 'sold', many)).truncated).toBe(true)
  })

  it('who may load it: reports:financials only; a work-category-limited person never; office sees their own report scope', async () => {
    const card = dashboardCardByKey('financial-performance') as DashboardCard
    expect(card.money).toBe('financials')
    expect(await loadRoleCard(roleCtx({ viewer: { userId: 'u1', audiences: new Set(['owner']), financials: false, ledSubIds: null } }), card, null)).toBeNull()
    expect(await loadRoleCard(roleCtx({ profile: { id: 'u1', org_id: ORG, role: 'operations', category_limit: ['x'] } as never }), card, null)).toBeNull()
    const narrowed = { ...ctx, scope: 'own' as const, scopedUserIds: ['u1'] }
    const viewerScope = jest.fn(async () => ctx)
    const p = (await loadRoleCard(roleCtx({ viewer: { userId: 'u1', audiences: new Set(['office']), financials: true, ledSubIds: null }, reportCtx: async () => narrowed, viewerReportCtx: viewerScope }), card, null)) as PerformanceData
    expect(viewerScope).toHaveBeenCalled()
    expect(p.initial.series!.total).toBe(20000.55)
    // A salesperson holding reports:financials still does not get company money here.
    expect(await loadRoleCard(roleCtx({ viewer: { userId: 'u1', audiences: new Set(['sales']), financials: true, ledSubIds: null } }), card, null)).toBeNull()
    // Only people who may change the goal get the "Set a target" link.
    expect(p.setTargetHref).toBe('/admin/goals')
    const rep = (await loadRoleCard(roleCtx({ profile: { id: 'u1', org_id: ORG, role: 'operations' } }), card, null)) as PerformanceData
    expect(rep.setTargetHref).toBeUndefined()
  })

  it('Operations pulse reads Today’s crews (no second query); a category-limited person never gets it', async () => {
    const card = dashboardCardByKey('operations-pulse') as DashboardCard
    loadTodaysCrews.mockResolvedValueOnce({ rows: [], total: 0, counts: { on_site: 0, scheduled: 0, needs_crew: 0, done: 0 } })
    expect(await loadRoleCard(roleCtx(), card, null)).toEqual({ kind: 'pulse', key: 'operations-pulse', label: 'Operations pulse', rows: [], total: 0, counts: { on_site: 0, scheduled: 0, needs_crew: 0, done: 0 } })
    expect(loadTodaysCrews.mock.calls[0][4]).toEqual({ timeZone: TZ })
    loadTodaysCrews.mockClear()
    expect(await loadRoleCard(roleCtx({ profile: { id: 'u1', org_id: ORG, role: 'operations', category_limit: ['x'] } as never }), card, null)).toBeNull()
    expect(loadTodaysCrews).not.toHaveBeenCalled()
  })
})
