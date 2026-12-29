/** @jest-environment node */
/**
 * Money lands on the invoice the person picked, the payer is who really paid, an invoice with money on it can't be voided,
 * and the contract line reads like words. Runs the real routes and writers over the in-memory database.
 */
const sendMail = jest.fn(async (_m: { to: string }) => ({}))
jest.mock('@/lib/setter-email', () => ({ getMailTransport: () => ({ sendMail }), getCrmEmailFrom: async () => 'x@product.example' }))
jest.mock('@/lib/company-links', () => ({ orgAppUrl: async () => 'https://acme.crm.test', tryOrgAppUrl: async () => 'https://acme.crm.test' }))
jest.mock('@/lib/org-features-server', () => ({ getOrgFeatures: async () => ({ insurance: true }), getOrgFeatureState: async () => ({ features: {}, profileId: 'roofing' }), isOrgFeatureOn: async () => true }))
jest.mock('@/lib/job-payment-email', () => ({ notifyAdminOpsOfJobPayment: async () => undefined }))
jest.mock('@/lib/payment-options-server', () => ({ loadPaymentOptions: async () => jest.requireActual('@/lib/payment-options').paymentOptionsFor({ profileId: 'roofing', insuranceOn: true }) }))
let me: { id: string; org_id: string; role: string } | null
let mayBill = true
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => { if (!me) throw new Error('no session'); return { profile: me } } }))
jest.mock('@/lib/finance-access', () => ({ callerCanAccessJobBilling: async () => mayBill }))
jest.mock('@/lib/category-scope', () => ({ jobHiddenFrom: async () => false, recordHiddenFrom: async () => false, invoiceInScope: async () => true }))
let mockDb: ReturnType<typeof world>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))

import { GET as invoicePayments, POST as applyPOST } from '@/app/api/invoices/[invoiceId]/payments/route'
import { PATCH } from '@/app/api/invoices/[invoiceId]/route'
import { GET as jobPayments, POST } from '@/app/api/ops/jobs/[id]/payments/route'
import { contractLineWords, jobWorkName } from '@/lib/invoice-line-words'
import { applyJobPaymentToOpenInvoices, canVoidPaidInvoices, createCustomAmountInvoice, createInvoiceForJob, getDepositInfo, voidInvoice } from '@/lib/invoices'
import { evaluateJobCollection } from '@/lib/job-collection'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { FAKE_PAYMENT_RPC } from '@/lib/test-helpers/fake-payment-rpc'

type Row = Record<string, unknown>
const ORG = 'org-a'
const inv = (id: string, due: string, total: number, over: Row = {}): Row => ({ id, org_id: ORG, job_id: 'job1', invoice_number: `INV-${id}`, invoice_kind: 'standard', status: 'sent', total_cents: total, subtotal_cents: total, tax_cents: 0, due_at: due, issued_at: '2026-12-01', created_at: '2026-12-01T00:00:00Z', ...over })

