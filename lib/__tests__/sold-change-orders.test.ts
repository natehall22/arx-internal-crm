/** @jest-environment node */
// "Sold" includes signed change orders (owner, Nathan 2026-12-22; migration 202612220700_rpt_sales_change_orders).
// A change order's rpt_sales row carries its signed delta on the day signed: it adds DOLLARS to every Sold total and never
// adds a sale to any count. The SQL side (which change orders get a row) is pinned by supabase/tests/sold_change_orders.test.sql.
import { readFileSync } from 'fs'
import { join } from 'path'

import { PERF_METRIC_LABEL, PERF_METRIC_NOTE } from '@/lib/financial-performance'
import { computeJobSaleTotals, loadSignedSaleInputs } from '@/lib/job-commission-base'
import { FORECAST_METRIC_LABELS } from '@/lib/goals-forecast-display'
import { summarizeSignedContracts } from '@/lib/morning-update-metrics'
import { DATASETS } from '@/lib/reporting/catalog'
import { fetchPeriodMetricRows, saleKeyOf, summarizePeriodRows } from '@/lib/reporting/period-metrics'
import { runReport, type ReportContext } from '@/lib/reporting/run'
import { CHANGE_ORDER_SALE_TYPE, isChangeOrderSaleRow } from '@/lib/reporting/sale-rows'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-a'
const REP = 'rep-1'
const OTHER = 'rep-2'
const SETTER = 'setter-1'
const opts = { setterLane: false, contactDispositionIdSet: new Set<string>() }

const agreement = (id: string, opp: string, at: string, amount: number, closer = REP, setter: string | null = SETTER) =>
  ({ org_id: ORG, contract_id: id, agreement_type: 'installation', opportunity_id: opp, closer_user_id: closer, closer: closer, setter_user_id: setter, signed_at: at, amount, is_soft_wash: false, is_change_order: false })
/** A signed change order as the view returns it: the deal's credit, the signed delta, the day the customer signed. */
const changeOrder = (id: string, opp: string, at: string, delta: number, closer = REP, setter: string | null = SETTER) =>
  ({ org_id: ORG, contract_id: id, agreement_type: CHANGE_ORDER_SALE_TYPE, opportunity_id: opp, closer_user_id: closer, closer: closer, setter_user_id: setter, signed_at: at, amount: delta, is_soft_wash: false, is_change_order: true })

const ctx: ReportContext = { orgId: ORG, userId: 'owner', scope: 'all', finance: true, canExport: true, scopedUserIds: null }
const OCT = { start: '2026-10-01T04:00:00.000Z', end: '2026-11-01T04:00:00.000Z' }
const NOV = { start: '2026-11-01T04:00:00.000Z', end: '2026-12-01T05:00:00.000Z' }
const DEC = { start: '2026-12-01T05:00:00.000Z', end: '2027-01-01T05:00:00.000Z' }

const ROWS = [
  agreement('c1', 'opp-1', '2026-10-10T15:00:00.000Z', 10000), // Oct sale
  changeOrder('co1', 'opp-1', '2026-12-02T15:00:00.000Z', 1500), // positive CO signed in a LATER month (Dec)
  agreement('c2', 'opp-2', '2026-11-05T15:00:00.000Z', 24658.32, OTHER, null), // Nov sale
  changeOrder('co2', 'opp-2', '2026-11-20T15:00:00.000Z', -58.32, OTHER, null), // negative CO, same month (the 26-0052 case)
  agreement('c3', 'opp-3', '2026-12-10T15:00:00.000Z', 20000), // Dec sale
]

async function sold(range: { start: string; end: string }, extra: Partial<{ groupBy: string; metric: { kind: 'count' } | { kind: 'sum'; column: string } | { kind: 'avg'; column: string } }> = {}) {
  const db = createFakeDb({ rpt_sales: ROWS })
  return runReport(db.client, ctx, { dataset: 'sales', mode: 'summary', groupBy: extra.groupBy ?? null, metric: extra.metric ?? { kind: 'sum', column: 'amount' }, date: { preset: 'all' }, filters: [] }, { bounds: range })
}

