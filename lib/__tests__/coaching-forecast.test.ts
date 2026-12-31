/** @jest-environment node */
/** Team Coaching, one person's month: who may ask, who sees dollars, whose records count, and silence on small numbers. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
let db: ReturnType<typeof createFakeDb>
let who: Row
let broken = ''
let read: string[] = []
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: who, authUser: { id: who.id } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => {
  const client = db.client as unknown as { from: (t: string) => unknown }
  return { ...client, from: (t: string) => { if (t === broken) throw new Error('down'); read.push(t); return client.from(t) } }
} }))

import { NextRequest } from 'next/server'
import { __forgetKeptForTests } from '@/lib/keep-for'
import { GET } from '@/app/api/coaching/forecast/route'
import { GET as TREND } from '@/app/api/coaching/trend/route'
import { GET as GOALS, PUT as SAVE } from '@/app/api/coaching/goals/route'
import { coachStep, creditedHistory, fewerLine, fewerThanTeam, finishRow, gainLine, monthLine, noStepLine, stepLine, stepTitle, watchLine, type CoachForecast } from '@/lib/coaching-step'
import { coachCard, NO_GOALS, workOn } from '@/lib/coaching-goal'
import { coachIndex } from '@/lib/coaching-judge'
import { learnFunnel, learnParts, type ForecastHistory, type LearnedStep } from '@/lib/goals-forecast'
import { lookBack, personFinishRefusal } from '@/lib/sold-outlook'

const NOW = new Date('2026-12-14T17:00:00Z')
const iso = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString()
const person = (id: string, role: string, team_id: string | null, more: Row = {}): Row => ({ id, org_id: 'o1', role, team_id, region_id: null, full_name: id, active: true, show_in_reports: true, custom_role_id: null, category_limit: null, ...more })
const USERS = [
  person('admin', 'admin', null), person('mgr', 'sales_manager', 't1'), person('mgr2', 'sales_manager', 't2'), person('noteam', 'sales_manager', null),
  person('ana', 'rep', 't1'), person('ben', 'rep', 't1'), person('dee', 'rep', 't1'), person('sam', 'setter', 't1'),
  person('cal', 'rep', 't2'), person('sid', 'setter', 't1'), person('sue', 'canvasser', 't1'),
  { ...person('other', 'rep', 't1'), org_id: 'o2' },
]
const OUTCOMES = [{ id: 'sale', active: true, counts_as_sit: true }, { id: 'said_no', active: true, counts_as_sit: true }, { id: 'not_home', active: true, counts_as_sit: false }]

/** `n` inspections for one closer and setter, the newest `from` days ago and `every` days apart; the first of each `ofSit` sat, of each `ofSale` signed. */
function work(closer: string, setter: string, n: number, o: { from: number; every: number; sat: (i: number) => boolean; sold: (i: number) => boolean; org?: string; amount?: number }) {
  const org_id = o.org ?? 'o1'
  const out = { scheduled_appointments: [] as Row[], opportunities: [] as Row[], rpt_sales: [] as Row[] }
  for (let i = 0; i < n; i++) {
    const at = iso(o.from + i * o.every)
    const id = `${org_id}-${closer}-${setter}-${o.from}-${i}`
    const [sat, sold] = [o.sat(i) || o.sold(i), o.sold(i)]
    out.scheduled_appointments.push({ id: `a-${id}`, org_id, opportunity_id: id, lead_id: null, canvasser_user_id: setter, closer_user_id: closer, scheduled_for: at, created_at: at, appointment_type: 'inspection', status: 'completed' })
    out.opportunities.push({ id, org_id, owner_user_id: closer, setter_user_id: setter, lead_id: null, status: sold ? 'won' : 'open', created_at: at, updated_at: at, inspection_outcome: sold ? 'sale' : sat ? 'said_no' : 'not_home', inspection_outcome_at: at })
    if (sold) out.rpt_sales.push({ org_id, contract_id: `c-${id}`, opportunity_id: id, agreement_type: 'installation', amount: o.amount ?? 10_000, signed_at: at, closer_user_id: closer, setter_user_id: setter })
  }
  return out
}
function seed(parts: ReturnType<typeof work>[] = [], more: Record<string, Row[]> = {}) {
  const all = (t: keyof ReturnType<typeof work>) => parts.flatMap((p) => p[t])
  return createFakeDb({
    users: USERS, orgs: [{ id: 'o1', timezone: 'America/New_York', plan_entitlements: null, settings: { inspection_outcomes: OUTCOMES } }],
    teams: [{ id: 't1', org_id: 'o1', region_id: null }, { id: 't2', org_id: 'o1', region_id: null }],
    scheduled_appointments: all('scheduled_appointments'), opportunities: all('opportunities'), rpt_sales: all('rpt_sales'), leads: [], canvass_knocks: [], inspection_status_updates: [], ...more,
  })
}
const grant = (user_id: string, ...names: string[]) => names.map((name) => ({ user_id, permission: { name } }))
const as = (id: string, more: Row = {}) => { who = { ...USERS.find((u) => u.id === id)!, ...more } }
const ask = async (id: string) => { const r = await GET(new NextRequest(`https://crm.example/api/coaching/forecast?userId=${id}`)); return { status: r.status, body: (await r.json()) as CoachForecast & { error?: string } } }
/** Ana signs 1 in 10 sits, Ben and Dee 4 in 10; all busy all year. */
const TEAM = () => [
  work('ana', 'sid', 100, { from: 2, every: 3, sat: () => true, sold: (i) => i % 10 === 0 }),
  work('ben', 'sue', 100, { from: 2, every: 3, sat: () => true, sold: (i) => i % 5 < 2 }),
  work('dee', 'sam', 100, { from: 2, every: 3, sat: () => true, sold: (i) => i % 5 < 2 }),
]
beforeEach(() => { __forgetKeptForTests(); db = seed(); broken = ''; read = []; jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'queueMicrotask'] }); jest.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks() })

describe('who may ask, and who sees dollars', () => {
  it.each([['admin', 'cal', 200], ['mgr', 'ana', 200], ['mgr', 'cal', 403], ['noteam', 'ana', 403], ['ana', 'ana', 200], ['ana', 'ben', 403], ['sid', 'sid', 200], ['sid', 'ana', 403], ['admin', 'other', 404]])('%s asks for %s: %i', async (viewer, target, want) => {
    __forgetKeptForTests(); db = seed(TEAM())
    as(viewer)
    const r = await ask(target)
    expect(r.status).toBe(want)
    if (want !== 200) expect(Object.keys(r.body)).toEqual(['error'])
  })
  it('dollars: an admin, a manager with financials, a closer on their own; nobody else', async () => {
    __forgetKeptForTests(); db = seed(TEAM(), { user_permissions: [...grant('mgr2', 'reports:financials'), ...grant('ana', 'reports:financials'), ...grant('sid', 'reports:financials')] })
    const dollars = async (viewer: string, target: string, more: Row = {}) => { as(viewer, more); return (await ask(target)).body.sold !== null }
    expect(await dollars('admin', 'ana')).toBe(true)
    expect(await dollars('mgr2', 'cal')).toBe(true)
    expect(await dollars('ana', 'ana')).toBe(true)
    // A setter never sees money, granted or not; a person limited to some categories does not see an uncut total.
    expect(await dollars('sid', 'sid')).toBe(false)
    expect(await dollars('mgr2', 'cal', { category_limit: ['commercial'] })).toBe(false)
    expect(await dollars('ana', 'ana', { category_limit: ['commercial'] })).toBe(false)
  })
  it('a manager without financials gets no dollar anywhere, the step included', async () => {
    // Enough sales to know her average, so an admin's step does carry dollars.
    __forgetKeptForTests(); db = seed([work('ana', 'sid', 100, { from: 2, every: 1, sat: () => true, sold: (i) => i % 5 === 0 }), work('ben', 'sue', 100, { from: 2, every: 1, sat: () => true, sold: (i) => i % 5 < 3 }), work('dee', 'sue', 100, { from: 2, every: 1, sat: () => true, sold: (i) => i % 5 < 3 })])
    as('mgr')
    const { body } = await ask('ana')
    expect(body.sold).toBeNull()
    expect(body.step).toMatchObject({ key: 'sitToSale', gain: { of: 'sales', dollars: null } })
    as('admin')
    expect((await ask('ana')).body.step!.gain.dollars).toBeGreaterThan(0)
  })
  it('a setter\'s sales carry no dollars even for the admin', async () => {
    __forgetKeptForTests(); db = seed(TEAM())
    as('admin')
    const { body } = await ask('sid')
    expect([body.kind, body.sold]).toEqual(['setter', null])
  })
})

