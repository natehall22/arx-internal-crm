/**
 * Recurring commission (pay-plan rule, lib/payroll-recurring-commission.ts): rule save/load, each mode (percent / flat per payment /
 * flat per sale) in integer cents, the months window, a cancelled plan, refunds clawing back, idempotency, self-generated sales (seller
 * earns both shares as two lines), no back pay before the rule was turned on, rule edits never restating old invoices, the week total
 * (the lines are ordinary 'Adjustment' pay lines: PAY_LINE_SOURCES is unchanged) and a company with no rule (nothing written).
 * The SQL writer payroll_add_recurring_commission is mirrored here (KR #38 pattern).
 */
const weekStatus: Record<string, string> = {}
const pick = { nullTimes: 0, calls: [] as string[] }
jest.mock('@/lib/payroll-periods', () => ({
  ...jest.requireActual('@/lib/payroll-periods'),
  ensureNextOpenPeriod: async () => ({ id: 'ENSURED' }),
  // The real pickOpenWeek runs in the crew incentives tests; here it is the week the money fell in, or NEXT when that one is approved.
  // `pick.nullTimes` makes the next N calls find nothing open (the stranded-pay case).
  pickOpenWeek: async (_a: unknown, _o: string, earnedAt: Date, s: never) => {
    pick.calls.push(earnedAt.toISOString().slice(0, 10))
    if (pick.nullTimes > 0) {
      pick.nullTimes--
      return null
    }
    const cutoff = jest.requireActual('@/lib/payroll-week-schedule').weekCutoffContaining(earnedAt, s) as Date
    const ymd = cutoff.toISOString().slice(0, 10)
    return (weekStatus[ymd] ?? 'open') === 'open' ? { id: `W-${ymd}`, cutoffAt: cutoff.toISOString() } : { id: 'NEXT', cutoffAt: cutoff.toISOString() }
  },
}))
const plansByUser: Record<string, unknown> = {}
const planLoads = { n: 0 }
jest.mock('@/lib/payroll-export', () => ({
  ...jest.requireActual('@/lib/payroll-export'),
  loadActiveCompPlanForUser: async (_a: unknown, userId: string) => (planLoads.n++, plansByUser[userId] ? { comp_plans: plansByUser[userId] } : null),
}))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import {
  desiredRecurringCents,
  invoicePaidState,
  lineEligible,
  parseRecurringCommission,
  planRecurringLines,
  loadRecurringCommissionStatus,
  orderCompaniesForSweep,
  runRecurringCommissionSweep,
  stampRecurringSince,
  syncRecurringCommissionForInvoice,
  validateRecurringCommissionInput,
  type RecurringCommissionRule,
} from '@/lib/payroll-recurring-commission'
import { personTotalsFromTables } from '@/lib/payroll-week-total'
import { composeWeek } from '@/lib/payroll-pay-week'
import { buildPaySheet } from '@/lib/payroll-pay-sheet'
import { voidAdjustment } from '@/lib/payroll-adjustments'

const ORG = 'org1'
const SELLER = 'u-seller'
const SETTER = 'u-setter'
type Row = Record<string, unknown>

describe('the rule', () => {
  it('saves and loads each mode; blank / malformed pays nothing', () => {
    expect(parseRecurringCommission({ mode: 'percent', amount: 5, months: 12, setterAmount: 2 })).toEqual({ mode: 'percent', amount: 5, months: 12, setterAmount: 2, since: null })
    expect(parseRecurringCommission({ mode: 'flat_per_payment', amount: 25, months: 6 })?.setterAmount).toBeNull()
    expect(parseRecurringCommission({ mode: 'flat_per_sale', amount: 50, months: 3, since: '2026-12-03' })?.since).toBe('2026-12-03')
    for (const bad of [null, {}, { mode: 'percent', amount: 0, months: 12 }, { mode: 'percent', amount: 101, months: 12 }, { mode: 'x', amount: 5, months: 1 }, { mode: 'percent', amount: 5, months: 0 }, { mode: 'percent', amount: 5, months: 61 }, { mode: 'percent', amount: 5 }]) {
      expect(parseRecurringCommission(bad)).toBeNull()
    }
  })
  it('validate: blank clears, bad input says why, `since` from the browser is ignored', () => {
    expect(validateRecurringCommissionInput(null)).toEqual({ ok: true, value: null })
    expect(validateRecurringCommissionInput({ mode: 'percent', amount: 500, months: 1 }).ok).toBe(false)
    expect(validateRecurringCommissionInput({ mode: 'percent', amount: 5, months: 12, setterAmount: -1 }).ok).toBe(false)
    expect(validateRecurringCommissionInput({ mode: 'percent', amount: 5, months: 12, since: '2000-01-01' })).toEqual({ ok: true, value: { mode: 'percent', amount: 5, months: 12, setterAmount: null } })
  })
  it('since is stamped once, kept on edits, cleared when turned off', () => {
    const v = { mode: 'percent' as const, amount: 5, months: 12, setterAmount: null }
    expect(stampRecurringSince(v, null, '2026-12-03')?.since).toBe('2026-12-03')
    expect(stampRecurringSince({ ...v, amount: 7 }, { ...v, since: '2026-12-03' }, '2026-12-20')?.since).toBe('2026-12-03')
    expect(stampRecurringSince(null, { ...v, since: '2026-12-03' }, '2026-12-20')).toBeNull()
  })
})

