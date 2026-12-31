/** @jest-environment node */
/** The year by person (lib/pay-year.ts, /api/admin/payroll/pay-year): by PAY DATE, by type, contractors against the IRS limit. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
let mockDb: ReturnType<typeof createFakeDb>
let mockProfile: Row
let mockFinancials = true
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: mockProfile.id }, profile: mockProfile }) }))
jest.mock('@/lib/financials-access', () => ({ ...jest.requireActual('@/lib/financials-access'), financialsSwitchedOff: async () => false, canSeeFinancials: async () => mockFinancials }))
jest.mock('@/lib/org-features-server', () => ({ ...jest.requireActual('@/lib/org-features-server'), orgFeatureOffResponse: async () => null }))

import * as route from '@/app/api/admin/payroll/pay-year/route'
import { withLateWeeks } from '@/lib/paid-as'
import { LATE_WEEKS_MS, loadLateWeeks, loadPayYear, payYearCsv, WEEKS_AT_ONCE } from '@/lib/pay-year'
import { loadWeekPeople } from '@/lib/payroll-hours'

const GET = route.GET as unknown as (r: never) => Promise<Response>
const ORG = 'org-a'
const OTHER = 'org-b'
const OWNER = { is_super_admin: true, active: true }
const SEE = { viewer: OWNER as { is_super_admin: boolean; active: boolean } | null, prizeDollars: true }
// Monday to Sunday, paid Friday. `end` = the Sunday the week closes, 11:59 PM Eastern.
const wk = (id: string, cutoff_at: string, scheduled_pay_date: string, more: Row = {}): Row => ({ id, org_id: ORG, period_label: id, cutoff_at, scheduled_pay_date, status: 'locked', units_frozen_at: '2026-12-01T00:00:00Z', locked_at: null, lock_claimed_at: null, created_at: '2026-01-01T00:00:00Z', ...more })
let n = 0
const pay = (payroll_period_id: string, user_id: string, net_amount: number, more: Row = {}): Row => ({ id: `l${++n}`, org_id: ORG, payroll_period_id, user_id, net_amount, ...more })
const type = (user_id: string, paid_as: string, starts_on = '2000-01-01', more: Row = {}): Row => ({ id: `t${++n}`, org_id: ORG, user_id, paid_as, starts_on, created_at: '2026-01-01T00:00:00Z', removed_at: null, ...more })

const base = (): Record<string, Row[]> => ({
  orgs: [{ id: ORG, timezone: 'America/New_York', settings: { payWeek: { weekStartDay: 1, cutoffTime: '23:59', paydayWeekday: 5, lateFunding: null } } }, { id: OTHER, timezone: 'America/New_York', settings: {} }],
  users: [['con', 'Cora Contractor'], ['emp', 'Emil Employee'], ['sw', 'Sam Switch'], ['nob', 'Nora Nobody'], ['own', 'Olga Owner']].map(([id, full_name]) => ({ id, org_id: ORG, full_name, role: 'sales_rep', active: true })),
  payroll_periods: [
    wk('old', '2026-01-05T04:59:59Z', '2026-01-02', { }), // worked and paid around New Year 2026
    wk('jun', '2026-06-08T03:59:59Z', '2026-06-12'),
    wk('dec', '2026-12-28T04:59:59Z', '2026-12-31'), // paid on the last day of the year
    wk('nye', '2027-01-04T04:59:59Z', '2027-01-08'), // worked Dec 28 to Jan 3, paid in January
    wk('open', '2026-12-21T04:59:59Z', '2026-12-25', { status: 'open' }),
  ],
  payroll_payout_lines: [], payroll_rep_hours: [], payroll_unit_earnings: [], payroll_week_minimums: [], payroll_bonus_lines: [], payroll_adjustments: [], payroll_advances: [],
  user_paid_as: [type('con', '1099'), type('emp', 'w2'), type('own', 'owner'), type('sw', '1099'), type('sw', 'w2', '2026-07-01')],
  user_w9: [{ org_id: ORG, user_id: 'con', w9_on_file: true }],
})
const load = async (over: Record<string, Row[]>, year = 2026, see = SEE) => {
  mockDb = createFakeDb({ ...base(), ...over })
  return loadPayYear(mockDb.client as never, ORG, year, see)
}
const row = (y: Awaited<ReturnType<typeof loadPayYear>>, id: string, t: string | null = null) => y.rows.find((r) => r.userId === id && (t === null || r.paidAs === t))

beforeEach(() => {
  process.env.PAYROLL_PAY_WEEK_ENABLED = 'true'
  mockProfile = { id: 'own', org_id: ORG, role: 'admin', is_super_admin: true, active: true }
  mockFinancials = true
})

describe('by pay date', () => {
  const lines = [pay('jun', 'con', 500), pay('dec', 'con', 700), pay('nye', 'con', 900), pay('open', 'con', 5000)]
  it('a week worked in December and paid in January is January’s year; an open week is nobody’s', async () => {
    expect(row(await load({ payroll_payout_lines: lines }), 'con')).toMatchObject({ payroll: 1200, paid: 1200, limit: 'under' })
    expect(row(await load({ payroll_payout_lines: lines }, 2027), 'con')).toMatchObject({ payroll: 900, paid: 900 })
  })
  it('every kind of pay line counts, bonuses, overrides and contest cash too; what is not approved or was taken off does not', async () => {
    const y = await load({
      payroll_payout_lines: [pay('jun', 'con', 100.1), pay('jun', 'con', 50, { participant_role: 'closer_manager_override' })],
      payroll_rep_hours: [{ id: 'h', org_id: ORG, payroll_period_id: 'jun', user_id: 'con', hourly_earnings: 20 }],
      payroll_unit_earnings: [{ id: 'u', org_id: ORG, payroll_period_id: 'jun', user_id: 'con', amount: 5 }],
      payroll_week_minimums: [{ id: 'm', org_id: ORG, payroll_period_id: 'jun', user_id: 'con', amount: 7 }],
      payroll_bonus_lines: [{ id: 'b1', amount: 250, status: 'approved', bonus_type: 'sisu_heat' }, { id: 'b2', amount: 999, status: 'pending_approval', bonus_type: 'manual' }].map((b) => ({ ...b, org_id: ORG, payroll_period_id: 'jun', user_id: 'con' })),
      payroll_adjustments: [{ id: 'a1', amount: -10.05, status: 'applied', kind: 'fix' }, { id: 'a2', amount: 999, status: 'void', kind: 'fix' }].map((a) => ({ ...a, org_id: ORG, payroll_period_id: 'jun', user_id: 'con' })),
    })
    expect(row(y, 'con')?.paid).toBe(422.05)
  })
  it('a check below $0 pays $0, as the check did', async () => {
    const y = await load({ payroll_payout_lines: [pay('jun', 'con', 100)], payroll_adjustments: [{ id: 'a', org_id: ORG, payroll_period_id: 'jun', user_id: 'con', amount: -300, status: 'applied', kind: 'fix' }] })
    expect(row(y, 'con')).toBeUndefined()
  })
  it("another company's pay is never read", async () => {
    const y = await load({ payroll_payout_lines: [pay('jun', 'con', 100), { ...pay('jun', 'con', 9999), org_id: OTHER }] })
    expect(y.totals).toEqual([{ paidAs: '1099', people: 1, amount: 100 }])
  })
})

describe('by how they are paid', () => {
  it('someone who switched mid-year has one row per type', async () => {
    const y = await load({ payroll_payout_lines: [pay('jun', 'sw', 3000), pay('dec', 'sw', 4000), pay('dec', 'nob', 10), pay('dec', 'own', 20)] })
    expect(row(y, 'sw', '1099')).toMatchObject({ paid: 3000, limit: 'over' })
    expect(row(y, 'sw', 'w2')).toMatchObject({ paid: 4000, limit: null })
    expect(row(y, 'nob')).toMatchObject({ paidAs: null, limit: null }) // never guessed
    expect(y.totals).toEqual([{ paidAs: 'w2', people: 1, amount: 4000 }, { paidAs: '1099', people: 1, amount: 3000 }, { paidAs: 'owner', people: 1, amount: 20 }, { paidAs: null, people: 1, amount: 10 }])
  })
  it('the switch counts from the pay week it falls in: the week it was worked, not the day it was paid', async () => {
    const lines = { payroll_payout_lines: [pay('nye', 'con', 100)] }
    // Dec 28 to Jan 3 was worked as a contractor; W-2 from Monday Jan 4. Paid Jan 8: still 1099, in 2027.
    expect(row(await load({ ...lines, user_paid_as: [type('con', '1099'), type('con', 'w2', '2027-01-04')] }, 2027), 'con')?.paidAs).toBe('1099')
    expect(row(await load({ ...lines, user_paid_as: [type('con', '1099'), type('con', 'w2', '2027-01-01')] }, 2027), 'con')?.paidAs).toBe('w2')
  })
  it('the limit: exactly $2,000 in 2026 is in, a cent under is not; $2,100 in 2027; not known = not said', async () => {
    const at = async (amount: number, year: number) => {
      const y = await load({ payroll_periods: [wk('w', `${year}-06-08T03:59:59Z`, `${year}-06-12`)], payroll_payout_lines: [pay('w', 'con', amount)] }, year)
      return [y.limit, row(y, 'con')?.limit]
    }
    expect(await at(2000, 2026)).toEqual([2000, 'over'])
    expect(await at(1999.99, 2026)).toEqual([2000, 'under'])
    expect(await at(2099.99, 2027)).toEqual([2100, 'under'])
    expect(await at(9000, 2028)).toEqual([null, null])
  })
})

describe('money that did not go through a check', () => {
  const out = (id: string, amount: number, paid_on: string, more: Row = {}): Row => ({ id, org_id: ORG, user_id: 'con', amount, paid_on, voided_at: null, ...more })
  it('pay recorded outside the CRM counts by its own day; a voided one does not; one with no person is called out', async () => {
    const y = await load({ external_pay_records: [out('1', 1500, '2026-10-01'), out('2', 600, '2025-12-31'), out('3', 5000, '2026-10-01', { voided_at: 'x' }), out('4', 80, '2026-03-09', { user_id: null, job_id: 'jx', payee_name: 'Setter and closer' })], production_jobs: [{ id: 'jx', org_id: ORG, job_number: '26-0009', completed_at: null }], payroll_payout_lines: [pay('jun', 'con', 500)] })
    expect(row(y, 'con')).toMatchObject({ payroll: 500, outside: 1500, paid: 2000, limit: 'over' })
    expect(y.outside).toEqual({ unmatched: [{ id: '4', paidOn: '2026-03-09', jobId: 'jx', jobNumber: '26-0009', payee: 'Setter and closer', amount: 80 }], unmatchedAmount: 80, byDayPaid: 0 })
    const csv = payYearCsv(y)
    expect(csv).toContain("2026-03-09,Job 26-0009,Setter and closer,80.00,Not matched to a person. In nobody’s total.")
    // Never held against the limit: it can be several people's money.
    expect(y.rows).toHaveLength(1)
  })
  it('only an owner sees it, as on the job', async () => {
    const y = await load({ external_pay_records: [out('1', 1500, '2026-10-01')], payroll_payout_lines: [pay('jun', 'con', 500)] }, 2026, { ...SEE, viewer: { is_super_admin: false, active: true } })
    expect(row(y, 'con')).toMatchObject({ outside: 0, paid: 500, limit: 'hidden' })
    expect(y.outside).toBeNull()
    expect(y.outsideHidden).toBe(true)
    expect(JSON.stringify(y)).not.toContain('1500') // that there is some, never how much
    expect(payYearCsv(y)).toContain('"Not known, outside pay is hidden"')
  })
  it('an advance given outside payroll and taken back on a check is still pay earned; one paid on a check is not counted twice', async () => {
    const back = (id: string, advance_id: string): Row => ({ id, org_id: ORG, payroll_period_id: 'dec', user_id: 'con', amount: -300, status: 'applied', kind: 'advance_recovery', advance_id })
    const lines = { payroll_payout_lines: [pay('dec', 'con', 1000)] }
    expect(row(await load({ ...lines, payroll_adjustments: [back('r', 'off')], payroll_advances: [{ id: 'off', org_id: ORG, paid_adjustment_id: null }] }), 'con')?.paid).toBe(1000)
    expect(row(await load({ ...lines, payroll_adjustments: [back('r', 'on')], payroll_advances: [{ id: 'on', org_id: ORG, paid_adjustment_id: 'x' }] }), 'con')?.paid).toBe(700)
  })
  const win = (id: string, more: Row): Row => ({ id, org_id: ORG, user_id: 'con', spiff_program_id: 'gift', qualified: true, payout_amount: null, cash_on_payroll: null, paid_at: '2026-08-01T12:00:00Z', ...more })
  const sisu = {
    payroll_payout_lines: [pay('jun', 'con', 1900)],
    spiff_programs: [{ id: 'gift', org_id: ORG, reward_type: 'gift_card', reward_amount: 75 }, { id: 'cash', org_id: ORG, reward_type: 'cash', reward_amount: 40 }],
    spiff_achievements: [
      win('g', {}),
      win('c', { spiff_program_id: 'cash', payout_amount: 40 }), // handed over by hand
      win('p', { spiff_program_id: 'cash', payout_amount: 500, cash_on_payroll: true }), // already on a check
      win('l', { paid_at: '2027-01-01T03:30:00Z' }), // 10:30 PM on Dec 31 in the company's zone
      win('x', { paid_at: '2027-01-01T05:30:00Z' }), // half past midnight: next year
    ],
    sisu_prize_redemptions: [{ id: 'r1', org_id: ORG, user_id: 'con', status: 'handed_out', handed_out_at: '2026-09-01T12:00:00Z' }, { id: 'r2', org_id: ORG, user_id: 'con', status: 'handed_out', handed_out_at: '2026-09-02T12:00:00Z' }, { id: 'r3', org_id: ORG, user_id: 'con', status: 'approved', handed_out_at: null }],
    sisu_prize_costs: [{ org_id: ORG, ref_id: 'r1', cost_cents: 2500 }],
  }
  it('gift cards and prizes stand apart, and only tip the limit as "may"', async () => {
    const y = await load(sisu)
    expect(row(y, 'con')).toMatchObject({ payroll: 1900, outside: 40, paid: 1940, extras: { count: 4, amount: 175, noValue: 1 }, limit: 'extras' })
  })
  it('without the money permission: how many, never how much', async () => {
    const y = await load(sisu, 2026, { ...SEE, prizeDollars: false })
    expect(row(y, 'con')).toMatchObject({ extras: { count: 4, amount: null }, limit: 'under' })
  })
})

describe('what is not in a total is named', () => {
  const NOW = new Date('2026-12-30T17:00:00Z')
  /** The page once both requests are in, and what the file holds. */
  const whole = async (client: unknown, year: number) => { const [y, weeks] = await Promise.all([loadPayYear(client as never, ORG, year, SEE, NOW), loadLateWeeks(client as never, ORG, year, NOW)]); return withLateWeeks(y, weeks) }
  const at = async (over: Record<string, Row[]>, year: number) => { mockDb = createFakeDb({ ...base(), ...over }); return whole(mockDb.client, year) }
  const bonus = (id: string, payroll_period_id: string, status: string): Row => ({ id, org_id: ORG, payroll_period_id, user_id: 'con', amount: 50, status, bonus_type: 'manual', description: null })
  it('weeks past payday that nobody approved, by date: only those with something to pay, and nothing is written to find out', async () => {
    const y = await at({
      payroll_periods: [...base().payroll_periods, wk('late', '2026-11-09T04:59:59Z', '2026-11-13', { status: 'open' }), wk('waits', '2026-11-16T04:59:59Z', '2026-11-20', { status: 'open' }), wk('next', '2026-12-28T04:59:59Z', '2026-12-31', { status: 'open' }), wk('gone', '2026-11-02T04:59:59Z', '2026-11-06', { status: 'cancelled' })],
      payroll_bonus_lines: [bonus('b1', 'late', 'approved'), bonus('b2', 'waits', 'pending_approval'), bonus('b3', 'next', 'approved')],
    }, 2026)
    // 'open' (payday Dec 25) is empty and can never be approved: no warning. 'next' has its payday ahead.
    expect(y.notApproved).toEqual([{ payDate: '2026-11-13', weekEnding: '2026-11-08', known: true }, { payDate: '2026-11-20', weekEnding: '2026-11-15', known: true }])
    expect(payYearCsv(y)).toContain('2026-11-13,Week ending 2026-11-08,,,Past its payday and never approved.')
    expect(payYearCsv(y)).not.toContain('2026-12-25')
    expect(mockDb.writes).toEqual([])
  })
  it('could not be worked out: the week stays on the list and says so', async () => {
    mockDb = createFakeDb(base())
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const client = { from: (t: string) => { if (t === 'payroll_disputes') throw new Error('connection lost'); return (mockDb.client as { from: (t: string) => unknown }).from(t) }, rpc: (mockDb.client as unknown as { rpc: unknown }).rpc }
    const y = await whole(client, 2026)
    expect(y.notApproved).toEqual([{ payDate: '2026-12-25', weekEnding: '2026-12-20', known: false }])
    expect(payYearCsv(y)).toContain('Could not work out if anything is owed.')
    log.mockRestore()
  })
  it('late weeks get 20 seconds in all: the rest say they could not be worked out, and the totals still come', async () => {
    mockDb = createFakeDb({ ...base(), payroll_payout_lines: [pay('jun', 'con', 100)], payroll_periods: [...base().payroll_periods, ...Array.from({ length: WEEKS_AT_ONCE }, (_, i) => wk(`l${i}`, `2026-09-0${i + 1}T03:59:59Z`, `2026-09-1${i}`, { status: 'open' }))] })
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    let asked = 0
    const hang: unknown = new Proxy(() => hang, { get: (_t, k) => (k === 'then' ? () => { asked++ } : () => hang) })
    const client = { from: (t: string) => (t === 'payroll_disputes' ? hang : (mockDb.client as { from: (t: string) => unknown }).from(t)), rpc: (mockDb.client as unknown as { rpc: unknown }).rpc }
    jest.useFakeTimers({ now: NOW })
    try {
      // The totals do not wait for them at all.
      const totals = await loadPayYear(client as never, ORG, 2026, SEE, NOW)
      expect(row(totals, 'con')?.paid).toBe(100)
      expect(totals.late).toHaveLength(WEEKS_AT_ONCE + 1)
      const read = loadLateWeeks(client as never, ORG, 2026, NOW)
      await jest.advanceTimersByTimeAsync(LATE_WEEKS_MS + 1)
      expect((await read).map((w) => w.known)).toEqual(Array(WEEKS_AT_ONCE + 1).fill(false))
      expect(asked).toBe(WEEKS_AT_ONCE) // the last was never started
    } finally {
      jest.useRealTimers()
      log.mockRestore()
    }
  })
  it('somebody paid by the hour with no hours typed in keeps the week on the list', async () => {
    mockDb = createFakeDb(
      { ...base(), comp_plans: [{ id: 'h', org_id: ORG, name: 'Hourly', plan_type: 'hourly', hourly_rate: 20, is_active: true }], user_comp_plans: [{ id: 'a', org_id: ORG, user_id: 'emp', comp_plan_id: 'h', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null }] },
      { relations: { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } } } }
    )
    expect((await whole(mockDb.client, 2026)).notApproved).toEqual([{ payDate: '2026-12-25', weekEnding: '2026-12-20', known: true }])
  })
  it('a commission change still waiting could land on any open week: an empty one says it could not be worked out', async () => {
    const job = (due: string | null): Row => ({ id: 'j', org_id: ORG, job_number: '1', status: 'sold', completed_at: null, sale_date: null, commission_change_due_at: due, commission_change_wait: due ? 'approval_running' : null })
    expect((await at({ production_jobs: [job('2026-12-01T00:00:00Z')] }, 2026)).notApproved).toEqual([{ payDate: '2026-12-25', weekEnding: '2026-12-20', known: false }])
    expect(mockDb.writes).toEqual([])
    expect((await at({ production_jobs: [job(null)] }, 2026)).notApproved).toEqual([])
  })
  it('checks scheduled Jan 1 to 5 are named on both sides of the year, and only this year’s are counted', async () => {
    const over = { payroll_periods: [wk('a', '2025-12-29T04:59:59Z', '2026-01-02'), wk('b', '2026-12-28T04:59:59Z', '2027-01-01'), wk('c', '2027-01-04T04:59:59Z', '2027-01-08')], payroll_payout_lines: [pay('a', 'con', 100), pay('b', 'con', 250), pay('c', 'con', 9)] }
    const y = await at(over, 2026)
    expect(row(y, 'con')?.paid).toBe(100)
    expect(y.newYear).toEqual([{ payDate: '2026-01-02', countsIn: 2026, approved: true, checks: [{ name: 'Cora Contractor', amount: 100 }] }, { payDate: '2027-01-01', countsIn: 2027, approved: true, checks: [{ name: 'Cora Contractor', amount: 250 }] }])
    expect(payYearCsv(y)).toContain('2027-01-01,Payday Jan 1 to 5,Cora Contractor,250.00,"Counted in 2027, not here. If the money went out in December, tell your accountant."')
    const next = await at(over, 2027)
    expect(row(next, 'con')?.paid).toBe(259)
    expect(payYearCsv(next)).toContain('250.00,"Already in the totals above. If the money went out in December, tell your accountant."')
  })
  it('outside pay around a switch goes by the week the job was finished; not known = the day paid, and it says so', async () => {
    const ext = (id: string, job_id: string): Row => ({ id, org_id: ORG, user_id: 'sw', job_id, amount: 10, paid_on: '2026-07-20', voided_at: null })
    const y = await at({ external_pay_records: [ext('1', 'done'), ext('2', 'unknown')], production_jobs: [{ id: 'done', org_id: ORG, job_number: '1', completed_at: '2026-06-24T15:00:00Z' }, { id: 'unknown', org_id: ORG, job_number: '2', completed_at: null }] }, 2026)
    expect(row(y, 'sw', '1099')?.outside).toBe(10) // finished in June, paid in July: still contractor work
    expect(row(y, 'sw', 'w2')?.outside).toBe(10)
    expect(y.outside?.byDayPaid).toBe(1)
  })
  it('paid ahead of the work: the day paid is the earlier one, so it counts', async () => {
    const y = await at({ external_pay_records: [{ id: '1', org_id: ORG, user_id: 'sw', job_id: 'j', amount: 10, paid_on: '2026-06-10', voided_at: null }], production_jobs: [{ id: 'j', org_id: ORG, job_number: '1', completed_at: '2026-08-05T15:00:00Z' }] }, 2026)
    expect(row(y, 'sw', '1099')?.outside).toBe(10)
    expect(row(y, 'sw', 'w2')).toBeUndefined()
  })
  it('a company with no outside pay: nobody is told something is hidden', async () => {
    const y = await load({ payroll_payout_lines: [pay('jun', 'con', 500)] }, 2026, { ...SEE, viewer: { is_super_admin: false, active: true } })
    expect([y.outsideHidden, y.outside, row(y, 'con')?.limit]).toEqual([false, null, 'under'])
    expect(payYearCsv(y)).not.toMatch(/hidden/)
  })
  it.each(['users', 'payroll_rep_hours', 'user_comp_plans'])('an older week with a failed read of %s is an error, never a short total', async (table) => {
    mockDb = createFakeDb({ ...base(), payroll_periods: [wk('jun', '2026-06-08T03:59:59Z', '2026-06-12', { units_frozen_at: null })], comp_plans: [{ id: 'unit', org_id: ORG, plan_type: 'hybrid', hybrid_components: [{ type: 'per_unit', unit_type: 'sit', rate: 25 }] }], user_comp_plans: [{ id: 'a', org_id: ORG, user_id: 'con', comp_plan_id: 'unit', effective_from: '2026-01-01', effective_to: null }] })
    const bad = { data: null, error: { code: '57014', message: 'statement timeout' } }
    const chain: unknown = new Proxy(() => chain, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => ok(bad) : () => chain) })
    const client = { from: (t: string) => (t === table ? chain : (mockDb.client as { from: (t: string) => unknown }).from(t)) }
    await expect(loadWeekPeople(client as never, ORG, { id: 'jun', cutoff_at: '2026-06-08T03:59:59Z' })).rejects.toMatchObject({ code: '57014' })
    await expect(loadPayYear(client as never, ORG, 2026, SEE, NOW)).rejects.toMatchObject({ message: 'statement timeout' })
  })
  it('a late week paid Jan 1 to 5 joins the New Year card; when the weeks could not be read, every one is named', async () => {
    mockDb = createFakeDb({ ...base(), payroll_periods: [wk('ny', '2025-12-29T04:59:59Z', '2026-01-02', { status: 'open' }), wk('soon', '2026-12-28T04:59:59Z', '2027-01-01', { status: 'open' })], payroll_bonus_lines: [bonus('b', 'ny', 'approved')] })
    const y = await loadPayYear(mockDb.client as never, ORG, 2026, SEE, NOW)
    expect([y.notApproved, y.newYear.map((w) => w.payDate), y.late]).toEqual([[], ['2027-01-01'], [{ payDate: '2026-01-02', weekEnding: '2025-12-28', known: false }]])
    const done = withLateWeeks(y, await loadLateWeeks(mockDb.client as never, ORG, 2026, NOW))
    expect(done.notApproved.map((w) => w.known)).toEqual([true])
    expect(done.newYear.map((w) => [w.payDate, w.approved])).toEqual([['2026-01-02', false], ['2027-01-01', false]])
    expect(withLateWeeks(y, null).notApproved.map((w) => w.known)).toEqual([false])
  })
})