describe('whose records', () => {
  it('a closer\'s month is only their own sales; the team rate leaves them out; another company never counts', async () => {
    __forgetKeptForTests(); db = seed(TEAM())
    db.tables.user_permissions = grant('mgr', 'reports:financials')
    as('mgr')
    const before = (await ask('ana')).body
    const mine = db.tables.rpt_sales.filter((r) => r.closer_user_id === 'ana' && String(r.signed_at) >= '2026-12-01T05:00:00')
    expect([before.month.counts.sales, before.sold!.soFar]).toEqual([mine.length, mine.length * 10_000])
    expect(before.step).toMatchObject({ key: 'sitToSale', against: 'team' })
    expect(before.step!.now.value).toBeCloseTo(0.1, 1)
    expect(before.step!.then.value).toBeCloseTo(0.4, 1)
    const x = work('ana', 'sid', 60, { from: 1, every: 1, sat: () => true, sold: () => true, org: 'o2' })
    for (const t of ['scheduled_appointments', 'opportunities', 'rpt_sales'] as const) db.tables[t].push(...x[t])
    expect((await ask('ana')).body).toEqual(before)
  })
  it('a rep on their own page gets no team number, only their own past', async () => {
    __forgetKeptForTests(); db = seed(TEAM())
    as('ana')
    const { body } = await ask('ana')
    // The manager's card names the close rate, so hers does too: with her own number, and nothing about anyone else.
    expect(body.step).toEqual({ key: 'sitToSale', against: 'own', now: expect.objectContaining({ sample: 28 }), then: body.step!.now, gain: { count: 0, of: 'sales', dollars: null } })
    expect([body.compared, body.teamRates, body.fewer]).toEqual([['own', 'past'], {}, null])
    const own = coachCard(body, null, null, true)
    expect([own.title, own.say]).toEqual(['Close rate', '7% of your sits end in a sale. Ask to have someone sit in on your next two.'])
    expect(JSON.stringify([body, own])).not.toMatch(/"team"|rest of the team/)
    as('mgr')
    const full = (await ask('ana')).body
    expect([coachCard(full, null, null, false).title, full.step!.against]).toEqual(['Close rate', 'team'])
    expect([body.watch, body.seesTeam]).toEqual([null, false])
    // Not one number of the others is in her answer.
    const theirs = [full.step!.then.value, full.step!.then.sample, ...Object.values(full.teamRates)]
    const numbers = JSON.stringify(body).match(/-?\d+(\.\d+)?/g)!.map(Number)
    for (const x of theirs.filter((v) => v % 1 !== 0)) expect(numbers).not.toContain(x)
  })
  it('people outside the manager\'s team are never in the team rate', async () => {
    __forgetKeptForTests(); db = seed([...TEAM().slice(0, 1), work('cal', 'sue', 100, { from: 2, every: 3, sat: () => true, sold: () => true }), work('kay', 'sue', 100, { from: 2, every: 3, sat: () => true, sold: () => true })], { users: [...USERS, person('kay', 'rep', 't2')] })
    as('mgr')
    expect((await ask('ana')).body.step).toBeNull()
    as('admin')
    expect((await ask('ana')).body.step).toMatchObject({ key: 'sitToSale', against: 'team' })
  })
  it('someone who left or is hidden from reports is not the team, and one other person is not a team', async () => {
    for (const more of [{ active: false }, { show_in_reports: false }]) {
      __forgetKeptForTests(); db = seed(TEAM(), { users: USERS.map((u) => (u.id === 'dee' ? { ...u, ...more } : u)) })
      as('mgr')
      const { body } = await ask('ana')
      expect([body.step, body.compared]).toEqual([null, ['past']])
    }
    // Two on the team, but only one of them ever sat with anybody, or the second only four times. Five is a team.
    __forgetKeptForTests(); db = seed(TEAM().slice(0, 2))
    expect((await ask('ana')).body.compared).toEqual(['past'])
    for (const [n, want] of [[4, ['past']], [5, ['team', 'past']]] as const) {
      __forgetKeptForTests(); db = seed([...TEAM().slice(0, 2), work('dee', 'sam', n, { from: 40, every: 3, sat: () => true, sold: () => true })])
      expect([n, (await ask('ana')).body.compared]).toEqual([n, want])
    }
  })
  it('a set that sat counts as sat, whoever its deal is credited to now', async () => {
    // Every visit was booked for Ana and every one happened. Half the deals credit Ben, some from the start, some moved later.
    const [mine] = [work('ana', 'sid', 80, { from: 9, every: 4, sat: () => true, sold: () => false })]
    mine.opportunities.forEach((o, i) => { if (i % 2) { o.owner_user_id = 'ben'; o.setter_user_id = 'sue' } })
    __forgetKeptForTests(); db = seed([mine, ...['ben', 'dee'].map((c, i) => work(c, ['sue', 'sam'][i], 80, { from: 9, every: 4, sat: () => true, sold: () => false }))])
    as('mgr')
    for (const id of ['ana', 'sid']) {
      const { body } = await ask(id)
      expect([id, body.step]).toEqual([id, null])
    }
    const at = (n: number) => iso(9 + n)
    const history: ForecastHistory = { doors: [], payments: [], sales: [], sets: Array.from({ length: 40 }, (_, i) => ({ at: at(i), opportunityId: `d${i}`, leadId: null, closerId: 'ana', setterId: 'sid' })), sits: Array.from({ length: 40 }, (_, i) => ({ at: at(i), opportunityId: `d${i}`, leadId: null, closerId: i % 2 ? 'ben' : 'ana', setterId: i % 2 ? 'sue' : 'sid' })) }
    for (const [who, kind] of [['ana', 'closer'], ['sid', 'setter']] as const) {
      const rate = learnFunnel(creditedHistory(history, new Set([who]), kind, []), NOW, []).steps.find((x) => x.key === 'setToSit')!
      expect([who, rate.rate, rate.sample]).toEqual([who, 1, 40])
    }
  })
  it('a setter is judged on sets and how many happen, never on closing', async () => {
    __forgetKeptForTests(); db = seed([work('ana', 'sid', 90, { from: 9, every: 2, sat: (i) => i % 10 < 3, sold: () => false }), work('ana', 'sue', 90, { from: 9, every: 2, sat: (i) => i % 10 < 7, sold: () => false }), work('ben', 'sam', 90, { from: 9, every: 2, sat: (i) => i % 10 < 7, sold: () => false })])
    as('mgr')
    const { body } = await ask('sid')
    expect(body.step).toMatchObject({ key: 'setToSit', against: 'team', gain: { of: 'sits', dollars: null } })
  })
})

