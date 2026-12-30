/** @jest-environment node */
/** Reports -> Forecast, "Where does it come from?": the parts add up, nothing is invented, and a roofer's page stays as it was. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let role = 'admin'
let limit: string[] | null = null
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u' }, profile: { id: 'u', org_id: 'o', role, category_limit: limit, custom_role_id: null } })) }))
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))

import { GET } from '@/app/api/reports/forecast/route'
import { DEFAULT_CATEGORIES } from '@/lib/categories'
import { loadContractedValue, planYear } from '@/lib/dashboard-role-loaders'
import { loadForecastPage, planMoves } from '@/lib/forecast-page'
import { splitPeriod, usesTypes, type SplitSale } from '@/lib/forecast-split'
import { emptySplitLine, notInSoldRows, partHint } from '@/lib/forecast-words'
import { soldOutlook } from '@/lib/sold-outlook'

const NOW = new Date('2026-12-14T17:00:00Z')
type Row = Record<string, unknown>
const own = (rows: Row[]) => rows.map((r) => ({ org_id: 'o', ...r }))
const CATS = { items: [{ slug: 'residential', label: 'Residential', sort: 10, active: true }, { slug: 'commercial', label: 'Commercial', sort: 20, active: true }, { slug: 'new_build', label: 'Builder', sort: 30, active: true }] }
const LAWN = { profile: { id: 'lawn_landscape', version: 6 }, features: { projectTools: true }, categories: CATS }
const plan = (id: string, start_date: string, o: Row = {}): Row => ({ id, customer_id: 'k9', property_id: 'p', trade: 'lawn', name: 'Mow', price: 120, billing_basis: 'per_month', status: 'active', start_date, end_date: null, seasons: [{ from: '01-01', to: '12-31', frequency: 'weekly' }], one_off: false, created_at: `${start_date}T15:00:00Z`, ...o })

/** Four customers, five sales in December and one before it, a change order, two lots and three plans. */
const lawn = (settings: Row = LAWN) => createFakeDb({
  orgs: [{ id: 'o', timezone: 'America/New_York', plan_entitlements: null, settings }],
  customers: own([{ id: 'k1', category: 'residential', import_source: null }, { id: 'k2', category: 'commercial', import_source: null }, { id: 'k3', category: null, import_source: null }, { id: 'k4', category: 'residential', import_source: 'jobber' }, { id: 'kb', category: 'new_build', import_source: null }]),
  opportunities: own([['d1', 'k1'], ['d2', 'k2'], ['d3', 'k3'], ['d4', 'k4'], ['d5', 'k1'], ['d0', 'k1'], ['db', 'kb']].map(([id, customer_id]) => ({ id, customer_id, status: 'won', created_at: '2026-10-01T15:00:00Z', updated_at: '2026-12-01T15:00:00Z' }))),
  rpt_sales: own([
    { contract_id: 'c0', opportunity_id: 'd0', agreement_type: 'installation', amount: 900, signed_at: '2026-10-05T15:00:00Z' },
    { contract_id: 'c1', opportunity_id: 'd1', agreement_type: 'installation', amount: 1000.1, signed_at: '2026-12-02T15:00:00Z' },
    { contract_id: 'c2', opportunity_id: 'd2', agreement_type: 'installation', amount: 5000.2, signed_at: '2026-12-03T15:00:00Z' },
    { contract_id: 'co2', opportunity_id: 'd2', agreement_type: 'change_order', amount: -200, signed_at: '2026-12-04T15:00:00Z' },
    { contract_id: 'c3', opportunity_id: 'd3', agreement_type: 'repair', amount: 300.3, signed_at: '2026-12-05T15:00:00Z' },
    { contract_id: 'c4', opportunity_id: 'd4', agreement_type: 'installation', amount: 700, signed_at: '2026-12-06T15:00:00Z' },
    { contract_id: 'w5', opportunity_id: null, agreement_type: 'soft_wash', amount: 250, signed_at: '2026-12-07T15:00:00Z' },
  ]),
  projects: own([{ id: 'j2p', opportunity_id: 'd2' }, { id: 'lotSignedP', opportunity_id: 'db' }]),
  properties: own([{ id: 'lot1', community: 'Oak Run' }, { id: 'lot2', community: 'Oak Run' }, { id: 'home', community: null }]),
  production_jobs: own([
    { id: 'j2', status: 'sold', project_id: 'j2p', customer_id: 'k2', property_id: 'home', category: null, sale_amount: 5000.2, sale_date: '2026-12-03', created_at: '2026-12-03T16:00:00Z' },
    { id: 'lotA', status: 'sold', project_id: null, customer_id: 'kb', property_id: 'lot1', category: null, sale_amount: 2400, sale_date: '2026-12-08', created_at: '2026-12-08T16:00:00Z' },
    { id: 'lotB', status: 'in_progress', project_id: null, customer_id: 'kb', property_id: 'lot2', category: null, sale_amount: null, sale_date: null, created_at: '2026-12-09T16:00:00Z' },
    { id: 'lotC', status: 'sold', project_id: null, customer_id: 'kb', property_id: 'lot2', category: null, sale_amount: null, sale_date: null, created_at: '2026-12-10T16:00:00Z' },
    { id: 'lotGone', status: 'cancelled', project_id: null, customer_id: 'kb', property_id: 'lot2', category: null, sale_amount: 9999, sale_date: '2026-12-08', created_at: '2026-12-08T16:00:00Z' },
  ]),
  lot_work_lines: own([
    { id: 'l1', job_id: 'lotB', qty: 2.5, unit_price_cents: 10000, line_date: '2026-12-09', removed_at: null }, { id: 'l2', job_id: 'lotB', qty: 1, unit_price_cents: 99900, line_date: '2026-12-09', removed_at: '2026-12-10T00:00:00Z' },
    { id: 'l3', job_id: 'lotB', qty: 1, unit_price_cents: 5000, line_date: '2026-11-30', removed_at: null }, { id: 'l4', job_id: 'j2', qty: 1, unit_price_cents: 5000, line_date: '2026-12-09', removed_at: null }, { id: 'l5', job_id: 'lotGone', qty: 1, unit_price_cents: 5000, line_date: '2026-12-09', removed_at: null },
  ]),
  service_plans: own([plan('p1', '2026-06-01'), plan('p2', '2026-12-03'), plan('p3', '2026-05-01', { property_id: 'p-3', status: 'ended', end_date: '2026-12-05' }), plan('p4', '2026-12-04', { one_off: true, end_date: '2026-12-20' }), plan('p5', '2026-04-01', { status: 'ended' })]),
})
beforeEach(() => { role = 'admin'; limit = null; jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'queueMicrotask'] }); jest.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks() })
const load = (now = NOW) => loadForecastPage(db.client as never, 'o', { id: 'u', canSaveGoal: true }, now)
const sum = (parts: { amount: number }[] | null) => (parts ?? []).reduce((t, p) => t + p.amount, 0)