describe('the money, in integer cents', () => {
  const base = { totalCents: 10000, eligibleSubtotalCents: 10000, netPaidSinceCents: 10000, paidInFullOn: '2026-12-10', isFirstInvoice: true }
  const rule = (r: Partial<RecurringCommissionRule>): RecurringCommissionRule => ({ mode: 'percent', amount: 5, months: 12, setterAmount: 2, since: null, ...r })
  it('percent of what was paid before tax (tax is in the total, not the base)', () => {
    expect(desiredRecurringCents({ ...base, role: 'seller', rule: rule({}) })).toBe(500)
    expect(desiredRecurringCents({ ...base, role: 'setter', rule: rule({}) })).toBe(200)
    // $108 invoice ($100 + $8 tax), fully paid: base is the $100 pre-tax part
    expect(desiredRecurringCents({ ...base, role: 'seller', rule: rule({}), totalCents: 10800, netPaidSinceCents: 10800, eligibleSubtotalCents: 10000 })).toBe(500)
    expect(desiredRecurringCents({ ...base, role: 'seller', rule: rule({ amount: 2.5 }), netPaidSinceCents: 3333, totalCents: 10000 })).toBe(Math.round((Math.round(3333 * 1) * 2.5) / 100))
  })
  it('flat per payment: only once the invoice is paid in full; flat per sale: only the first invoice', () => {
    const f = rule({ mode: 'flat_per_payment', amount: 25, setterAmount: 10 })
    expect(desiredRecurringCents({ ...base, role: 'seller', rule: f })).toBe(2500)
    expect(desiredRecurringCents({ ...base, role: 'setter', rule: f })).toBe(1000)
    expect(desiredRecurringCents({ ...base, role: 'seller', rule: f, paidInFullOn: null })).toBe(0)
    const sale = rule({ mode: 'flat_per_sale', amount: 50 })
    expect(desiredRecurringCents({ ...base, role: 'seller', rule: sale })).toBe(5000)
    expect(desiredRecurringCents({ ...base, role: 'seller', rule: sale, isFirstInvoice: false })).toBe(0)
  })
  it('no setter amount = no setter line; money before `since` earns nothing', () => {
    expect(desiredRecurringCents({ ...base, role: 'setter', rule: rule({ setterAmount: null }) })).toBe(0)
    expect(desiredRecurringCents({ ...base, role: 'seller', rule: rule({ mode: 'flat_per_payment', amount: 25, since: '2026-12-20' }) })).toBe(0)
  })
  it('months window: start month is month 1; a cancelled plan earns nothing after it ended', () => {
    const p = { startDate: '2026-12-15', months: 2, endedOn: null as string | null }
    expect(lineEligible('2026-12-01', p)).toBe(true)
    expect(lineEligible('2027-01-31', p)).toBe(true)
    expect(lineEligible('2027-02-01', p)).toBe(false)
    expect(lineEligible('2026-11-30', p)).toBe(true) // a prepayment line counts as month 1 (it only earns once the plan started)
    expect(lineEligible('2027-01-10', { ...p, endedOn: '2026-12-31' })).toBe(false)
    expect(lineEligible('2026-12-20', { ...p, endedOn: '2026-12-31' })).toBe(true)
  })
  it('paid state: refunds un-pay the invoice', () => {
    expect(invoicePaidState([{ appliedCents: 4000, paidOn: '2026-12-01' }, { appliedCents: 6000, paidOn: '2026-12-05' }], 10000)).toEqual({ netCents: 10000, paidInFullOn: '2026-12-05' })
    expect(invoicePaidState([{ appliedCents: 10000, paidOn: '2026-12-01' }, { appliedCents: -10000, paidOn: '2026-12-08' }], 10000)).toEqual({ netCents: 0, paidInFullOn: null })
  })
  it('lines = desired minus already written; nothing when equal', () => {
    const b = { rule: rule({}), ...base }
    const args = { planName: 'Gutter care', invoiceNo: 'INV-1', people: [{ userId: SELLER, role: 'seller' as const, priorCents: 500, current: true, base: b }, { userId: SETTER, role: 'setter' as const, priorCents: 0, current: true, base: b }] }
    const lines = planRecurringLines(args)
    expect(lines.map((l) => [l.userId, l.deltaCents])).toEqual([[SETTER, 200]])
    expect(lines[0].reason).toMatch(/^Recurring setter commission, Gutter care, INV-1/)
  })
})

/* ---------- with a database ---------- */

function fakeAdd(args: Record<string, unknown>, t: Record<string, Row[]>) {
  const period = (t.payroll_periods ?? []).find((p) => p.id === args.p_period)
  if (period && period.status !== 'open') throw Object.assign(new Error('not open'), { code: '55006' })
  let n = 0
  for (const l of args.p_lines as Row[]) {
    const prior = (t.payroll_adjustments ?? []).filter((a) => a.source_key === l.source_key && a.user_id === l.user_id && a.kind === 'recurring_commission' && a.status !== 'void' && (t.payroll_periods ?? []).find((p) => p.id === a.payroll_period_id)?.status !== 'cancelled').reduce((s, a) => s + Number(a.amount), 0)
    if (Math.round(prior * 100) !== Math.round(Number(l.expected_prior) * 100)) throw Object.assign(new Error('recompute'), { code: '40001' })
    if (Math.round(Number(l.amount) * 100) === 0) continue
    ;(t.payroll_adjustments ??= []).push({ id: `adj${t.payroll_adjustments.length + 1}`, org_id: args.p_org, payroll_period_id: args.p_period, user_id: l.user_id, amount: l.amount, reason: l.reason, kind: 'recurring_commission', status: 'pending', service_plan_id: l.plan_id, source_key: l.source_key, recurring_rule: l.rule })
    n++
  }
  return n
}

type Opts = { rule?: Partial<RecurringCommissionRule> | null; plan?: Partial<Row>; opp?: Partial<Row>; itemDate?: string; total?: number; subtotal?: number }
function seed(o: Opts = {}) {
  const rule = o.rule === null ? null : { mode: 'percent', amount: 5, months: 12, setterAmount: 2, since: null, ...(o.rule ?? {}) }
  plansByUser[SELLER] = rule ? { id: 'cp1', recurring_commission: rule } : { id: 'cp1' }
  const total = o.total ?? 10000
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York', settings: { payWeek: { weekStartDay: 1, cutoffTime: '23:59', paydayWeekday: 5, lateFunding: null } } }],
      service_plans: [{ id: 'P1', org_id: ORG, name: 'Gutter care', start_date: '2026-12-01', end_date: null, ended_at: null, status: 'active', sold_by_user_id: SELLER, quote_approval_id: 'QA', ...(o.plan ?? {}) }],
      quote_approvals: [{ id: 'QA', org_id: ORG, proposal_id: 'PR' }],
      proposals: [{ id: 'PR', org_id: ORG, opportunity_id: 'OPP' }],
      opportunities: [{ id: 'OPP', org_id: ORG, owner_user_id: SELLER, setter_user_id: SETTER, is_self_generated: false, self_generated_source: null, ...(o.opp ?? {}) }],
      job_invoices: [{ id: 'I1', org_id: ORG, job_id: null, status: 'paid', invoice_number: 'INV-1', subtotal_cents: o.subtotal ?? total, total_cents: total, created_at: '2026-12-02T15:00:00Z' }],
      job_invoice_items: [{ id: 'it1', invoice_id: 'I1', service_plan_id: 'P1', billing_month: o.itemDate ?? '2026-12-01', service_date: null, line_total_cents: o.subtotal ?? total }],
      job_payments: [],
      invoice_payments: [],
      work_orders: [{ id: 'WO1', org_id: ORG, service_plan_id: 'P1' }],
      payroll_periods: [{ id: 'W-2026-12-14', org_id: ORG, status: 'open' }, { id: 'NEXT', org_id: ORG, status: 'open' }],
      payroll_adjustments: [],
      comp_plans: rule ? [{ id: 'cp1', org_id: ORG, recurring_commission: rule }] : [],
    },
    { rpc: { payroll_add_recurring_commission: fakeAdd } }
  )
}
type Db = ReturnType<typeof seed>
let payN = 0
const pay = (db: Db, cents: number, on = '2026-12-10', invoice = 'I1') => {
  const id = `pay${++payN}`
  db.tables.job_payments.push({ id, org_id: ORG, job_id: null, paid_at: on, amount_cents: cents, funding_status: 'cleared' })
  db.tables.invoice_payments.push({ id: `ip${payN}`, invoice_id: invoice, job_payment_id: id, applied_cents: cents, created_at: `${on}T12:00:00Z` })
}
let nowAt = new Date('2026-12-20T12:00:00Z')
const sync = (db: Db, inv = 'I1') => syncRecurringCommissionForInvoice(db.client, ORG, inv, nowAt)
const lines = (db: Db) => db.tables.payroll_adjustments.map((a) => [a.user_id, a.amount, a.payroll_period_id, String(a.source_key).split(':')[3]])