function world(extra: Record<string, Row[]> = {}, rpc: Record<string, unknown> = {}) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, name: 'Acme', timezone: 'America/New_York', phone: '7045551234', email: 'office@acme.example', settings: { features: { quickbooks: true }, customerMessages: { paymentReceipt: true } } }, { id: 'org-b', name: 'Bravo', settings: {} }],
      customers: [{ id: 'c1', org_id: ORG, name: 'Pat Doe', email: 'pat@example.com', messages_off_at: null }],
      production_jobs: [
        { id: 'job1', org_id: ORG, project_id: 'pr1', customer_id: 'c1', job_number: '26-1', address_text: '9 Elm St', sale_amount: 1000, commission_base_amount: 1000, status: 'sold', job_type: 'roofing', job_source: 'retail', billing_mode: 'fixed' },
        { id: 'job-b', org_id: 'org-b', job_number: '26-9', sale_amount: 1000, status: 'sold' },
      ],
      job_invoices: [inv('draw3', '2026-12-10', 60000), inv('co1', '2026-12-20', 12000), inv('co2', '2026-12-28', 8000), { ...inv('other', '2026-12-01', 5000), org_id: 'org-b', job_id: 'job-b' }],
      job_invoice_items: [{ id: 'i1', invoice_id: 'draw3', description: 'Draw 3', sort_order: 0 }, { id: 'i2', invoice_id: 'co1', description: 'Change order 1', sort_order: 0 }],
      job_claim_invoices: [],
      job_payments: [],
      invoice_payments: [],
      integration_outbox: [],
      opportunities: [{ id: 'o1', org_id: ORG, owner_user_id: 'u-closer', setter_user_id: 'u-setter', is_self_generated: false }],
      customer_message_suppressions: [], projects: [], proposals: [], payroll_job_snapshots: [], payroll_periods: [], org_trades: [],
      ...extra,
    },
    {
      rpc: { ...FAKE_PAYMENT_RPC, ...rpc } as never,
      relations: { job_invoices: { production_jobs: { table: 'production_jobs', fk: 'job_id' }, job_invoice_items: { table: 'job_invoice_items', fk: 'invoice_id', many: true } }, job_payments: { production_jobs: { table: 'production_jobs', fk: 'job_id' } }, production_jobs: { customers: { table: 'customers', fk: 'customer_id' }, customer: { table: 'customers', fk: 'customer_id' } }, invoice_payments: { job_payment: { table: 'job_payments', fk: 'job_payment_id' } } },
    }
  )
}
const rows = (t: string) => (mockDb.tables[t] ?? []) as Row[]
const onInvoice = (id: string) => rows('invoice_payments').filter((a) => a.invoice_id === id).reduce((t, a) => t + Number(a.applied_cents), 0)
const status = (id: string) => rows('job_invoices').find((i) => i.id === id)?.status
const add = async (body: Row, job = 'job1') => {
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ paid_at: '2026-12-28', amount_cents: 12000, payment_type: 'other', method: 'check', payer: 'homeowner', idempotency_key: 'k1', ...body }) }), { params: { id: job } })
  return { status: res.status, body: await res.json() }
}
const patch = async (id: string, body: Row) => {
  const res = await PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) }), { params: { invoiceId: id } })
  return { status: res.status, body: await res.json() }
}
const applyTo = async (id: string, payment: string, cents: number) => {
  const res = await applyPOST(new Request('http://x', { method: 'POST', body: JSON.stringify({ job_payment_id: payment, applied_cents: cents }) }), { params: { invoiceId: id } })
  return { status: res.status, body: await res.json() }
}
const markPaid = (id: string, body: Row = {}) => patch(id, { action: 'record_payment', amount_cents: 12000, paid_at: '2026-12-28', method: 'check', idempotency_key: 'm1', ...body })