describe('Sold (the Sales report, every Sold card) includes signed change orders, in the month each is signed', () => {
  it('a positive CO signed in a later month counts in THAT month; the original month is unchanged', async () => {
    expect((await sold(OCT)).summary?.value).toBe(10000)
    expect((await sold(DEC)).summary?.value).toBe(21500) // Dec sale 20,000 + Oct deal's CO +1,500
  })

  it('a negative CO takes its delta off (26-0052: $24,658.32 sold, CO-001 to $24,600)', async () => {
    expect((await sold(NOV)).summary?.value).toBe(24600)
  })

  it('a CO is never a sale: counts (and an average\'s count) skip it', async () => {
    expect((await sold(DEC, { metric: { kind: 'count' } })).summary?.value).toBe(1) // only the Dec agreement
    expect((await sold(NOV, { metric: { kind: 'count' } })).summary?.value).toBe(1)
    const avg = await sold(NOV, { metric: { kind: 'avg', column: 'amount' } })
    expect(avg.rows[0]?.value).toBe(24600) // sold per sale: one sale, the CO adjusts its dollars
  })

  it('rep credit: the CO\'s dollars go to the deal\'s closer; a rep whose only row is a CO is not in a count board', async () => {
    const dec = await sold(DEC, { groupBy: 'closer_user_id' })
    expect(dec.rows.find((r) => r.group === REP)?.value).toBe(21500)
    const nov = await sold(NOV, { groupBy: 'closer_user_id' })
    expect(nov.rows.find((r) => r.group === OTHER)?.value).toBe(24600)
    // A month where REP's only row is a CO: in the dollars board (+1,500), not in the count board.
    const onlyCo = { start: '2026-12-01T05:00:00.000Z', end: '2026-12-05T05:00:00.000Z' }
    expect((await sold(onlyCo, { groupBy: 'closer_user_id' })).rows).toEqual([expect.objectContaining({ group: REP, value: 1500, rows: 0 })])
    const counted = await sold(onlyCo, { groupBy: 'closer_user_id', metric: { kind: 'count' } })
    expect(counted.rows).toEqual([])
    expect(counted.summary?.value).toBe(0)
  })

  it('rows mode lists the CO as its own line (Type change_order, "Change order" Yes) so the total can be checked', async () => {
    const db = createFakeDb({ rpt_sales: ROWS })
    const r = await runReport(db.client, ctx, { dataset: 'sales', mode: 'rows', groupBy: null, metric: { kind: 'count' }, date: { preset: 'all' }, filters: [] }, { bounds: DEC })
    expect(r.rows.map((x) => [x.agreement_type, x.amount, x.is_change_order])).toEqual(expect.arrayContaining([['change_order', 1500, true], ['installation', 20000, false]]))
  })

  it('a company with no change orders (Precision, or ARX before the migration) is unchanged', async () => {
    const db = createFakeDb({ rpt_sales: [agreement('c1', 'opp-1', '2026-12-10T15:00:00.000Z', 900), agreement('c2', 'opp-2', '2026-12-11T15:00:00.000Z', 100)] })
    const sum = await runReport(db.client, ctx, { dataset: 'sales', mode: 'summary', groupBy: null, metric: { kind: 'sum', column: 'amount' }, date: { preset: 'all' }, filters: [] }, { bounds: DEC })
    const count = await runReport(db.client, ctx, { dataset: 'sales', mode: 'summary', groupBy: null, metric: { kind: 'count' }, date: { preset: 'all' }, filters: [] }, { bounds: DEC })
    expect([sum.summary?.value, count.summary?.value]).toEqual([1000, 2])
  })

  it('before the migration (no is_change_order column) the report reads without it and warns loudly, once', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    const selects: string[] = []
    const q: Record<string, any> = {}
    for (const m of ['eq', 'in', 'gte', 'lte', 'gt', 'neq', 'ilike', 'order']) q[m] = () => q
    q.select = (cols: string) => { selects.push(cols); return q }
    q.range = async () => selects.at(-1)!.includes('is_change_order')
      ? { data: null, error: { code: '42703', message: 'column rpt_sales.is_change_order does not exist' } }
      : { data: [agreement('c1', 'opp-1', '2026-12-10T15:00:00.000Z', 900)], error: null }
    const spec = { dataset: 'sales' as const, mode: 'summary' as const, groupBy: null, metric: { kind: 'sum' as const, column: 'amount' }, date: { preset: 'all' as const }, filters: [] }
    const r = await runReport({ from: () => q } as any, ctx, spec, { bounds: DEC })
    expect(r.summary?.value).toBe(900)
    expect(selects[1]).not.toContain('is_change_order')
    await runReport({ from: () => q } as any, ctx, spec, { bounds: DEC })
    const warnings = err.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('202612220700_rpt_sales_change_orders'))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/MIGRATION NOT APPLIED.*Sold does not include signed change orders yet/)
    err.mockRestore()
  })
})

