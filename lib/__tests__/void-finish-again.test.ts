/** @jest-environment node */
/**
 * The server is cut off after an invoice was voided. Voiding it again (the real route) finishes the records (QuickBooks, lot lines, the
 * draw's mark), once, and never touches the commission base or pay; a third time changes nothing. A builder's lot job already paid on an approved week, on a funding plan, at a company with QuickBooks.
 */
jest.mock('@/lib/payroll-periods', () => ({ ensureNextOpenPeriod: async () => ({ id: 'P2' }) }))
let mockMe: { id: string; org_id: string; role: string } | null
let mockBill = true
let mockHidden = false
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => { if (!mockMe) throw new Error('no session'); return { profile: mockMe } } }))
jest.mock('@/lib/finance-access', () => ({ callerCanAccessJobBilling: async () => mockBill }))
jest.mock('@/lib/category-scope', () => ({ recordHiddenFrom: async () => mockHidden, invoiceInScope: async () => true }))
let mockClient: unknown
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockClient }))

import { PATCH } from '@/app/api/invoices/[invoiceId]/route'
import { voidInvoice } from '@/lib/invoices'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
const ORG = 'org1'
const JOB = 'job-lot'

function seed() {
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York', settings: { features: { quickbooks: true } } }, { id: 'org2', settings: {} }],
      properties: [{ id: 'lot1', org_id: ORG, community: 'Oak Ridge' }],
      production_jobs: [{ id: JOB, org_id: ORG, property_id: 'lot1', job_number: '26-0048', billing_mode: null, status: 'complete', sale_amount: 20000, commission_comp_base: 21000, commission_pre_tax_subtotal: null, project_id: null, linked_proposal_id: 'prop1', accepted_proposal_id: null, allow_close_with_balance: false, close_balance_by: null, commission_change_due_at: null, commission_change_wait: null }],
      proposals: [{ id: 'prop1', org_id: ORG, tax_amount: 0 }],
      order_form_contracts: [{ id: 'c1', org_id: ORG, proposal_id: 'prop1', opportunity_id: null, status: 'completed', agreement_type: 'installation', project_cost: 20000 }],
      job_change_orders: [],
      job_invoices: [{ id: 'lotinv', org_id: ORG, job_id: JOB, status: 'sent', invoice_number: 'INV-L', subtotal_cents: 100000, total_cents: 100000, tax_cents: 0, funding_line_id: 'draw1', void_reason: null }],
      job_invoice_items: [{ id: 'it1', invoice_id: 'lotinv', description: 'Sod', line_total_cents: 100000, lot_work_line_id: 'L1' }],
      lot_work_lines: [{ id: 'L1', org_id: ORG, job_id: JOB, invoice_id: 'lotinv', removed_at: null }],
      job_funding_lines: [{ id: 'draw1', org_id: ORG, job_id: JOB, removed_at: null, short_payer_id: 'buyer' }],
      job_payments: [{ id: 'p1', job_id: JOB, amount_cents: 2100000, funding_status: 'cleared' }],
      invoice_payments: [],
      payroll_periods: [{ id: 'P1', org_id: ORG, status: 'locked', cutoff_at: '2026-11-09T04:59:59Z' }, { id: 'P2', org_id: ORG, status: 'open', cutoff_at: '2026-11-16T04:59:59Z' }],
      payroll_job_snapshots: [{ id: 's1', org_id: ORG, payroll_period_id: 'P1', job_id: JOB, commission_base: 21000 }],
      payroll_payout_lines: [{ id: 'l1', org_id: ORG, payroll_period_id: 'P1', payroll_job_snapshot_id: 's1', job_id: JOB, user_id: 'closer', participant_role: 'owner', gross_amount: 1470, net_amount: 1470, comp_plan_snapshot: { plan: { plan_type: 'percentage' }, calculation: { effectiveRate: 7, totalAmount: 1470 } } }],
      payroll_adjustments: [], integration_outbox: [], plan_log: [], production_job_changes: [],
    },
    {
      relations: { job_invoices: { job_invoice_items: { table: 'job_invoice_items', fk: 'invoice_id', many: true }, production_jobs: { table: 'production_jobs', fk: 'job_id' } } },
      rpc: {
        payroll_add_commission_changes: (a: Row, t: Record<string, Row[]>) => {
          for (const l of a.p_lines as Row[]) {
            const prior = t.payroll_adjustments.filter((x) => x.status !== 'void').reduce((s, x) => s + Number(x.base_delta), 0)
            if (prior !== Number(l.expected_prior)) throw Object.assign(new Error('recompute'), { code: '40001' })
            t.payroll_adjustments.push({ id: `adj${t.payroll_adjustments.length}`, org_id: ORG, job_id: a.p_job, user_id: l.user_id, amount: l.amount, base_delta: l.base_delta, kind: 'commission_change', status: 'pending' })
          }
          return (a.p_lines as Row[]).length
        },
        funding_mark_short: (a: Row, t: Record<string, Row[]>) => {
          t.job_funding_lines.find((l) => l.id === a.p_line)!.short_payer_id = a.p_payer
          t.plan_log.push({ id: `log${t.plan_log.length}`, line: a.p_line })
          return {}
        },
      } as never,
    }
  )
}