describe('a company that sells by quote', () => {
  beforeEach(() => { db = lawn() })
  it('types and accounts each add up to Sold so far, in every period, and "Not set" is a part', async () => {
    const p = await load()
    for (const k of ['month', 'quarter', 'year'] as const) {
      expect(sum(p.split!.periods[k].types)).toBeCloseTo(p.periods[k].soFar)
      expect(sum(p.split!.periods[k].accounts)).toBeCloseTo(p.periods[k].soFar)
    }
    expect(p.split!.periods.month.types!.map((t) => [t.label, Math.round(t.amount), t.sales])).toEqual([['Residential', 1700, 2], ['Commercial', 4800, 1], ['Not set', 550, 2]])
  })
  it('new = no sale, job or plan before the period, and not brought over from an older system', async () => {
    const { month, year } = (await load()).split!.periods
    // k2 and k3 are new; k1 bought in October, k4 was imported; the door sale names no customer.
    expect(month.accounts!.map((a) => [a.key, Math.round(a.amount)])).toEqual([['new', 5101], ['existing', 1700], ['unknown', 250]])
    expect(year.accounts!.find((a) => a.key === 'new')!.sales).toBe(4)
  })
  it('a job\'s own type wins over its customer\'s', async () => {
    db.tables.production_jobs[0].category = 'new_build'
    expect((await load()).split!.periods.month.types!.map((t) => t.label)).toEqual(['Residential', 'Builder', 'Not set'])
  })
  it('builder work is its own figure: priced lots with no agreement and work added, never cancelled, removed or signed ones', async () => {
    let p = await load()
    const sold = p.periods.month.soFar
    expect(p.split!.periods.month.builder).toEqual({ amount: 2650, jobs: 2, unpriced: 1 })
    expect(p.split!.periods.year.builder).toEqual({ amount: 2700, jobs: 2, unpriced: 1 })
    expect(notInSoldRows(p.split!.periods.month.builder, null)).toEqual([{ key: 'builder', label: 'Builder work (2 lot jobs)', value: '$2,650', note: 'Not covered by a signed sale' }, { key: 'unpriced', label: 'Lot jobs with no price yet', value: '1' }])
    // Once that lot's job has its own signed agreement it is in Sold, and leaves this figure.
    db.tables.production_jobs[1].project_id = 'lotSignedP'
    db.tables.rpt_sales.push({ org_id: 'o', contract_id: 'cb', opportunity_id: 'db', agreement_type: 'installation', amount: 2400, signed_at: '2026-12-08T15:00:00Z' })
    p = await load()
    expect(p.periods.month.soFar).toBeCloseTo(sold + 2400)
    expect(p.split!.periods.month.builder!.amount).toBe(250)
  })
  it('builder work stops at today, and only a builder\'s lots are builder work', async () => {
    db.tables.production_jobs[1].sale_date = '2026-12-15'
    db.tables.lot_work_lines[0].line_date = '2026-12-20'
    db.tables.production_jobs[3].created_at = '2026-12-01T16:00:00Z'
    expect((await load()).split!.periods.month.builder).toEqual({ amount: 0, jobs: 0, unpriced: 1 })
    db = lawn()
    db.tables.customers.find((c) => c.id === 'kb')!.category = 'residential'
    expect((await load()).split!.periods.month.builder).toBeNull()
    db = lawn({ ...LAWN, features: { projectTools: false } })
    expect((await load()).split!.periods.month.builder).toBeNull()
  })
  it('everything sold is one type: that one row, but "Not set" alone is not a type', async () => {
    db.tables.rpt_sales = db.tables.rpt_sales.filter((x) => ['c1', 'c4'].includes(String(x.contract_id)))
    const p = await load()
    expect(p.split!.periods.month.types!.map((x) => [x.label, x.sales])).toEqual([['Residential', 2]])
    expect(sum(p.split!.periods.month.types)).toBeCloseTo(p.periods.month.soFar)
  })
  it('recurring plans: active, started and ended this month; a one-off visit and an old plan with no end day are neither', async () => {
    const { recurring } = await load()
    expect(recurring).toEqual({ plans: 2, perMonth: 240, started: { plans: 1, perMonth: 120 }, ended: { plans: 1, perMonth: 120 } })
    expect(notInSoldRows(null, { plans: 2, perMonth: 240, started: { plans: 1, perMonth: 120 }, ended: { plans: 0, perMonth: 0 } }).map((x) => [x.label, x.value])).toEqual([['Recurring plans (2 active)', '$240 a month'], ['Started this month (1)', '$120 a month']])
  })
  it('another company\'s customers, lots and plans never count', async () => {
    const before = await load()
    for (const t of ['rpt_sales', 'customers', 'production_jobs', 'properties', 'lot_work_lines', 'service_plans', 'opportunities', 'projects']) db.tables[t].push(...db.tables[t].map((r) => ({ ...r, org_id: 'other', id: `x-${r.id}`, contract_id: `x-${r.contract_id}` })))
    expect(await load()).toEqual(before)
  })
  it('each table is still asked for once', async () => {
    const read: string[] = []
    const client = db.client as unknown as { from: (t: string) => unknown }
    const from = client.from.bind(client)
    client.from = (t) => { read.push(t); return from(t) }
    await load()
    for (const t of ['rpt_sales', 'proposals', 'opportunities', 'production_jobs', 'projects', 'customers', 'properties', 'lot_work_lines']) expect([t, read.filter((x) => x === t).length]).toEqual([t, 1])
    // The plans, and (as before) the services inside them.
    expect(read.filter((x) => x === 'service_plans')).toHaveLength(2)
  })
  it('a failed read is an error, never a missing part', async () => {
    for (const table of ['customers', 'properties', 'lot_work_lines']) {
      db = lawn()
      const client = db.client as unknown as { from: (t: string) => unknown }
      const from = client.from.bind(client)
      client.from = (t) => { if (t === table) throw new Error(`no ${t}`); return from(t) }
      expect([table, (await GET()).status]).toEqual([table, 500])
    }
  })
  it('one part is no split; no types at all is said', async () => {
    db.tables.customers.forEach((c) => { c.category = null })
    const p = await load()
    expect(p.split!.periods.month.types).toBeNull()
    expect(p.split!.noTypes).toBe(true)
  })
  it('nothing yet: no split, no zeros, and the words say what is needed', async () => {
    db = createFakeDb({ orgs: [{ id: 'o', timezone: 'America/New_York', settings: LAWN }] })
    const p = await load()
    expect(p.split).toEqual({ periods: { month: { types: null, accounts: null, builder: null }, quarter: { types: null, accounts: null, builder: null }, year: { types: null, accounts: null, builder: null } }, typeNames: ['Residential', 'Commercial', 'Builder'], noTypes: false })
    expect(p.recurring).toBeNull()
    expect(emptySplitLine(p.split!.typeNames)).toMatch(/by type \(Residential, Commercial, Builder\) and as new accounts or existing customers/)
  })
})