describe('every count of sales skips change orders (boards, rankings, goals in sales, contests, heats, morning update)', () => {
  it('saleKeyOf: a CO row is never a sale', () => {
    expect(saleKeyOf(changeOrder('co1', 'opp-1', '2026-12-02T15:00:00.000Z', 1500))).toBeNull()
    expect(isChangeOrderSaleRow({ agreement_type: 'change_order' })).toBe(true)
    expect(isChangeOrderSaleRow({ agreement_type: 'installation' })).toBe(false)
  })

  it('a CO signed in a later month does not make the old deal a new sale in that month (period boards)', async () => {
    const db = createFakeDb({ orgs: [{ id: ORG, settings: {} }], rpt_sales: ROWS })
    const rows = await fetchPeriodMetricRows(db.client, { orgId: ORG, startIso: DEC.start, endIso: DEC.end })
    expect(summarizePeriodRows(rows, null, opts).sales).toBe(1) // opp-3 only, not opp-1 from its December CO
    expect(summarizePeriodRows(rows, new Set([SETTER]), { ...opts, setterLane: true }).sales).toBe(1)
  })

  it('morning update: revenue includes the CO, the sales count does not', () => {
    const rows = [
      { id: 'c3', opportunity_id: 'opp-3', agreement_type: 'installation', project_cost: 20000 },
      { id: 'co1', opportunity_id: 'opp-1', agreement_type: 'change_order', project_cost: 1500 },
      { id: 'co2', opportunity_id: 'opp-2', agreement_type: 'change_order', project_cost: -58.32 },
    ]
    expect(summarizeSignedContracts(rows)).toEqual({ salesCount: 1, revenue: 21441.68 })
  })

  it('the goals scorecard and forecast count agreements only and add CO dollars to revenue', () => {
    const src = readFileSync(join(process.cwd(), 'lib/goals-scorecard.ts'), 'utf8')
    expect(src).toMatch(/const contracts = saleRows\.filter\(\(c\) => !isChangeOrderSaleRow\(c\)\)/)
    expect(src).toMatch(/const revenueSigned = saleRows\.reduce/)
    expect(src).toMatch(/if \(!isChangeOrderSaleRow\(sale\)\) row\.sales \+= 1/)
    expect(readFileSync(join(process.cwd(), 'lib/goals-forecast.ts'), 'utf8')).toMatch(/history\.changeOrders \?\? \[\]/)
  })
})

describe('labels and the catalog', () => {
  it('Today\'s panel says "Sold" and what it includes', () => {
    expect(PERF_METRIC_LABEL.sold).toBe('Sold')
    expect(PERF_METRIC_NOTE.sold).toMatch(/signed change orders/)
  })

  it('the Sales dataset treats change orders as dollar adjustments and offers the "Change order" field once migrated', () => {
    expect(DATASETS.sales.adjustment).toEqual({ column: 'agreement_type', value: 'change_order', flagColumn: 'is_change_order' })
    expect(DATASETS.sales.columns.find((c) => c.key === 'is_change_order')).toMatchObject({ type: 'bool', pendingMigration: '202612220700_rpt_sales_change_orders' })
  })

  it('the migration keeps the view additive (CREATE OR REPLACE, same security, grants closed) and ships an exact rollback', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202612220700_rpt_sales_change_orders.sql'), 'utf8')
    expect(sql).toMatch(/CREATE OR REPLACE VIEW public\.rpt_sales WITH \(security_invoker = true\) AS/)
    expect(sql).toMatch(/REVOKE ALL ON public\.rpt_sales FROM anon, authenticated;/)
    expect(sql).toMatch(/WHERE co\.status = 'completed'/)
    expect(sql).toMatch(/pj\.status::text <> 'cancelled'/)
    const rollback = readFileSync(join(process.cwd(), 'supabase/data-fixes/2026-12-22_rpt_sales_change_orders_ROLLBACK.sql'), 'utf8')
    const body = rollback.slice(rollback.indexOf('BEGIN;'))
    expect(body).not.toMatch(/'change_order'|is_change_order/)
    expect(rollback).toMatch(/DROP VIEW public\.rpt_sales;/)
  })
})