beforeEach(() => {
  nowAt = new Date('2026-12-20T12:00:00Z')
  process.env.PAYROLL_PAY_WEEK_ENABLED = 'true'
  for (const k of Object.keys(weekStatus)) delete weekStatus[k]
  pick.nullTimes = 0
  pick.calls = []
})
afterAll(() => {
  delete process.env.PAYROLL_PAY_WEEK_ENABLED
})

describe('percent', () => {
  it('pays the seller and the setter on the week the money fell in; partial payments pay as they come; re-running writes nothing', async () => {
    const db = seed()
    pay(db, 4000)
    await sync(db)
    expect(lines(db)).toEqual([[SELLER, 2, 'W-2026-12-14', 'seller'], [SETTER, 0.8, 'W-2026-12-14', 'setter']])
    await sync(db)
    expect(db.tables.payroll_adjustments).toHaveLength(2) // idempotent
    pay(db, 6000, '2026-12-11')
    await sync(db)
    expect(db.tables.payroll_adjustments.map((a) => [a.user_id, a.amount])).toEqual([[SELLER, 2], [SETTER, 0.8], [SELLER, 3], [SETTER, 1.2]])
    expect(personTotalsFromTables(db.tables, ORG, 'W-2026-12-14').get(SELLER)).toBe(5) // week total uses the ordinary Adjustment source
  })
  it('a refund takes it back (negative line), and never twice', async () => {
    const db = seed()
    pay(db, 10000)
    await sync(db)
    pay(db, -10000, '2026-12-12')
    await sync(db)
    await sync(db)
    expect(db.tables.payroll_adjustments.map((a) => [a.user_id, a.amount])).toEqual([[SELLER, 5], [SETTER, 2], [SELLER, -5], [SETTER, -2]])
    expect(personTotalsFromTables(db.tables, ORG, 'W-2026-12-14').get(SELLER)).toBe(0)
  })
  it('an approved week never changes: the line goes on the next open week', async () => {
    weekStatus['2026-12-14'] = 'locked'
    const db = seed()
    pay(db, 10000)
    await sync(db)
    expect(db.tables.payroll_adjustments.every((a) => a.payroll_period_id === 'NEXT')).toBe(true)
  })
  it('a sales-tax invoice pays on the pre-tax part only', async () => {
    const db = seed({ total: 10800, subtotal: 10000 })
    pay(db, 10800)
    await sync(db)
    expect(db.tables.payroll_adjustments[0].amount).toBe(5)
  })
})

describe('months window and cancelled plans', () => {
  it('only the first N months of the plan earn', async () => {
    const out = seed({ rule: { months: 1 }, itemDate: '2027-01-01' })
    pay(out, 10000)
    await sync(out)
    expect(out.tables.payroll_adjustments).toEqual([])
    const inside = seed({ rule: { months: 2 }, itemDate: '2027-01-01' })
    pay(inside, 10000)
    await sync(inside)
    expect(inside.tables.payroll_adjustments).toHaveLength(2)
  })
  it('a cancelled plan earns nothing for months after it ended, but keeps what service before it earned', async () => {
    const after = seed({ plan: { status: 'ended', end_date: '2026-12-15' }, itemDate: '2026-12-20' })
    pay(after, 10000)
    await sync(after)
    expect(after.tables.payroll_adjustments).toEqual([])
    const before = seed({ plan: { status: 'ended', end_date: '2026-12-15' }, itemDate: '2026-12-10' })
    pay(before, 10000)
    await sync(before)
    expect(before.tables.payroll_adjustments).toHaveLength(2)
  })
})

describe('nothing is earned before the plan has started', () => {
  it('a prepayment / deposit waits; at the first run on/after start_date it earns, on that week', async () => {
    const db = seed({ plan: { start_date: '2027-01-10' }, itemDate: '2026-12-01' })
    pay(db, 10000, '2026-12-10')
    await sync(db) // today 2026-12-20: not started
    expect(db.tables.payroll_adjustments).toEqual([])
    nowAt = new Date('2027-01-09T12:00:00Z')
    await sync(db)
    expect(db.tables.payroll_adjustments).toEqual([])
    nowAt = new Date('2027-01-11T12:00:00Z')
    await sync(db)
    expect(lines(db)).toEqual([[SELLER, 5, 'W-2027-01-11', 'seller'], [SETTER, 2, 'W-2027-01-11', 'setter']])
    await sync(db)
    expect(db.tables.payroll_adjustments).toHaveLength(2)
  })
  it('a refund before the start never has anything to take back', async () => {
    const db = seed({ plan: { start_date: '2027-01-10' } })
    pay(db, 10000)
    pay(db, -10000, '2026-12-12')
    await sync(db)
    expect(db.tables.payroll_adjustments).toEqual([])
  })
})