describe('who sees it', () => {
  it('nobody new: a closer, a person limited to some types and one without financials are refused as before', async () => {
    db = lawn()
    role = 'rep'
    expect((await GET()).status).toBe(404)
    role = 'operations'
    db.tables.user_permissions = [{ user_id: 'u', permission: { name: 'reports:view_all' } }]
    expect((await GET()).status).toBe(403)
    db.tables.user_permissions.push({ user_id: 'u', permission: { name: 'reports:financials' } })
    limit = ['new_build']
    expect((await GET()).status).toBe(404)
    limit = null
    expect((await GET()).status).toBe(200)
  })
})

it('a roofing company\'s page stays as it is: one stray type is not a split, two real ones are', async () => {
  db = lawn({})
  db.tables.customers.forEach((c) => { c.category = c.id === 'k1' ? 'residential' : null })
  const p = await load()
  expect(p.split).toEqual({ periods: Object.fromEntries(['month', 'quarter', 'year'].map((k) => [k, { types: null, accounts: null, builder: null }])), typeNames: null, noTypes: false })
  db.tables.customers[1].category = 'commercial'
  const q = (await load()).split!.periods.month
  expect([q.types!.length, q.accounts, q.builder]).toEqual([3, null, null])
})

describe('the sorting', () => {
  const sale = (day: string, amount: number, category: string | null): SplitSale => ({ day, amount, sale: true, customerId: 'k', category })
  const span = { start: '2026-11-01', end: '2026-11-30' }
  const base = { span, today: '2026-11-10', categories: DEFAULT_CATEGORIES, byType: true, since: null, lots: null, oneTypeShown: true }
  it('a type gets a likely finish only with its own history, by the one projection', () => {
    const many = Array.from({ length: 40 }, (_, i) => sale(new Date(Date.UTC(2026, 5, 1) + i * 4 * 86_400_000).toISOString().slice(0, 10), 1000, 'residential'))
    const sales = [...many, sale('2026-11-02', 5000, 'commercial')]
    const [home, business] = splitPeriod({ ...base, sales }).types!
    expect(home.likely).toBeCloseTo(soldOutlook(many, { ...span, today: base.today }).likely!)
    expect(business.likely).toBeNull()
    expect(partHint(business)).toBe('1 sale')
  })
  it('the first and last day of the month are inside it, the days beside them are not', () => {
    const sales = [sale('2026-10-31', 1, 'residential'), sale('2026-11-01', 10, 'residential'), sale('2026-11-30', 100, 'commercial'), sale('2026-12-01', 1000, 'commercial')]
    expect(splitPeriod({ ...base, today: '2026-11-30', sales }).types!.map((t) => t.amount)).toEqual([10, 100])
  })
  it('a type turned off or taken from the list keeps its sales', () => {
    expect(splitPeriod({ ...base, sales: [sale('2026-11-02', 1, 'old_kind'), sale('2026-11-02', 2, 'residential')] }).types!.map((t) => t.label)).toEqual(['Residential', 'Old kind'])
    expect([true, false].map((roofing) => usesTypes([sale('2026-11-02', 1, 'a')], false, roofing))).toEqual([false, true])
  })
})