let db: ReturnType<typeof seed>
const rows = (t: string) => db.tables[t] as Row[]
const send = (over: Row = {}) => PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ action: 'void', reason: 'Wrong lot', ...over }) }), { params: { invoiceId: 'lotinv' } })
const state = () => JSON.stringify(db.tables)
const qbVoids = () => rows('integration_outbox').filter((o) => o.event_type === 'invoice.voided')
const pay = () => JSON.stringify([rows('production_jobs'), rows('payroll_adjustments')])
const recordsDone = () => {
  expect(rows('job_invoices')[0]).toMatchObject({ status: 'void', void_reason: 'Wrong lot' })
  expect(qbVoids().map((o) => [o.entity_id, o.status])).toEqual([['lotinv', 'pending']])
  expect(rows('lot_work_lines')[0].invoice_id).toBeNull()
  expect(rows('job_funding_lines')[0].short_payer_id).toBeNull()
  expect(rows('plan_log')).toHaveLength(1)
}

beforeEach(() => {
  process.env.PAYROLL_PAY_WEEK_ENABLED = 'true'
  mockMe = { id: 'u1', org_id: ORG, role: 'admin' }
  mockBill = true
  mockHidden = false
  db = seed()
  mockClient = db.client
})
afterAll(() => { delete process.env.PAYROLL_PAY_WEEK_ENABLED })

/** From the void on, the first use of `at` (a table or a database function) never comes back. */
function cutAt(at: string) {
  const real = db.client as unknown as { from: (t: string) => unknown; rpc: (f: string, a: Row) => unknown }
  const never: unknown = new Proxy(() => undefined, { get: (_t, k) => (k === 'then' ? () => undefined : () => never) })
  let reached = false
  const stop = (name: string) => name === at && rows('job_invoices')[0].status === 'void' && (reached = true)
  mockClient = { ...real, from: (t: string) => (stop(t) ? never : real.from(t)), rpc: (f: string, a: Row) => (stop(f) ? never : real.rpc(f, a)) }
  return () => reached
}

it.each(['integration_outbox', 'lot_work_lines', 'order_form_contracts', 'payroll_add_commission_changes', 'job_funding_lines'])('cut off at %s: the next try finishes the records once and leaves base and pay alone, a third changes nothing', async (at) => {
  const reached = cutAt(at)
  void send()
  for (let i = 0; i < 100 && !reached(); i++) await new Promise((r) => setTimeout(r, 5))
  expect([reached(), rows('job_invoices')[0].status]).toEqual([true, 'void'])
  mockClient = db.client
  const payBefore = pay()
  expect((await send({ reason: 'typed again' })).status).toBe(200)
  recordsDone()
  expect(pay()).toBe(payBefore)
  const after = state()
  expect((await send()).status).toBe(200)
  expect(state()).toBe(after)
})

it('not cut off: the same end, and trying again changes nothing', async () => {
  expect((await send()).status).toBe(200)
  recordsDone()
  expect(rows('production_jobs')[0].commission_comp_base).toBe(20000)
  expect(rows('payroll_adjustments').map((a) => [a.amount, a.base_delta])).toEqual([[-70, -1000]])
  const after = state()
  expect((await send()).status).toBe(200)
  expect((await send({ release_cents: 5000 })).status).toBe(200)
  expect(state()).toBe(after)
})