describe('flat modes', () => {
  it('flat per payment: nothing until paid in full, then $X each; a refund takes it back', async () => {
    const db = seed({ rule: { mode: 'flat_per_payment', amount: 25, setterAmount: 10 } })
    pay(db, 4000)
    await sync(db)
    expect(db.tables.payroll_adjustments).toEqual([])
    pay(db, 6000, '2026-12-11')
    await sync(db)
    expect(lines(db)).toEqual([[SELLER, 25, 'W-2026-12-14', 'seller'], [SETTER, 10, 'W-2026-12-14', 'setter']])
    pay(db, -2000, '2026-12-13')
    await sync(db)
    expect(db.tables.payroll_adjustments.slice(2).map((a) => [a.user_id, a.amount])).toEqual([[SELLER, -25], [SETTER, -10]])
  })
  it('flat per sale: once, on the first paid invoice; the second invoice pays nothing; refunding the first takes it back', async () => {
    const db = seed({ rule: { mode: 'flat_per_sale', amount: 50, setterAmount: null } })
    db.tables.job_invoices.push({ id: 'I2', org_id: ORG, job_id: null, status: 'paid', invoice_number: 'INV-2', subtotal_cents: 10000, total_cents: 10000, created_at: '2027-01-02T15:00:00Z' })
    db.tables.job_invoice_items.push({ id: 'it2', invoice_id: 'I2', service_plan_id: 'P1', billing_month: '2027-01-01', service_date: null, line_total_cents: 10000 })
    pay(db, 10000, '2026-12-10', 'I1')
    pay(db, 10000, '2027-01-10', 'I2')
    await sync(db, 'I1')
    await sync(db, 'I2')
    expect(db.tables.payroll_adjustments.map((a) => [a.user_id, a.amount])).toEqual([[SELLER, 50]])
    pay(db, -10000, '2027-01-12', 'I1')
    await sync(db, 'I1')
    expect(db.tables.payroll_adjustments.map((a) => a.amount)).toEqual([50, -50])
  })
})

describe('who earns: money not yet paid out follows the deal NOW; once paid, the invoice is frozen to whoever was paid', () => {
  it('a setter changed BEFORE any money was paid out: the new setter earns it, once', async () => {
    const db = seed()
    db.tables.opportunities[0].setter_user_id = 'u-setter2'
    pay(db, 10000)
    await sync(db)
    expect(db.tables.payroll_adjustments.filter((a) => String(a.source_key).endsWith(':setter')).map((a) => [a.user_id, a.amount])).toEqual([['u-setter2', 2]])
  })
  it('a setter changed AFTER the invoice was paid: the paid setter keeps it, the new one gets nothing on this invoice (as a paid job)', async () => {
    const db = seed()
    pay(db, 10000)
    await sync(db)
    db.tables.opportunities[0].setter_user_id = 'u-setter2'
    await sync(db)
    await sync(db)
    expect(db.tables.payroll_adjustments.filter((a) => String(a.source_key).endsWith(':setter')).map((a) => [a.user_id, a.amount])).toEqual([[SETTER, 2]])
  })
  it('a refund after the change claws back from whoever was paid, never from / to the new person', async () => {
    const db = seed()
    pay(db, 10000)
    await sync(db)
    Object.assign(db.tables.opportunities[0], { setter_user_id: 'u-setter2', owner_user_id: 'u-seller2' })
    plansByUser['u-seller2'] = { id: 'cp2', recurring_commission: { mode: 'percent', amount: 9, months: 12, setterAmount: 9, since: null } }
    pay(db, -4000, '2026-12-12')
    await sync(db)
    const sum = (u: string) => db.tables.payroll_adjustments.filter((a) => a.user_id === u).reduce((n, a) => n + Number(a.amount), 0)
    expect([sum(SELLER), sum(SETTER), sum('u-seller2'), sum('u-setter2')]).toEqual([3, 1.2, 0, 0])
  })
  it('self-gen confirmed after the setter was paid: the paid setter keeps it (frozen); the seller gets no second line on this invoice', async () => {
    const db = seed()
    pay(db, 10000)
    await sync(db)
    Object.assign(db.tables.opportunities[0], { setter_user_id: null, is_self_generated: true, self_generated_source: 'manual' })
    await sync(db)
    const byUser = (u: string) => db.tables.payroll_adjustments.filter((a) => a.user_id === u).reduce((n, a) => n + Number(a.amount), 0)
    expect([byUser(SETTER), byUser(SELLER)]).toEqual([2, 5])
  })
  it('the seller is the deal\'s CURRENT closer (until paid); the plan\'s sold_by is only the fallback for a plan with no deal', async () => {
    const db = seed()
    db.tables.opportunities[0].owner_user_id = 'u-seller2'
    plansByUser['u-seller2'] = { id: 'cp2', recurring_commission: { mode: 'percent', amount: 8, months: 12, setterAmount: null, since: null } }
    pay(db, 10000)
    await sync(db)
    expect(db.tables.payroll_adjustments.filter((a) => String(a.source_key).endsWith(':seller')).map((a) => [a.user_id, a.amount])).toEqual([['u-seller2', 8]])
    const noDeal = seed({ plan: { quote_approval_id: null } })
    pay(noDeal, 10000)
    await sync(noDeal)
    expect(noDeal.tables.payroll_adjustments.map((a) => [a.user_id, a.amount])).toEqual([[SELLER, 5]]) // no deal = no setter
  })
  it('a new current seller with NO rule on their own pay plan earns nothing — never the old seller\'s rule', async () => {
    const db = seed()
    db.tables.opportunities[0].owner_user_id = 'u-seller3'
    delete plansByUser['u-seller3']
    pay(db, 10000)
    await sync(db)
    expect(db.tables.payroll_adjustments.filter((a) => String(a.source_key).endsWith(':seller'))).toEqual([])
    // and after the old seller was paid, a seller change leaves the old seller's lines on their own snapshot
    const paid = seed()
    pay(paid, 10000)
    await sync(paid)
    paid.tables.opportunities[0].owner_user_id = 'u-seller3'
    await sync(paid)
    expect(paid.tables.payroll_adjustments.filter((a) => a.user_id === 'u-seller3')).toEqual([])
    expect(paid.tables.payroll_adjustments.filter((a) => a.user_id === SELLER)).toHaveLength(1)
  })
  it('a failed read of the deal skips the invoice (retried later) — it never pays as "no setter"', async () => {
    const db = seed()
    pay(db, 10000)
    const client = db.client as unknown as { from: (t: string) => unknown }
    const real = client.from.bind(client)
    const failing: unknown = new Proxy({}, { get: (_t, k) => (k === 'maybeSingle' ? async () => ({ data: null, error: { message: 'boom', code: 'XX000' } }) : () => failing) })
    client.from = (t: string) => (t === 'quote_approvals' ? failing : real(t))
    await expect(sync(db)).rejects.toMatchObject({ message: 'boom' })
    expect(db.tables.payroll_adjustments).toEqual([])
  })
  it('a confirmed self-gen deal that ALSO has a different setter is a conflict: no setter share, flagged (as jobs)', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const db = seed({ opp: { is_self_generated: true, self_generated_source: 'manual' } })
    pay(db, 10000)
    const r = await sync(db)
    expect(db.tables.payroll_adjustments.map((a) => [a.user_id, a.amount])).toEqual([[SELLER, 5]])
    expect(r.conflicts).toEqual(['INV-1'])
  })
})