describe('ONE signed change order (KR-134): the commission base reads rpt_signed_change_orders, with the same answer before and after', () => {
  const job = { id: 'job-1', project_id: 'proj-1', linked_proposal_id: null, accepted_proposal_id: null }
  const cos = [
    { id: 'co1', org_id: ORG, job_id: 'job-1', project_id: 'proj-1', status: 'completed', original_amount: 10000, updated_total: 11500, is_commissionable: true, created_at: '2026-12-01T12:00:00Z' },
    { id: 'co2', org_id: ORG, job_id: null, project_id: 'proj-1', status: 'completed', original_amount: 11500, updated_total: 11000, is_commissionable: false, created_at: '2026-12-03T12:00:00Z' },
    { id: 'co3', org_id: ORG, job_id: 'job-1', project_id: 'proj-1', status: 'voided', original_amount: 11000, updated_total: 30000, is_commissionable: true, created_at: '2026-12-04T12:00:00Z' },
    { id: 'co4', org_id: 'org-b', job_id: 'job-1', project_id: 'proj-1', status: 'completed', original_amount: 1, updated_total: 9, is_commissionable: true, created_at: '2026-12-05T12:00:00Z' },
  ]
  // The view as the migration defines it: completed only, delta, signed day.
  const view = cos.filter((c) => c.status === 'completed').map(({ status: _s, ...c }) => ({ ...c, delta: c.updated_total - c.original_amount, signed_at: c.created_at }))
  const seed = { projects: [{ id: 'proj-1', org_id: ORG, opportunity_id: 'opp-1' }], order_form_contracts: [{ id: 'c1', org_id: ORG, opportunity_id: 'opp-1', status: 'completed', agreement_type: 'installation', project_cost: 10000, proposal_id: null }], job_change_orders: cos }

  it('before the migration (view missing) and after (view present) the inputs and totals are identical', async () => {
    const before = await loadSignedSaleInputs(createFakeDb(seed).client, ORG, job as never)
    const after = await loadSignedSaleInputs(createFakeDb({ ...seed, rpt_signed_change_orders: view }).client, ORG, job as never)
    if ('error' in before || 'error' in after) throw new Error('read failed')
    const ids = (x: typeof before) => x.changeOrders.map((c) => c.id).sort()
    expect(ids(before)).toEqual(['co1', 'co2'])
    expect(ids(after)).toEqual(ids(before))
    const t = (x: typeof before) => computeJobSaleTotals({ contracts: x.contracts, changeOrders: x.changeOrders, salesTax: x.salesTax })
    expect(t(after)).toEqual(t(before))
    expect(t(after)).toMatchObject({ ok: true, saleAmount: 11000 })
  })

  it('reads the view first, and job_change_orders only on "relation does not exist"', async () => {
    const tables: string[] = []
    const db = createFakeDb({ ...seed, rpt_signed_change_orders: view }, { onSelect: (table) => tables.push(table) })
    await loadSignedSaleInputs(db.client, ORG, job as never)
    expect(tables).toContain('rpt_signed_change_orders')
    expect(tables).not.toContain('job_change_orders')
  })

  it('goal screens say "Sold" too', () => {
    expect(FORECAST_METRIC_LABELS.revenueSigned).toBe('Sold')
    expect(readFileSync(join(process.cwd(), 'lib/goals-scorecard.ts'), 'utf8')).not.toMatch(/Revenue \(signed\)/)
  })
})
