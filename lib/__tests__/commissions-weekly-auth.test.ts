/** @jest-environment node */
/**
 * GET /api/commissions/weekly — the pay cards' one source (web dashboard and the iOS Sisu card). Runs the real payroll: the plan for
 * an open week, Approve's stored lines for an approved one, and the pay statement's own total.
 */
jest.mock('@/lib/payroll-statement-email', () => ({ sendPayrollStatementEmail: jest.fn() }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn() }))
let db: ReturnType<typeof build>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: jest.fn(() => db.client) }))

import { requireAuthApi } from '@/lib/auth'
import { GET } from '@/app/api/commissions/weekly/route'
import { GET as compPlanGET } from '@/app/api/user/comp-plan/route'
import { loadMyPay } from '@/lib/my-pay'
import { loadMyPaySummary } from '@/lib/my-pay-summary'
import { approvePayWeek } from '@/lib/payroll-approve'
import { loadPayWeek } from '@/lib/payroll-pay-week'
import { buildPayrollStatement } from '@/lib/payroll-statement'
import { createServiceClient } from '@/lib/supabase/service'
import { build, NOW, ORG } from '@/lib/test-helpers/my-pay-db'
import { NextRequest } from 'next/server'

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
let me = 'c1'
jest.mock('@/lib/supabase/active-session', () => ({ getActiveSessionUser: async () => ({ unavailable: false, data: { user: { id: me } }, error: null }) }))

const as = (id: string, role: string) => {
  me = id
  ;(requireAuthApi as jest.Mock).mockResolvedValue({ profile: { id, org_id: ORG, role } })
}
const WEEK = 7 * 86_400_000
const approve = async (now: Date) => {
  const week = await loadPayWeek(db.client, ORG, now)
  await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'a', periodId: week.period.id, expectedTotal: week.totals.amount, now })
  return week.period
}
/** A table whose reads fail, as PostgREST answers. */
const breaking = (table: string) => {
  const client = db.client as unknown as { from: (t: string) => unknown }
  const from = client.from.bind(client)
  const failed: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'boom', code: 'XX000' } }).then(ok) }
  const chain: unknown = new Proxy(failed, { get: (t, k) => (k === 'then' ? t.then : () => chain) })
  client.from = (t: string) => (t === table ? chain : from(t))
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'queueMicrotask'] })
  db = build()
  as('c1', 'sales_rep')
})
afterEach(() => jest.useRealTimers())

test('signed out: 401, and nothing is read', async () => {
  ;(requireAuthApi as jest.Mock).mockRejectedValue(new Error('Unauthorized'))
  ;(createServiceClient as jest.Mock).mockClear()
  const res = await GET()
  expect(res.status).toBe(401)
  expect(await res.json()).toEqual({ error: 'Unauthorized' })
  expect(createServiceClient).not.toHaveBeenCalled()
})

test('an open week is payroll’s own plan, worded as an estimate, with what is still to come', async () => {
  const office = await loadPayWeek(db.client, ORG, NOW)
  const res = await GET()
  const body = await res.json()
  expect(res.status).toBe(200)
  // What installed iOS builds decode: same names, same types.
  expect(body).toMatchObject({ weeklyTotal: 1400, hasCompPlan: true, weekStart: office.period.weekStart, weekEnd: office.period.weekEnding, role: 'sales_rep', perspectiveLane: 'closer', isEstimate: true })
  expect(body.weeklyTotal).toBe(office.people.find((p) => p.userId === 'c1')?.total)
  expect(body.pay).toMatchObject({ current: { amount: 1400, state: 'estimate', payDate: office.period.payDate }, coming: { amount: 1470, jobs: 1 }, last: null })
})

test('an approved week is the pay statement’s total, and My pay says the same', async () => {
  const period = await approve(NOW)
  const body = await (await GET()).json()
  const statement = await buildPayrollStatement(db.client, ORG, period.id, 'c1')
  expect(body).toMatchObject({ weeklyTotal: 1400, isEstimate: false, pay: { current: { state: 'approved', periodId: period.id } } })
  expect(body.weeklyTotal).toBe(statement?.totals.netPayout)
  expect(body.weeklyTotal).toBe((await loadMyPay(db.client, ORG, 'c1', NOW)).headline.amount)
})