describe('never stranded when no week is open near the money\'s date', () => {
  it('nothing open there: the current / next open week takes the pay', async () => {
    const db = seed({ plan: { start_date: '2026-05-01' }, itemDate: '2026-06-01' })
    pay(db, 10000, '2026-06-01') // months ago
    pick.nullTimes = 1
    await sync(db)
    expect(db.tables.payroll_adjustments).toHaveLength(2)
    expect(pick.calls).toEqual(['2026-06-01', '2026-12-20']) // asked for that week, then for the current one
  })
  it('still nothing: the next open week is created and used (ensureNextOpenPeriod)', async () => {
    const db = seed()
    pay(db, 10000)
    pick.nullTimes = 2
    await sync(db)
    expect(db.tables.payroll_adjustments.every((a) => a.payroll_period_id === 'ENSURED')).toBe(true)
  })
})

describe('per-hour plans', () => {
  it('a line with no service_plan_id is tied to its plan through the visit it bills', async () => {
    const db = seed()
    Object.assign(db.tables.job_invoice_items[0], { service_plan_id: null, work_order_id: 'WO1' })
    pay(db, 10000)
    await sync(db)
    expect(db.tables.payroll_adjustments).toHaveLength(2)
  })
})

describe('the sweep: paging, prepayments, and the stored result Pay this week reads', () => {
  it('pages through every recent payment: an old plan payment behind 520 newer ones is still found', async () => {
    const db = seed()
    pay(db, 10000, '2026-12-10')
    for (let i = 0; i < 520; i++) {
      db.tables.job_payments.push({ id: `bulk${i}`, org_id: ORG, job_id: null, paid_at: '2026-12-18', amount_cents: 100, funding_status: 'cleared' })
      db.tables.invoice_payments.push({ id: `bip${i}`, invoice_id: 'IBULK', job_payment_id: `bulk${i}`, applied_cents: 100, created_at: '2026-12-18T10:00:00Z' })
    }
    const r = await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(r.written).toBe(2)
  })
  it('money paid more than 120 days before the plan started still pays after the start (the plan\'s invoices are swept)', async () => {
    const db = seed({ plan: { start_date: '2027-05-10' }, itemDate: '2027-05-01' })
    pay(db, 10000, '2026-12-10') // 151 days before the start
    nowAt = new Date('2027-05-09T12:00:00Z')
    expect((await runRecurringCommissionSweep(db.client, ORG, nowAt)).written).toBe(0) // not started: held
    nowAt = new Date('2027-05-11T12:00:00Z')
    const r = await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(r.written).toBe(2)
    expect(lines(db)).toEqual([[SELLER, 5, 'W-2027-05-17', 'seller'], [SETTER, 2, 'W-2027-05-17', 'setter']])
    expect((await runRecurringCommissionSweep(db.client, ORG, nowAt)).written).toBe(0) // idempotent
  })
  it('one sweep reads the seller\'s pay plan once however many invoices it touches', async () => {
    const db = seed()
    for (const n of [2, 3, 4]) {
      db.tables.job_invoices.push({ id: `I${n}`, org_id: ORG, job_id: null, status: 'paid', invoice_number: `INV-${n}`, subtotal_cents: 10000, total_cents: 10000, created_at: '2026-12-03T15:00:00Z' })
      db.tables.job_invoice_items.push({ id: `it${n}`, invoice_id: `I${n}`, service_plan_id: 'P1', billing_month: '2026-12-01', service_date: null, line_total_cents: 10000 })
      pay(db, 10000, '2026-12-10', `I${n}`)
    }
    pay(db, 10000)
    planLoads.n = 0
    const r = await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect([r.invoices, r.written, planLoads.n]).toEqual([4, 8, 1])
  })
  it('the sweep stores what is still waiting; Pay this week only reads it (no sweep, no write), stale after 3 days', async () => {
    process.env.PAYROLL_PAY_WEEK_ENABLED = 'false'
    const db = seed()
    pay(db, 10000)
    const r = await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect([r.written, r.pending, r.waiting]).toEqual([0, 2, 'pay_week_off'])
    const writesAfterSweep = db.writes.length
    const got = await loadRecurringCommissionStatus(db.client, ORG, nowAt)
    expect(got).toMatchObject({ pending: 2, waiting: 'pay_week_off', conflicts: [] })
    expect(db.writes).toHaveLength(writesAfterSweep) // reading writes nothing
    expect(await loadRecurringCommissionStatus(db.client, ORG, new Date(nowAt.getTime() + 4 * 86_400_000))).toBeNull()
    process.env.PAYROLL_PAY_WEEK_ENABLED = 'true'
  })
  it('no stored result yet (or the migration is missing): nothing to show, never throws', async () => {
    const db = seed()
    expect(await loadRecurringCommissionStatus(db.client, ORG, nowAt)).toBeNull()
  })
  it('the pay-week loader no longer sweeps: it imports only the stored-status reader', () => {
    const src = require('fs').readFileSync(require('path').resolve(__dirname, '../payroll-pay-week.ts'), 'utf8') as string
    expect(src).toMatch(/loadRecurringCommissionStatus/)
    expect(src).not.toMatch(/runRecurringCommissionSweep/)
    const cron = require('fs').readFileSync(require('path').resolve(__dirname, '../../app/api/cron/morning-update/route.ts'), 'utf8') as string
    expect(cron).not.toMatch(/runRecurringCommissionSweep/)
  })
})

function countReads(db: Db) {
  const reads: string[] = []
  const client = db.client as unknown as { from: (t: string) => unknown }
  const real = client.from.bind(client)
  client.from = (t: string) => (reads.push(t), real(t))
  return reads
}
function addInvoices(db: Db, ids: string[]) {
  for (const id of ids) {
    db.tables.job_invoices.push({ id, org_id: ORG, job_id: null, status: 'paid', invoice_number: `INV-${id}`, subtotal_cents: 10000, total_cents: 10000, created_at: '2026-12-03T15:00:00Z' })
    db.tables.job_invoice_items.push({ id: `it-${id}`, invoice_id: id, service_plan_id: 'P1', billing_month: '2026-12-01', service_date: null, line_total_cents: 10000 })
    pay(db, 10000, '2026-12-10', id)
  }
}
const statusRow = (db: Db) => db.tables.recurring_commission_status?.[0]