describe('what the card and the table work from', () => {
  const table = async () => (await (await TREND(new NextRequest('https://crm.example/api/coaching/trend?lookback=3mo'))).json()) as { shape: string; members: (Row & { workOn?: { label: string; rank: number } })[]; team: Row }
  /** The title on their card, with the goals their page loads. */
  const onCard = async (id: string) => {
    const saved = await (await GOALS(new NextRequest(`https://crm.example/api/coaching/goals?userId=${id}`))).json()
    return workOn(coachCard((await ask(id)).body, saved.goals ?? NO_GOALS, saved.commissionRate, id === who.id))
  }
  it('the team\'s own rates are sent only to someone who sees the team', async () => {
    __forgetKeptForTests(); db = seed(TEAM())
    as('mgr')
    // Ben and Dee sign 4 in 10.
    expect((await ask('ana')).body.teamRates.sitToSale).toBeCloseTo(0.4, 1)
    as('ana')
    expect((await ask('ana')).body.teamRates).toEqual({})
  })
  it('a setter\'s goal is worked back with what the team\'s closers sign, not with their own closer\'s rate; phone setters are setters', async () => {
    __forgetKeptForTests(); db = seed(TEAM(), { custom_roles: [{ id: 'cr', org_id: 'o1', name: 'inside_sales', display_name: 'Inside Sales' }], users: USERS.map((u) => (u.id === 'sid' ? { ...u, role: 'rep', custom_role_id: 'cr' } : u)) })
    as('mgr')
    const { body } = await ask('sid')
    expect(body.kind).toBe('setter')
    expect(body.teamRates.sitToSale).toBeCloseTo(0.3, 1) // Ana, Ben and Dee together
    expect((await table()).members.find((m) => m.id === 'sid')!.setter).toBe(true)
  })
  it('a setter\'s weekly goal in Sisu is read for the day', async () => {
    const goal = (id: string, n: number, from: string, to: string | null) => ({ id, org_id: 'o1', user_id: 'sid', weekly_inspections_target: n, weekly_sales_target: null, weekly_revenue_target: null, effective_from: from, effective_to: to })
    __forgetKeptForTests(); db = seed(TEAM(), { user_incentive_goals: [goal('g1', 5, '2026-01-01', '2026-11-30'), goal('g2', 8, '2026-12-01', null)] })
    as('mgr')
    expect((await ask('sid')).body).toMatchObject({ setsPerWeek: 8, sisuGoal: true, goal: null })
    expect((await ask('ana')).body).toMatchObject({ setsPerWeek: null, sisuGoal: false })
  })
  it('a closer is not coached on no-shows a setter booked, only on their own', async () => {
    const late = (setter: string) => [work('ana', setter, 90, { from: 9, every: 2, sat: (i) => i % 10 < 3, sold: (i) => i % 10 === 0 }), work('ben', 'ben', 90, { from: 9, every: 2, sat: (i) => i % 10 < 7, sold: (i) => i % 10 === 0 }), work('dee', 'dee', 90, { from: 9, every: 2, sat: (i) => i % 10 < 7, sold: (i) => i % 10 === 0 })]
    as('mgr')
    __forgetKeptForTests(); db = seed(late('sid'))
    expect((await ask('ana')).body.step).toBeNull()
    __forgetKeptForTests(); db = seed(late('ana'))
    expect((await ask('ana')).body.step).toMatchObject({ key: 'setToSit', against: 'team' })
  })
  it('the first 20 are counted from the first day, the newest included; visits with no result saved are counted once they are over', async () => {
    const recent = work('ana', 'sid', 9, { from: 1, every: 1, sat: () => true, sold: () => false })
    const open = work('ana', 'sid', 6, { from: 12, every: 2, sat: () => false, sold: () => false })
    open.opportunities.forEach((o) => { o.inspection_outcome = null; o.inspection_outcome_at = null })
    const today = work('ana', 'sue', 1, { from: 0.1, every: 1, sat: () => false, sold: () => false })
    today.opportunities[0].inspection_outcome = null
    __forgetKeptForTests(); db = seed([recent, open, today])
    as('mgr')
    const { body } = await ask('ana')
    expect([body.doneSoFar, body.unsaved]).toEqual([9, 6])
    expect(body.rates.sitToSale!.rate).toBeNull()
  })
  it('the table says for everyone what their own card says, and puts who needs help first', async () => {
    __forgetKeptForTests(); db = seed(TEAM(), { coaching_goals: [{ id: 'g', org_id: 'o1', user_id: 'ben', annual_income_goal: 200_000, avg_deal_value: 10_000, close_rate_override: null, stick_rate_override: null, commission_rate_override: 5 }], user_comp_plans: [] })
    for (const viewer of ['mgr', 'admin']) {
      as(viewer)
      const { members, shape } = await table()
      expect(shape).toBe('field')
      for (const m of members) expect([m.id, m.workOn]).toEqual([m.id, await onCard(m.id as string)])
      expect(members.find((m) => m.id === 'ana')!.workOn).toEqual({ label: 'Close rate', task: true, rank: 0, note: null })
      // The goal is in it: Ben has one, far off.
      expect(members.find((m) => m.id === 'ben')!.workOn).toMatchObject({ label: 'Own inspections', rank: 3 })
      expect(members.find((m) => m.id === 'mgr')!.workOn).toMatchObject({ label: 'First 20 sits', rank: 2 })
      expect(JSON.stringify(members)).not.toMatch(/dollars|\$/)
    }
    // Someone who sees only themselves gets their numbers and no table advice made from others.
    as('ana')
    const own = await table()
    expect(own.members.map((m) => [m.id, m.workOn])).toEqual([['ana', undefined]])
  })
  it('this month is marked as not over, by month only; a finished quarter is all full', async () => {
    __forgetKeptForTests(); db = seed(TEAM())
    as('mgr')
    const marks = async (lookback: string) => (await (await TREND(new NextRequest(`https://crm.example/api/coaching/trend?lookback=${lookback}`))).json()).team.buckets.map((b: Row) => !!b.soFar)
    expect(await marks('3mo')).toEqual([false, false, true])
    expect(await marks('prev_quarter')).toEqual([false, false, false])
    expect(await marks('4w')).toEqual([false, false, false, false])
  })
  it('the year is read once for the table, every period of it and each card; a new period or a saved goal is not a new read', async () => {
    __forgetKeptForTests(); db = seed(TEAM())
    as('mgr')
    const reads = () => read.filter((t) => t === 'rpt_sales').length
    await table()
    const once = reads()
    expect(once).toBeGreaterThan(0)
    await TREND(new NextRequest('https://crm.example/api/coaching/trend?lookback=12mo'))
    await ask('ana')
    expect(reads()).toBe(once)
    // Who may see it is asked every time, and another page is another read.
    as('ben')
    expect((await ask('ana')).status).toBe(403)
    as('mgr2')
    await table()
    expect(reads()).toBeGreaterThan(once)
    // Ten minutes later it is read again.
    const more = reads()
    jest.setSystemTime(NOW.getTime() + 601_000)
    await table()
    expect(reads()).toBeGreaterThan(more)
  })
  it('something saved a moment ago shows at once: a result, a sale, a visit, a Sisu goal', async () => {
    db = seed([work('ana', 'sid', 9, { from: 5, every: 2, sat: () => true, sold: () => false })], { user_incentive_goals: [] })
    as('mgr')
    const now = async () => { const { body } = await ask('ana'); return [body.doneSoFar, body.lately.counts.sales, body.lately.counts.booked, body.goal?.sales ?? null] }
    expect(await now()).toEqual([9, 0, 9, null])
    const at = iso(0.01)
    // The result alone, with no date on the deal but its own.
    db.tables.scheduled_appointments.push({ id: 'new', org_id: 'o1', opportunity_id: 'nd', lead_id: null, canvasser_user_id: 'sid', closer_user_id: 'ana', scheduled_for: at, created_at: at, updated_at: at, appointment_type: 'inspection', status: 'completed' })
    expect(await now()).toEqual([9, 0, 10, null])
    db.tables.opportunities.push({ id: 'nd', org_id: 'o1', owner_user_id: 'ana', setter_user_id: 'sid', lead_id: null, status: 'open', created_at: at, updated_at: at, inspection_outcome: 'said_no', inspection_outcome_at: at })
    expect(await now()).toEqual([10, 0, 10, null])
    db.tables.order_form_contracts = [{ id: 'c1', org_id: 'o1', updated_at: at }]
    db.tables.rpt_sales.push({ org_id: 'o1', contract_id: 'c1', opportunity_id: 'nd', agreement_type: 'installation', amount: 1, signed_at: at, closer_user_id: 'ana', setter_user_id: 'sid' })
    expect(await now()).toEqual([10, 1, 10, null])
    db.tables.user_incentive_goals.push({ id: 'g', org_id: 'o1', user_id: 'ana', weekly_sales_target: 1, weekly_revenue_target: null, effective_from: '2026-01-01', effective_to: null, updated_at: at })
    expect((await now())[3]).toBe(5)
    // Another company's save is no reason to read again.
    const reads = read.filter((t) => t === 'rpt_sales').length
    db.tables.opportunities.push({ id: 'zz', org_id: 'o2', updated_at: iso(0), inspection_outcome_at: iso(0) })
    await now()
    expect(read.filter((t) => t === 'rpt_sales').length).toBe(reads)
  })
  it('a failed read is not kept', async () => {
    __forgetKeptForTests(); db = seed(TEAM()); as('mgr'); broken = 'scheduled_appointments'
    expect((await ask('ana')).status).toBe(500)
    broken = ''
    expect((await ask('ana')).status).toBe(200)
  })
  it('first 20 sits: only for someone new whose job it is', async () => {
    const user = (id: string, role: string, created: string) => ({ ...person(id, role, 't1'), created_at: created })
    __forgetKeptForTests(); db = seed([work('old', 'sid', 7, { from: 200, every: 5, sat: () => true, sold: () => false })], { users: [...USERS, user('old', 'rep', '2024-01-01'), user('newer', 'rep', iso(9)), user('since', 'rep', '2024-01-01'), user('office', 'operations', iso(9))] })
    as('mgr')
    const label = async (id: string) => (await table()).members.find((m) => m.id === id)!.workOn!.label
    expect(await label('newer')).toBe('First 20 sits')
    expect([await label('old'), await label('since'), await label('office')]).toEqual(['Not enough to compare', 'Nothing on record', 'Nothing on record'])
  })
  it('someone whose visits were booked and never answered is not "self-gen": the results are the step', async () => {
    const open = work('cal', 'sid', 24, { from: 3, every: 5, sat: () => false, sold: () => false })
    open.scheduled_appointments[0].outcome_not_recorded_at = iso(1) // closed out by the owner
    open.opportunities.forEach((o) => { o.inspection_outcome = null; o.inspection_outcome_at = null })
    const sales = open.opportunities.slice(0, 6).map((o, i): Row => ({ org_id: 'o1', contract_id: `z${i}`, opportunity_id: o.id, agreement_type: 'installation', amount: 1, signed_at: iso(2 + i * 9), closer_user_id: 'cal', setter_user_id: 'sid' }))
    open.rpt_sales.push(...sales)
    __forgetKeptForTests(); db = seed([open])
    as('admin')
    const { body } = await ask('cal')
    expect([body.noSits, body.unsaved]).toEqual([false, 11]) // 12 in the last 60 days, one closed out
    expect((await table()).members.find((m) => m.id === 'cal')!.workOn).toMatchObject({ label: 'Save 11 results', rank: 1 })
    expect(coachCard(body, null, null, false).title).toBe('Save 11 results')
  })
  it('nobody signed in 20 or more sits', async () => {
    __forgetKeptForTests(); db = seed([work('ana', 'sid', 60, { from: 9, every: 2, sat: (i) => i % 2 === 0, sold: () => false })])
    as('mgr')
    const { body } = await ask('ana')
    expect(body.rates.sitToSale!.rate).toBe(0)
    expect(coachCard(body, null, null, false)).toMatchObject({ title: 'Close rate', rank: 0, say: expect.stringContaining(`None of ${body.rates.sitToSale!.sample} sits has signed yet.`) })
  })
  it('a company that sells by quote: the table counts quotes sent and how many get approved, for a person and the company', async () => {
    // Cal sent 30, 12 of them approved; Ana sent 3; someone who has left sent 5.
    const q = (who: string, i: number, yes: boolean) => ({ id: `q-${who}-${i}`, org_id: 'o1', opportunity_id: `d-${who}-${i}`, status: yes ? 'accepted' : 'sent', sent_at: iso(40 + i), accepted_at: yes ? iso(38 + i) : null, created_by: null })
    const proposals = [...Array.from({ length: 30 }, (_, i) => q('cal', i, i < 12)), ...Array.from({ length: 3 }, (_, i) => q('ana', i, false)), ...Array.from({ length: 5 }, (_, i) => q('gone', i, false))]
    __forgetKeptForTests(); db = seed([], { orgs: [{ id: 'o1', timezone: 'America/New_York', plan_entitlements: null, settings: { profile: { id: 'lawn_landscape', version: 6 } } }], proposals, opportunities: proposals.map((x) => ({ id: x.opportunity_id, org_id: 'o1', owner_user_id: x.id.split('-')[1], created_at: x.sent_at, inspection_outcome: null, inspection_outcome_at: null })) })
    as('admin')
    const body = await table()
    const cal = body.members.find((m) => m.id === 'cal')!
    expect(body.shape).toBe('quotes')
    expect(cal).toMatchObject({ quotes: 30, close: { rate: 0.4, sample: 30 } })
    expect(body.team).toMatchObject({ quotes: 38, close: { sample: 38 } })
    expect(cal.workOn).toEqual(await onCard('cal'))
  })
})

