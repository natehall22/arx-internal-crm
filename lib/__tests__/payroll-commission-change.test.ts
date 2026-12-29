/**
 * A time & materials job paid on an approved week, then more hours billed (and paid for), an invoice voided, or money refunded:
 * the paid week never changes; the next open week gets commission change lines = each person's PERCENT rate × the change in
 * the paid-for base. Flat dollars never scale. Refused during an approval → kept waiting and retried. Pay week switched off →
 * kept waiting and shown to owners. The SQL writer (payroll_add_commission_changes) is mirrored here (KR #38 pattern) and runs
 * on Postgres in supabase/tests/hourly_billing.test.sql.
 */
jest.mock('@/lib/payroll-periods', () => ({ ensureNextOpenPeriod: async () => ({ id: 'P2' }) }))

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import type { SupabaseClient } from '@supabase/supabase-js'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import {
  loadCommissionChangesWaitingQueue,
  payableBaseFromFacts,
  percentRateOfLine,
  payBaseAfterRemovals,
  planCommissionChanges,
  retryDueCommissionChanges,
  syncCommissionChangesForJob,
  type PaidJobLine,
} from '@/lib/payroll-commission-change'
import { syncTimeAndMaterialsCommissionBase } from '@/lib/job-commission-base'
import { personTotalsFromTables } from '@/lib/payroll-week-total'
import { saveJobHourlySetup } from '@/lib/hourly-billing-db'

const ORG = 'org1'
const JOB = 'job-tm'
const CLOSER = 'u-closer'
const SETTER = 'u-setter'

const planLine = (rate: number, base: number, extra: Partial<PaidJobLine> = {}, flatBonus = 0, scaledNet?: number): PaidJobLine => {
  const total = Math.round(base * rate) / 100
  return {
    userId: CLOSER,
    gross: total + flatBonus,
    net: (scaledNet ?? total) + flatBonus,
    base,
    snapshot: { plan: { plan_type: 'percentage' }, calculation: { effectiveRate: rate, totalAmount: total } },
    periodId: 'P1',
    cutoffAt: 'x',
    ...extra,
  }
}

describe('only percentage pay scales', () => {
  it('rates per kind of line', () => {
    expect(percentRateOfLine(planLine(7, 10000))).toBeCloseTo(0.07)
    expect(percentRateOfLine(planLine(7, 10000, {}, 250))).toBeCloseTo(0.07) // a flat volume bonus never scales
    expect(percentRateOfLine(planLine(7, 10000, {}, 0, 650))).toBeCloseTo(0.065) // pool cap scaled it down: as paid
    expect(percentRateOfLine({ net: 500, gross: 500, base: 10000, snapshot: { basis: 'flat' } })).toBe(0) // Change-sheet $
    expect(percentRateOfLine({ net: 500, gross: 500, base: 10000, snapshot: { basis: 'percent' } })).toBeCloseTo(0.05)
    expect(percentRateOfLine({ net: 300, gross: 300, base: 10000, snapshot: { plan: { plan_type: 'flat_rate' }, calculation: { effectiveRate: 0, totalAmount: 300 } } })).toBe(0)
    expect(percentRateOfLine({ net: 300, gross: 300, base: 10000, snapshot: null })).toBe(0) // unknown shape: never pay on a guess
  })
  it('closer flat $500 on $10k → $14k = $0', () => {
    const paid = [{ userId: CLOSER, net: 500, gross: 500, base: 10000, snapshot: { basis: 'flat' }, periodId: 'P1', cutoffAt: 'x' }]
    expect(planCommissionChanges({ jobNumber: '1', currentBase: 14000, paid, prior: new Map() })).toEqual([])
  })
  it('closer 7% + $250 bonus, +$4k = +$280', () => {
    const lines = planCommissionChanges({ jobNumber: '26-0141', currentBase: 14000, paid: [planLine(7, 10000, {}, 250)], prior: new Map() })
    expect(lines).toEqual([
      { userId: CLOSER, baseDelta: 4000, amount: 280, reason: 'Commission change, job 26-0141: paid base $10,000.00 → $14,000.00 (+$4,000.00) × 7.0000% = $280.00' },
    ])
  })
  it('earlier change lines count as covered', () => {
    expect(planCommissionChanges({ jobNumber: null, currentBase: 14000, paid: [planLine(7, 10000)], prior: new Map([[CLOSER, [{ baseDelta: 4000, removed: false }]]]) })).toEqual([])
    expect(planCommissionChanges({ jobNumber: null, currentBase: 10000, paid: [planLine(7, 10000)], prior: new Map([[CLOSER, [{ baseDelta: 4000, removed: false }]]]) })[0]).toMatchObject({ baseDelta: -4000, amount: -280 })
  })
  it('the base follows money in: issued invoices × the share the payments cover', () => {
    expect(payableBaseFromFacts({ issuedTotalCents: 400000, issuedPreTaxCents: 400000 }, 100000)).toBe(1000)
    expect(payableBaseFromFacts({ issuedTotalCents: 428000, issuedPreTaxCents: 400000 }, 428000)).toBe(4000)
    expect(payableBaseFromFacts({ issuedTotalCents: 100000, issuedPreTaxCents: 100000 }, 500000)).toBe(1000) // capped
    expect(payableBaseFromFacts({ issuedTotalCents: 0, issuedPreTaxCents: 0 }, 500)).toBe(0)
  })
})