let quiet: jest.SpyInstance
beforeEach(() => {
  process.env.SMTP_HOST = 'smtp.test'
  me = { id: 'u1', org_id: ORG, role: 'admin' }
  mayBill = true
  mockDb = world()
  sendMail.mockClear()
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => quiet.mockRestore())

describe('Add Payment: which invoice', () => {
  it("the buyer's check pays the buyer's invoice, not the draw that is due first", async () => {
    expect((await add({ invoice_ids: ['co1'] })).status).toBe(200)
    expect([onInvoice('draw3'), onInvoice('co1'), status('co1'), status('draw3')]).toEqual([0, 12000, 'paid', 'sent'])
  })
  it('one check covers two invoices; what they cannot take stays on the job, never on a third', async () => {
    const r = await add({ amount_cents: 25000, invoice_ids: ['co2', 'co1'] })
    expect(r.body.notice).toBeUndefined()
    expect([onInvoice('co1'), onInvoice('co2'), onInvoice('draw3')]).toEqual([12000, 8000, 0])
    expect(rows('job_payments')).toHaveLength(1)
  })
  it('two or more open and no pick: nothing is saved and the open ones come back to pick from', async () => {
    const r = await add({})
    expect(r.status).toBe(409)
    expect(r.body.open_invoices.map((i: Row) => [i.id, i.what, i.openCents])).toEqual([['draw3', 'Draw 3', 60000], ['co1', 'Change order 1', 12000], ['co2', null, 8000]])
    expect(rows('job_payments')).toHaveLength(0)
  })
  it('one open invoice: no question, it goes there as before', async () => {
    mockDb = world({ job_invoices: [inv('draw3', '2026-12-10', 60000), inv('co1', '2026-12-20', 12000, { status: 'paid' })] })
    expect((await add({})).status).toBe(200)
    expect([onInvoice('draw3'), status('draw3')]).toEqual([12000, 'partially_paid'])
  })
  it('"none of these yet" keeps the money on the job', async () => {
    expect((await add({ invoice_ids: [] })).status).toBe(200)
    expect([rows('job_payments').length, rows('invoice_payments').length]).toEqual([1, 0])
  })
  it('a double tap and a retry save one payment and put it on the invoice once', async () => {
    await Promise.all([add({ invoice_ids: ['co1'] }), add({ invoice_ids: ['co1'] })])
    // co1 is paid by now, yet the retry still answers yes
    expect((await add({ invoice_ids: ['co1'] })).status).toBe(200)
    expect([rows('job_payments').length, rows('invoice_payments').length, onInvoice('co1')]).toEqual([1, 1, 12000])
  })
  it('a retry after a crash between saving and applying finishes the apply', async () => {
    rows('job_payments').push({ id: 'p0', job_id: 'job1', amount_cents: 12000, payer: 'homeowner', idempotency_key: 'office-pay:job1:k1' })
    expect((await add({ invoice_ids: ['co1'] })).status).toBe(200)
    expect([rows('job_payments').length, onInvoice('co1')]).toEqual([1, 12000])
  })
  it("another company's invoice, another job's or a paid one is refused before anything is saved", async () => {
    for (const id of ['other', 'nope']) expect((await add({ invoice_ids: [id] })).status).toBe(409)
    expect((await add({ invoice_ids: 'co1' })).status).toBe(400)
    expect((await add({ invoice_ids: ['co1'] }, 'job-b')).status).not.toBe(200)
    expect([rows('job_payments').length, rows('invoice_payments').length]).toEqual([0, 0])
    // and the writer itself never reaches outside the company's job
    rows('job_payments').push({ id: 'p9', job_id: 'job1', amount_cents: 5000 })
    expect(await applyJobPaymentToOpenInvoices(mockDb.client as never, ORG, 'job1', { id: 'p9', amount_cents: 5000 }, 'u1', ['other'])).toBe(0)
  })
  it('no sign-in or no billing access: refused', async () => {
    mayBill = false
    expect((await add({ invoice_ids: ['co1'] })).status).toBe(403)
    expect((await markPaid('co1')).status).toBe(403)
    me = null
    expect((await add({ invoice_ids: ['co1'] })).status).toBe(401)
    expect(rows('job_payments')).toHaveLength(0)
  })
  it('someone else pays part of it between our read and our apply: the first try is refused, the rest lands, and the person is told', async () => {
    const tries: number[] = []
    // Put in BEFORE the call: the in-memory database rolls back what a refused call wrote, so a rival added inside it would vanish.
    const client = mockDb.client as unknown as { rpc: (n: string, a: Row) => unknown }
    const real = client.rpc.bind(client)
    client.rpc = (name, a) => {
      if (name === 'apply_job_invoice_payment') {
        tries.push(Number(a.p_applied_cents))
        if (tries.length === 1) {
          rows('job_payments').push({ id: 'theirs', job_id: 'job1', amount_cents: 5000 })
          rows('invoice_payments').push({ id: 'rival', invoice_id: 'co1', job_payment_id: 'theirs', applied_cents: 5000 })
        }
      }
      return real(name, a)
    }
    const r = await add({ invoice_ids: ['co1'] })
    const ours = rows('invoice_payments').filter((a) => a.job_payment_id !== 'theirs').map((a) => a.applied_cents)
    expect([tries, ours, onInvoice('co1'), status('co1')]).toEqual([[12000, 7000], [7000], 12000, 'paid'])
    expect(r.body.notice).toMatch(/only \$70\.00 of it went on an invoice, not \$120\.00/)
  })
  it('saved but the invoice could not take it: the person is told', async () => {
    mockDb = world({}, { apply_job_invoice_payment: () => { throw Object.assign(new Error('boom'), { code: 'XX000' }) } })
    const r = await add({ invoice_ids: ['co1'] })
    expect(r.status).toBe(200)
    expect(r.body.notice).toMatch(/The payment is saved, but only \$0\.00/)
  })
  it('the form gets the open invoices, each with who pays it', async () => {
    mockDb.tables.job_claim_invoices = [{ org_id: ORG, job_id: 'job1', invoice_id: 'draw3', kind: 'acv' }, { org_id: ORG, job_id: 'job1', invoice_id: 'co1', kind: 'deductible' }]
    const body = await (await jobPayments(new Request('http://x'), { params: { id: 'job1' } })).json()
    expect(body.open_invoices.map((i: Row) => [i.id, i.payer, i.stepType])).toEqual([['draw3', 'insurance', 'insurance_acv'], ['co1', 'homeowner', 'deductible'], ['co2', 'homeowner', null]])
    expect(body.default_payer).toBe('homeowner')
  })
})

describe('the pick moves only the invoice', () => {
  it('paid in full, commission base, sale credit and the QuickBooks event are the same as without a pick', async () => {
    const run = async (body: Row, invoices: Row[]) => {
      mockDb = world({ job_invoices: invoices })
      expect((await add({ amount_cents: 100000, ...body })).status).toBe(200)
      const job = rows('production_jobs')[0]
      const c = evaluateJobCollection({ saleAmount: 1000, payments: rows('job_payments') as never })
      return { base: job.commission_base_amount, sale: job.sale_amount, jobStatus: job.status, collected: c.collectedCents, paidInFull: c.paidInFull, credit: rows('opportunities'), events: rows('integration_outbox').map((o) => [o.event_type, o.entity_table, o.status]) }
    }
    const before = await run({}, [inv('draw3', '2026-12-10', 60000)])
    const after = await run({ invoice_ids: ['co1'] }, [inv('draw3', '2026-12-10', 60000), inv('co1', '2026-12-20', 12000)])
    expect(after).toEqual(before)
    expect(after).toMatchObject({ base: 1000, sale: 1000, paidInFull: true, collected: 100000, events: [['payment.recorded', 'job_payments', 'pending']] })
  })
})

describe('Record payment on an invoice: who paid', () => {
  const carrier = [{ org_id: ORG, job_id: 'job1', invoice_id: 'co1', kind: 'acv' }]
  it('starts from the insurance step, else the customer', async () => {
    mockDb.tables.job_claim_invoices = carrier
    const start = async (id: string) => (await (await invoicePayments(new Request('http://x'), { params: { invoiceId: id } })).json())
    expect((await start('co1')).payer).toBe('insurance')
    expect(await start('co2')).toMatchObject({ payer: 'homeowner', payment_options: { payers: ['homeowner', 'insurance', 'financing', 'other'] } })
  })
  it('saves who paid, and only the customer is sent a receipt', async () => {
    expect((await markPaid('co1', { payer: 'insurance' })).status).toBe(200)
    expect(rows('job_payments')[0].payer).toBe('insurance')
    expect(sendMail).not.toHaveBeenCalled()
    expect((await markPaid('co2', { payer: 'homeowner', amount_cents: 8000, idempotency_key: 'm2' })).status).toBe(200)
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sendMail.mock.calls[0][0].to).toBe('pat@example.com')
  })
  it('an older open page that sends no payer: the carrier on an insurance step, never a guess; an unknown payer is refused', async () => {
    mockDb.tables.job_claim_invoices = carrier
    await markPaid('co1')
    expect(rows('job_payments')[0].payer).toBe('insurance')
    expect(await markPaid('co2', { payer: 'builder', idempotency_key: 'm2' })).toMatchObject({ status: 400, body: { error: 'Pick who paid. Refresh the page if it does not ask you.' } })
    expect(rows('job_payments')).toHaveLength(1)
  })
  it('the same tap twice saves one payment, sends one receipt, and is not refused as "more than the balance"', async () => {
    expect((await markPaid('co1', { payer: 'homeowner' })).status).toBe(200)
    expect((await markPaid('co1', { payer: 'homeowner' })).status).toBe(200)
    expect([rows('job_payments').length, onInvoice('co1'), sendMail.mock.calls.length]).toEqual([1, 12000, 1])
  })
  it("another company's invoice is not found", async () => {
    expect((await markPaid('other', { payer: 'homeowner' })).status).toBe(404)
  })
})