it('their own Sisu goal comes first, its dollars only for a viewer who sees dollars; else the income goal', async () => {
  __forgetKeptForTests(); db = seed(TEAM(), { user_incentive_goals: [{ id: 'g', org_id: 'o1', user_id: 'ana', weekly_sales_target: 1, weekly_revenue_target: 7000, effective_from: '2026-01-01', effective_to: null }, { id: 'h', org_id: 'o1', user_id: 'ben', weekly_sales_target: 9, weekly_revenue_target: 1, effective_from: '2026-01-01', effective_to: null }] })
  as('mgr')
  const plain = (await ask('ana')).body
  expect(plain.goal).toEqual({ sales: 5, dollars: null })
  as('admin')
  const full = (await ask('ana')).body
  expect(full.goal).toEqual({ sales: 5, dollars: 31000 })
})

it('what a goal is worked back with: matched rates, the best full month, working days, and sales no sit of this month explains', async () => {
  // Ana sat 60 of 100 (12 signed). This month: one sale from an October inspection, one with no result saved anywhere, one change order.
  const past = work('ana', 'sid', 100, { from: 40, every: 2, sat: (i) => i % 5 < 3, sold: (i) => i % 25 < 3 })
  const old = past.opportunities.find((o) => o.inspection_outcome === 'said_no')!
  __forgetKeptForTests(); db = seed([past], {})
  const sale = (contract_id: string, opportunity_id: string | null, agreement_type = 'installation') => ({ org_id: 'o1', contract_id, opportunity_id, agreement_type, amount: 9000, signed_at: iso(3), closer_user_id: 'ana', setter_user_id: null })
  db.tables.opportunities.push({ id: 'bare', org_id: 'o1', owner_user_id: 'ana', setter_user_id: null, lead_id: null, status: 'won', created_at: iso(4), updated_at: iso(4), inspection_outcome: null, inspection_outcome_at: null })
  db.tables.rpt_sales.push(sale('x1', old.id as string), sale('x2', 'bare'), sale('x3', 'bare', 'change_order'), sale('x4', null, 'soft_wash'))
  as('admin')
  const { body } = await ask('ana')
  expect(body.month.counts).toMatchObject({ sits: 0, sales: 3 })
  expect(body.oddSales).toEqual({ noResult: 1, earlier: 1 })
  // Planning counts the sale with no sit; the coached rate does not.
  expect(body.salesNoSit).toBe(1)
  expect([body.month.workdays, body.next]).toEqual([13, { label: 'January 2027', workdays: 21 }])
  expect(body.rates.setToSit!.rate).toBeCloseTo(0.6, 1)
  expect(body.rates.sitToSale!.rate).toBeLessThan(0.4)
  expect(body.best.sits!.count).toBeGreaterThanOrEqual(8)
  expect(body.outlook.bestStretch).toBeGreaterThan(0)
  // Never dollars in any of it, and another company's work changes nothing.
  as('mgr')
  expect(JSON.stringify((await ask('ana')).body)).not.toMatch(/"dollars":\d|9000|10000/)
})

