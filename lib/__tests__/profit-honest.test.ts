/** Costs nobody has entered are not zero: the one rule (lib/job-cost-state.ts) and every report figure made from it. */
import { loadBuilderAccountIds } from '@/lib/builder-accounts'
import { collectionInvoiceFields, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { WORK_GROUPS, jobGroup } from '@/lib/ops-groups'
import { INDUSTRY_PROFILES } from '@/lib/industry-profiles'
import { jobCostState, costsEntered, COST_STATE_LABEL } from '@/lib/job-cost-state'
import { computeProfitTotals, profitTicker, profitTiles, type ProfitRow } from '@/lib/job-profit-tiles'
import { offeredTemplates } from '@/lib/reporting/offered'
import { parseSpec, type ReportSpec } from '@/lib/reporting/report-spec'
import { ReportAccessError, resultToCsv, runReport, visibleColumns, withBuilders, type ReportContext } from '@/lib/reporting/run'
import { DATASETS } from '@/lib/reporting/catalog'
import { REPORT_TEMPLATES, templateByKey } from '@/lib/reporting/templates'

type Row = Record<string, unknown>
/** Enough of PostgREST for the runner and the invoice facts loader: real filters, so a missing org fence would show. */
function db(tables: Record<string, Row[]>) {
  const seen: string[] = []
  const from = (t: string) => {
    seen.push(t)
    const preds: Array<(r: Row) => boolean> = []
    const get = () => (tables[t] ?? []).filter((r) => preds.every((p) => p(r))).map((r) => ({ ...r }))
    const q: any = {
      select: () => q, order: () => q, limit: () => q, or: () => q,
      eq: (k: string, v: unknown) => { preds.push((r) => r[k] === v); return q },
      neq: (k: string, v: unknown) => { preds.push((r) => r[k] !== v); return q },
      is: (k: string, v: unknown) => { preds.push((r) => (r[k] ?? null) === v); return q },
      in: (k: string, v: unknown[]) => { preds.push((r) => v.includes(r[k])); return q },
      gte: (k: string, v: string) => { preds.push((r) => String(r[k]) >= v); return q },
      lte: (k: string, v: string) => { preds.push((r) => String(r[k]) <= v); return q },
      not: (k: string) => { preds.push((r) => (r[k] ?? null) !== null); return q },
      gt: (k: string, v: number) => { preds.push((r) => Number(r[k]) > v); return q },
      range: async (a: number, b: number) => ({ data: get().slice(a, b + 1), error: null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: get(), error: null }).then(ok),
    }
    return q
  }
  return { client: { from } as any, seen }
}
const ctx = (over: Partial<ReportContext> = {}): ReportContext => ({ orgId: 'o1', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null, ...over })
/** A row as rpt_jobs gives it: the view's own profit is sale - cost, so a job with no costs reads as pure profit there. */
const job = (id: string, customer: string, status: string, sale: number, cost: number, over: Row = {}): Row => ({
  org_id: 'o1', job_id: id, job_number: `26-${id}`, customer, status, sale_date: '2026-11-10', completed_at: status === 'collected' || status === 'complete' ? '2026-12-01T12:00:00Z' : null,
  sale_amount: status === 'cancelled' ? 0 : sale, dealer_fee: 0, cost_total: cost, profit_before_commission: status === 'cancelled' ? 0 : sale - cost, balance_due: 0, salesperson_id: 'u1', ...over,
})
const JOBS = [
  job('0001', 'Sandhill Creek', 'scheduled', 5200, 0, { balance_due: 5200 }),
  job('0002', 'Sandhill Creek', 'sold', 7400, 0, { balance_due: 7400 }),
  job('0003', 'Oak Homes', 'collected', 10000, 6000),
  job('0004', 'Oak Homes', 'in_progress', 8000, 1000, { balance_due: 8000 }),
  job('0005', 'Oak Homes', 'complete', 4000, 0, { balance_due: 4000 }),
  job('0006', 'Oak Homes', 'cancelled', 9000, 500),
  // Financed, nothing spent yet: the lender fee alone is not a job cost.
  job('0007', 'Pat Lee', 'sold', 20000, 2000, { dealer_fee: 2000 }),
  { ...job('9999', 'Other Company', 'collected', 99999, 1), org_id: 'o2' },
]
const run = (spec: Partial<ReportSpec> | string, tables: Record<string, Row[]> = { rpt_jobs: JOBS }, c = ctx()) => {
  const p = parseSpec(typeof spec === 'string' ? { ...templateByKey(spec)!.spec, date: { preset: 'all' } } : { date: { preset: 'all' }, dataset: 'jobs', ...spec })
  if (!p.ok) throw new Error(p.error)
  return runReport(db(tables).client, c, p.spec)
}

describe('the one rule', () => {
  it.each([
    ['sold', 0, 100, 'no_costs'], ['complete', 0, 100, 'no_costs'], ['complete', null, 100, 'no_costs'], ['in_progress', 40, 100, 'running'], ['on_hold', 40, 100, 'running'],
    ['complete', 40, 100, 'finished'], ['collected', 40, 100, 'finished'], ['in_progress', 40, 0, 'no_price'], ['cancelled', 40, 100, 'cancelled'], ['cancelled', 0, 0, 'cancelled'],
  ] as const)('%s, costs %s, price %s: %s', (status, costs, price, want) => expect(jobCostState({ status, costs, price })).toBe(want))
  it('a $0 line is a cost with no amount yet; a credit is a cost', () => {
    expect(costsEntered(0)).toBe(false)
    expect(costsEntered(0.004)).toBe(false)
    expect(costsEntered(-25)).toBe(true)
  })
})

describe('Profit by job', () => {
  it('no costs = no profit, not in the total, last in the list; finished and running apart; cancelled left out', async () => {
    const r = await run('profit-by-job')
    expect(r.rows.map((x) => [x.group, x.customer, x.value, x.sum_profit_so_far, x.sum_cost_total, x.cost_state])).toEqual([
      ['26-0003', 'Oak Homes', 4000, null, 6000, 'Finished'],
      ['26-0004', 'Oak Homes', null, 7000, 1000, 'Still running'],
      ['26-0007', 'Pat Lee', null, null, 2000, 'Costs not entered'],
      ['26-0002', 'Sandhill Creek', null, null, null, 'Costs not entered'],
      ['26-0001', 'Sandhill Creek', null, null, null, 'Costs not entered'],
      ['26-0005', 'Oak Homes', null, null, null, 'Costs not entered'],
    ])
    expect(r.summary).toEqual({ label: 'Total Profit before commission', value: 4000 })
    expect(r.note).toBe('6 jobs, 4 without costs yet ($36,600 sold). Those jobs are left out of profit and margin. Costs include $2,000 of lender fees on jobs without costs yet. 1 still running: that is profit so far, not final. 1 cancelled job with $500 of costs is not included.')
  })
  it('the file says the same: blanks, the status and the same line', async () => {
    const csv = resultToCsv(await run('profit-by-job'))
    expect(csv.split('\n')[0]).toBe('Job #,Customer,Total Profit before commission,Total Profit before commission so far,Total Sold,Total cost,Cost status,Jobs')
    expect(csv).toContain('26-0001,Sandhill Creek,,,5200,,Costs not entered,1')
    expect(csv).toContain('6 jobs, 4 without costs yet')
    expect(csv).not.toContain('Other Company')
  })
  it('nothing costed at all: no total, never $0', async () => {
    const r = await run('profit-by-job', { rpt_jobs: JOBS.slice(0, 2) })
    expect(r.summary).toBeNull()
    expect(r.rows.every((x) => x.value === null)).toBe(true)
  })
  it('a report saved before this change shows profit so far on its own, and an average leaves unknown jobs out', async () => {
    const old = await run({ groupBy: 'salesperson', metric: { kind: 'sum', column: 'profit_before_commission' } })
    expect(old.rows[0]).toMatchObject({ value: 4000, sum_profit_so_far: 7000 })
    const avg = await run({ groupBy: null, metric: { kind: 'avg', column: 'profit_before_commission' } })
    expect(avg.rows[0].value).toBe(4000)
  })
  it('a list keeps blanks, the status, and opens the job', async () => {
    const r = await run({ mode: 'rows', filters: [{ column: 'customer', op: 'eq', value: 'Sandhill Creek' }] })
    expect(r.rows[0]).toMatchObject({ cost_total: null, profit_before_commission: null, profit_so_far: null, cost_state: 'Costs not entered', job_id: '0001' })
    expect(r.columns.map((c) => c.key)).not.toEqual(expect.arrayContaining(['no_costs']))
    expect(resultToCsv(r)).not.toContain('job_id')
  })
  it('filters on cost and profit read the honest figures', async () => {
    const f = async (column: string, op: string, value: string | number) => (await run({ metric: { kind: 'count' }, filters: [{ column, op, value }] as never })).rows[0]?.value ?? 0
    expect(await f('profit_before_commission', 'gt', 0)).toBe(1)
    expect(await f('cost_total', 'eq', '')).toBe(3)
    expect(await f('cost_state', 'eq', COST_STATE_LABEL.running)).toBe(1)
  })
})

describe('Profit by customer', () => {
  it('jobs, sold, costs, profit, margin, still owed, without costs; margin on finished jobs only', async () => {
    const r = await run('profit-by-customer')
    const by = Object.fromEntries(r.rows.map((x) => [x.group, x]))
    expect(by['Oak Homes']).toMatchObject({ rows: 3, value: 22000, sum_cost_total: 7000, sum_profit_before_commission: 4000, sum_profit_so_far: 7000, sum_balance_due: 12000, sum_no_costs: 1, ratio_margin: 40 })
    expect(by['Sandhill Creek']).toMatchObject({ rows: 2, value: 12600, sum_cost_total: null, sum_profit_before_commission: null, sum_balance_due: 12600, sum_no_costs: 2, ratio_margin: null })
    // Sold, less the jobs without costs, less costs = profit + profit so far.
    expect(22000 - 4000 - 7000).toBe(4000 + 7000)
    expect(r.summary!.value).toBe(54600)
  })
  it('needs reports:financials, and a closer only ever gets their own jobs', async () => {
    await expect(run('profit-by-customer', undefined, ctx({ finance: false }))).rejects.toBeInstanceOf(ReportAccessError)
    await expect(run('profit-by-customer', undefined, ctx({ finance: false, scope: 'own', scopedUserIds: ['u1'] }))).rejects.toBeInstanceOf(ReportAccessError)
    const own = await run('profit-by-customer', { rpt_jobs: [...JOBS, job('0008', 'Theirs', 'collected', 100, 10, { salesperson_id: 'u2' })] }, ctx({ scope: 'own', scopedUserIds: ['u1'], ownRecordsOnly: true }))
    expect(own.rows.map((x) => x.group)).not.toContain('Theirs')
    expect(visibleColumns(ctx({ finance: false, scope: 'own' }), DATASETS.jobs).map((c) => c.key)).not.toEqual(expect.arrayContaining(['cost_state']))
  })
  it('every company has Profit by customer; Profit by builder only one with builder accounts', () => {
    const keys = (over: Partial<ReportContext>, starterReports: readonly string[] | null = null) => offeredTemplates(ctx({ starterReports, ...over })).map((x) => x.key)
    expect(keys({ builders: true }, INDUSTRY_PROFILES.lawn_landscape.starterReports)).toEqual(expect.arrayContaining(['profit-by-builder', 'profit-by-customer']))
    for (const over of [{}, { builders: false }]) {
      expect(keys(over)).toContain('profit-by-customer')
      expect(keys(over)).not.toContain('profit-by-builder')
    }
    expect(keys({ finance: false, builders: true })).not.toEqual(expect.arrayContaining(['profit-by-builder']))
    // Development, lot and builder columns only where there are builders.
    expect(visibleColumns(ctx(), DATASETS.jobs).map((c) => c.key)).not.toContain('development')
    expect(visibleColumns(ctx({ builders: true }), DATASETS.jobs).map((c) => c.key)).toEqual(expect.arrayContaining(['development', 'lot', 'is_builder']))
  })
})

describe('jobs billed outside a contract', () => {
  const tables = {
    rpt_jobs: [
      job('h1', 'Hourly billed', 'collected', 0, 2266), job('h2', 'Hourly unbilled', 'in_progress', 0, 2266),
      job('l1', 'Lot extras', 'complete', 1000, 600), job('l2', 'Lot no price', 'complete', 0, 300), job('c1', 'Change order', 'collected', 11500, 7000),
    ],
    production_jobs: [
      { id: 'h1', billing_mode: 'time_materials', property_id: null, sale_amount: null }, { id: 'h2', billing_mode: 'time_materials', property_id: null, sale_amount: null },
      { id: 'l1', billing_mode: null, property_id: 'p1', sale_amount: 1000 }, { id: 'l2', billing_mode: null, property_id: 'p1', sale_amount: null },
    ],
    properties: [{ id: 'p1', community: 'Oak Ridge' }],
    job_invoices: [
      { id: 'i1', job_id: 'h1', status: 'paid', total_cents: 535000, tax_cents: 35000 }, { id: 'i0', job_id: 'h2', status: 'draft', total_cents: 900000, tax_cents: 0 },
      { id: 'i2', job_id: 'l1', status: 'sent', total_cents: 25000, tax_cents: 0 }, { id: 'i3', job_id: 'l2', status: 'sent', total_cents: 80000, tax_cents: 0 },
    ],
    lot_work_lines: [{ org_id: 'o1', id: 'w1', job_id: 'l1', invoice_id: 'i2', removed_at: null }, { org_id: 'o1', id: 'w2', job_id: 'l2', invoice_id: 'i3', removed_at: null }],
  }
  it('price = what was billed (tax out), lot extras on top; costs with nothing billed are no loss, they are "no price yet"; a change order is in the sale amount', async () => {
    const r = await run('profit-by-customer', tables)
    const by = Object.fromEntries(r.rows.map((x) => [x.group, [x.value, x.sum_profit_before_commission, x.sum_profit_so_far]]))
    expect(by).toEqual({ 'Hourly billed': [5000, 2734, null], 'Hourly unbilled': [0, null, null], 'Lot extras': [1250, 650, null], 'Lot no price': [800, 500, null], 'Change order': [11500, 4500, null] })
    expect(r.note).toContain('1 with costs but no price yet ($2,266 spent)')
  })
  it('the plain Sale amount total is untouched', async () => {
    expect((await run({ metric: { kind: 'sum', column: 'sale_amount' } }, tables)).summary!.value).toBe(12500)
  })
})

it('a report by job number from another dataset names the customer too', async () => {
  const r = await run({ dataset: 'job_costs', groupBy: 'job_number', metric: { kind: 'sum', column: 'amount' } }, { rpt_jobs: JOBS, rpt_job_costs: [{ org_id: 'o1', cost_line_id: 'x', job_number: '26-0003', amount: 6000, incurred_on: '2026-11-01' }] })
  expect(r.rows[0]).toMatchObject({ group: '26-0003', customer: 'Oak Homes', value: 6000 })
})

it('Profit by division says when jobs in its dates have no costs yet', async () => {
  const pnl = [{ org_id: 'o1', pnl_id: 'a', entry_date: '2026-11-10', division: 'Lawn', revenue: 100, cost: 0, profit: 100, sort_key: '1' }]
  expect((await run('profit-by-division', { rpt_jobs: JOBS, rpt_division_pnl: pnl })).note).toBe('4 of 6 jobs sold in these dates have no costs entered yet ($36,600 sold), so profit here reads high.')
  expect((await run('profit-by-division', { rpt_jobs: [JOBS[2]], rpt_division_pnl: pnl })).note).toBeUndefined()
})

describe('builder accounts and their lots', () => {
  const cust = (id: string, name: string, category: string | null = null) => ({ org_id: 'o1', id, name, category })
  const prop = (id: string, customer_id: string, community: string | null, lot: string | null = null) => ({ org_id: 'o1', id, customer_id, community, lot, active: true })
  const tables = {
    customers: [cust('c1', 'Sandhill Creek'), cust('c2', 'Oak Homes', 'new_build'), cust('c3', 'Pat Lee'), { ...cust('c9', 'Elsewhere', 'new_build'), org_id: 'o2' }],
    // Two lots make Sandhill a builder with no category set; one typed subdivision does not make Pat Lee one.
    properties: [prop('p1', 'c1', 'Legacy Oaks', '14'), prop('p2', 'c1', 'Misting Springs', '2'), prop('p3', 'c3', 'Legacy Oaks'), prop('p4', 'c2', null)],
    production_jobs: [['0001', 'c1', 'p1'], ['0002', 'c1', 'p2'], ['0003', 'c2', 'p4'], ['0004', 'c2', null], ['0005', 'c2', null], ['0006', 'c2', null], ['0007', 'c3', 'p3']].map(([id, customer_id, property_id]) => ({ org_id: 'o1', id, customer_id, property_id })),
    rpt_jobs: JOBS,
  }
  it('who is a builder account', async () => {
    expect(Array.from(await loadBuilderAccountIds(db(tables).client, 'o1')).sort()).toEqual(['c1', 'c2'])
    expect((await withBuilders(db(tables).client, ctx())).builders).toBe(true)
    expect((await withBuilders(db({}).client, ctx())).builders).toBe(false)
  })
  it('lists builders only, and says how many developments each has', async () => {
    const r = await run('profit-by-builder', tables)
    expect(r.columns[0].label).toBe('Builder')
    expect(r.rows.map((x) => [x.group, x.rows, x.developments])).toEqual([['Oak Homes', 3, 0], ['Sandhill Creek', 2, 2]])
  })
  it('a builder opens to developments, a development to its jobs with their lots', async () => {
    const mine = { column: 'customer', op: 'eq', value: 'Sandhill Creek' } as const
    const devs = await run({ ...templateByKey('profit-by-builder')!.spec, groupBy: 'development', filters: [mine] } as never, tables)
    expect(devs.rows.map((x) => [x.group, x.value])).toEqual([['Misting Springs', 7400], ['Legacy Oaks', 5200]])
    const jobs = await run({ mode: 'rows', filters: [mine, { column: 'development', op: 'eq', value: 'Legacy Oaks' }] }, tables, ctx({ builders: true }))
    expect(jobs.rows).toEqual([expect.objectContaining({ job_id: '0001', development: 'Legacy Oaks', lot: '14', is_builder: true })])
  })
})

it('the jobs without costs can be opened: the counts are exactly those jobs', async () => {
  const r = await run('profit-by-customer')
  expect(r.missing).toEqual([{ state: 'Costs not entered', count: 4 }])
  const list = await run({ mode: 'rows', filters: [{ column: 'status', op: 'neq', value: 'cancelled' }, { column: 'cost_state', op: 'eq', value: 'Costs not entered' }] })
  expect(list.rows.map((x) => x.job_id).sort()).toEqual(['0001', '0002', '0005', '0007'])
})

describe('Jobs by status counts by the Jobs board’s own groups', () => {
  const extra = { scheduled_date: null, materials_status: 'not_ordered' }
  const jobs = [
    job('a', 'A', 'sold', 100, 0, extra), job('b', 'B', 'sold', 100, 0, { ...extra, scheduled_date: '2026-12-30' }), job('c', 'C', 'materials', 100, 0, { ...extra, scheduled_date: '2026-12-31' }),
    job('d', 'D', 'scheduled', 100, 0, { ...extra, scheduled_date: '2026-12-28' }), job('e', 'E', 'in_progress', 100, 0, extra), job('f', 'F', 'complete', 100, 0, extra),
    job('g', 'G', 'complete', 0, 0, extra), job('h', 'H', 'collected', 100, 0, extra), job('i', 'I', 'on_hold', 100, 0, extra), job('j', 'J', 'on_hold', 100, 0, { ...extra, scheduled_date: '2026-12-28' }), job('k', 'K', 'cancelled', 100, 0, extra),
    job('t', 'T', 'complete', 0, 0, extra),
  ]
  const tables = { rpt_jobs: jobs, production_jobs: jobs.map((j) => ({ id: j.job_id, org_id: 'o1', started_at: j.job_id === 'i' ? '2026-12-01T12:00:00Z' : null, billing_mode: j.job_id === 't' ? 'time_materials' : null, sale_amount: j.sale_amount || null })), job_invoices: [{ id: 'x', job_id: 't', status: 'sent', total_cents: 5000, tax_cents: 0 }] }
  it('a sold job with a date is Scheduled, a paused one is where it goes back to, and nothing is dropped', async () => {
    const r = await run('jobs-by-status', tables, ctx({ finance: false }))
    expect(Object.fromEntries(r.rows.map((x) => [x.group, x.value]))).toEqual({ 'Sold / To schedule': 1, Scheduled: 4, 'In progress': 2, 'To collect': 2, Done: 2, Cancelled: 1 })
    const list = await run({ mode: 'rows', filters: [{ column: 'stage', op: 'eq', value: 'Scheduled' }] }, tables, ctx({ finance: false }))
    expect(list.rows.map((x) => x.job_id).sort()).toEqual(['b', 'c', 'd', 'j'])
  })
  it('the same groups as the board, job by job', async () => {
    const list = await run({ mode: 'rows' }, tables)
    const facts = await loadJobInvoiceFacts(db(tables).client, ['g', 't'])
    for (const j of tables.rpt_jobs) {
      const own = tables.production_jobs.find((p) => p.id === j.job_id)!
      const key = jobGroup({ ...j, sale_amount: own.sale_amount, started_at: own.started_at, tm_invoiced_cents: collectionInvoiceFields(facts.get(String(j.job_id))).timeAndMaterialsInvoicedCents } as never, true)
      expect([j.job_id, list.rows.find((x) => x.job_id === j.job_id)!.stage]).toEqual([j.job_id, WORK_GROUPS.find((g) => g.key === key)?.label ?? 'Cancelled'])
    }
  })
})

it('Profit by division, team or region scope: the button counts exactly the jobs it opens', async () => {
  const jobs = [...JOBS, job('0008', 'Team B', 'sold', 900, 0, { salesperson_id: 'u2' })]
  const tables = { rpt_jobs: jobs, rpt_division_pnl: [{ org_id: 'o1', pnl_id: 'a', entry_date: '2026-11-10', division: 'Lawn', revenue: 100, cost: 0, profit: 100, sort_key: '1' }] }
  for (const [scopedUserIds, n, words] of [[null, 5, ''], [['u2'], 1, ' 1 of them is in your team’s jobs.'], [['u1', 'u2'], 5, ''], [['u3'], 0, ' None of them are in your team’s jobs.']] as const) {
    const c = ctx(scopedUserIds ? { scope: 'team', scopedUserIds: [...scopedUserIds] } : {})
    const r = await run('profit-by-division', tables, c)
    const opened = await run({ mode: 'rows', filters: [{ column: 'status', op: 'neq', value: 'cancelled' }, { column: 'cost_state', op: 'eq', value: 'Costs not entered' }] }, tables, c)
    expect(r.missing?.[0]?.count ?? 0).toBe(n)
    expect(opened.rows).toHaveLength(n)
    expect(r.note).toBe(`5 of 7 jobs sold in these dates have no costs entered yet ($37,500 sold), so profit here reads high.${words}`)
  }
})

it('no report says sales tax is left out of a signed price', () => {
  for (const t of REPORT_TEMPLATES.filter((x) => x.key.startsWith('profit-by-'))) expect([t.key, t.blurb.includes('Includes sales tax charged in the price')]).toEqual([t.key, true])
  for (const text of [...REPORT_TEMPLATES.map((t) => t.blurb), ...Object.values(DATASETS).map((d) => d.description)]) expect(text).not.toMatch(/no sales tax|sales tax left out/i)
})

describe('profit tracker tiles', () => {
  const row = (o: Partial<ProfitRow> & { id: string }): ProfitRow => ({ jobNumber: o.id, customerName: 'C', address: null, saleDate: '2026-10-05', saleAmount: 10000, financeCost: 0, commissionBase: 0, materials: 0, labor: 0, misc: 0, totalExpenses: 0, commission: 0, commissionNote: null, grossProfit: null, grossPercent: null, notes: null, status: 'Sold', unreviewed: false, jobStatus: 'sold', ...o })
  it('counts jobs without costs, keeps them out of gross and margin, and says what is so far', () => {
    const rows = [row({ id: 'a', costState: 'finished', grossProfit: 3000 }), row({ id: 'b', costState: 'running', grossProfit: 5000 }), row({ id: 'c', costState: 'no_costs' })]
    expect(computeProfitTotals(rows)).toMatchObject({ gross: 8000, grossBase: 20000, margin: 40, noCosts: 1, noCostsSold: 10000, soFar: 5000 })
    const month = { monthStart: '2026-10-01', today: '2026-10-15', prevStart: '2026-09-01', prevEnd: '2026-09-15' }
    const gross = profitTiles(profitTicker(rows, {}, '', month, null), {}).find((t) => t.key === 'gross')!
    expect(gross.value).toBe('$8,000.00')
    expect(gross.hint).toContain('$5,000.00 of it so far, not final · 1 without costs yet left out')
  })
})