it('what happened since stays: the line on a new invoice, that invoice’s mark on the draw, and QuickBooks’ own answer', async () => {
  await send()
  rows('job_invoices').push({ id: 'new', org_id: ORG, job_id: JOB, status: 'sent', invoice_number: 'INV-N', subtotal_cents: 100000, total_cents: 100000, tax_cents: 0, funding_line_id: 'draw1' })
  rows('job_invoice_items').push({ id: 'it2', invoice_id: 'new', description: 'Sod', line_total_cents: 100000, lot_work_line_id: 'L1' })
  rows('lot_work_lines')[0].invoice_id = 'new'
  rows('job_funding_lines')[0].short_payer_id = 'investor'
  rows('production_jobs')[0].commission_comp_base = 21000
  for (const status of ['done', 'sending', 'needs_you', 'skipped']) {
    Object.assign(qbVoids()[0], { status, attempt_count: 1 })
    expect((await send()).status).toBe(200)
    expect(qbVoids().map((o) => [o.status, o.attempt_count])).toEqual([[status, 1]])
  }
  expect([rows('lot_work_lines')[0].invoice_id, rows('job_funding_lines')[0].short_payer_id, rows('production_jobs')[0].commission_comp_base]).toEqual(['new', 'investor', 21000])
  expect(rows('job_invoices').map((i) => i.status)).toEqual(['void', 'sent'])
})

/** The job is billed by the hour: three $1,000 invoices, two paid for, the pay of all three approved. */
function hourly() {
  Object.assign(rows('production_jobs')[0], { billing_mode: 'time_materials', commission_comp_base: 21000 })
  Object.assign(rows('job_invoices')[0], { funding_line_id: null })
  rows('job_invoices').push({ id: 'rest', org_id: ORG, job_id: JOB, status: 'sent', invoice_number: 'INV-R', subtotal_cents: 2000000, total_cents: 2000000, tax_cents: 0 })
  rows('lot_work_lines').length = 0
}

it.each([['lot', () => undefined], ['hourly', hourly]])('%s job: the owner removed the pay line the void made; voiding again does not put it back or move the base', async (_n, setUp) => {
  setUp()
  await send()
  expect(rows('payroll_adjustments').map((a) => a.base_delta)).toEqual([-1000])
  Object.assign(rows('payroll_adjustments')[0], { status: 'void', created_at: '2026-01-01T00:00:00Z' }) // whenever the line was made
  rows('production_jobs')[0].commission_comp_base = 18000 // and corrected the base by hand
  const before = state()
  expect((await send()).status).toBe(200)
  expect(state()).toBe(before)
})

it.each([['lot', () => undefined], ['hourly', hourly]])('%s job: cut off, then nothing until over an hour later: answers yes and writes nothing at all', async (_n, setUp) => {
  setUp()
  Object.assign(rows('job_invoices')[0], { status: 'void', void_reason: 'Wrong lot', voided_at: new Date(Date.now() - 61 * 60_000).toISOString() })
  rows('production_jobs')[0].commission_comp_base = 18000
  const before = state()
  for (const over of [{}, { release_cents: 5000 }]) expect((await send(over)).status).toBe(200)
  rows('job_invoices')[0].voided_at = null // brought in void, no time saved
  expect((await send()).status).toBe(200)
  rows('job_invoices')[0].voided_at = JSON.parse(before).job_invoices[0].voided_at
  expect(state()).toBe(before)
  expect(db.writes).toEqual([])
})

it('cut off before the base: the next ordinary sync on the job works it out', async () => {
  const reached = cutAt('order_form_contracts')
  void send()
  for (let i = 0; i < 100 && !reached(); i++) await new Promise((r) => setTimeout(r, 5))
  mockClient = db.client
  await send()
  expect(rows('production_jobs')[0].commission_comp_base).toBe(21000)
  rows('job_invoices').push({ id: 'next', org_id: ORG, job_id: JOB, status: 'draft', invoice_number: 'INV-X', subtotal_cents: 5000, total_cents: 5000, tax_cents: 0 })
  await voidInvoice(db.client as never, 'next', 'Not needed') // any other invoice of the job voided
  expect(rows('production_jobs')[0].commission_comp_base).toBe(20000)
  expect(rows('payroll_adjustments').map((a) => a.base_delta)).toEqual([-1000])
})

it('who may do it is asked first: signed out, no billing, hidden, another company; nothing runs', async () => {
  Object.assign(rows('job_invoices')[0], { status: 'void', voided_at: new Date().toISOString() }) // cut off right after
  const before = state()
  mockBill = false
  expect((await send()).status).toBe(403)
  mockBill = true
  mockHidden = true
  expect((await send()).status).toBe(404)
  mockHidden = false
  mockMe = { id: 'x', org_id: 'org2', role: 'admin' }
  expect((await send()).status).toBe(404)
  mockMe = null
  expect((await send()).status).toBe(401)
  expect(state()).toBe(before)
})

it('every other caller still gets a refusal for a void invoice', async () => {
  rows('job_invoices')[0].status = 'void'
  const before = state()
  await expect(voidInvoice(db.client as never, 'lotinv', 'x', { onlyIfStatus: 'draft' })).rejects.toThrow('already void')
  expect(state()).toBe(before)
})