it('one close rate and one meaning of a sit: the table, the tiles and the card agree, whatever period is on screen', async () => {
  const past = work('ana', 'sid', 60, { from: 25, every: 2, sat: () => true, sold: (i) => i % 5 === 0 })
  // Eight more sat this month and are saved only as updates: the deal itself says nothing yet. Three sales came with no sit at all.
  const month = work('ana', 'sid', 8, { from: 2, every: 1, sat: () => false, sold: () => false })
  month.opportunities.forEach((o) => { o.inspection_outcome = null; o.inspection_outcome_at = null })
  __forgetKeptForTests(); db = seed([past, month], { inspection_status_updates: month.opportunities.map((o, i) => ({ id: `u${i}`, org_id: 'o1', opportunity_id: o.id, lead_id: null, outcome: 'said_no', created_at: iso(2 + i) })) })
  for (let i = 0; i < 3; i++) db.tables.rpt_sales.push({ org_id: 'o1', contract_id: `n${i}`, opportunity_id: `bare${i}`, agreement_type: 'installation', amount: 1, signed_at: iso(3), closer_user_id: 'ana', setter_user_id: null })
  as('admin')
  const card = (await ask('ana')).body
  expect(card.month.counts).toMatchObject({ sits: 8, sales: 3 })
  for (const lookback of ['4w', '3mo', '12mo']) {
    const body = await (await TREND(new NextRequest(`https://crm.example/api/coaching/trend?lookback=${lookback}`))).json()
    const ana = body.members.find((m: Row) => m.id === 'ana')
    expect([lookback, ana.close.rate, ana.close.sample]).toEqual([lookback, card.rates.sitToSale!.rate, card.rates.sitToSale!.sample])
    expect(body.team.close.rate).toBeCloseTo(ana.close.rate)
    if (lookback === '3mo') expect(ana.buckets[2].sits).toBe(8)
    expect(body.members.find((m: Row) => m.id === 'ben').close).toEqual({ rate: null, sample: 0, days: null })
  }
})
it('a count forecast that has not beaten "nothing more" is not sent as likely', async () => {
  __forgetKeptForTests(); db = seed([work('ana', 'sid', 12, { from: 3, every: 6, sat: () => true, sold: () => true })])
  as('admin')
  const { body } = await ask('ana')
  expect([body.sold!.likely, body.outlook.likely, body.outlook.high]).toEqual([null, null, null])
  expect(body.outlook.bestStretch).toBeGreaterThan(0)
})
it('saving a goal leaves the two old work-week columns as they were', async () => {
  __forgetKeptForTests(); db = seed([], { coaching_goals: [{ id: 'g', org_id: 'o1', user_id: 'ana', annual_income_goal: 1, working_days_per_week: 6, working_weeks_per_year: 44 }], user_comp_plans: [] })
  as('ana')
  expect((await SAVE(new NextRequest('https://crm.example/api/coaching/goals', { method: 'PUT', body: JSON.stringify({ userId: 'ana', annual_income_goal: 90000 }) }))).status).toBe(200)
  expect((await (await GOALS(new NextRequest('https://crm.example/api/coaching/goals?userId=ana'))).json()).goals).toMatchObject({ annual_income_goal: 90000, working_days_per_week: 6, working_weeks_per_year: 44 })
})

describe('small numbers', () => {
  it('two sales: real counts, no finish, no rate, and the reason in words', async () => {
    __forgetKeptForTests(); db = seed([work('ana', 'sid', 6, { from: 3, every: 12, sat: () => true, sold: (i) => i < 2 })])
    as('admin')
    const { body } = await ask('ana')
    expect(body.sold).toMatchObject({ soFar: 10_000, likely: null, low: null, high: null, why: 'few_sales' })
    expect(body.step).toBeNull()
    expect(noStepLine(body)).toMatch(/^Too early to tell\. Only \d sits in the last year are old enough to judge; a rate takes 20\.$/)
    expect(monthLine(body)).toBe('Sold $10,000 so far this month, with 17 days left.')
    expect(finishRow(body.sold!)).toBeNull()
  })
  it('nothing at all: the card still answers, and a new person has no "before" to fall behind', async () => {
    as('admin')
    const { body } = await ask('cal')
    expect(body).toMatchObject({ empty: true, step: null, month: { label: 'December 2026', daysLeft: 17, counts: { sets: 0, sits: 0, sales: 0 } }, sold: { soFar: 0, likely: null } })
    expect(noStepLine(body)).toMatch(/Nothing recorded/)
    __forgetKeptForTests(); db = seed([work('ana', 'sid', 30, { from: 1, every: 1, sat: () => true, sold: () => false })])
    expect((await ask('ana')).body.step).toBeNull()
  })
  it('a finish is shown only when it beat "nothing more" on four of their own past months', () => {
    const t = (months: number, averageMiss: number, nothingMiss?: number) => ({ left: 10, months, averageMiss, insideRange: 1, nothingMiss })
    expect(personFinishRefusal(null)).toBe('untested')
    expect(personFinishRefusal(t(3, 1, 100))).toBe('untested')
    expect(personFinishRefusal(t(6, 100))).toBe('untested')
    expect(personFinishRefusal(t(6, 95, 100))).toBe('no_better')
    expect(personFinishRefusal(t(6, 60, 100))).toBeNull()
    // By hand: $1,000 sold every day; with 10 days left, "nothing more" misses by exactly $10,000 and the pace by nothing.
    const rows = Array.from({ length: 300 }, (_, i) => ({ day: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10), amount: 1000, sale: true }))
    const back = lookBack(rows, '2026-10-21', 10)!
    expect([Math.round(back.averageMiss), back.nothingMiss]).toEqual([0, 10_000])
  })
  it('steady sales earn a finish with its own test beside it; at the end of the month it goes quiet', async () => {
    __forgetKeptForTests(); db = seed([work('ana', 'sid', 110, { from: 0.2, every: 3, sat: () => true, sold: () => true })])
    as('admin')
    const { body } = await ask('ana')
    expect(body.sold!.likely).toBeGreaterThan(body.sold!.soFar)
    expect(finishRow(body.sold!)).toEqual({ value: expect.stringMatching(/^\$/), note: expect.stringMatching(/Off by about \$[\d,]+ on the last \d+ full months/) })
    jest.setSystemTime(new Date('2026-12-31T20:00:00Z'))
    const last = (await ask('ana')).body
    expect(last.month.daysLeft).toBe(0)
    expect(last.sold!.likely).toBeNull()
    expect(finishRow(last.sold!)).toBeNull()
  })
})