describe('the sweep at scale: settled invoices skipped, a time budget with a cursor, status always written', () => {
  it('a settled invoice (paid in full, lines equal the target) is skipped until its money changes', async () => {
    const db = seed()
    pay(db, 10000)
    await runRecurringCommissionSweep(db.client, ORG, nowAt) // writes the lines
    await runRecurringCommissionSweep(db.client, ORG, nowAt) // nothing to write: now settled, marked
    expect(db.tables.recurring_commission_synced).toHaveLength(1)
    const marks = () => db.writes.filter((w) => w.table === 'recurring_commission_synced').length
    const before = marks()
    const again = await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(again.written).toBe(0)
    expect(marks()).toBe(before) // skipped: it was not recomputed (a recomputed settled invoice re-stores its mark)
    // a refund changes the fingerprint: it is recomputed and the lines come back
    pay(db, -10000, '2026-12-12')
    const refunded = await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(refunded.written).toBe(2)
    expect(db.tables.payroll_adjustments.map((a) => a.amount)).toEqual([5, 2, -5, -2])
  })
  it('not settled while unpaid, waiting or before the plan starts: no mark, always recomputed', async () => {
    const db = seed({ plan: { start_date: '2027-01-10' } })
    pay(db, 10000)
    await runRecurringCommissionSweep(db.client, ORG, nowAt)
    await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(db.tables.recurring_commission_synced ?? []).toHaveLength(0)
  })
  it('a run that hits its time budget stops, stores its cursor and status; the next run resumes and finishes with no double pay', async () => {
    const db = seed()
    addInvoices(db, ['I2', 'I3', 'I4'])
    pay(db, 10000)
    let n = 0
    const first = await runRecurringCommissionSweep(db.client, ORG, nowAt, { deadlineMs: 4, clock: () => n++ })
    expect(first.stoppedEarly).toBe(true)
    expect(first.invoices).toBe(2)
    expect(statusRow(db)).toMatchObject({ cursor: 'I2', stopped_early: true, failed: 0, completed_at: null })
    const second = await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(second.stoppedEarly).toBe(false)
    expect(second.invoices).toBe(2) // I3, I4 — not I1 / I2 again
    expect(db.tables.payroll_adjustments).toHaveLength(8)
    expect(statusRow(db)).toMatchObject({ cursor: null, stopped_early: false, failed: 0 })
    expect(statusRow(db)?.completed_at).toBeTruthy()
  })
  it('out of time before the list is even built: nothing worked, the status row is still written', async () => {
    const db = seed()
    pay(db, 10000)
    const r = await runRecurringCommissionSweep(db.client, ORG, nowAt, { deadlineMs: 0, clock: () => 1 })
    expect([r.stoppedEarly, r.invoices, r.written]).toEqual([true, 0, 0])
    expect(statusRow(db)).toMatchObject({ stopped_early: true, cursor: null })
  })
  it('an invoice that errors is counted, reported (failed / error) and stored; the others still run', async () => {
    const db = seed()
    addInvoices(db, ['I2'])
    pay(db, 10000)
    const client = db.client as unknown as { from: (t: string) => unknown }
    const real = client.from.bind(client)
    const failing: unknown = new Proxy({}, { get: (_t, k) => (k === 'maybeSingle' ? async () => ({ data: null, error: { message: 'boom', code: 'XX000' } }) : () => failing) })
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    let hit = 0
    client.from = (t: string) => (t === 'quote_approvals' && hit++ === 0 ? failing : real(t))
    const r = await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect([r.failed, r.error, r.invoices]).toEqual([1, 'boom', 1])
    expect(statusRow(db)).toMatchObject({ failed: 1, last_error: 'boom', completed_at: null })
    expect(db.tables.payroll_adjustments).toHaveLength(2) // the healthy invoice was paid
  })
  it('a plan\'s lines and first invoice are read once per sweep, however many invoices it has', async () => {
    const db = seed({ rule: { mode: 'flat_per_sale', amount: 50, setterAmount: null } })
    addInvoices(db, ['I2', 'I3', 'I4'])
    pay(db, 10000)
    const reads = countReads(db)
    await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(reads.filter((t) => t === 'work_orders')).toHaveLength(1)
  })
  it('companies are swept longest-since-last-run first (never-run first), so none starves', async () => {
    const db = seed()
    db.tables.recurring_commission_status = [{ org_id: 'A', ran_at: '2026-12-19T00:00:00Z' }, { org_id: 'B', ran_at: '2026-12-18T00:00:00Z' }]
    expect(await orderCompaniesForSweep(db.client, ['A', 'B', 'C'])).toEqual(['C', 'B', 'A'])
  })
})

