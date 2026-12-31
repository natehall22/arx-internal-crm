/** @jest-environment node */
/** Team Coaching: whose numbers and goals a person may open or change, every row counted past 1,000, and a failed read is an error. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
let db: ReturnType<typeof createFakeDb>
let who: Row
let broken = ''
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: who, authUser: { id: who.id } }) }))
/** As the database: at most 1,000 rows an answer, however many were asked for. */
function capped(q: Record<string, unknown>) {
  if (!q.then) return q
  const then = (q.then as (ok: (r: { data: unknown }) => unknown, no?: unknown) => unknown).bind(q)
  q.then = (ok: (r: { data: unknown }) => unknown, no?: unknown) => then((r) => ok({ ...r, data: Array.isArray(r.data) ? r.data.slice(0, 1000) : r.data }), no)
  return q
}
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => {
  const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
  return { ...client, from: (t: string) => { if (t === broken) throw new Error('down'); return capped(client.from(t)) } }
} }))

import { NextRequest } from 'next/server'
import { __forgetKeptForTests } from '@/lib/keep-for'
import { GET as trend } from '@/app/api/coaching/trend/route'
import { GET as goals, PUT as save } from '@/app/api/coaching/goals/route'

const person = (id: string, role: string, team_id: string | null, more: Row = {}): Row => ({ id, org_id: 'o1', role, team_id, region_id: null, full_name: id, active: true, show_in_reports: true, ...more })
const USERS = [
  person('admin', 'admin', null), person('boss', 'sales_manager', null, { is_super_admin: true }),
  person('mgr', 'sales_manager', 't1'), person('smgr', 'setter_manager', 't2'), person('noteam', 'sales_manager', null),
  person('reg', 'regional_manager', null, { region_id: 'r1' }), person('noreg', 'regional_manager', null),
  person('rep1', 'rep', 't1'), person('rep2', 'rep', 't2'), person('rep3', 'rep', 't3'), person('gone', 'rep', 't1', { active: false }),
  { ...person('other', 'rep', 't1'), org_id: 'o2' },
]
const seed = (more: Record<string, Row[]> = {}) => createFakeDb({
  users: USERS, orgs: [{ id: 'o1', timezone: 'America/New_York', settings: {} }],
  teams: [{ id: 't1', org_id: 'o1', region_id: 'r1' }, { id: 't2', org_id: 'o1', region_id: 'r1' }, { id: 't3', org_id: 'o1', region_id: 'r2' }, { id: 'tx', org_id: 'o2', region_id: 'r1' }],
  regions: [{ id: 'r1', org_id: 'o1', name: 'North' }, { id: 'r2', org_id: 'o1', name: 'South' }],
  coaching_goals: USERS.map((u) => ({ id: `g-${u.id}`, org_id: u.org_id, user_id: u.id, annual_income_goal: 100000 })),
  user_comp_plans: [], scheduled_appointments: [], opportunities: [], rpt_sales: [], ...more,
})
const as = (id: string) => { who = USERS.find((u) => u.id === id)! }
const url = (path: string) => new NextRequest(`https://crm.example/api/coaching/${path}`)
const put = (userId: string, more: Row = {}) => save(new NextRequest('https://crm.example/api/coaching/goals', { method: 'PUT', body: JSON.stringify({ userId, annual_income_goal: 5, ...more }) }))
beforeEach(() => { __forgetKeptForTests(); db = seed(); broken = ''; jest.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => jest.restoreAllMocks())

const REPS = ['rep1', 'rep2', 'rep3']
it.each([
  ['admin', REPS], ['boss', REPS], ['mgr', ['rep1']], ['smgr', ['rep2']], ['reg', ['rep1', 'rep2']], ['noteam', []], ['noreg', []], ['rep1', ['rep1']],
])('%s opens and changes only %j', async (id, allowed) => {
  as(id)
  for (const rep of REPS) {
    const want = allowed.includes(rep) ? 200 : 403
    const read = await goals(url(`goals?userId=${rep}`))
    expect([rep, read.status, (await trend(url(`trend?userId=${rep}`))).status, (await put(rep)).status]).toEqual([rep, want, want, want])
    if (want === 403) expect(Object.keys(await read.json())).toEqual(['error'])
  }
  expect((await goals(url(`goals?userId=${id}`))).status).toBe(200) // always their own
  const written = db.writes.filter((w) => w.table === 'coaching_goals').flatMap((w) => w.rows.map((r) => r.user_id))
  expect(written).toEqual(allowed)
})

it.each([
  ['mgr', ['mgr', 'rep1']], ['reg', ['mgr', 'rep1', 'rep2', 'smgr']], ['noteam', ['noteam']], ['noreg', ['noreg']], ['rep1', ['rep1']],
  ['admin', USERS.filter((u) => u.org_id === 'o1' && u.active).map((u) => u.id as string).sort()],
])('%s lists %j', async (id, want) => {
  as(id)
  expect(((await (await trend(url('trend'))).json()).members as Row[]).map((m) => m.id).sort()).toEqual(want)
})

it('counts every row past the 1,000 stop, each once', async () => {
  const now = new Date(Date.now() - 3600_000).toISOString()
  const many = (n: number, of: (i: number) => Row) => Array.from({ length: n }, (_, i) => ({ org_id: 'o1', ...of(i) }))
  __forgetKeptForTests(); db = seed({
    scheduled_appointments: many(1203, (i) => ({ id: `a${String(i).padStart(5, '0')}`, canvasser_user_id: 'rep1', closer_user_id: 'rep1', created_at: now, appointment_type: 'inspection', status: 'scheduled' })),
    rpt_sales: many(1105, (i) => ({ contract_id: `c${String(i).padStart(5, '0')}`, opportunity_id: `o${i}`, agreement_type: 'installation', signed_at: now, closer_user_id: 'rep1', setter_user_id: null })),
  })
  as('mgr')
  const body = await (await trend(url('trend?lookback=4w'))).json()
  expect([body.team.totals.sets, body.team.totals.sales]).toEqual([1203, 1105])
})

it.each(['scheduled_appointments', 'opportunities', 'rpt_sales', 'users', 'teams'])('a failed read of %s is an error, never a 0', async (table) => {
  as('reg'); broken = table
  const res = await trend(url('trend'))
  expect([res.status, await res.json()]).toEqual([500, { error: 'The numbers could not be loaded. Try again.' }])
})

it('goals: the typed rate is saved; a failed save says why; a failed load is not "no goals yet"', async () => {
  as('mgr')
  expect((await put('rep1', { commission_rate_override: 8.5 })).status).toBe(200)
  expect(db.tables.coaching_goals.find((g) => g.user_id === 'rep1')).toMatchObject({ commission_rate_override: 8.5, updated_by: 'mgr' })
  const from = (db.client as unknown as { from: (t: string) => Row }).from
  const failing = { upsert: () => ({ select: () => ({ single: async () => ({ data: null, error: { message: 'numeric field overflow' } }) }) }), select: () => { const q: Row = {}; q.eq = () => q; q.maybeSingle = async () => ({ data: null, error: { message: 'timeout' } }); return q } }
  jest.spyOn(db.client as unknown as { from: (t: string) => unknown }, 'from').mockImplementation((t: string) => (t === 'coaching_goals' ? failing : from(t)))
  const res = await put('rep1')
  expect([res.status, await res.json()]).toEqual([500, { error: 'numeric field overflow' }])
  expect((await goals(url('goals?userId=rep1'))).status).toBe(500)
})