it.each([
  // 11:30 PM on the last evening of October and of February, New York time: still that month, across both clock changes.
  ['2026-11-01T03:30:00Z', '2026-11-10T17:00:00Z', 0], ['2026-11-01T04:30:00Z', '2026-11-10T17:00:00Z', 1], ['2026-03-01T04:30:00Z', '2026-03-10T17:00:00Z', 0], ['2026-04-01T03:30:00Z', '2026-04-02T17:00:00Z', 0], ['2026-04-01T04:30:00Z', '2026-04-02T17:00:00Z', 1],
])('a sale signed %s, seen %s: %i of the two is in the month', async (signed, now, want) => {
  db = lawn()
  db.tables.rpt_sales = own([{ contract_id: 'a', opportunity_id: 'd1', agreement_type: 'installation', amount: 1, signed_at: signed }, { contract_id: 'b', opportunity_id: 'd2', agreement_type: 'installation', amount: 2, signed_at: signed }])
  jest.setSystemTime(new Date(now))
  const p = await load(new Date(now))
  expect(p.split!.periods.month.types?.length ?? 0).toBe(want * 2)
  expect(sum(p.split!.periods.month.types)).toBe(p.periods.month.soFar)
})

it('plans at a month\'s edge: ended on the last day of the month before is not this month\'s loss', () => {
  const at = (o: Row) => planMoves([{ ...plan('p', '2026-01-01'), included_services: [], steps: [], ...o } as never], '2026-12-01', '2026-12-14')
  expect(at({ status: 'ended', end_date: '2026-11-29' }).ended.plans).toBe(0)
  expect(at({ status: 'ended', end_date: '2026-11-30' }).ended.plans).toBe(1)
  expect(at({ start_date: '2026-12-01' }).started.plans).toBe(1)
  expect(at({ start_date: '2026-11-30' }).started.plans).toBe(0)
  expect(at({ start_date: '2026-12-20' }).started.plans).toBe(0)
  // A new price: the old plan ends and another begins at the same place. Neither started nor ended.
  const two = (o: Row) => planMoves([{ ...plan('old', '2026-01-01'), included_services: [], steps: [], status: 'ended', end_date: '2026-12-05' }, { ...plan('new', '2026-12-06'), included_services: [], steps: [], ...o }] as never, '2026-12-01', '2026-12-14')
  expect([two({}).started.plans, two({}).ended.plans]).toEqual([0, 0])
  // Mowing ended and pest control started: two different things.
  expect([two({ trade: 'pest', price: 40 }).started, two({ trade: 'pest', price: 40 }).ended]).toEqual([{ plans: 1, perMonth: 40 }, { plans: 1, perMonth: 120 }])
  expect([two({ property_id: 'p2' }).started.plans, two({ property_id: 'p2' }).ended.plans]).toEqual([1, 1])
})

it('a year of a plan: twelve monthly payments, no visit already done, nothing once its last day has passed', async () => {
  const value = async (o: Row) => (await loadContractedValue({} as never, 'o', [{ ...plan('p', '2026-01-01'), included_services: [], steps: [], ...o } as never], '2026-12-14', 'America/New_York'))!
  expect(await value({})).toMatchObject({ total: 1440, counted: 1 })
  expect(await value({ end_date: '2026-12-13' })).toMatchObject({ total: 0, counted: 0 })
  expect(planYear({ billing_basis: 'per_month' }, '2027-03-20')).toEqual({ from: '2027-03-01', to: '2028-02-29' })
  expect(planYear({ billing_basis: 'per_visit' }, '2026-12-14')).toEqual({ from: '2026-12-14', to: '2027-12-13' })
})