describe('settled invoices still notice the deal changing, and a cancelled pay week is not paid', () => {
  it('a setter added AFTER the invoice settled is paid on the next sweep', async () => {
    const db = seed({ opp: { setter_user_id: null } })
    pay(db, 10000)
    await runRecurringCommissionSweep(db.client, ORG, nowAt) // seller paid
    await runRecurringCommissionSweep(db.client, ORG, nowAt) // settled, marked
    expect(db.tables.recurring_commission_synced).toHaveLength(1)
    db.tables.opportunities[0].setter_user_id = SETTER
    const r = await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(r.written).toBe(1)
    expect(db.tables.payroll_adjustments.filter((a) => a.user_id === SETTER).map((a) => a.amount)).toEqual([2])
  })
  it('a closer change or an edited seller rule also unsettles it (the fingerprint holds the credit and the rule)', async () => {
    const db = seed()
    pay(db, 10000)
    await runRecurringCommissionSweep(db.client, ORG, nowAt)
    await runRecurringCommissionSweep(db.client, ORG, nowAt)
    const marks = () => db.writes.filter((w) => w.table === 'recurring_commission_synced').length
    const before = marks()
    await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(marks()).toBe(before) // unchanged = still skipped
    plansByUser[SELLER] = { id: 'cp1', recurring_commission: { mode: 'percent', amount: 10, months: 12, setterAmount: 4, since: null } }
    await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(marks()).toBe(before + 1) // rule edit: recomputed (paid roles stay frozen, nothing restated)
    expect(db.tables.payroll_adjustments).toHaveLength(2)
  })
  it('a week cancelled AFTER the invoice settled is noticed: the next sweep re-pays once', async () => {
    const db = seed()
    pay(db, 10000)
    await runRecurringCommissionSweep(db.client, ORG, nowAt)
    await runRecurringCommissionSweep(db.client, ORG, nowAt) // settled, marked
    expect(db.tables.recurring_commission_synced).toHaveLength(1)
    db.tables.payroll_periods[0].status = 'cancelled'
    weekStatus['2026-12-14'] = 'cancelled'
    const r = await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(r.written).toBe(2)
    expect(db.tables.payroll_adjustments.filter((a) => a.payroll_period_id === 'NEXT').map((a) => [a.user_id, a.amount])).toEqual([[SELLER, 5], [SETTER, 2]])
    expect((await runRecurringCommissionSweep(db.client, ORG, nowAt)).written).toBe(0)
    expect(db.tables.payroll_adjustments).toHaveLength(4)
  })
  it('lines on a CANCELLED pay week were never paid: not counted as written, written again on an open week, once', async () => {
    const db = seed()
    pay(db, 10000)
    await sync(db)
    expect(db.tables.payroll_adjustments.every((a) => a.payroll_period_id === 'W-2026-12-14')).toBe(true)
    db.tables.payroll_periods[0].status = 'cancelled'
    weekStatus['2026-12-14'] = 'cancelled' // the week picker now sends it to the next open week
    await sync(db)
    await sync(db)
    const live = db.tables.payroll_adjustments.filter((a) => (db.tables.payroll_periods.find((p) => p.id === a.payroll_period_id) as Row).status !== 'cancelled')
    expect(live.map((a) => [a.user_id, a.amount, a.payroll_period_id])).toEqual([[SELLER, 5, 'NEXT'], [SETTER, 2, 'NEXT']])
    expect(db.tables.payroll_adjustments).toHaveLength(4)
  })
})

describe('self-generated sales', () => {
  it('the seller earns the seller share AND the setter share, as two visible lines', async () => {
    const db = seed({ opp: { setter_user_id: null, is_self_generated: true, self_generated_source: 'manual' } })
    pay(db, 10000)
    await sync(db)
    expect(lines(db)).toEqual([[SELLER, 5, 'W-2026-12-14', 'seller'], [SELLER, 2, 'W-2026-12-14', 'setter']])
    expect(db.tables.payroll_adjustments[1].reason).toMatch(/^Recurring setter commission/)
    pay(db, -10000, '2026-12-12')
    await sync(db)
    expect(personTotalsFromTables(db.tables, ORG, 'W-2026-12-14').get(SELLER)).toBe(0)
  })
  it('an unconfirmed self-gen flag is not self-gen (the real setter is paid), exactly as for jobs', async () => {
    const unconfirmed = seed({ opp: { is_self_generated: true, self_generated_source: 'inferred_setter_equals_owner' } })
    pay(unconfirmed, 10000)
    await sync(unconfirmed)
    expect(unconfirmed.tables.payroll_adjustments.map((a) => a.user_id)).toEqual([SELLER, SETTER])
  })
})

describe('guards', () => {
  it('editing the numbers never restates an invoice already figured', async () => {
    const db = seed()
    pay(db, 10000)
    await sync(db)
    plansByUser[SELLER] = { id: 'cp1', recurring_commission: { mode: 'percent', amount: 10, months: 12, setterAmount: 4, since: null } }
    await sync(db)
    expect(db.tables.payroll_adjustments).toHaveLength(2)
  })
  it('no back pay: money before `since` earns nothing', async () => {
    const db = seed({ rule: { since: '2026-12-20' } })
    pay(db, 10000, '2026-12-10')
    await sync(db)
    expect(db.tables.payroll_adjustments).toEqual([])
  })
  it('no rule on the seller\'s plan, or an invoice on a job: nothing', async () => {
    const none = seed({ rule: null })
    pay(none, 10000)
    await sync(none)
    expect(none.tables.payroll_adjustments).toEqual([])
    const job = seed()
    job.tables.job_invoices[0].job_id = 'J1'
    pay(job, 10000)
    await sync(job)
    expect(job.tables.payroll_adjustments).toEqual([])
  })
  it('pay week switched off: waits (the sweep writes it later); migration missing: not ready, never throws', async () => {
    process.env.PAYROLL_PAY_WEEK_ENABLED = 'false'
    const off = seed()
    pay(off, 10000)
    expect(await sync(off)).toEqual({ written: 0, waiting: 'pay_week_off', pending: 2 })
    process.env.PAYROLL_PAY_WEEK_ENABLED = 'true'
    const old = createFakeDb({ ...seed().tables, payroll_adjustments: [] }, { rpc: { payroll_add_recurring_commission: () => { throw Object.assign(new Error('function does not exist'), { code: '42883' }) } } })
    pay(old as unknown as Db, 10000)
    expect(await sync(old as unknown as Db)).toEqual({ written: 0, notReady: true })
  })
  it('an approval running holds it (no line), nothing is lost', async () => {
    const db = seed()
    db.tables.payroll_periods[0].status = 'locked_claim'
    pay(db, 10000)
    expect(await sync(db)).toEqual({ written: 0, waiting: 'approval_running', pending: 2 })
  })
  it('a voided line cannot be removed by hand (it would just come back)', async () => {
    const db = seed()
    pay(db, 10000)
    await sync(db)
    const r = await voidAdjustment(db.client, ORG, db.tables.payroll_adjustments[0].id as string)
    expect(r.ok).toBe(false)
  })
})

describe('a company with no rule (ARX)', () => {
  it('the sweep reads once and writes nothing', async () => {
    const db = seed({ rule: null })
    pay(db, 10000)
    const r = await runRecurringCommissionSweep(db.client, ORG, new Date('2026-12-20T12:00:00Z'))
    expect(r).toEqual({ written: 0, invoices: 0 })
    expect(db.writes).toEqual([])
  })
  it('the sweep finds recent plan invoices when a rule exists', async () => {
    const db = seed()
    pay(db, 10000)
    const r = await runRecurringCommissionSweep(db.client, ORG, new Date('2026-12-20T12:00:00Z'))
    expect(r.written).toBe(2)
  })
})