it('a setter with no doors is not told how few', async () => {
  __forgetKeptForTests(); db = seed([work('ana', 'sid', 8, { from: 20, every: 3, sat: () => true, sold: () => false })])
  as('admin')
  const { body } = await ask('sid')
  expect(body.thin).toEqual([{ key: 'setToSit', sample: 8 }])
  expect(noStepLine({ ...body, thin: [] })).not.toContain('doors')
})

it.each([['2026-12-14T17:00:00Z', 60_000], ['2026-12-15T04:59:30Z', 30_000], ['2026-07-15T03:59:30Z', 30_000]])('asked at %s, the answer may be shown again for %i ms: a minute, or until the company\'s midnight', async (now, want) => {
  jest.setSystemTime(new Date(now))
  as('admin')
  expect((await ask('ana')).body.freshForMs).toBe(want)
})

describe('days are the company\'s', () => {
  it.each([
    // 11:30 PM on the last evening is still that month in New York, in winter time and in summer time.
    ['2026-12-01T04:30:00Z', '2026-12-05T17:00:00Z', 0], ['2026-12-01T05:30:00Z', '2026-12-05T17:00:00Z', 1],
    ['2026-11-01T03:30:00Z', '2026-11-05T17:00:00Z', 0], ['2026-11-01T04:30:00Z', '2026-11-05T17:00:00Z', 1],
    ['2026-03-01T04:30:00Z', '2026-03-09T17:00:00Z', 0], ['2026-04-01T04:30:00Z', '2026-04-02T17:00:00Z', 1],
  ])('signed %s, asked %s: %i in the month', async (signed, now, want) => {
    __forgetKeptForTests(); db = seed([], { rpt_sales: [{ org_id: 'o1', contract_id: 'c', opportunity_id: 'd', agreement_type: 'installation', amount: 500, signed_at: signed, closer_user_id: 'ana', setter_user_id: null }] })
    jest.setSystemTime(new Date(now))
    as('admin')
    const { body } = await ask('ana')
    expect([body.month.counts.sales, body.sold!.soFar]).toEqual([want, want * 500])
  })
})

it('a company that sells by quote: its own words, quotes and approvals by the deal\'s owner', async () => {
  const quote = (i: number, owner: string, yes: boolean) => ({ id: `q-${owner}-${i}`, org_id: 'o1', opportunity_id: `d-${owner}-${i}`, status: yes ? 'accepted' : 'sent', sent_at: iso(20 + i), accepted_at: yes ? iso(18 + i) : null, created_by: 'admin' })
  const many = (owner: string, every: number) => Array.from({ length: 60 }, (_, i) => quote(i, owner, i % every === 0))
  const proposals = [...many('ana', 6), ...many('ben', 2), ...many('dee', 2)]
  __forgetKeptForTests(); db = seed([], { orgs: [{ id: 'o1', timezone: 'America/New_York', plan_entitlements: null, settings: { profile: { id: 'lawn_landscape', version: 6 } } }], proposals, opportunities: proposals.map((q) => ({ id: q.opportunity_id, org_id: 'o1', owner_user_id: q.id.split('-')[1], created_at: q.sent_at, inspection_outcome: null, inspection_outcome_at: null })) })
  as('mgr')
  const { body } = await ask('ana')
  expect(body.shape).toBe('quotes')
  expect(body.step).toMatchObject({ key: 'quoteToSale', against: 'team' })
  expect(`${stepTitle(body.step!, body.words)} ${stepLine(body.step!, body.words)} ${gainLine(body.step!, body.words)}`).not.toMatch(/inspection|door|\bsit/i)
  expect(body.words).toEqual({ sets: 'Estimate visits set', sits: 'Visits done', visits: 'Estimate visits' })
})

it.each(['scheduled_appointments', 'opportunities', 'rpt_sales', 'users', 'orgs'])('a failed read of %s is an error, never a 0', async (table) => {
  as('mgr'); broken = table
  expect((await ask('ana')).status).toBeGreaterThanOrEqual(500)
})
it('the sales are asked for once by the forecast and once by the counts', async () => {
  as('admin')
  await ask('ana')
  expect(read.filter((t) => t === 'rpt_sales')).toHaveLength(2)
})

describe('less work than before', () => {
  it('a slow season for everyone is never held against one person; falling more than the team is said, and is not the step', async () => {
    const busy = (c: string, s: string, recent: number) => [work(c, s, recent, { from: 1, every: 80 / recent, sat: () => true, sold: (i) => i % 4 === 0 }), work(c, s, 120, { from: 95, every: 1.5, sat: () => true, sold: (i) => i % 4 === 0 })]
    __forgetKeptForTests(); db = seed([...busy('ana', 'sid', 10), ...busy('ben', 'sue', 10), ...busy('dee', 'sam', 10)])
    as('mgr')
    expect((await ask('ana')).body.fewer).toBeNull()
    __forgetKeptForTests(); db = seed([...busy('ana', 'sid', 5), ...busy('ben', 'sue', 60), ...busy('dee', 'sam', 60)])
    const { body } = await ask('ana')
    expect(body.step).toBeNull()
    expect(fewerLine(body, false)).toMatch(/^Fewer inspections were booked for them: 5 in the last 90 days, 120 in the \d+ days before\. The rest of the team did not drop as much\.$/)
    expect(fewerLine((await ask('sid')).body, false)).toMatch(/^Fewer inspections set: 5 /)
    as('ana') // alone on her own page: no team, so nothing is said about one
    expect((await ask('ana')).body.fewer).toBeNull()
  })
  it('a steady or growing person is never "fewer" because a teammate was hired or grew', async () => {
    const steady = (c: string, s: string) => work(c, s, 100, { from: 1, every: 3, sat: () => true, sold: (i) => i % 4 === 0 })
    const hired = (c: string, s: string, days = 80) => work(c, s, 80, { from: 1, every: days / 80, sat: () => true, sold: (i) => i % 4 === 0 })
    as('mgr')
    // Dee was hired 80 days ago and is busy; Ben is as steady as Ana.
    __forgetKeptForTests(); db = seed([steady('ana', 'sid'), steady('ben', 'sue'), hired('dee', 'sam')])
    for (const id of ['ana', 'sid']) expect([id, (await ask(id)).body.fewer]).toEqual([id, null])
    // Ana really did drop, but only one teammate was here before: no team to hold her against.
    const dropped = [work('ana', 'sid', 4, { from: 1, every: 20, sat: () => true, sold: () => false }), work('ana', 'sid', 100, { from: 95, every: 1.5, sat: () => true, sold: () => false })]
    __forgetKeptForTests(); db = seed([...dropped, steady('ben', 'sue'), hired('dee', 'sam')])
    expect((await ask('ana')).body.fewer).toBeNull()
    __forgetKeptForTests(); db = seed([...dropped, steady('ben', 'sue'), steady('dee', 'sam')])
    expect((await ask('ana')).body.fewer).toMatchObject({ recent: 4 })
    // Everyone grew, the others more than Ana.
    const grew = (c: string, s: string, n: number) => [steady(c, s), work(c, s, n, { from: 1.5, every: 85 / n, sat: () => true, sold: () => false })]
    __forgetKeptForTests(); db = seed([...grew('ana', 'sid', 10), ...grew('ben', 'sue', 120), ...grew('dee', 'sam', 120)])
    expect((await ask('ana')).body.fewer).toBeNull()
  })
  it('too little, too short a past, or one other person: nothing is said', () => {
    const own = { recent: 5, before: 100, recentDays: 90, beforeDays: 200 }
    const day = 86_400_000
    const cut = 200 * day
    const mate = (id: string, from = 0) => Array.from({ length: 100 }, (_, i) => ({ id, t: (from + (i * (290 - from)) / 100) * day }))
    const team = [...mate('b'), ...mate('c')]
    expect(fewerThanTeam(own, team, cut)).toEqual(own)
    expect(fewerThanTeam({ ...own, beforeDays: 44 }, team, cut)).toBeNull()
    expect(fewerThanTeam({ ...own, recent: 0, before: 19 }, team, cut)).toBeNull()
    expect(fewerThanTeam(own, mate('b'), cut)).toBeNull()
    expect(fewerThanTeam(own, [...mate('b'), ...mate('c', 170)], cut)).toBeNull()
    expect(fewerThanTeam({ ...own, recent: 45 }, [...team, ...mate('b', 200)], cut)).toBeNull()
  })
})

