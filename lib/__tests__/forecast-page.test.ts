/** @jest-environment node */
/** Reports -> Forecast end to end on an in-memory company: a roofer that knocks doors, a lawn company that quotes, a new one with nothing. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let role = 'admin'
let limit: string[] | null = null
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u' }, profile: { id: 'u', org_id: 'o', role, category_limit: limit, custom_role_id: null } })) }))
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))

import { NextRequest } from 'next/server'
import { GET, PATCH } from '@/app/api/reports/forecast/route'
import { GET as IDS } from '@/app/api/reports/forecast/ids/route'
import { goalFor, loadForecastPage, periodSpan } from '@/lib/forecast-page'
import { forecastSheet, headline, leverLine, lookBackLine, reach, reachLine, trendLine, whyNoGuess, type ForecastData } from '@/lib/forecast-words'

const NOW = new Date('2026-12-28T17:00:00Z')
const DAY = 86_400_000
const iso = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY).toISOString()
const own = (rows: Record<string, unknown>[]) => rows.map((r) => ({ org_id: 'o', ...r }))
const many = <T,>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i))
const OUTCOMES = [{ id: 'sale', active: true, counts_as_sit: true }, { id: 'said_no', active: true, counts_as_sit: true }, { id: 'not_home', active: true, counts_as_sit: false }]

/** One deal a day for 200 days up to 10 days ago: every 2nd sat, every 10th signed (with its appointment). Plus the owner's old goals. */
function roofer(settings: Record<string, unknown> = {}) {
  const deals = many(190, (i) => ({ id: `d${i}`, i, at: iso(200 - i), sat: i % 2 === 0, sold: i % 10 === 0 }))
  return createFakeDb({
    orgs: [{ id: 'o', timezone: 'America/New_York', plan_entitlements: null, settings: { inspection_outcomes: OUTCOMES, revenue_goals: { month: 60000, quarter: 75000 }, ...settings } }],
    leads: [],
    opportunities: own([
      ...deals.map((d) => ({ id: d.id, status: d.sold ? 'won' : d.i < 180 ? 'lost' : 'open', created_at: d.at, updated_at: d.at, inspection_outcome: d.sold ? 'sale' : d.sat ? 'said_no' : 'not_home', inspection_outcome_at: d.at })),
      ...many(38, (i) => ({ id: `quiet${i}`, status: 'in_progress', insurance_stage: 'contingency_signed', created_at: iso(150), updated_at: iso(94), inspection_outcome: null })),
      { id: 'fresh', status: 'open', created_at: iso(3), updated_at: iso(1), inspection_outcome: null },
    ]),
    rpt_sits: own(deals.filter((d) => d.sat).map((d) => ({ opportunity_id: d.id, sat_at: d.at }))),
    scheduled_appointments: own(deals.map((d) => ({ id: `a${d.i}`, opportunity_id: d.id, lead_id: null, scheduled_for: d.at, created_at: d.at, appointment_type: 'inspection', status: 'completed' }))),
    rpt_sales: own([
      ...deals.filter((d) => d.sold).map((d) => ({ contract_id: `c${d.i}`, opportunity_id: d.id, agreement_type: 'installation', amount: 10_000, signed_at: d.at })),
      { contract_id: 'dec', opportunity_id: 'x1', agreement_type: 'installation', amount: 24_658.32, signed_at: iso(19) },
      { contract_id: 'dec-co', opportunity_id: 'x1', agreement_type: 'change_order', amount: -58.32, signed_at: iso(13) },
    ]),
  })
}

beforeEach(() => { role = 'admin'; limit = null; jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'queueMicrotask'] }); jest.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks() })
const load = () => loadForecastPage(db.client as never, 'o', { id: 'u', canSaveGoal: true }, NOW)
const patch = (body: unknown) => PATCH(new NextRequest('https://crm.example/api/reports/forecast', { method: 'PATCH', body: JSON.stringify(body) }))

