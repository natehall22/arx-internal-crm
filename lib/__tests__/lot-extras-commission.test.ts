/** @jest-environment node */
/**
 * A builder's lot (Nathan, 2026-11-30): ISSUED lot-work invoices (before tax) count toward the commission base of a priced job, on
 * top of contract + change orders; the sale amount stays the contract. Issued = up, void = down, drafts never. A job already paid on an
 * approved week follows through the existing commission-change path (rise pays once paid in full again; drop is clawed back).
 */
jest.mock('@/lib/payroll-periods', () => ({ ensureNextOpenPeriod: async () => ({ id: 'P2' }) }))

import { computeJobSaleTotals, syncJobSaleAndCommissionBase, syncLotExtrasCommissionBase } from '@/lib/job-commission-base'
import { finalizeAndSendInvoice, voidInvoice } from '@/lib/invoices'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
const ORG = 'org1'
const JOB = 'job-lot'
const CLOSER = 'u-closer'

function fakeAdd(args: Record<string, unknown>, t: Record<string, Row[]>) {
  let n = 0
  for (const l of args.p_lines as Row[]) {
    const prior = (t.payroll_adjustments ?? []).filter((a) => a.job_id === args.p_job && a.user_id === l.user_id && a.kind === 'commission_change' && a.status !== 'void').reduce((s, a) => s + Number(a.base_delta), 0)
    if (Math.round(prior * 100) !== Math.round(Number(l.expected_prior) * 100)) throw Object.assign(new Error('recompute'), { code: '40001' })
    ;(t.payroll_adjustments ??= []).push({ id: `adj${t.payroll_adjustments.length + 1}`, org_id: args.p_org, payroll_period_id: args.p_period, user_id: l.user_id, job_id: args.p_job, amount: l.amount, base_delta: l.base_delta, kind: 'commission_change', status: 'pending' })
    n++
  }
  return n
}

/** A priced $20,000 lot job (contract signed, tax 0), one lot-work DRAFT invoice of $1,000 holding line L1. */
function seed(over: { paid?: boolean } = {}) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York' }],
      production_jobs: [{ id: JOB, org_id: ORG, job_number: '26-0048', billing_mode: null, status: 'complete', sale_amount: 20000, commission_comp_base: 20000, commission_pre_tax_subtotal: null, project_id: null, linked_proposal_id: 'prop1', accepted_proposal_id: null, property_id: 'p1', customer_id: 'c1', customer_po: 'PO-1', allow_close_with_balance: false, close_balance_by: null, commission_change_due_at: null, commission_change_wait: null }],
      properties: [{ id: 'p1', org_id: ORG, community: 'Oak Ridge' }],
      proposals: [{ id: 'prop1', org_id: ORG, tax_amount: 0 }],
      order_form_contracts: [{ id: 'c1', org_id: ORG, proposal_id: 'prop1', opportunity_id: null, status: 'completed', agreement_type: 'installation', project_cost: 20000 }],
      job_change_orders: [],
      job_invoices: [{ id: 'lotinv', org_id: ORG, job_id: JOB, status: 'draft', invoice_number: 'INV-L', subtotal_cents: 100000, total_cents: 100000, tax_cents: 0, customer_id: 'c1' }],
      job_invoice_items: [{ id: 'it1', invoice_id: 'lotinv', description: 'Sod', qty: 1, unit_price_cents: 100000, line_total_cents: 100000, sort_order: 0, lot_work_line_id: 'L1' }],
      lot_work_lines: [{ id: 'L1', org_id: ORG, job_id: JOB, invoice_id: 'lotinv', removed_at: null }],
      job_payments: [{ id: 'p-contract', job_id: JOB, amount_cents: 2000000, funding_status: 'cleared' }],
      payroll_periods: [{ id: 'P1', org_id: ORG, status: 'locked', cutoff_at: '2026-11-09T04:59:59Z' }, { id: 'P2', org_id: ORG, status: 'open', cutoff_at: '2026-11-16T04:59:59Z' }],
      payroll_job_snapshots: over.paid === false ? [] : [{ id: 's1', org_id: ORG, payroll_period_id: 'P1', job_id: JOB, commission_base: 20000 }],
      payroll_payout_lines: over.paid === false ? [] : [{ id: 'l1', org_id: ORG, payroll_period_id: 'P1', payroll_job_snapshot_id: 's1', job_id: JOB, user_id: CLOSER, participant_role: 'owner', gross_amount: 1400, net_amount: 1400, comp_plan_snapshot: { plan: { plan_type: 'percentage' }, calculation: { effectiveRate: 7, totalAmount: 1400 } } }],
      payroll_adjustments: [],
      integration_outbox: [],
    },
    { relations: { job_invoices: { job_invoice_items: { table: 'job_invoice_items', fk: 'invoice_id', many: true } } }, rpc: { payroll_add_commission_changes: fakeAdd, enqueue_integration_event: () => null } }
  )
}
const job = (db: ReturnType<typeof seed>) => db.tables.production_jobs[0]
const adj = (db: ReturnType<typeof seed>) => db.tables.payroll_adjustments.map((a) => [a.user_id, a.amount, a.base_delta, a.payroll_period_id])
const issue = (db: ReturnType<typeof seed>) => finalizeAndSendInvoice(db.client as never, 'lotinv', 'b@x.example', { dates: { issuedAt: '2026-11-20', dueAt: '2026-12-20' } })

