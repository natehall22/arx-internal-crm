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

import { GET as invoicePayments } from '@/app/api/invoices/[invoiceId]/payments/route'
import { PATCH } from '@/app/api/invoices/[invoiceId]/route'
import { GET as jobPayments, POST } from '@/app/api/ops/jobs/[id]/payments/route'
import { contractLineWords, jobWorkName } from '@/lib/invoice-line-words'
import { applyJobPaymentToOpenInvoices, createCustomAmountInvoice, createInvoiceForJob, voidInvoice } from '@/lib/invoices'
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
  it('someone else pays part of it in the same second: the rest still lands and nothing is over-applied', async () => {
    let first = true
    mockDb = world({}, {
      apply_job_invoice_payment: (a: Row, t: Record<string, Row[]>) => {
        if (first) {
          first = false
          t.job_payments.push({ id: 'theirs', job_id: 'job1', amount_cents: 5000 })
          FAKE_PAYMENT_RPC.apply_job_invoice_payment({ ...a, p_payment: 'theirs', p_applied_cents: 5000 }, t)
        }
        return FAKE_PAYMENT_RPC.apply_job_invoice_payment(a, t)
      },
    })
    await add({ invoice_ids: ['co1'] })
    expect([onInvoice('co1'), status('co1')]).toEqual([12000, 'paid'])
  })
  it('saved but the invoice could not take it: the person is told', async () => {
    mockDb = world({}, { apply_job_invoice_payment: () => { throw Object.assign(new Error('boom'), { code: 'XX000' }) } })
    const r = await add({ invoice_ids: ['co1'] })
    expect(r.status).toBe(200)
    expect(r.body.notice).toMatch(/saved on the job/)
  })
  it('the form gets the open invoices, each with who pays it', async () => {
    mockDb.tables.job_claim_invoices = [{ org_id: ORG, job_id: 'job1', invoice_id: 'draw3', kind: 'acv' }, { org_id: ORG, job_id: 'job1', invoice_id: 'co1', kind: 'deductible' }]
    const body = await (await jobPayments(new Request('http://x'), { params: { id: 'job1' } })).json()
    expect(body.open_invoices.map((i: Row) => [i.id, i.payer])).toEqual([['draw3', 'insurance'], ['co1', 'homeowner'], ['co2', 'homeowner']])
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
    expect(await markPaid('co2', { payer: 'builder', idempotency_key: 'm2' })).toMatchObject({ status: 400, body: { error: 'Pick who paid' } })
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

describe('voiding an invoice with money on it', () => {
  it('is refused with what to do first; once the payment is undone it voids', async () => {
    await add({ amount_cents: 5000, invoice_ids: ['co1'] })
    const r = await patch('co1', { action: 'void', reason: 'wrong price' })
    expect(r.status).toBe(409)
    expect(r.body.error).toMatch(/\$50\.00 paid on it.*Undo payment/)
    expect([status('co1'), rows('integration_outbox').some((o) => o.event_type === 'invoice.voided')]).toEqual(['partially_paid', false])
    const { undoJobPayment } = await import('@/lib/job-payment-undo')
    await undoJobPayment(mockDb.client as never, { orgId: ORG, jobId: 'job1', paymentId: String(rows('job_payments')[0].id), reason: 'wrong invoice', actor: { id: 'u1', isOwner: true } })
    expect((await patch('co1', { action: 'void', reason: 'wrong price' })).status).toBe(200)
    expect(status('co1')).toBe('void')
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