describe('the one step', () => {
  const step = (key: LearnedStep['key'], rate: number | null, sample: number, more: Partial<LearnedStep> = {}): LearnedStep => ({ key, rate, sample, days: 90, before: null, best: null, move: null, ...more })
  const base = { kind: 'closer' as const, team: [] as LearnedStep[], perMonth: { setToSit: 20, sitToSale: 10 }, averageSale: 12_000 }
  const W = { sets: 'Sets', sits: 'Sits', visits: 'Inspections' }
  it('names the biggest gain, carried to sales, with the counts behind it', () => {
    const s = coachStep({ ...base, steps: [step('setToSit', 0.5, 60), step('sitToSale', 0.2, 30)], team: [step('setToSit', 0.8, 100), step('sitToSale', 0.45, 100)] }).step!
    // 10 sits a month x 25 points = 2.5 sales; 20 booked x 30 points x 20% = 1.2.
    expect(s).toMatchObject({ key: 'sitToSale', against: 'team', gain: { of: 'sales' } })
    expect(s.gain.count).toBeCloseTo(2.5)
    expect(`${stepTitle(s, W)}: ${stepLine(s, W)} ${gainLine(s, W)}`).toBe('Close rate: 20% of sits end in a sale (6 of 30, last 90 days). The rest of the team: 45% (45 of 100, last 90 days). The newest are left out: they are still being decided. Matching the team is about 3 more sales a month ($30,000), if the rest stays the same.')
    // No tenths of a sale, and no "0 more sales a month".
    expect([0.4, 0.95, 1.4].map((count) => gainLine({ ...s, gain: { count, of: 'sales', dollars: null } }, W).split(', if')[0])).toEqual(['Matching the team is about 1 more sale every 3 months', 'Matching the team is about 1 more sale a month', 'Matching the team is about 1 more sale a month'])
    expect(stepLine({ ...s, now: { value: 1 / 26, sample: 26, days: 90 } }, W)).toMatch(/^4% of sits end in a sale \(1 of 26/)
  })
  it('well behind the team with too few to be sure: said, never a step; a small gap says nothing', () => {
    const at = (rate: number, sample: number) => coachStep({ ...base, steps: [step('sitToSale', rate, sample)], team: [step('sitToSale', 0.3, 60)] })
    const two = at(2 / 26, 26)
    expect(two.step).toBeNull()
    expect(watchLine(two.watch!, W)).toBe('2 of 26 signed. Could be chance. Look again at 50.')
    expect(at(1 / 40, 40)).toMatchObject({ step: { key: 'sitToSale' }, watch: null })
    expect([at(6 / 26, 26).watch, at(4 / 26, 26).watch]).toEqual([null, null]) // more than half the team's rate
    // Their own past alone is not the team.
    expect(coachStep({ ...base, steps: [step('sitToSale', 2 / 26, 26, { before: { rate: 0.3, sample: 60 } as never })] }).watch).toBeNull()
  })
  it('a gap no bigger than chance is not a step, nor is being ahead; both were compared', () => {
    expect(coachStep({ ...base, steps: [step('sitToSale', 0.3, 25)], team: [step('sitToSale', 0.36, 40)] })).toEqual({ step: null, ahead: null, watch: null, compared: ['team'], same: { sitToSale: ['team'] } })
    // Clearly ahead is said as what goes well, by the same test.
    expect(coachStep({ ...base, steps: [step('sitToSale', 0.6, 60)], team: [step('sitToSale', 0.3, 100)] })).toMatchObject({ step: null, ahead: { key: 'sitToSale', against: 'team', now: { value: 0.6 }, then: { value: 0.3 } } })
  })
  it('nothing compared is "too early", never "fine"', () => {
    const none = { step: null, words: W, empty: false }
    expect(noStepLine({ ...none, compared: [], thin: [{ key: 'setToSit', sample: 8 }] })).toBe('Too early to tell. Only 8 sets in the last year have a result saved; a rate takes 20.')
    expect(noStepLine({ ...none, compared: [], thin: [] })).toBe('There is no earlier rate and no team to compare with yet.')
    expect(noStepLine({ ...none, compared: ['team', 'past'], thin: [] })).toBe('Not clearly behind the team or their own past.')
    expect(coachStep({ ...base, steps: [step('sitToSale', 0.1, 40)] })).toEqual({ step: null, ahead: null, watch: null, compared: [], same: {} })
  })
  it('without a close rate the gain is said in sits, never made up in sales or dollars', () => {
    const s = coachStep({ ...base, steps: [step('setToSit', 0.4, 60), step('sitToSale', null, 9)], team: [step('setToSit', 0.8, 90)] }).step!
    expect(s.gain).toEqual({ count: expect.closeTo(8), of: 'sits', dollars: null })
  })

  /** Whole years of made-up work, everyone equally good: how often does a card still name a step? */
  const play = (kind: 'closer' | 'setter', cards: number, weak = 1, what: 'step' | 'watch' = 'step') => {
    let seed0 = 7
    const rnd = () => { seed0 = (seed0 * 1664525 + 1013904223) % 4294967296; return seed0 / 4294967296 }
    let named = 0
    for (let c = 0; c < cards; c++) {
      const history: ForecastHistory = { doors: [], sets: [], sits: [], sales: [], payments: [] }
      const doors: { user_id: string; at: string }[] = []
      for (const who of ['me', 'a', 'b', 'c']) {
        const n = 40 + Math.floor(rnd() * 120)
        const less = who === 'me' ? weak : 1
        for (let i = 0; i < n; i++) {
          const at = iso(8 + rnd() * 350)
          const id = `${who}${i}`
          const credit = { setterId: who, closerId: who }
          if (kind === 'setter') for (let k = 0; k < 30; k++) doors.push({ user_id: who, at: iso(rnd() * 360) })
          history.sets.push({ at, opportunityId: id, leadId: null, ...credit })
          if (rnd() > 0.55 * (kind === 'setter' ? less : 1)) continue
          history.sits.push({ at, opportunityId: id, leadId: null, ...credit })
          if (rnd() < 0.3 * less) history.sales.push({ signedAt: at, projectCost: 1, opportunityId: id, ...credit })
        }
      }
      const learn = (ids: string[]) => learnFunnel(creditedHistory(history, new Set(ids), kind, doors), NOW, []).steps
      if (coachStep({ kind, steps: learn(['me']), team: learn(['a', 'b', 'c']), perMonth: { doorToSet: 300, setToSit: 12, sitToSale: 7 }, averageSale: null })[what]) named++
    }
    return named / cards
  }
  it('someone who is not behind is named about 1 time in 20, not 1 in 3; someone far behind usually is', () => {
    const [closer, setter] = [play('closer', 800), play('setter', 300)]
    expect(closer).toBeLessThan(0.07)
    expect(setter).toBeLessThan(0.07)
    expect(play('setter', 200, 0.4)).toBeGreaterThan(0.8)
    // Someone as good as the rest has "watch it" on the card rarely: it asks a manager to look once.
    expect(play('closer', 800, 1, 'watch')).toBeLessThan(0.05)
  })
})

it('people\'s parts added up are the same rates as all their records learned together', () => {
  let x = 3
  const rnd = () => { x = (x * 1664525 + 1013904223) % 4294967296; return x / 4294967296 }
  const history: ForecastHistory = { doors: [], sets: [], sits: [], sales: [], payments: [] }
  const doors: { user_id: string; at: string }[] = []
  const ids = ['a', 'b', 'c', 'd']
  for (let i = 0; i < 900; i++) {
    const credit = { setterId: ids[Math.floor(rnd() * 4)], closerId: ids[Math.floor(rnd() * 4)] }
    const at = iso(rnd() * 360)
    history.sets.push({ at, opportunityId: `o${i}`, leadId: null, fromDoor: rnd() < 0.5, ...credit } as never)
    if (rnd() < 0.6) history.sits.push({ at, opportunityId: `o${i}`, leadId: null, setterId: credit.setterId, closerId: ids[Math.floor(rnd() * 4)] })
    if (rnd() < 0.2) history.sales.push({ signedAt: iso(rnd() * 360), projectCost: 1, opportunityId: `o${i}`, ...credit })
    for (let k = 0; k < 5; k++) doors.push({ user_id: ids[Math.floor(rnd() * 4)], at: iso(rnd() * 360) })
  }
  const index = coachIndex(history, doors)
  for (const kind of ['setter', 'closer'] as const) for (const group of [['a'], ['b', 'c'], ids]) {
    expect(learnParts(group.map((id) => index.parts(id, kind, false)), NOW)).toEqual(learnFunnel(creditedHistory(history, new Set(group), kind, doors), NOW, []).steps)
  }
})

describe('someone who sells without inspections (all self-generated)', () => {
  /** `n` sales with a deal and no visit, one every `every` days. */
  const bare = (closer: string, n: number, every = 15, from = 3) => {
    const at = (i: number) => iso(from + i * every)
    return {
      scheduled_appointments: [] as Row[],
      opportunities: Array.from({ length: n }, (_, i): Row => ({ id: `s-${closer}-${i}`, org_id: 'o1', owner_user_id: closer, setter_user_id: null, lead_id: null, status: 'won', created_at: at(i), updated_at: at(i), inspection_outcome: null, inspection_outcome_at: null, is_self_generated: true })),
      rpt_sales: Array.from({ length: n }, (_, i): Row => ({ org_id: 'o1', contract_id: `sc-${closer}-${i}`, opportunity_id: `s-${closer}-${i}`, agreement_type: 'installation', amount: 10_000, signed_at: at(i), closer_user_id: closer, setter_user_id: null })),
    }
  }
  const quote = (id: string, deal: string | null, daysAgo: number, more: Row = {}): Row => ({ id, org_id: 'o1', opportunity_id: deal, status: 'sent', sent_at: iso(daysAgo), accepted_at: null, created_by: 'cal', ...more })
  it('no inspections at all: read as how they sell, from their records', async () => {
    __forgetKeptForTests(); db = seed([...TEAM(), bare('cal', 9)])
    as('admin')
    const { body } = await ask('cal')
    expect(body).toMatchObject({ noSits: true, salesNoSit: 9, salesCounted: 9, step: null, thin: [] })
    expect(body.best.sales!.count).toBeGreaterThan(0)
    expect(body.rates.quoteToSale).toEqual({ rate: null, sample: 0 })
  })
  it('the same sales with their inspections saved: as before, too few sits to know', async () => {
    __forgetKeptForTests(); db = seed([...TEAM(), work('cal', 'sid', 9, { from: 3, every: 15, sat: () => true, sold: () => true })])
    as('admin')
    expect((await ask('cal')).body).toMatchObject({ noSits: false, salesNoSit: 0, salesCounted: 9 })
  })
  it('a mix: most without is how they sell; most with is not', async () => {
    as('admin')
    __forgetKeptForTests(); db = seed([bare('cal', 6), work('cal', 'sid', 4, { from: 4, every: 20, sat: () => true, sold: () => true })])
    expect((await ask('cal')).body.noSits).toBe(true)
    __forgetKeptForTests(); db = seed([bare('cal', 4), work('cal', 'sid', 6, { from: 4, every: 20, sat: () => true, sold: () => true })])
    expect((await ask('cal')).body.noSits).toBe(false)
  })
  it('two sales say nothing yet; 20 judged sits always mean sits', async () => {
    as('admin')
    __forgetKeptForTests(); db = seed([bare('cal', 2)])
    expect((await ask('cal')).body.noSits).toBe(false)
    __forgetKeptForTests(); db = seed([bare('cal', 20, 7), work('cal', 'sid', 40, { from: 2, every: 5, sat: () => true, sold: (i) => i % 8 === 0 })])
    const { body } = await ask('cal')
    expect(body.noSits).toBe(false)
    expect(body.salesNoSit * 3).toBeGreaterThan(body.salesCounted)
  })
  it('20 sent quotes give a rate of their own; an approved draft that was never sent is not one of them', async () => {
    const deals = bare('cal', 9)
    const quotes = [
      ...Array.from({ length: 24 }, (_, i) => quote(`q${i}`, i < 6 ? `s-cal-${i + 2}` : null, 30 + i * 5)),
      quote('older', 's-cal-2', 200), // the same sold deal: only its newest quote is the approved one
      ...Array.from({ length: 30 }, (_, i) => quote(`draft${i}`, null, 40, { status: 'accepted', sent_at: null, accepted_at: iso(40 + i) })),
    ]
    __forgetKeptForTests(); db = seed([...TEAM(), deals], { proposals: quotes })
    as('admin')
    const { body } = await ask('cal')
    expect(body.rates.quoteToSale).toEqual({ rate: 6 / 24, sample: 24 })
    expect(body.lately.quotes).toBe(12)
  })
  it('their own doors are counted, nobody else’s', async () => {
    const knock = (user_id: string, i: number): Row => ({ id: `k${user_id}${i}`, org_id: 'o1', user_id, lead_id: `h${user_id}${i}`, created_at: iso(5 + i), source: 'canvass', disposition: 'not_home', leads: { lat: 1, lng: 1 } })
    __forgetKeptForTests(); db = seed([bare('cal', 5)], { canvass_knocks: [...Array.from({ length: 12 }, (_, i) => knock('cal', i)), ...Array.from({ length: 9 }, (_, i) => knock('ben', i))] })
    as('admin')
    expect((await ask('cal')).body.lately.doors).toBe(12)
  })
  it('a setter is never read this way', async () => {
    __forgetKeptForTests(); db = seed([bare('sid', 9)].map((x) => ({ ...x, rpt_sales: x.rpt_sales.map((r) => ({ ...r, closer_user_id: 'cal', setter_user_id: 'sid' })) })))
    as('admin')
    expect((await ask('sid')).body.noSits).toBe(false)
  })
})