beforeEach(() => { process.env.PAYROLL_PAY_WEEK_ENABLED = 'true' })
afterAll(() => { delete process.env.PAYROLL_PAY_WEEK_ENABLED })

describe('the base rule (pure)', () => {
  it('lot extras add to the base, never to the sale amount, and sales tax is the only deduction', () => {
    const t = computeJobSaleTotals({ contracts: [{ id: 'c', projectCost: 10000 }], changeOrders: [], salesTax: 500, lotExtrasPreTax: 300 })
    if (!t.ok) throw new Error('expected ok')
    expect(t.saleAmount).toBe(10000)
    expect(t.commissionBase).toBe(9800)
    const none = computeJobSaleTotals({ contracts: [{ id: 'c', projectCost: 10000 }], changeOrders: [], salesTax: 500 })
    if (!none.ok) throw new Error('expected ok')
    expect(none.commissionBase).toBe(9500) // no lot work: exactly as before
  })
})

describe('the writer follows issued lot-work invoices', () => {
  it('a DRAFT lot invoice counts nothing; issuing it raises the base by its pre-tax total; the sale amount stays the contract', async () => {
    const db = seed({ paid: false })
    await syncJobSaleAndCommissionBase(db.client as never, { orgId: ORG, jobId: JOB })
    expect(job(db)).toMatchObject({ sale_amount: 20000, commission_comp_base: 20000 })
    await issue(db) // 1,000 incl. 0 tax
    expect(job(db)).toMatchObject({ sale_amount: 20000, commission_comp_base: 21000 })
  })

  it('tax on the lot invoice is never in the base', async () => {
    const db = seed({ paid: false })
    Object.assign(db.tables.job_invoices[0], { total_cents: 108250, tax_cents: 8250 })
    await issue(db)
    expect(job(db).commission_comp_base).toBe(21000)
  })

  it('voiding the lot invoice frees its lines and drops the base back', async () => {
    const db = seed({ paid: false })
    await issue(db)
    expect(job(db).commission_comp_base).toBe(21000)
    await voidInvoice(db.client as never, 'lotinv', 'Wrong lot')
    expect(db.tables.lot_work_lines[0].invoice_id).toBeNull()
    expect(job(db)).toMatchObject({ sale_amount: 20000, commission_comp_base: 20000 })
  })

  it('a job with no lot work is not touched by an invoice event (ARX unchanged)', async () => {
    const db = seed({ paid: false })
    db.tables.lot_work_lines.length = 0
    Object.assign(job(db), { commission_comp_base: 19999 }) // would be rewritten if the sync ran
    await syncLotExtrasCommissionBase(db.client as never, JOB)
    expect(job(db).commission_comp_base).toBe(19999)
  })
})

describe('payroll follows a base moved by lot extras on a job already paid', () => {
  it('issued after payout: held until the extra is paid too, then 7% of the extra on the next open week; paid week untouched', async () => {
    const db = seed()
    await issue(db) // base 20,000 -> 21,000; the job owes 21,000 and only 20,000 is in
    expect(job(db).commission_comp_base).toBe(21000)
    expect(adj(db)).toEqual([]) // not paid in full again yet
    db.tables.job_payments.push({ id: 'p-extra', job_id: JOB, amount_cents: 100000, funding_status: 'cleared' })
    const { followPaidCommissionBase } = await import('@/lib/job-commission-base')
    await followPaidCommissionBase(db.client as never, ORG, JOB) // what recording a payment runs
    expect(adj(db)).toEqual([[CLOSER, 70, 1000, 'P2']])
    expect(db.tables.payroll_payout_lines.map((l) => l.net_amount)).toEqual([1400])
    await followPaidCommissionBase(db.client as never, ORG, JOB)
    expect(db.tables.payroll_adjustments).toHaveLength(1) // idempotent
  })

  it('voiding the lot invoice after that was paid out claws the commission back at once', async () => {
    const db = seed()
    await issue(db)
    db.tables.job_payments.push({ id: 'p-extra', job_id: JOB, amount_cents: 100000, funding_status: 'cleared' })
    const { followPaidCommissionBase } = await import('@/lib/job-commission-base')
    await followPaidCommissionBase(db.client as never, ORG, JOB)
    await voidInvoice(db.client as never, 'lotinv', 'Billed the wrong lot')
    expect(job(db).commission_comp_base).toBe(20000)
    expect(adj(db)).toEqual([[CLOSER, 70, 1000, 'P2'], [CLOSER, -70, -1000, 'P2']])
  })
})