describe('what people see', () => {
  const adj = (over: Partial<Row>) => ({ id: 'a1', userId: SELLER, jobId: null, role: 'seller', amount: 5, reason: 'Recurring commission, Gutter care, INV-1: $100.00 paid × 5% = $5.00; adds $5.00', kind: 'recurring_commission', periodId: 'p', customer: 'Jane Smith', address: '12 Oak St', ...over })
  it('Pay this week names the customer and street; the pay sheet says Recurring Commission / Recurring Setter Commission', () => {
    const { people } = composeWeek({ rows: [], jobs: new Map(), names: new Map([[SELLER, { name: 'Sam', role: 'sales_rep' }]]), hours: [], units: new Map(), bonuses: [], adjustments: [adj({}) as never, adj({ id: 'a2', amount: 2, role: 'setter', reason: 'Recurring setter commission, Gutter care, INV-1: x' }) as never] })
    const [seller, setter] = people[0].lines
    expect([seller.kind, seller.customer, seller.address, seller.adjustmentId]).toEqual(['Adjustment', 'Jane Smith', '12 Oak St', undefined])
    expect(setter.what).toBe('Recurring setter commission')
    const sheet = buildPaySheet({ state: 'draft', period: { payDate: 'x', weekStart: 'a', weekEnding: 'b' } } as never, people[0], { labels: {}, showMath: false })
    expect(sheet.rows.map((r) => [r.customer, r.address, r.payType])).toEqual([['Jane Smith', '12 Oak St', 'Recurring Commission'], ['Jane Smith', '12 Oak St', 'Recurring Setter Commission']])
    expect(sheet.notes).toBeUndefined() // the math is show-math-only, never a typed note
  })
})

describe('door soft wash: the rep earns 25% only once paid in full (no pay-plan rule needed), refunds = Commission adjustment', () => {
  const softWash = (o: Opts & { on?: boolean } = {}) => {
    const db = seed({ rule: null, ...o })
    db.tables.proposals[0].estimate_source_key = 'softwash:abcdefgh'
    db.tables.orgs[0].settings = { ...(db.tables.orgs[0].settings as Row), features: { servicePlans: true, canvassing: true, softWash: o.on !== false } }
    return db
  }
  it('nothing while part paid; $75 on $300 once paid in full; no setter line; re-running writes nothing', async () => {
    const db = softWash({ total: 30000 })
    pay(db, 10000)
    await sync(db)
    expect(db.tables.payroll_adjustments).toHaveLength(0)
    pay(db, 20000, '2026-12-11')
    await sync(db)
    await sync(db)
    expect(lines(db)).toEqual([[SELLER, 75, 'W-2026-12-14', 'seller']])
    expect(String(db.tables.payroll_adjustments[0].reason)).toMatch(/^Soft wash commission/)
    expect(db.tables.payroll_adjustments[0].recurring_rule).toMatchObject({ mode: 'percent', amount: 25, paidInFullOnly: true, source: 'soft_wash' })
  })
  it('custom price + sales tax: 25% of the pre-tax price', async () => {
    const db = softWash({ total: 48600, subtotal: 45000 })
    pay(db, 48600)
    await sync(db)
    expect(lines(db)).toEqual([[SELLER, 112.5, 'W-2026-12-14', 'seller']])
  })
  it('a refund takes the whole $75 back as a "Commission adjustment" (never chargeback), even with the switch off since', async () => {
    const db = softWash({ total: 30000 })
    pay(db, 30000)
    await sync(db)
    db.tables.orgs[0].settings = { ...(db.tables.orgs[0].settings as Row), features: { servicePlans: true, softWash: false } }
    pay(db, -5000, '2026-12-12')
    await sync(db)
    expect(db.tables.payroll_adjustments.map((a) => a.amount)).toEqual([75, -75])
    const back = db.tables.payroll_adjustments[1]
    expect(String(back.reason)).toMatch(/^Commission adjustment: soft wash/)
    expect(String(back.reason)).not.toMatch(/charge ?back/i)
    const { payTypeLabel } = jest.requireActual('@/lib/payroll-pay-sheet')
    expect(payTypeLabel({ kind: 'Adjustment', adjustmentKind: 'recurring_commission', amount: -75 }, {})).toBe('Commission adjustment')
    expect(payTypeLabel({ kind: 'Adjustment', adjustmentKind: 'recurring_commission', amount: 75 }, {})).toBe('Recurring Commission')
    // A company that renamed "Recurring Commission" still shows the takeback as a commission adjustment (its own word for that wins).
    expect(payTypeLabel({ kind: 'Adjustment', adjustmentKind: 'recurring_commission', amount: -75 }, { recurring_commission: 'Plan Commission' })).toBe('Commission adjustment')
    expect(payTypeLabel({ kind: 'Adjustment', adjustmentKind: 'recurring_commission', amount: 75 }, { recurring_commission: 'Plan Commission' })).toBe('Plan Commission')
    expect(payTypeLabel({ kind: 'Adjustment', adjustmentKind: 'recurring_commission', amount: -75 }, { recurring_commission: 'Plan Commission', commission_adjustment: 'Pay correction' })).toBe('Pay correction')
  })
  it('switch off: a soft wash sale pays nothing; the seller\'s pay-plan rule never applies to it', async () => {
    const db = softWash({ total: 30000, on: false, rule: { mode: 'percent', amount: 5 } })
    pay(db, 30000)
    await sync(db)
    expect(db.tables.payroll_adjustments).toHaveLength(0)
  })
  it('an ordinary plan (no soft wash key) still pays on the pay-plan rule, unchanged', async () => {
    const db = seed()
    db.tables.orgs[0].settings = { ...(db.tables.orgs[0].settings as Row), features: { servicePlans: true, softWash: true } }
    pay(db, 10000)
    await sync(db)
    expect(lines(db)).toEqual([[SELLER, 5, 'W-2026-12-14', 'seller'], [SETTER, 2, 'W-2026-12-14', 'setter']])
  })
  it('the sweep runs for a company with soft wash on even with no pay-plan rule; a roofing company with neither is not swept', async () => {
    const db = softWash({ total: 30000 })
    pay(db, 30000)
    db.tables.recurring_commission_status = []
    db.tables.recurring_commission_synced = []
    db.tables.comp_plans = []
    const r = await runRecurringCommissionSweep(db.client, ORG, nowAt)
    expect(r.written).toBe(1)
    const off = softWash({ total: 30000, on: false })
    pay(off, 30000)
    off.tables.comp_plans = []
    expect(await runRecurringCommissionSweep(off.client, ORG, nowAt)).toEqual({ written: 0, invoices: 0 })
  })
})