type Row = Record<string, unknown>
let claimed = false
let broken = false
let oldSql = false
function fakeAdd(args: Record<string, unknown>, t: Record<string, Row[]>) {
  if (claimed) throw Object.assign(new Error('being approved'), { code: '55006' })
  if (broken) throw Object.assign(new Error('connection reset'), { code: '08006' })
  const lines = args.p_lines as Row[]
  let n = 0
  for (const l of lines) {
    const mine = (t.payroll_adjustments ?? []).filter((a) => a.job_id === args.p_job && a.user_id === l.user_id && a.kind === 'commission_change')
    const sum = (rows: Row[]) => Math.round(rows.reduce((s, a) => s + Number(a.base_delta), 0) * 100)
    // Migration 202612290510 also checks the sum with the removed lines, when the app sends it.
    const cents = (v: unknown) => Math.round(Number(v) * 100)
    const stale = sum(mine.filter((a) => a.status !== 'void')) !== cents(l.expected_prior) || (!oldSql && l.expected_covered != null && sum(mine) !== cents(l.expected_covered))
    if (stale) throw Object.assign(new Error('recompute'), { code: oldSql ? '40001' : 'PT409' })
    ;(t.payroll_adjustments ??= []).push({ id: `adj${t.payroll_adjustments.length + 1}`, org_id: args.p_org, payroll_period_id: args.p_period, user_id: l.user_id, job_id: args.p_job, amount: l.amount, base_delta: l.base_delta, reason: l.reason, kind: 'commission_change', status: 'pending', source_period_id: args.p_source_period })
    n++
  }
  return n
}

function seed() {
  // Day 1: one $1,000 invoice, $1,000 paid; week P1 approved paid the closer 7% ($70, plan) + the setter 5% ($50, override).
  return createFakeDb(
    {
      production_jobs: [{ id: JOB, org_id: ORG, job_number: '26-0141', billing_mode: 'time_materials', sale_amount: 5000, commission_comp_base: 1000, commission_pre_tax_subtotal: null, project_id: null, commission_change_due_at: null, commission_change_wait: null }],
      job_invoices: [{ id: 'i1', org_id: ORG, job_id: JOB, status: 'paid', invoice_number: 'INV-1', total_cents: 100000, tax_cents: 0 }],
      job_payments: [{ id: 'pay1', job_id: JOB, amount_cents: 100000, funding_status: 'cleared' }],
      payroll_periods: [{ id: 'P1', org_id: ORG, status: 'paid', cutoff_at: '2026-11-08T04:59:59Z' }, { id: 'P2', org_id: ORG, status: 'open', cutoff_at: '2026-11-15T04:59:59Z' }],
      payroll_job_snapshots: [{ id: 's1', org_id: ORG, payroll_period_id: 'P1', job_id: JOB, commission_base: 1000 }],
      payroll_payout_lines: [
        { id: 'l1', org_id: ORG, payroll_period_id: 'P1', payroll_job_snapshot_id: 's1', job_id: JOB, user_id: CLOSER, participant_role: 'sales_rep', gross_amount: 70, net_amount: 70, comp_plan_snapshot: { plan: { plan_type: 'percentage' }, calculation: { effectiveRate: 7, totalAmount: 70 } } },
        { id: 'l2', org_id: ORG, payroll_period_id: 'P1', payroll_job_snapshot_id: 's1', job_id: JOB, user_id: SETTER, participant_role: 'setter', gross_amount: 50, net_amount: 50, comp_plan_snapshot: { basis: 'percent' } },
      ],
      payroll_adjustments: [],
      billed_time_days: [],
    },
    { rpc: { payroll_add_commission_changes: fakeAdd } }
  )
}
const lines = (db: ReturnType<typeof seed>) => db.tables.payroll_adjustments.map((a) => [a.user_id, a.amount, a.base_delta, a.payroll_period_id])
const addInvoice = (db: ReturnType<typeof seed>, id: string, cents: number, status = 'sent') => db.tables.job_invoices.push({ id, org_id: ORG, job_id: JOB, status, invoice_number: id, total_cents: cents, tax_cents: 0 })
const pay = (db: ReturnType<typeof seed>, id: string, cents: number) => db.tables.job_payments.push({ id, job_id: JOB, amount_cents: cents, funding_status: 'cleared' })

beforeEach(() => {
  claimed = false
  broken = false
  oldSql = false
  process.env.PAYROLL_PAY_WEEK_ENABLED = 'true'
})
afterAll(() => {
  delete process.env.PAYROLL_PAY_WEEK_ENABLED
})