test('a week later the approved check is the last check, equal to its statement and to My pay’s history', async () => {
  const period = await approve(NOW)
  const later = new Date(NOW.getTime() + WEEK)
  await loadPayWeek(db.client, ORG, later)
  const pay = await loadMyPaySummary(db.client, ORG, 'c1', later)
  expect(pay.current).toMatchObject({ amount: 0, state: 'estimate' })
  expect(pay.last).toEqual({ periodId: period.id, amount: 1400, payDate: period.payDate })
  expect(pay.last?.amount).toBe((await loadMyPay(db.client, ORG, 'c1', later)).paid[0].total)
})

test('hours and approved bonuses count, exactly as on the statement', async () => {
  const week = await loadPayWeek(db.client, ORG, NOW)
  db.tables.payroll_rep_hours = [{ org_id: ORG, payroll_period_id: week.period.id, user_id: 'c1', regular_hours: 10, overtime_hours: 0, hourly_rate_snapshot: 20, hourly_earnings: 200 }]
  db.tables.payroll_bonus_lines = [
    { id: 'b1', org_id: ORG, payroll_period_id: week.period.id, user_id: 'c1', bonus_type: 'x', amount: 50, status: 'approved' },
    { id: 'b2', org_id: ORG, payroll_period_id: week.period.id, user_id: 'c1', bonus_type: 'x', amount: 999, status: 'pending_approval' },
  ]
  expect((await loadMyPaySummary(db.client, ORG, 'c1', NOW)).current?.amount).toBe(1650)
})

test('nobody sees another person’s pay', async () => {
  await loadPayWeek(db.client, ORG, NOW)
  as('s1', 'setter')
  const text = JSON.stringify(await (await GET()).json())
  expect(JSON.parse(text)).toMatchObject({ weeklyTotal: 1000, perspectiveLane: 'setter', pay: { coming: { amount: 1050 } } })
  expect(text).not.toMatch(/1400|1470|Jordan/)
})

test('no pay week yet is said as such, never as $0 pay; the week is the company’s own', async () => {
  const body = await (await GET()).json()
  expect(body.pay).toMatchObject({ current: null, coming: null, last: null })
  expect(body.weekStart).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  expect(body.weekEnd > body.weekStart).toBe(true)
  expect(db.tables.payroll_periods).toHaveLength(0) // a read creates nothing
})

test.each(['production_jobs', 'payroll_rep_hours', 'payroll_bonus_lines', 'payroll_periods', 'users'])('a failed read of %s is an error, never $0', async (table) => {
  await loadPayWeek(db.client, ORG, NOW)
  breaking(table)
  expect((await GET()).status).toBe(500)
})

test('a failed read of an approved week’s lines is an error, never $0', async () => {
  await approve(NOW)
  breaking('payroll_payout_lines')
  expect((await GET()).status).toBe(500)
})

test('My Comp Plan shows a rep on the role default the plan payroll pays them on', async () => {
  db.tables.user_comp_plans = []
  db.tables.comp_plans[0].is_active = false // an inactive plan still pays whoever is on it
  db.tables.org_default_comp_plans = [{ org_id: ORG, role: 'sales_rep', comp_plan_id: 'plan-closer', effective_from: '2026-01-01' }]
  const ask = async () => (await compPlanGET(new NextRequest('http://x/api/user/comp-plan', { headers: { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}` } }))).json()
  expect(await ask()).toMatchObject({ hasCompPlan: true, compPlan: { id: 'plan-closer', base_percentage: 7 }, assignment: { effective_from: '2026-01-01' } })
  expect((await (await GET()).json()).hasCompPlan).toBe(true)
  as('s1', 'setter')
  expect(await ask()).toMatchObject({ hasCompPlan: false, compPlan: null })
})