describe('an insurance job', () => {
  beforeEach(() => { rows('production_jobs')[0].job_source = 'insurance' })
  it('an invoice with no insurance step does not say who pays: both forms start blank and the server refuses to guess', async () => {
    const body = await (await invoicePayments(new Request('http://x'), { params: { invoiceId: 'co1' } })).json()
    expect(body.payer).toBeNull()
    const job = await (await jobPayments(new Request('http://x'), { params: { id: 'job1' } })).json()
    expect([job.default_payer, ...job.open_invoices.map((i: Row) => i.payer)]).toEqual([null, null, null, null])
    const r = await markPaid('co1')
    expect([r.status, r.body.error, rows('job_payments').length, sendMail.mock.calls.length]).toEqual([400, 'Pick who paid. Refresh the page if it does not ask you.', 0, 0])
    expect((await markPaid('co1', { payer: 'homeowner' })).status).toBe(200)
  })
})

describe('money that was given back is gone', () => {
  const undone = () => rows('job_payments').push({ id: 'p1', job_id: 'job1', amount_cents: 12000, payment_type: 'deposit', paid_at: '2026-12-01', idempotency_key: null }, { id: 'p2', job_id: 'job1', amount_cents: -12000, payment_type: 'deposit', paid_at: '2026-12-02', idempotency_key: 'undo:p1' })
  it('an undone payment is not offered, not applied, and is no deposit', async () => {
    undone()
    const body = await (await invoicePayments(new Request('http://x'), { params: { invoiceId: 'co1' } })).json()
    expect(body.available_payments).toEqual([])
    const r = await applyTo('co1', 'p1', 12000)
    expect([r.status, onInvoice('co1'), status('co1')]).toEqual([409, 0, 'sent'])
    expect(r.body.error).toMatch(/undone or refunded/)
    expect(await getDepositInfo(mockDb.client as never, 'job1')).toMatchObject({ hasDeposit: false, totalDepositCents: 0 })
    expect(await applyJobPaymentToOpenInvoices(mockDb.client as never, ORG, 'job1', { id: 'p1', amount_cents: 12000 }, 'u1', ['co1'])).toBe(0)
  })
  it('a card payment partly refunded in Stripe is offered for what is left', async () => {
    rows('job_payments').push({ id: 'p1', job_id: 'job1', amount_cents: 12000, paid_at: '2026-12-01', idempotency_key: 'stripe:pi_1' })
    mockDb.tables.online_payments = [{ id: 'op1', org_id: ORG, job_payment_id: 'p1', refunded_cents: 3000, disputed_cents: 1000 }]
    const body = await (await invoicePayments(new Request('http://x'), { params: { invoiceId: 'co1' } })).json()
    expect(body.available_payments.map((p: Row) => p.remaining_cents)).toEqual([8000])
    expect((await applyTo('co1', 'p1', 9000)).body.error).toMatch(/Only \$80\.00/)
    expect((await applyTo('co1', 'p1', 8000)).status).toBe(200)
  })
})