describe('a T&M job billed more after it was paid', () => {
  it('day 1 $1k paid → days 2–5 +$3k: nothing until it is PAID, then commission on the $3k on the next open week', async () => {
    const db = seed()
    addInvoice(db, 'i2', 300000)
    await syncTimeAndMaterialsCommissionBase(db.client, ORG, JOB)
    expect(db.tables.production_jobs[0].commission_comp_base).toBe(4000) // issued, pre-tax
    expect(db.tables.payroll_adjustments).toEqual([]) // billed, not paid yet
    pay(db, 'pay2', 300000)
    await syncTimeAndMaterialsCommissionBase(db.client, ORG, JOB)
    expect(lines(db)).toEqual([[CLOSER, 210, 3000, 'P2'], [SETTER, 150, 3000, 'P2']])
    expect(db.tables.payroll_payout_lines.map((l) => l.net_amount)).toEqual([70, 50]) // the paid week never changes
    expect(personTotalsFromTables(db.tables, ORG, 'P2').get(CLOSER)).toBe(210)
    await syncTimeAndMaterialsCommissionBase(db.client, ORG, JOB)
    expect(db.tables.payroll_adjustments).toHaveLength(2) // again: nothing more
  })

  it('a paid invoice voided, or the money refunded → a negative line (clawback); negatives carry forward like any fix', async () => {
    const db = seed()
    addInvoice(db, 'i2', 300000)
    pay(db, 'pay2', 300000)
    await syncTimeAndMaterialsCommissionBase(db.client, ORG, JOB)
    pay(db, 'refund', -300000)
    await syncTimeAndMaterialsCommissionBase(db.client, ORG, JOB)
    expect(lines(db).slice(2)).toEqual([[CLOSER, -210, -3000, 'P2'], [SETTER, -150, -3000, 'P2']])
    // Voiding the day-1 invoice too takes back what week P1 paid.
    db.tables.job_invoices[0].status = 'void'
    db.tables.job_invoices[1].status = 'void'
    await syncTimeAndMaterialsCommissionBase(db.client, ORG, JOB)
    expect(personTotalsFromTables(db.tables, ORG, 'P2').get(CLOSER)).toBe(-70)
    expect(personTotalsFromTables(db.tables, ORG, 'P2').get(SETTER)).toBe(-50)
  })

  it('refused while a week is being approved → kept waiting, retried later (never only logged)', async () => {
    const db = seed()
    addInvoice(db, 'i2', 300000)
    pay(db, 'pay2', 300000)
    claimed = true
    const r = await syncCommissionChangesForJob(db.client, ORG, JOB)
    expect(r.waiting).toBe('approval_running')
    expect(db.tables.production_jobs[0]).toMatchObject({ commission_change_wait: 'approval_running' })
    expect(db.tables.payroll_adjustments).toEqual([])
    claimed = false
    expect(await retryDueCommissionChanges(db.client, ORG)).toMatchObject({ tried: 1, written: 1 })
    expect(lines(db)).toEqual([[CLOSER, 210, 3000, 'P2'], [SETTER, 150, 3000, 'P2']])
    expect(db.tables.production_jobs[0]).toMatchObject({ commission_change_due_at: null, commission_change_wait: null })
  })

  it('an unexpected database error: the job is marked for retry (never only logged) and the morning retry writes it', async () => {
    const db = seed()
    addInvoice(db, 'i2', 300000)
    pay(db, 'pay2', 300000)
    broken = true
    await expect(syncCommissionChangesForJob(db.client, ORG, JOB)).rejects.toThrow('connection reset')
    expect(db.tables.production_jobs[0]).toMatchObject({ commission_change_wait: 'retry_error' })
    expect(db.tables.production_jobs[0].commission_change_due_at).toBeTruthy()
    expect(await loadCommissionChangesWaitingQueue(db.client, ORG)).toMatchObject({ count: 1 })
    // The never-throws wrapper (invoice edits, approvals) marks it the same way.
    db.tables.production_jobs[0].commission_change_wait = null
    db.tables.production_jobs[0].commission_change_due_at = null
    await syncTimeAndMaterialsCommissionBase(db.client, ORG, JOB)
    expect(db.tables.production_jobs[0]).toMatchObject({ commission_change_wait: 'retry_error' })
    // Still broken in the morning: stays waiting.
    expect(await retryDueCommissionChanges(db.client, ORG)).toMatchObject({ tried: 1, written: 0, waiting: 1 })
    expect(db.tables.production_jobs[0]).toMatchObject({ commission_change_wait: 'retry_error' })
    broken = false
    expect(await retryDueCommissionChanges(db.client, ORG)).toMatchObject({ tried: 1, written: 1 })
    expect(lines(db)).toEqual([[CLOSER, 210, 3000, 'P2'], [SETTER, 150, 3000, 'P2']])
    expect(db.tables.production_jobs[0]).toMatchObject({ commission_change_due_at: null, commission_change_wait: null })
  })

  it('a fixed-price job marked for retry is only un-marked (its base is never re-synced from the retry)', async () => {
    const db = seed()
    db.tables.production_jobs[0].billing_mode = null
    db.tables.production_jobs[0].commission_change_wait = 'retry_error'
    db.tables.production_jobs[0].commission_change_due_at = '2026-11-10T10:00:00Z'
    await retryDueCommissionChanges(db.client, ORG)
    expect(db.tables.production_jobs[0]).toMatchObject({ commission_comp_base: 1000, commission_change_wait: null, commission_change_due_at: null })
  })

  it('new pay week switched off (legacy payroll): no lines written — kept waiting and shown to owners', async () => {
    const db = seed()
    delete process.env.PAYROLL_PAY_WEEK_ENABLED
    addInvoice(db, 'i2', 300000)
    pay(db, 'pay2', 300000)
    await syncTimeAndMaterialsCommissionBase(db.client, ORG, JOB)
    expect(db.tables.payroll_adjustments).toEqual([])
    expect(db.tables.production_jobs[0]).toMatchObject({ commission_change_wait: 'pay_week_off' })
    expect(await loadCommissionChangesWaitingQueue(db.client, ORG)).toMatchObject({ title: '1 commission change waiting for the new payroll', count: 1 })
    process.env.PAYROLL_PAY_WEEK_ENABLED = 'true'
    await retryDueCommissionChanges(db.client, ORG)
    expect(lines(db)).toEqual([[CLOSER, 210, 3000, 'P2'], [SETTER, 150, 3000, 'P2']])
    expect(await loadCommissionChangesWaitingQueue(db.client, ORG)).toBeNull()
  })

  it('not paid on an approved week yet: no lines — the week that pays it uses the current base', async () => {
    const db = seed()
    db.tables.payroll_periods[0].status = 'open'
    addInvoice(db, 'i2', 300000)
    pay(db, 'pay2', 300000)
    expect(await syncCommissionChangesForJob(db.client, ORG, JOB)).toMatchObject({ added: 0, waiting: null })
  })

  it('a concurrent run is refused by the "base covered" check and recomputed (never paid twice)', async () => {
    const db = seed()
    addInvoice(db, 'i2', 300000)
    pay(db, 'pay2', 300000)
    db.tables.payroll_adjustments.push({ id: 'x', org_id: ORG, payroll_period_id: 'P2', user_id: CLOSER, job_id: JOB, amount: 210, base_delta: 3000, kind: 'commission_change', status: 'pending' })
    await syncCommissionChangesForJob(db.client, ORG, JOB)
    expect(lines(db)).toEqual([[CLOSER, 210, 3000, 'P2'], [SETTER, 150, 3000, 'P2']])
  })

  it('once paid, the job can’t switch between by-the-hour and as-sold', async () => {
    const db = seed()
    expect(await saveJobHourlySetup(db.client, ORG, JOB, { mode: 'fixed', estimatedHours: null, rateItemId: null })).toMatchObject({ ok: false, status: 409 })
  })
})

