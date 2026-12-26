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

let run = 0
beforeEach(() => {
  // A minute apart: My pay shares one plan for 30 seconds, and every test has its own books.
  jest.useFakeTimers({ now: new Date(NOW.getTime() + ++run * 60_000), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'queueMicrotask'] })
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
  expect(body).toMatchObject({ hasCompPlan: true, role: 'sales_rep', perspectiveLane: 'closer', isEstimate: true })
  expect(body.pay.current.amount).toBe(office.people.find((p) => p.userId === 'c1')?.total)
  expect(body.pay).toMatchObject({ current: { amount: 1400, state: 'estimate', payDate: office.period.payDate, weekStart: office.period.weekStart, weekEnd: office.period.weekEnding, paydayPassed: false }, coming: { amount: 1470, jobs: 1 }, last: null })
})

test('an approved week is the pay statement’s total, and My pay says the same', async () => {
  const period = await approve(NOW)
  const body = await (await GET()).json()
  const statement = await buildPayrollStatement(db.client, ORG, period.id, 'c1')
  expect(body.pay.current).toMatchObject({ amount: 1400, state: 'approved', periodId: period.id })
  expect(body.pay.current.amount).toBe(statement?.totals.netPayout)
  expect(body.pay.current.amount).toBe((await loadMyPay(db.client, ORG, 'c1', NOW)).headline.amount)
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
  expect(JSON.parse(text)).toMatchObject({ perspectiveLane: 'setter', pay: { current: { amount: 1000 }, coming: { amount: 1050 } } })
  expect(text).not.toMatch(/1400|1470|Jordan/)
})