describe('a roofing company', () => {
  beforeEach(() => { db = roofer() })
  it('sold so far is the sales report\'s own rows, change orders in, and 38 quiet deals move nothing', async () => {
    const p = await load()
    // Dec 28 less 10, 20 days ... the seeded sales signed in December, plus the December agreement and its change order.
    const december = db.tables.rpt_sales.filter((r) => String(r.signed_at) >= '2026-12-01T05:00:00').reduce((t, r) => t + Number(r.amount), 0)
    expect(p.periods.month.soFar).toBeCloseTo(december)
    expect(p.shape).toBe('field')
    expect(p.deals.quiet.find((r) => r.key === 'quiet_claim')).toMatchObject({ worth: null })
    db.tables.opportunities = db.tables.opportunities.filter((o) => !String(o.id).startsWith('quiet'))
    expect((await load()).periods).toEqual(p.periods)
  })
  it('December uses the standing $60,000, the quarter the saved $75,000; a month\'s own row wins', async () => {
    let p = await load()
    expect([p.periods.month.goal, p.periods.quarter.goal, p.next.goal]).toEqual([{ dollars: 60000, from: 'saved' }, { dollars: 75000, from: 'saved' }, { dollars: 60000, from: 'saved' }])
    expect((await patch({ month: '2026-12', goal: 65000 })).status).toBe(200)
    p = await load()
    expect(p.periods.month.goal).toEqual({ dollars: 65000, from: 'month' })
    expect(p.next.goal).toEqual({ dollars: 60000, from: 'saved' })
    expect((db.tables.orgs[0].settings as { revenue_goals: unknown }).revenue_goals).toEqual({ month: 60000, quarter: 75000 })
  })
  it('the list behind a row is exactly the deals it counted', async () => {
    const page = await (await GET()).json()
    for (const r of [...page.deals.live, ...page.deals.quiet]) {
      expect(r.ids).toBeUndefined()
      const list = await (await IDS(new NextRequest(`https://crm.example/api/reports/forecast/ids?row=${r.key}`))).json()
      expect(list.ids).toHaveLength(r.count)
    }
    const all = await (await IDS(new NextRequest('https://crm.example/api/reports/forecast/ids?row=quiet'))).json()
    expect(all.ids).toHaveLength(page.deals.quiet.reduce((n: number, r: { count: number }) => n + r.count, 0))
    expect((await IDS(new NextRequest('https://crm.example/api/reports/forecast/ids?row=retail_signed'))).status).toBe(400)
  })
  it('another company\'s sales are never read', async () => {
    const before = await load()
    db.tables.rpt_sales.push({ org_id: 'other', contract_id: 'z', opportunity_id: 'z', agreement_type: 'installation', amount: 999_999, signed_at: iso(2) })
    expect((await load()).periods).toEqual(before.periods)
  })
})

describe('saving a goal', () => {
  beforeEach(() => { db = roofer(); db.tables.org_monthly_goals = own([{ id: 'g', month: '2026-12-01', doors_target: 1700, sets_target: 100, sits_target: 75, sales_target: 12, revenue_target: null, notes: 'keep me' }]) })
  it('writes the dollars only: the door, set, sit and sales targets and the notes stay, and the change is logged', async () => {
    expect((await patch({ month: '2026-12', goal: 70000 })).status).toBe(200)
    expect(db.tables.org_monthly_goals).toHaveLength(1)
    expect(db.tables.org_monthly_goals[0]).toMatchObject({ doors_target: 1700, sales_target: 12, notes: 'keep me', revenue_target: 70000, updated_by: 'u' })
    expect(db.tables.org_monthly_goal_audit[0]).toMatchObject({ goal_id: 'g', org_id: 'o', changes: { revenue_target: { old: null, new: 70000 } } })
  })
  it.each([[{ month: '2026-11', goal: 1 }], [{ month: '2028-02', goal: 1 }], [{ month: '2026-13', goal: 1 }], [{ month: '2026-12', goal: 0 }], [{ month: '2026-12', goal: 'abc' }], [{ period: 'month', goal: 5 }], [null]])('refuses %j', async (body) => {
    expect((await patch(body)).status).toBe(400)
    expect(db.writes).toEqual([])
  })
  it('a rep cannot save, and a person limited to some categories gets nothing', async () => {
    role = 'sales_rep'
    expect((await patch({ month: '2026-12', goal: 5 })).status).toBe(403)
    role = 'operations'
    limit = ['commercial']
    db.tables.user_permissions = ['reports:view_all', 'reports:financials'].map((name) => ({ user_id: 'u', permission: { name } }))
    expect((await GET()).status).toBe(404)
    role = 'sales_manager'
    expect((await patch({ month: '2026-12', goal: 5 })).status).toBe(404)
    expect(db.writes).toEqual([])
  })
})