describe('a fixed-price job whose base moves after it was paid (money sweep 2026-11-13 #2)', () => {
  const FJ = 'job-fixed'
  function fixed(opts: { cutoff?: string; cos?: Row[] } = {}) {
    return createFakeDb(
      {
        production_jobs: [{ id: FJ, org_id: ORG, job_number: '26-0048', billing_mode: null, status: 'complete', sale_amount: 20000, commission_comp_base: 20000, commission_pre_tax_subtotal: null, project_id: null, linked_proposal_id: 'prop1', accepted_proposal_id: null, allow_close_with_balance: false, close_balance_by: null, commission_change_due_at: null, commission_change_wait: null }],
        proposals: [{ id: 'prop1', org_id: ORG, tax_amount: 0 }],
        order_form_contracts: [{ id: 'c1', org_id: ORG, proposal_id: 'prop1', opportunity_id: null, status: 'completed', agreement_type: 'installation', project_cost: 20000 }],
        job_change_orders: opts.cos ?? [],
        job_invoices: [],
        job_payments: [{ id: 'fp1', job_id: FJ, amount_cents: 2000000, funding_status: 'cleared' }],
        payroll_periods: [{ id: 'P1', org_id: ORG, status: 'locked', cutoff_at: opts.cutoff ?? '2026-11-09T04:59:59Z' }, { id: 'P2', org_id: ORG, status: 'open', cutoff_at: '2026-11-16T04:59:59Z' }],
        payroll_job_snapshots: [{ id: 'fs1', org_id: ORG, payroll_period_id: 'P1', job_id: FJ, commission_base: 20000 }],
        payroll_payout_lines: [
          { id: 'fl1', org_id: ORG, payroll_period_id: 'P1', payroll_job_snapshot_id: 'fs1', job_id: FJ, user_id: CLOSER, participant_role: 'owner', gross_amount: 1400, net_amount: 1400, comp_plan_snapshot: { plan: { plan_type: 'percentage' }, calculation: { effectiveRate: 7, totalAmount: 1400 } } },
          // A flat Change-sheet line never scales.
          { id: 'fl2', org_id: ORG, payroll_period_id: 'P1', payroll_job_snapshot_id: 'fs1', job_id: FJ, user_id: SETTER, participant_role: 'setter', gross_amount: 500, net_amount: 500, comp_plan_snapshot: { basis: 'flat' } },
        ],
        payroll_adjustments: [],
        integration_outbox: [],
      },
      { rpc: { payroll_add_commission_changes: fakeAdd, enqueue_integration_event: () => null } }
    )
  }
  const co = (id: string, from: number, to: number, status = 'completed'): Row => ({ id, org_id: ORG, job_id: FJ, project_id: null, status, original_amount: from, updated_total: to, is_commissionable: true, created_at: '2026-11-10T12:00:00Z' })
  const fixedLines = (db: ReturnType<typeof fixed>) => db.tables.payroll_adjustments.map((a) => [a.user_id, a.amount, a.base_delta, a.payroll_period_id])

  it('a +$4,000 supplement signed after payout: nothing until the job is paid in full again, then 7% of $4,000 on the next open week', async () => {
    const { syncJobSaleAndCommissionBase, followPaidCommissionBase } = await import('@/lib/job-commission-base')
    const db = fixed()
    db.tables.job_change_orders.push(co('co1', 20000, 24000))
    await syncJobSaleAndCommissionBase(db.client, { orgId: ORG, jobId: FJ })
    expect(db.tables.production_jobs[0]).toMatchObject({ sale_amount: 24000, commission_comp_base: 24000 })
    expect(db.tables.payroll_adjustments).toEqual([]) // customer has not paid the supplement yet
    db.tables.job_payments.push({ id: 'fp2', job_id: FJ, amount_cents: 400000, funding_status: 'cleared' })
    await followPaidCommissionBase(db.client, ORG, FJ) // what recordJobPayment runs after a payment
    expect(fixedLines(db)).toEqual([[CLOSER, 280, 4000, 'P2']]) // the flat setter line does not scale
    expect(db.tables.payroll_payout_lines.map((l) => l.net_amount)).toEqual([1400, 500]) // the paid week never changes
    await followPaidCommissionBase(db.client, ORG, FJ)
    expect(db.tables.payroll_adjustments).toHaveLength(1) // idempotent
  })

  it('that change order stops counting (voided) after its commission was paid → clawed back at once', async () => {
    const { syncJobSaleAndCommissionBase } = await import('@/lib/job-commission-base')
    const db = fixed({ cos: [co('co1', 20000, 24000)] })
    db.tables.production_jobs[0].sale_amount = 24000
    db.tables.production_jobs[0].commission_comp_base = 24000
    db.tables.job_payments.push({ id: 'fp2', job_id: FJ, amount_cents: 400000, funding_status: 'cleared' })
    db.tables.payroll_adjustments.push({ id: 'a1', org_id: ORG, payroll_period_id: 'P2', user_id: CLOSER, job_id: FJ, amount: 280, base_delta: 4000, kind: 'commission_change', status: 'pending' })
    db.tables.job_change_orders[0].status = 'voided'
    await syncJobSaleAndCommissionBase(db.client, { orgId: ORG, jobId: FJ })
    expect(db.tables.production_jobs[0]).toMatchObject({ commission_comp_base: 20000 })
    expect(fixedLines(db)).toEqual([[CLOSER, 280, 4000, 'P2'], [CLOSER, -280, -4000, 'P2']])
  })

  it('a credit change order (base down) is taken back at once, paid in full or not', async () => {
    const { syncJobSaleAndCommissionBase } = await import('@/lib/job-commission-base')
    const db = fixed()
    db.tables.job_change_orders.push(co('co1', 20000, 18000))
    await syncJobSaleAndCommissionBase(db.client, { orgId: ORG, jobId: FJ })
    expect(fixedLines(db)).toEqual([[CLOSER, -140, -2000, 'P2']])
  })

  it('an owner force-paid job pays the rise without waiting for the money', async () => {
    const { syncJobSaleAndCommissionBase } = await import('@/lib/job-commission-base')
    const db = fixed()
    Object.assign(db.tables.production_jobs[0], { allow_close_with_balance: true, close_balance_by: 'owner1' })
    db.tables.job_change_orders.push(co('co1', 20000, 21000))
    await syncJobSaleAndCommissionBase(db.client, { orgId: ORG, jobId: FJ })
    expect(fixedLines(db)).toEqual([[CLOSER, 70, 1000, 'P2']])
  })

  it('a job paid on a week approved before the 2026-10-22 base rule is never followed (no restatement of old pay)', async () => {
    const { syncJobSaleAndCommissionBase } = await import('@/lib/job-commission-base')
    const db = fixed({ cutoff: '2026-08-20T03:59:59Z' })
    db.tables.job_change_orders.push(co('co1', 20000, 18000))
    await syncJobSaleAndCommissionBase(db.client, { orgId: ORG, jobId: FJ })
    expect(db.tables.production_jobs[0]).toMatchObject({ commission_comp_base: 18000 })
    expect(db.tables.payroll_adjustments).toEqual([])
  })

  it('the 2026-10-22 line is the week’s own calendar day in the company zone, not the UTC date', async () => {
    const { syncJobSaleAndCommissionBase } = await import('@/lib/job-commission-base')
    const db = fixed({ cutoff: '2026-10-22T03:59:59Z' }) // 11:59 pm Oct 21 Eastern: before the rule
    db.tables.job_change_orders.push(co('co1', 20000, 18000))
    await syncJobSaleAndCommissionBase(db.client, { orgId: ORG, jobId: FJ })
    expect(db.tables.payroll_adjustments).toEqual([])
  })

  it('a job not paid yet: the base just moves; the week that pays it uses the new base', async () => {
    const { syncJobSaleAndCommissionBase } = await import('@/lib/job-commission-base')
    const db = fixed()
    db.tables.payroll_periods[0].status = 'open'
    db.tables.job_change_orders.push(co('co1', 20000, 18000))
    await syncJobSaleAndCommissionBase(db.client, { orgId: ORG, jobId: FJ })
    expect(db.tables.payroll_adjustments).toEqual([])
  })
})