describe('the file and the door', () => {
  const req = (q: string) => ({ nextUrl: new URL(`https://x.test/?${q}`) }) as never
  it('the CSV says the same as the screen, with no tax id and no formula', async () => {
    const y = await load({ payroll_payout_lines: [pay('jun', 'con', 2500), pay('jun', 'nob', 5)], users: [...base().users.filter((u) => u.id !== 'nob'), { id: 'nob', org_id: ORG, full_name: '=SUM(A1)' }] })
    const [head, first, second] = payYearCsv(y).split('\n')
    expect(head).toBe('Name,Paid as,Paid in 2026,On payroll,Outside payroll,Gift cards and prizes (may count too),Gifts with no value on file,W-9 on file,"At or over the 1099 limit ($2,000)"')
    expect(first).toBe('Cora Contractor,Contractor (1099),2500.00,2500.00,0.00,0.00,0,Yes,Yes')
    expect(second).toBe("'=SUM(A1),Not set,5.00,5.00,0.00,0.00,0,,")
    expect(head).not.toMatch(/ssn|ein\b|social/i)
  })
  it.each([['admin', 200], ['owner', 200], ['operations', 200], ['sales_manager', 403], ['regional_manager', 403], ['sales_rep', 403], ['setter', 403], ['canvasser', 403], ['field_tech', 403]])('%s: %s', async (role, status) => {
    mockDb = createFakeDb({ ...base(), payroll_payout_lines: [pay('jun', 'con', 100)], external_pay_records: [out1] })
    mockProfile = { id: 'x', org_id: ORG, role, active: true }
    const r = await GET(req('year=2026'))
    expect(r.status).toBe(status)
    // Outside pay is the owners' (super admins), whatever the role.
    if (status === 200) expect((await r.json()).outside).toBeNull()
  })
  const out1: Row = { id: '1', org_id: ORG, user_id: 'con', amount: 5, paid_on: '2026-10-01', voided_at: null }
  it('nonsense years are refused', async () => {
    mockDb = createFakeDb(base())
    for (const q of ['year=abc', 'year=1999', 'year=2999', 'year=2026.5']) expect((await GET(req(q))).status).toBe(400)
  })
  it('before the database update: the totals are right and everybody reads "Not set"', async () => {
    mockDb = createFakeDb({ ...base(), payroll_payout_lines: [pay('jun', 'con', 100)] })
    const gone = { data: null, error: { code: 'PGRST205', message: 'Could not find the table' } }
    const chain: unknown = new Proxy(() => chain, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => ok(gone) : () => chain) })
    const client = { from: (t: string) => (['user_paid_as', 'user_w9'].includes(t) ? chain : (mockDb.client as { from: (t: string) => unknown }).from(t)) }
    expect(await loadPayYear(client as never, ORG, 2026, SEE)).toMatchObject({ ready: false, totals: [{ paidAs: null, people: 1, amount: 100 }] })
  })
  it('a failed read is an error, never a short total', async () => {
    mockDb = createFakeDb(base())
    const client = { from: (t: string) => { if (t === 'payroll_bonus_lines') throw new Error('connection lost'); return (mockDb.client as { from: (t: string) => unknown }).from(t) } }
    await expect(loadPayYear(client as never, ORG, 2026, SEE)).rejects.toThrow('connection lost')
  })
  it('the file waits for the weeks past payday, or names them as not worked out; the page asks for them apart, through the same door', async () => {
    const late = wk('late', '2026-03-09T03:59:59Z', '2026-03-13', { status: 'open' })
    mockDb = createFakeDb({ ...base(), payroll_periods: [late], payroll_bonus_lines: [{ id: 'b', org_id: ORG, payroll_period_id: 'late', user_id: 'con', amount: 50, status: 'approved', bonus_type: 'manual', description: null }] })
    expect(await (await GET(req('year=2026'))).json()).toMatchObject({ late: [{ payDate: '2026-03-13' }], notApproved: [] })
    expect(await (await GET(req('year=2026&part=weeks'))).json()).toEqual({ year: 2026, weeks: [{ payDate: '2026-03-13', weekEnding: '2026-03-08', known: true }] })
    expect(await (await GET(req('year=2026&format=csv'))).text()).toContain('2026-03-13,Week ending 2026-03-08,,,Past its payday and never approved. In nobody')
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const real = mockDb.client as unknown as { from: (t: string) => unknown }
    mockDb = { ...mockDb, client: { from: (t: string) => { if (t === 'payroll_disputes') throw new Error('connection lost'); return real.from(t) } } } as never
    expect(await (await GET(req('year=2026&format=csv'))).text()).toContain('2026-03-13,Week ending 2026-03-08,,,Past its payday and never approved. Could not work out if anything is owed.')
    log.mockRestore()
    mockProfile = { id: 'x', org_id: ORG, role: 'sales_manager', active: true }
    expect((await GET(req('year=2026&part=weeks'))).status).toBe(403)
  })
})