describe('voiding an invoice with money on it', () => {
  const facts = () => ({ payments: rows('job_payments').map((p) => ({ ...p })), collected: evaluateJobCollection({ saleAmount: 1000, payments: rows('job_payments') as never }), base: rows('production_jobs')[0].commission_base_amount, job: rows('production_jobs')[0].status, credit: rows('opportunities'), paymentEvents: rows('integration_outbox').filter((o) => String(o.event_type).startsWith('payment')).length })
  const ask = (extra: Row = {}) => patch('co1', { action: 'void', reason: 'wrong price', ...extra })
  const offered = async (id: string) => (await (await invoicePayments(new Request('http://x'), { params: { invoiceId: id } })).json()).available_payments as Row[]

  it('asks first, naming the amount; on yes the money stays on the job and goes on another invoice; nothing else moves', async () => {
    await add({ amount_cents: 5000, invoice_ids: ['co1'] })
    const before = facts()
    const first = await ask()
    expect(first).toEqual({ status: 409, body: { error: 'The $50.00 paid stays on this job as a credit. Nothing is refunded and the customer isn\'t emailed.', confirm_release_cents: 5000 } })
    expect([status('co1'), onInvoice('co1')]).toEqual(['partially_paid', 5000])
    expect((await ask({ release_cents: 5000 })).status).toBe(200)
    expect([status('co1'), onInvoice('co1')]).toEqual(['void', 0])
    expect(facts()).toEqual(before)
    expect(rows('integration_outbox').filter((o) => o.event_type === 'invoice.voided')).toHaveLength(1)
    const [p] = await offered('co2')
    expect(p.remaining_cents).toBe(5000)
    expect((await applyTo('co2', String(p.id), 5000)).status).toBe(200)
    expect([onInvoice('co2'), status('co2')]).toEqual([5000, 'partially_paid'])
    // the confirmed tap again: yes, once, and it does not touch the money's new place
    expect((await ask({ release_cents: 5000 })).status).toBe(200)
    expect([onInvoice('co2'), rows('integration_outbox').filter((o) => o.event_type === 'invoice.voided').length, rows('production_job_changes').length]).toEqual([5000, 1, 1])
  })
  it('a card payment and a finished job work the same: no refund, no owner', async () => {
    rows('production_jobs')[0].status = 'complete'
    rows('job_payments').push({ id: 'card', job_id: 'job1', amount_cents: 5000, payer: 'homeowner', idempotency_key: 'stripe:pi_1' })
    rows('invoice_payments').push({ id: 'x', invoice_id: 'co1', job_payment_id: 'card', applied_cents: 5000 })
    rows('job_invoices').find((i) => i.id === 'co1')!.status = 'partially_paid'
    expect((await ask({ release_cents: 5000 })).status).toBe(200)
    expect((await offered('co2')).map((p) => [p.id, p.remaining_cents])).toEqual([['card', 5000]])
  })
  it('more money landed since the question: refused, nothing changed', async () => {
    await add({ amount_cents: 5000, invoice_ids: ['co1'] })
    await add({ amount_cents: 2000, invoice_ids: ['co1'], idempotency_key: 'k2' })
    const r = await ask({ release_cents: 5000 })
    expect([r.status, status('co1'), onInvoice('co1')]).toEqual([409, 'partially_paid', 7000])
    expect(r.body.error).toMatch(/just changed.*Refresh the page/)
  })
  it('before the database update: refused, and the message names the owner rule and Stripe', async () => {
    mockDb = world({}, { void_job_invoice_keep_money: () => { throw Object.assign(new Error('Could not find the function'), { code: 'PGRST202' }) } })
    await add({ amount_cents: 5000, invoice_ids: ['co1'] })
    for (const extra of [{}, { release_cents: 5000 }]) {
      const r = await ask(extra)
      expect([r.status, status('co1'), onInvoice('co1')]).toEqual([409, 'partially_paid', 5000])
      expect(r.body.error).toMatch(/Undo payment.*only an owner.*Stripe/)
    }
  })
  it('fully paid by check on the wrong invoice, fixed price: the same void, and the money goes on the right one', async () => {
    await add({ invoice_ids: ['co1'] })
    expect(status('co1')).toBe('paid')
    const before = facts()
    expect((await ask()).body.confirm_release_cents).toBe(12000)
    expect((await ask({ release_cents: 12000 })).status).toBe(200)
    expect([status('co1'), onInvoice('co1')]).toEqual(['void', 0])
    expect(facts()).toEqual(before)
    const [p] = await offered('draw3')
    expect((await applyTo('draw3', String(p.id), 12000)).status).toBe(200)
    expect([onInvoice('draw3'), status('draw3')]).toEqual([12000, 'partially_paid'])
  })
  it('fully paid, but by the hour, with lot work, paid before an import, or with no payment row: refused, nothing changed', async () => {
    await add({ invoice_ids: ['co1'] })
    const refused = async (why: RegExp, id = 'co1') => {
      for (const extra of [{}, { release_cents: 12000 }]) {
        const r = await patch(id, { action: 'void', reason: 'x', ...extra })
        expect([r.status, status(id)]).toEqual([409, 'paid'])
        expect(r.body.error).toMatch(why)
      }
    }
    expect(await canVoidPaidInvoices(mockDb.client as never, 'job1')).toBe(true)
    rows('production_jobs')[0].billing_mode = 'time_materials'
    await refused(/billed by the hour/)
    expect(await canVoidPaidInvoices(mockDb.client as never, 'job1')).toBe(false)
    rows('production_jobs')[0].billing_mode = 'fixed'
    mockDb.tables.lot_work_lines = [{ id: 'l1', org_id: ORG, job_id: 'job1' }]
    await refused(/lot work/)
    mockDb.tables.lot_work_lines = []
    rows('job_invoices').find((i) => i.id === 'co1')!.paid_outside_cents = 100
    await refused(/brought into this system/)
    rows('job_invoices').find((i) => i.id === 'co2')!.status = 'paid'
    await refused(/no payment on it/, 'co2')
    expect(onInvoice('co1')).toBe(12000)
  })
  it('no billing access or another company: refused', async () => {
    expect((await patch('other', { action: 'void', reason: 'x', release_cents: 1 })).status).toBe(404)
    mayBill = false
    expect((await ask({ release_cents: 5000 })).status).toBe(403)
  })
  it('no money on it: voids as before', async () => {
    expect((await patch('co1', { action: 'void', reason: 'typo' })).status).toBe(200)
    expect(status('co1')).toBe('void')
  })
  it('a payment landing between the check and the void wins', async () => {
    const real = mockDb.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }
    const racing = { ...real, rpc: (mockDb.client as unknown as { rpc: unknown }).rpc, from: (t: string) => {
      const q = real.from(t)
      if (t !== 'job_invoices') return q
      const update = q.update.bind(q)
      q.update = (...a: unknown[]) => { rows('job_invoices').find((i) => i.id === 'co1')!.status = 'partially_paid'; return update(...a) }
      return q
    } }
    await expect(voidInvoice(racing as never, 'co1', 'typo')).rejects.toThrow('just changed')
    expect(status('co1')).toBe('partially_paid')
  })
})