describe('a line an owner removed stays removed', () => {
  const remove = (db: ReturnType<typeof seed>) => db.tables.payroll_adjustments.forEach((a) => (a.status = 'void'))
  const live = (db: ReturnType<typeof seed>) => db.tables.payroll_adjustments.filter((a) => a.status !== 'void').map((a) => [a.user_id, a.amount, a.base_delta])

  it.each([false, true])('raise and drop, then only the new difference (old SQL: %s)', async (old) => {
    oldSql = old
    const db = seed()
    addInvoice(db, 'i2', 300000)
    pay(db, 'pay2', 300000)
    await syncCommissionChangesForJob(db.client, ORG, JOB)
    expect(live(db)).toHaveLength(2)
    remove(db)
    await syncCommissionChangesForJob(db.client, ORG, JOB)
    expect(live(db)).toEqual([])
    addInvoice(db, 'i3', 100000)
    pay(db, 'pay3', 100000)
    await syncCommissionChangesForJob(db.client, ORG, JOB)
    expect(live(db)).toEqual([[CLOSER, 70, 1000], [SETTER, 50, 1000]])
  })

  it('one person’s line removed, the other’s kept: each follows their own', async () => {
    const db = seed()
    addInvoice(db, 'i2', 300000)
    pay(db, 'pay2', 300000)
    await syncCommissionChangesForJob(db.client, ORG, JOB)
    db.tables.payroll_adjustments[0].status = 'void'
    pay(db, 'refund', -100000)
    await syncCommissionChangesForJob(db.client, ORG, JOB)
    expect(live(db)).toEqual([[SETTER, 150, 3000], [SETTER, -50, -1000]]) // the closer never got the raise: nothing to take back
    pay(db, 'refund2', -250000) // 500 left: below the 1,000 both were paid on
    await syncCommissionChangesForJob(db.client, ORG, JOB)
    expect(live(db).slice(2)).toEqual([[CLOSER, -35, -500], [SETTER, -125, -2500]])
    expect(db.tables.payroll_adjustments.at(-2)!.reason).toBe('Commission change, job 26-0141: paid base $1,000.00 → $500.00 (−$500.00) × 7.0000% = −$35.00')
  })

  it('the earlier lines cannot be read: nothing is written and the job is kept for a retry (a failed read would bring the line back)', async () => {
    const db = seed()
    addInvoice(db, 'i2', 300000)
    pay(db, 'pay2', 300000)
    await syncCommissionChangesForJob(db.client, ORG, JOB)
    remove(db)
    const from = (db.client as unknown as SupabaseClient).from.bind(db.client)
    const failing = { select: () => failing, eq: () => failing, order: () => failing, limit: async () => ({ data: null, error: { message: 'timeout' } }) }
    const client = Object.assign(Object.create(db.client as object), { from: (t: string) => (t === 'payroll_adjustments' ? failing : from(t)) })
    await expect(syncCommissionChangesForJob(client, ORG, JOB)).rejects.toThrow('timeout')
    expect(live(db)).toEqual([])
    expect(db.tables.production_jobs[0]).toMatchObject({ commission_change_wait: 'retry_error' })
  })

  it('only a person’s Remove may void one: voidAdjustment is the one place, apart from the advance’s own paid line', () => {
    const files = execFileSync('git', ['grep', '-lE', 'payroll_adjustments', '--', 'app', 'lib', 'supabase/migrations'], { encoding: 'utf8' }).trim().split('\n').filter((f) => !/__tests__|test-helpers/.test(f))
    const hits = files.flatMap((f) => (readFileSync(f, 'utf8').match(/payroll_adjustments[^\n;]*(update\(\{[^}]*status: 'void'|set status = 'void')[^\n]*/gi) ?? []).map((m) => `${f}: ${m}`))
    expect(hits).toHaveLength(2)
    expect(hits[0]).toContain('lib/payroll-adjustments.ts')
    expect(hits[1]).toContain('v_adv.paid_adjustment_id')
  })
})

describe('the base moving inside or past what a removed line covered', () => {
  // Paid on 20,000 at 7%. Each step: the base moves to `to`, `write` = the change line expected (0 = nothing), `remove` = the owner removes it.
  type Step = { to: number; write: number; remove?: true }
  const run = (steps: Step[], hold = false) => {
    const lines: Array<{ baseDelta: number; removed: boolean }> = []
    const paid = [planLine(7, 20000)]
    const plan = (to: number) => planCommissionChanges({ jobNumber: '1', currentBase: to, paid, prior: new Map([[CLOSER, lines]]), holdIncreases: hold })
    let reason = ''
    for (const s of steps) {
      const [l] = plan(s.to)
      expect([s.to, l?.baseDelta ?? 0]).toEqual([s.to, s.write])
      if (!l) continue
      reason = l.reason
      lines.push({ baseDelta: l.baseDelta, removed: false })
      expect(plan(s.to)).toEqual([]) // a second sync writes nothing
      if (s.remove) {
        lines[lines.length - 1].removed = true
        expect(plan(s.to)).toEqual([]) // and it does not come back
      }
    }
    return reason
  }
  const up: Step = { to: 24000, write: 4000, remove: true }
  const down: Step = { to: 18000, write: -2000, remove: true }

  it.each<[string, Step[]]>([
    ['raise removed, the change order voided: nothing', [up, { to: 20000, write: 0 }]],
    ['raise removed, part of the way back and up again: nothing', [up, { to: 22000, write: 0 }, { to: 24000, write: 0 }, { to: 21000, write: 0 }]],
    ['raise removed, past it: only the part beyond', [up, { to: 25000, write: 1000 }]],
    ['raise removed, past the paid base the other way: that full part', [up, { to: 19000, write: -1000 }]],
    ['drop removed, back up: nothing', [down, { to: 20000, write: 0 }]],
    ['drop removed, further down: only the part beyond', [down, { to: 17000, write: -1000 }]],
    ['drop removed, up past the paid base: that full part', [down, { to: 21000, write: 1000 }]],
    // The four a clamp between 0 and the SUM of the removed lines gets wrong (what it would write in brackets).
    ['raise removed, 1,000 more paid, then back: the 1,000 is taken back (0)', [up, { to: 25000, write: 1000 }, { to: 24000, write: -1000 }, { to: 20000, write: 0 }]],
    ['drop removed, 1,000 more taken, then back: the 1,000 is returned (0)', [down, { to: 17000, write: -1000 }, { to: 18000, write: 1000 }]],
    ['raise removed, a real drop, then back: the drop is returned (0)', [up, { to: 18000, write: -2000 }, { to: 20000, write: 2000 }]],
    ['opposite signs: a raise removed, then a drop removed: both stay removed (−2,000 again)', [up, down, { to: 20000, write: 0 }, { to: 24000, write: 0 }, { to: 25000, write: 1000 }, { to: 24000, write: -1000 }, { to: 17000, write: -1000 }]],
    ['opposite signs, the drop first', [down, { to: 24000, write: 4000, remove: true }, { to: 18000, write: 0 }, { to: 20000, write: 0 }, { to: 17000, write: -1000 }]],
    ['two raises removed', [up, { to: 26000, write: 2000, remove: true }, { to: 21000, write: 0 }, { to: 27000, write: 1000 }]],
    ['a raise paid, then its take-back removed: the raise is kept', [{ to: 24000, write: 4000 }, { to: 20000, write: -4000, remove: true }, { to: 24000, write: 0 }, { to: 25000, write: 1000 }, { to: 19000, write: -2000 }]],
  ])('%s', (_name, steps) => { run(steps) })

  describe('when each line was removed', () => {
    const t = (n: number) => `2026-11-${10 + n}T12:00:00+00:00`
    type L = [delta: number, writtenAt: number, removedAt?: number]
    const writes = (lines: L[], to: number) =>
      planCommissionChanges({ jobNumber: '1', currentBase: to, paid: [planLine(7, 20000)], prior: new Map([[CLOSER, lines.map(([baseDelta, w, r]) => ({ baseDelta, removed: r != null, writtenAt: t(w), removedAt: r == null ? null : t(r) }))]]) })[0]?.amount ?? 0

    it.each<[string, L[], Array<[number, number]>]>([
      ['raise and its take-back both removed', [[4000, 1, 3], [-4000, 2, 3]], [[20000, 0], [17000, -210], [24000, 280]]],
      ['... the take-back first', [[4000, 1, 4], [-4000, 2, 3]], [[20000, 0], [17000, -210]]],
      ['... a week apart', [[4000, 1, 3], [-4000, 2, 10]], [[20000, 0], [17000, -210]]],
      ['the look-alike: raise removed, then a real drop to 16,000 removed: forgiven', [[4000, 1, 2], [-4000, 3, 4]], [[16000, 0], [17000, 0], [20000, 0], [24000, 0], [15000, -70], [25000, 70]]],
      ['the mirror: drop and its return both removed', [[-3000, 1, 3], [3000, 2, 3]], [[20000, 0], [23000, 210], [17000, -210]]],
      ['the mirror look-alike: drop removed, then a real raise removed: stays refused', [[-3000, 1, 2], [3000, 3, 4]], [[23000, 0], [20000, 0], [17000, 0], [24000, 70]]],
      ['only part of the raise taken back, both removed: the rest stays refused', [[4000, 1, 3], [-2000, 2, 3]], [[22000, 0], [20000, 0], [19000, -70], [24000, 140]]],
      ['up, back, up again; the first two removed: the raise left in place is kept', [[4000, 1, 4], [-4000, 2, 4], [4000, 3]], [[24000, 0], [20000, -280], [25000, 70]]],
      ['up, back, up again; all removed, any order', [[4000, 1, 5], [-4000, 2, 6], [4000, 3, 4]], [[24000, 0], [20000, 0], [19000, -70]]],
      ['removed, a sync wrote the cancelling line, then the second one removed: the cancelling line is taken back', [[4000, 1, 3], [-4000, 2, 5], [4000, 4]], [[20000, -280]]],
      ['... and after that a real drop', [[4000, 1, 3], [-4000, 2, 5], [4000, 4], [-4000, 6]], [[20000, 0], [17000, -210]]],
      ['the cancelling line itself removed: it stays removed', [[4000, 1, 3], [-4000, 2], [4000, 4, 5]], [[20000, 0]]],
    ])('%s', (_name, lines, want) => {
      expect(want.map(([to]) => [to, writes(lines, to)])).toEqual(want)
    })
  })

  it('two lines pending on one week, the first removed: the second is cancelled, never left as money taken for a raise not paid', () => {
    const lines = [{ baseDelta: 4000, removed: true }, { baseDelta: -4000, removed: false }]
    expect(planCommissionChanges({ jobNumber: '1', currentBase: 20000, paid: [planLine(7, 20000)], prior: new Map([[CLOSER, lines]]) })[0]).toMatchObject({ baseDelta: 4000, amount: 280 })
  })

  it('a rise waits for paid in full; a drop does not', () => {
    const plan = (to: number, hold: boolean) => planCommissionChanges({ jobNumber: '1', currentBase: to, paid: [planLine(7, 20000)], prior: new Map([[CLOSER, [{ baseDelta: 4000, removed: true }]]]), holdIncreases: hold }).map((l) => l.baseDelta)
    expect([plan(25000, true), plan(25000, false), plan(22000, true), plan(19000, true)]).toEqual([[], [1000], [], [-1000]])
  })

  it('the words add up', () => {
    expect(run([up, { to: 25000, write: 1000 }])).toBe('Commission change, job 1: paid base $20,000.00 → $25,000.00 (+$5,000.00), less +$4,000.00 removed earlier = +$1,000.00 × 7.0000% = $70.00')
    expect(run([down, { to: 17000, write: -1000 }])).toBe('Commission change, job 1: paid base $20,000.00 → $17,000.00 (−$3,000.00), less −$2,000.00 removed earlier = −$1,000.00 × 7.0000% = −$70.00')
  })

  // An independent model: 41 separate steps of the base. The model sees every move and every removal as it happens; the code only gets the rows.
  it('random moves and removals of any line at any time, against a step-by-step model that follows them in order', () => {
    let seed = 7
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    let removedOlder = 0
    for (let i = 0; i < 6000; i++) {
      let clock = 0
      const count: number[] = Array(41).fill(0) // per step: removed raises − removed drops
      const pay = (base: number) => count.reduce((t, c, u) => t + (c > 0 ? 0 : c < 0 ? 1 : u < base ? 1 : 0), 0)
      const rows: Array<{ baseDelta: number; removed: boolean; writtenAt: string; removedAt: string | null; steps: number[]; base: number }> = []
      const stood = () => rows.reduce((t, r) => (r.removed ? t : t + r.baseDelta), 20)
      const now = () => String(++clock).padStart(4, '0')
      const sync = (base: number) => {
        expect(payBaseAfterRemovals(20, rows, base)).toBe(pay(base))
        const d = pay(base) - stood()
        if (!d) return
        // The steps this line pays or takes back: the free ones next to the base, below it for a raise and above it for a drop.
        const free = count.map((c, u) => (c === 0 ? u : -1)).filter((u) => u >= 0 && (d > 0 ? u < base : u >= base))
        const steps = d > 0 ? free.slice(-d) : free.slice(0, -d)
        if (steps.length !== Math.abs(d)) return // ran off the 41 steps
        rows.push({ baseDelta: d, removed: false, writtenAt: now(), removedAt: null, steps, base })
        expect(payBaseAfterRemovals(20, rows, base)).toBe(stood())
      }
      let base = 20
      for (let k = 0; k < 14; k++) {
        const live = rows.filter((r) => !r.removed)
        if (rnd(3) === 0 && live.length) {
          const r = live[rnd(live.length)]
          const newest = r === rows[rows.length - 1]
          if (!newest) removedOlder++
          const untouched = newest && r.base === base && !rows.some((x) => x.removedAt && x.removedAt > r.writtenAt)
          r.removed = true
          r.removedAt = now()
          r.steps.forEach((u) => (count[u] += Math.sign(r.baseDelta)))
          if (untouched) expect(payBaseAfterRemovals(20, rows, base)).toBe(stood()) // it does not come back
        } else {
          base = rnd(41)
          if (rnd(4)) sync(base) // sometimes two removals land with no sync between, sometimes the base moves unseen
        }
      }
      sync(base)
    }
    expect(removedOlder).toBeGreaterThan(3000)
  })

  it('removed lines without a time: exactly the rule from before the column (one fold per line, oldest first)', () => {
    let seed = 11
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const before = (lines: Array<{ baseDelta: number; removed: boolean }>, current: number) => {
      let [base, at] = [current, 2000000]
      for (const l of lines) {
        const d = Math.round(l.baseDelta * 100)
        if (!l.removed) at += d
        else if (d > 0 && base > at) base = Math.max(at, base - d)
        else if (d < 0 && base < at) base = Math.min(at, base - d)
      }
      return base / 100
    }
    for (let i = 0; i < 20000; i++) {
      const lines = Array.from({ length: rnd(7) }, (_, k) => ({ baseDelta: ((rnd(2) ? 1 : -1) * (1 + rnd(400000))) / 100, removed: !!rnd(2), writtenAt: String(k) }))
      const to = 1000000 + rnd(2000000)
      expect(payBaseAfterRemovals(20000, lines, to / 100)).toBe(before(lines, to))
    }
  })
})