test('no pay week yet is said as such, never as $0 pay', async () => {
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

test('1. an advance repaid from an open week comes off the card exactly as on the Pay screen', async () => {
  db.tables.payroll_advances = [{ id: 'adv', org_id: ORG, user_id: 'c1', amount: 500, given_on: '2026-10-01', note: null, recovery_mode: 'fixed', recovery_value: 300, first_week_ending: '2026-10-01', below_minimum_ok: false, status: 'active', paid_adjustment_id: null }]
  const office = await loadPayWeek(db.client, ORG, NOW)
  const theirs = office.people.find((p) => p.userId === 'c1')?.total
  expect(theirs).toBe(1100)
  expect((await loadMyPaySummary(db.client, ORG, 'c1', NOW)).current?.amount).toBe(theirs)
  // …and with a weekly minimum that protects the check, still the same.
  db.tables.comp_plans[0].weekly_minimum = { amount: 1250, needsCheck: false }
  const later = new Date(NOW.getTime() + 60_000)
  const protectedCheck = (await loadPayWeek(db.client, ORG, later)).people.find((p) => p.userId === 'c1')?.total
  expect((await loadMyPaySummary(db.client, ORG, 'c1', later)).current?.amount).toBe(protectedCheck)
  // The other person's check is untouched.
  expect((await loadMyPaySummary(db.client, ORG, 's1', NOW)).current?.amount).toBe(1000)
})

/** A job of c1's sold on `sale` for $10,000 ($700 to them). `paid` = finished and paid for on that date. */
const addJob = (id: string, sale: string, paid?: string) => {
  db.tables.production_jobs.push({ id, org_id: ORG, job_number: id, status: paid ? 'complete' : 'sold', address_text: 'x', sale_date: sale, sale_amount: 10000, commission_comp_base: 10000, commission_pre_tax_subtotal: null, dealer_fee_amount: 0, salesperson_id: 'c1', project_id: null, completed_at: paid ?? null })
  if (paid) db.tables.job_payments.push({ job_id: id, amount_cents: 1000000, funding_status: 'cleared', paid_at: paid.slice(0, 10), created_at: paid })
}

test('2. jobs sold after the week closed are still to come, each counted once, before and after approval', async () => {
  addJob('late-open', '2026-10-22') // sold today, not finished
  addJob('late-paid', '2026-10-22', '2026-10-22T15:00:00Z') // sold and paid after the cutoff: next check
  const before = await loadMyPaySummary(db.client, ORG, 'c1', NOW)
  expect(before.current?.amount ?? 0).toBe(0) // no pay week exists yet
  const period = (await loadPayWeek(db.client, ORG, NOW)).period
  expect(period.weekEnding < '2026-10-22').toBe(true)
  const open = await loadMyPaySummary(db.client, ORG, 'c1', NOW)
  expect(open).toMatchObject({ current: { amount: 1400 }, coming: { amount: 1470 + 700 + 700, jobs: 3 } })
  const lines = (await loadMyPay(db.client, ORG, 'c1', NOW)).coming.map((c) => c.jobId)
  expect(new Set(lines).size).toBe(lines.length)
  expect(lines).not.toContain('j1') // on the check
  await approve(NOW)
  expect(await loadMyPaySummary(db.client, ORG, 'c1', NOW)).toMatchObject({ current: { amount: 1400, state: 'approved' }, coming: { amount: 2870, jobs: 3 } })
})

test('4. the last check takes one search and one statement, however many weeks are in between', async () => {
  const first = await approve(NOW)
  let now = NOW
  for (let i = 1; i <= 8; i++) {
    now = new Date(NOW.getTime() + i * WEEK)
    db.tables.payroll_periods.push({ id: `empty-${i}`, org_id: ORG, status: 'locked', period_label: `e${i}`, cutoff_at: new Date(new Date(first.cutoffAt).getTime() + i * WEEK).toISOString(), scheduled_pay_date: '2026-12-31', units_frozen_at: '2026-10-22T00:00:00Z' })
  }
  const asked: string[] = []
  const from = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
  ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => (asked.push(t), from(t))
  const pay = await loadMyPaySummary(db.client, ORG, 'c1', now)
  expect(pay.last).toMatchObject({ periodId: first.id, amount: 1400 })
  // `payroll_chargeback_applications` is read by a statement with pay lines on it, and by nothing else here.
  expect(asked.filter((t) => t === 'payroll_chargeback_applications')).toHaveLength(1)
})

describe('6. a payday that has passed', () => {
  const afterPayday = new Date(NOW.getTime() + 3 * 86_400_000)
  test('with nothing of theirs on it: the card moves to the running week, stored or not', async () => {
    db.tables.job_payments = []
    const ended = (await loadPayWeek(db.client, ORG, NOW)).period
    const same = await loadMyPaySummary(db.client, ORG, 'c1', NOW)
    expect(same.current).toMatchObject({ amount: 0, payDate: ended.payDate, paydayPassed: false })
    expect(afterPayday.toISOString().slice(0, 10) > ended.payDate).toBe(true)
    const moved = await loadMyPaySummary(db.client, ORG, 'c1', afterPayday)
    expect(moved.current).toMatchObject({ periodId: null, amount: 0, state: 'estimate', paydayPassed: false })
    expect(moved.current!.payDate > afterPayday.toISOString().slice(0, 10)).toBe(true)
    expect(moved.current!.weekStart > ended.weekEnding).toBe(true)
    expect(db.tables.payroll_periods).toHaveLength(1) // still only a read
    // A question from My pay is never saved against a week that does not exist.
    expect((await loadMyPay(db.client, ORG, 'c1', afterPayday)).currentPeriodId).toBeNull()
  })
  test('a job that is ready for the running week is on that check, not also still to come', async () => {
    db.tables.job_payments = []
    addJob('ready', '2026-10-22', '2026-10-22T15:00:00Z')
    await loadPayWeek(db.client, ORG, NOW)
    expect(await loadMyPaySummary(db.client, ORG, 'c1', afterPayday)).toMatchObject({ current: { amount: 700 }, coming: { amount: 1400 + 1470, jobs: 2 } })
  })
  test('with pay the office has not approved: it stays, and says the payday has passed', async () => {
    const ended = (await loadPayWeek(db.client, ORG, NOW)).period
    expect((await loadMyPaySummary(db.client, ORG, 'c1', afterPayday)).current).toMatchObject({ periodId: ended.id, amount: 1400, state: 'estimate', payDate: ended.payDate, paydayPassed: true })
  })
})

describe('3. the installed iPhone app’s fields keep its fixed words true', () => {
  // NOW is Thursday Oct 22: its week is Sunday Oct 18 to Saturday Oct 24, Eastern.
  const ios = async () => { const { pay: _pay, ...fields } = await (await GET()).json(); return fields }
  test('commission on jobs that became payable Sunday to Saturday, not the next check', async () => {
    addJob('in', '2026-10-19', '2026-10-19T04:30:00Z') // Monday 12:30 AM Eastern
    addJob('sat-before', '2026-10-10', '2026-10-18T03:30:00Z') // Saturday 11:30 PM Eastern
    await loadPayWeek(db.client, ORG, NOW)
    const fields = await ios()
    expect(fields).toEqual({ weeklyTotal: 700, hasCompPlan: true, weekStart: '2026-10-18', weekEnd: '2026-10-24', role: 'sales_rep', perspectiveLane: 'closer', isEstimate: true })
  })
  test('hours and bonuses are not commission', async () => {
    const week = await loadPayWeek(db.client, ORG, NOW)
    db.tables.payroll_rep_hours = [{ org_id: ORG, payroll_period_id: week.period.id, user_id: 'c1', regular_hours: 10, overtime_hours: 0, hourly_rate_snapshot: 20, hourly_earnings: 200 }]
    expect((await ios()).weeklyTotal).toBe(0)
  })
  test('an admin with no plan is not told to ask for one; a rep is', async () => {
    as('a', 'admin')
    expect((await ios()).hasCompPlan).toBe(true)
    db.tables.user_comp_plans = []
    as('c1', 'sales_rep')
    expect((await ios()).hasCompPlan).toBe(false)
  })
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
  db.tables.user_comp_plans = [{ user_id: 'c1', org_id: ORG, comp_plan_id: 'plan-closer', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: 24 }]
  as('c1', 'sales_rep')
  expect((await ask()).assignment.hourly_rate_override).toBe(24)
})