describe('the words on the contract line', () => {
  const trades = [{ slug: 'lawn_care', label: 'lawn care' }, { slug: 'roofing', label: 'Roofing' }]
  it('quote title, else the trade in the company words, else Contract', () => {
    expect(jobWorkName('front  yard cleanup', 'mixed', trades)).toBe('Front yard cleanup')
    expect(jobWorkName('Roofing Proposal', 'roofing', trades)).toBe('Roofing')
    expect(jobWorkName('Quote', 'lawn_care', trades)).toBe('Lawn care')
    for (const type of ['mixed', 'other', '', null]) expect(jobWorkName(null, type, trades)).toBeNull()
    expect(contractLineWords(null, false)).toBe('Contract')
    expect(contractLineWords('Roofing', true)).toBe('Roofing - Insurance Claim Amount')
    expect(contractLineWords(null, true)).toBe('Insurance Claim Amount')
  })
  it('a new invoice gets them, typed words win, and invoices already made keep theirs', async () => {
    const line = (id: string) => rows('job_invoice_items').find((i) => i.invoice_id === id)?.description
    const job = (over: Row) => { mockDb = world({ job_invoices: [], proposals: [{ id: 'q1', org_id: ORG, title: 'Spring cleanup' }] }); Object.assign(rows('production_jobs')[0], over) }
    const old = [...rows('job_invoice_items').map((i) => ({ ...i }))]
    job({ job_type: 'mixed', accepted_proposal_id: 'q1' })
    expect(line((await createInvoiceForJob(mockDb.client as never, 'job1', 'u1', true)).id)).toBe('Spring cleanup - Per Contract')
    expect(rows('job_invoice_items').filter((i) => i.id === 'i1' || i.id === 'i2')).toEqual(old)
    job({ job_type: 'mixed' })
    expect(line((await createCustomAmountInvoice(mockDb.client as never, 'job1', 'u1', 5000)).id)).toBe('Contract')
    expect(line((await createCustomAmountInvoice(mockDb.client as never, 'job1', 'u1', 5000, 'Draw 1')).id)).toBe('Draw 1')
    job({ job_type: 'roofing', job_source: 'insurance' })
    expect(line((await createInvoiceForJob(mockDb.client as never, 'job1', 'u1', true)).id)).toBe('Roofing - Insurance Claim Amount')
  })
})