it('one goal rule: months added up only when they are known, an older saved quarter otherwise', () => {
  const q = periodSpan('quarter', '2026-12-28')
  expect(q).toEqual({ start: '2026-10-01', end: '2026-12-31', label: 'Q4 2026', months: ['2026-10', '2026-11', '2026-12'] })
  const all = new Map(q.months.map((m) => [m, 50_000]))
  expect(goalFor('quarter', q.months, all, { quarter: 75_000 })).toEqual({ dollars: 150_000, from: 'added_up' })
  expect(goalFor('quarter', q.months, new Map([['2026-12', 50_000]]), {})).toBeNull()
  expect(goalFor('quarter', q.months, new Map([['2026-12', 50_000]]), { month: 60_000 })).toEqual({ dollars: 170_000, from: 'added_up' })
  expect(goalFor('month', ['2026-12'], new Map(), {})).toBeNull()
  expect(periodSpan('month', '2028-02-10').end).toBe('2028-02-29')
})

describe('a lawn company that quotes', () => {
  const lawn = (sales: number) => createFakeDb({
    orgs: [{ id: 'o', timezone: 'America/New_York', plan_entitlements: null, settings: { profile: { id: 'lawn_landscape', version: 6 }, features: { canvassing: true } } }],
    proposals: own(many(sales * 2, (i) => ({ id: `p${i}`, opportunity_id: `d${i}`, status: i % 2 ? 'sent' : 'accepted', sent_at: iso(180 - i), accepted_at: i % 2 ? null : iso(178 - i), created_at: iso(181 - i), updated_at: iso(178 - i) }))),
    opportunities: own(many(sales * 2, (i) => ({ id: `d${i}`, status: i % 2 ? 'open' : 'won', created_at: iso(181 - i), updated_at: iso(178 - i), estimated_value: 2000 }))),
    rpt_sales: own(many(sales, (i) => ({ contract_id: `c${i}`, opportunity_id: `d${i * 2}`, agreement_type: 'installation', amount: 2000, signed_at: iso(178 - i * 2) }))),
  })
  it('sees quotes, approvals and the average job, never doors, even with canvassing switched on', async () => {
    db = lawn(80)
    const p = await load()
    expect(p.shape).toBe('quotes')
    expect(p.steps.map((s) => s.key)).toEqual(['quoteToSale'])
    expect(p.steps[0].rate).toBeCloseTo(0.5)
    expect(Object.keys(p.pace).sort()).toEqual(['quotes', 'sales'])
    expect(p.averageSale.value).toBe(2000)
    expect(p.deals.live.map((r) => r.key)).toEqual(['quoted'])
    expect(p.periods.month.goal).toBeNull()
  })
  it('two sales (the demo company): real totals, and plain words instead of a guess', async () => {
    db = lawn(2)
    const p = await load()
    expect(p.periods.month).toMatchObject({ likely: null, why: 'few_sales' })
    expect(whyNoGuess(p.periods.month)).toMatch(/Not enough sales yet/)
    expect(p.next.likely).toBeNull()
    expect(p.steps[0].rate).toBeNull()
  })
  it('nothing at all: the page still answers', async () => {
    db = createFakeDb({ orgs: [{ id: 'o', timezone: 'America/New_York', settings: { profile: { id: 'lawn_landscape', version: 6 } } }] })
    const p = await load()
    expect(p.months).toEqual([])
    expect(p.lookBack).toEqual([])
    expect(p.deals).toEqual({ live: [], quiet: [] })
    expect(headline(p.periods.month, null)).toBe("You're at $0 with 3 days left.")
  })
})

describe('the words', () => {
  const month = { soFar: 45_644.84, daysLeft: 3, likely: 45_644.84, low: 45_644.84, high: 65_000, bestStretch: 56_634, pacePerDay: 1400, paceDays: 90, why: null, label: 'December 2026', start: '2026-12-01', end: '2026-12-31', goal: null, workdays: 3 }
  it('says the owner\'s sentence', () => {
    expect(headline(month, 60_000)).toBe("You're at $45,645 with 3 days left. Likely finish: about the same, $45,645. $14,355 short of $60,000.")
    expect(headline({ ...month, daysLeft: 11, likely: 58_310 }, 60_000)).toBe("You're at $45,645 with 11 days left. Likely finish: about $58,000. $2,000 short of $60,000.")
    expect(headline({ ...month, daysLeft: 1, likely: 71_000 }, 60_000)).toMatch(/with 1 day left.*\$11,000 over \$60,000\.$/)
    expect(headline({ ...month, daysLeft: 0, likely: null }, 60_000)).toBe("You're at $45,645 on the last day. $14,355 to go to reach $60,000.")
    expect(headline(month, null)).not.toMatch(/goal|short/)
  })
  it('knows met, likely, possible, a long shot and out of reach', () => {
    expect([40_000, 45_644, 60_000, 90_000, 200_000].map((g) => reach(month, g))).toEqual(['met', 'met', 'possible', 'long_shot', 'out_of_reach'])
    expect(reach({ ...month, likely: 61_000 }, 60_000)).toBe('likely')
    expect(reach({ ...month, likely: null, high: null, bestStretch: null }, 60_000)).toBe('unknown')
    expect(reachLine(month, 60_000, 17_207, 20)).toBe('December 2026 needs $14,355 more in 3 days. That is about 1 average sale. An inspection takes about 20 days to sign, so it has to come from deals already open.')
    expect(reachLine(month, 200_000, 17_207, null)).toMatch(/out of reach.*more than you have ever sold/)
  })
  it('one change as a sentence', () => {
    expect(leverLine({ key: 'sitToSale', from: 0.22, to: 0.28, label: 'Apr to Jun', sales: 1.4, dollars: 21_000 })).toBe('Sign 28% of inspections, like Apr to Jun, instead of 22%: about 1.4 more sales a month ($21,000).')
  })
  it('the trend needs six full months, and the look back is honest about its misses', () => {
    const m = (sold: number) => ({ month: '2026-01', sold, sales: 1, doors: 0, sets: 0, sits: 0, quotes: 0 })
    expect(trendLine([m(1), m(2)])).toBeNull()
    expect(trendLine([91341, 94983, 67116, 90572, 40173, 5642, 45645].map(m))).toBe('The last three full months averaged $45,000, down from $84,000 the three before.')
    expect(lookBackLine([{ day: 20, months: 7, averageMiss: 22_598, insideRange: 4 }])).toBe('Tested on your own past months: from the 20th it missed by $23,000 on average, and the finish landed inside the range 4 of 7 times.')
  })
  it('the Export file carries the months and every figure under them', async () => {
    db = roofer()
    const page = await load()
    const d = { ...page, deals: { live: page.deals.live.map(({ ids, ...r }) => ({ ...r, count: ids.length })), quiet: page.deals.quiet.map(({ ids, ...r }) => ({ ...r, count: ids.length })) } } as ForecastData
    const s = forecastSheet(d, d.periods.month, 60_000, null, 'Oak')
    expect(s.rows).toHaveLength(d.months.length)
    expect(s.rows[s.rows.length - 1][1]).toBe(d.periods.month.soFar)
    expect(s.notes![0]).toBe(headline(d.periods.month, 60_000))
    expect(s.notes!.join(' ')).toMatch(/Gone quiet and not counted: \d+ deals/)
  })
})
