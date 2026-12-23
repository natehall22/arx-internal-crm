/** @jest-environment node */
/**
 * Audit H4 / H5 (2026-12-23): ONE balance rule for every reader (a job invoice on a job paid in full owes $0, even when the
 * job's payments were never applied to it), job payments go onto the job's open invoices oldest due first, and a job whose
 * live invoices already cover its contract is not invoiced again (double click = one invoice).
 */
import { computeInvoiceOwed, loadInvoiceOwed } from '@/lib/invoice-balance'
import { applyJobPaymentToOpenInvoices, createCustomAmountInvoice, createInvoiceForJob, InvoiceCoverError } from '@/lib/invoices'
import { loadInvoiceDocument } from '@/lib/invoice-document'
import { evaluateJobCollection } from '@/lib/job-collection'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { FAKE_PAYMENT_RPC } from '@/lib/test-helpers/fake-payment-rpc'
import type { JobInvoice } from '@/lib/types/invoices'

const ORG = 'org-a'
const inv = (over: Record<string, unknown> = {}) => ({ id: 'i1', org_id: ORG, job_id: 'j1', invoice_number: 'INV-1', status: 'sent', invoice_kind: 'standard', total_cents: 1_000_000, tax_cents: 0, paid_outside_cents: null, due_at: '2026-04-01', created_at: '2026-04-01T12:00:00Z', ...over })
const job = (over: Record<string, unknown> = {}) => ({ id: 'j1', org_id: ORG, job_number: '26-0011', sale_amount: 10000, allow_close_with_balance: null, close_balance_by: null, customer_id: 'c1', status: 'complete', ...over })

describe('computeInvoiceOwed (pure)', () => {
  const coll = (payments: number[], sale = 10000) => new Map([['j1', evaluateJobCollection({ saleAmount: sale, payments: payments.map((amount_cents) => ({ amount_cents })) })]])

  it('a job paid in full on the job page owes $0 on its invoice, though nothing was applied', () => {
    const owed = computeInvoiceOwed([inv()], new Map(), coll([600_000, 400_000]))
    expect(owed.get('i1')).toEqual({ paidCents: 1_000_000, balanceCents: 0 })
  })

  it('a partial job payment: the invoice owes what the job still owes', () => {
    const owed = computeInvoiceOwed([inv()], new Map(), coll([250_000]))
    expect(owed.get('i1')).toEqual({ paidCents: 250_000, balanceCents: 750_000 })
  })

  it('two open invoices share the job remaining oldest due first; never more than either one', () => {
    const rows = [inv({ id: 'late', due_at: '2026-05-01', total_cents: 600_000 }), inv({ id: 'early', due_at: '2026-04-01', total_cents: 600_000 })]
    const owed = computeInvoiceOwed(rows, new Map(), coll([300_000], 12000))
    expect(owed.get('early')?.balanceCents).toBe(600_000)
    expect(owed.get('late')?.balanceCents).toBe(300_000)
  })

  it('an invoice without a job, a draft, and a job with no sale amount keep their own ledger', () => {
    const rows = [inv({ id: 'svc', job_id: null }), inv({ id: 'draft', status: 'draft' }), inv({ id: 'nosale', job_id: 'j2' })]
    const c = new Map([...Array.from(coll([1_000_000])), ['j2', evaluateJobCollection({ saleAmount: 0, payments: [] })]])
    const owed = computeInvoiceOwed(rows, new Map([['svc', 400_000]]), c)
    expect(owed.get('svc')?.balanceCents).toBe(600_000)
    expect(owed.get('draft')?.balanceCents).toBe(1_000_000)
    expect(owed.get('nosale')?.balanceCents).toBe(1_000_000)
  })

  it('a super admin forced paid in full: $0', () => {
    const c = new Map([['j1', evaluateJobCollection({ saleAmount: 10000, payments: [], allowCloseWithBalance: true, closeBalanceBy: 'owner' })]])
    expect(computeInvoiceOwed([inv()], new Map(), c).get('i1')?.balanceCents).toBe(0)
  })
})

describe('every reader uses it', () => {
  it('one invoice read alone (print / email / reminder) shows $0 due on a paid job, and the share with its sibling', async () => {
    const db = createFakeDb({ production_jobs: [job()], job_invoices: [inv(), inv({ id: 'i2', invoice_number: 'INV-2', due_at: '2026-05-01' })], job_payments: [{ id: 'p1', job_id: 'j1', amount_cents: 1_000_000, funding_status: 'cleared' }], invoice_payments: [] })
    const doc = await loadInvoiceDocument(db.client as never, ORG, db.tables.job_invoices[1] as unknown as JobInvoice)
    expect(doc.balanceCents).toBe(0)
    expect(doc.isPaid).toBe(true)
    expect(doc.appliedCents).toBe(1_000_000)
  })

  it('a partial payment: the printed invoice shows what the job still owes', async () => {
    const db = createFakeDb({ production_jobs: [job()], job_invoices: [inv()], job_payments: [{ id: 'p1', job_id: 'j1', amount_cents: 400_000, funding_status: 'cleared' }, { id: 'p2', job_id: 'j1', amount_cents: 100_000, funding_status: 'pending' }], invoice_payments: [] })
    const doc = await loadInvoiceDocument(db.client as never, ORG, db.tables.job_invoices[0] as unknown as JobInvoice)
    expect(doc.balanceCents).toBe(600_000)
  })

  it('another company never reads the job (balance falls back to the invoice ledger, no cross-company read)', async () => {
    const db = createFakeDb({ production_jobs: [job({ org_id: 'org-b' })], job_invoices: [inv()], job_payments: [{ id: 'p1', job_id: 'j1', amount_cents: 1_000_000 }], invoice_payments: [] })
    const owed = await loadInvoiceOwed(db.client as never, ORG, [db.tables.job_invoices[0] as never])
    expect(owed.get('i1')?.balanceCents).toBe(1_000_000)
  })
})

describe('job payments go onto open invoices', () => {
  const seedDb = () =>
    createFakeDb(
      {
        production_jobs: [job({ sale_amount: 12000 })],
        job_invoices: [inv({ id: 'late', due_at: '2026-05-01', total_cents: 600_000 }), inv({ id: 'early', due_at: '2026-04-01', total_cents: 600_000 }), inv({ id: 'draft', status: 'draft', due_at: '2026-01-01' })],
        job_payments: [{ id: 'p1', job_id: 'j1', amount_cents: 900_000, funding_status: 'cleared' }],
        invoice_payments: [],
      },
      { rpc: FAKE_PAYMENT_RPC as never }
    )

  it('oldest due first, never a draft, never more than an invoice balance; status follows', async () => {
    const db = seedDb()
    const applied = await applyJobPaymentToOpenInvoices(db.client as never, ORG, 'j1', { id: 'p1', amount_cents: 900_000 }, 'u1')
    expect(applied).toBe(900_000)
    const apps = db.tables.invoice_payments as Array<{ invoice_id: string; applied_cents: number; created_by: string }>
    expect(apps.find((a) => a.invoice_id === 'early')?.applied_cents).toBe(600_000)
    expect(apps.find((a) => a.invoice_id === 'late')?.applied_cents).toBe(300_000)
    expect(apps.some((a) => a.invoice_id === 'draft')).toBe(false)
    expect(apps.every((a) => a.created_by === 'u1')).toBe(true)
    expect(db.tables.job_invoices.find((i) => i.id === 'early')?.status).toBe('paid')
    expect(db.tables.job_invoices.find((i) => i.id === 'late')?.status).toBe('partially_paid')
  })

  it('a retry finishes what a crash left: a second payment takes only what is left', async () => {
    const db = seedDb()
    ;(db.tables.job_payments as Record<string, unknown>[]).push({ id: 'p2', job_id: 'j1', amount_cents: 500_000, funding_status: 'cleared' })
    await applyJobPaymentToOpenInvoices(db.client as never, ORG, 'j1', { id: 'p1', amount_cents: 900_000 }, 'u1')
    expect(await applyJobPaymentToOpenInvoices(db.client as never, ORG, 'j1', { id: 'p2', amount_cents: 500_000 }, 'u1')).toBe(300_000)
    expect(db.tables.job_invoices.filter((i) => i.status === 'paid')).toHaveLength(2)
  })

  it('a repeat applies nothing new; a pending payment or a refund is never applied', async () => {
    const db = seedDb()
    await applyJobPaymentToOpenInvoices(db.client as never, ORG, 'j1', { id: 'p1', amount_cents: 900_000 }, 'u1')
    expect(await applyJobPaymentToOpenInvoices(db.client as never, ORG, 'j1', { id: 'p1', amount_cents: 900_000 }, 'u1')).toBe(0)
    expect(await applyJobPaymentToOpenInvoices(db.client as never, ORG, 'j1', { id: 'p1', amount_cents: 900_000, funding_status: 'pending' }, 'u1')).toBe(0)
    expect(await applyJobPaymentToOpenInvoices(db.client as never, ORG, 'j1', { id: 'p1', amount_cents: -5000 }, 'u1')).toBe(0)
    expect(db.tables.invoice_payments).toHaveLength(2)
  })
})

describe('a job is not invoiced twice for its contract', () => {
  const seedDb = (invoices: Record<string, unknown>[] = []) => createFakeDb({ production_jobs: [job({ sale_amount: 5145.6, job_type: 'gutters', job_source: 'retail' })], job_invoices: invoices, job_invoice_items: [] })

  it('a second full invoice is refused; with a reason it is made and the reason kept', async () => {
    const db = seedDb()
    await createInvoiceForJob(db.client as never, 'j1', 'u1', true, { requestKey: 'a' })
    await expect(createInvoiceForJob(db.client as never, 'j1', 'u2', true, { requestKey: 'b' })).rejects.toMatchObject({ code: 'already_invoiced' })
    await expect(createInvoiceForJob(db.client as never, 'j1', 'u2', true, { requestKey: 'b' })).rejects.toBeInstanceOf(InvoiceCoverError)
    expect(db.tables.job_invoices).toHaveLength(1)
    const again = await createInvoiceForJob(db.client as never, 'j1', 'u2', true, { requestKey: 'c', billAgainReason: 'Customer asked for a second copy' })
    expect(db.tables.job_invoices).toHaveLength(2)
    expect((again as unknown as { bill_again_reason: string }).bill_again_reason).toBe('Customer asked for a second copy')
    expect(db.tables.production_job_changes?.[0]).toMatchObject({ source: 'billing', note: 'Customer asked for a second copy' })
  })

  it('a double click (same request key) makes ONE invoice and returns it twice', async () => {
    const db = seedDb()
    const [a, b] = await Promise.all([createInvoiceForJob(db.client as never, 'j1', 'u1', true, { requestKey: 'k' }), createInvoiceForJob(db.client as never, 'j1', 'u1', true, { requestKey: 'k' })])
    expect(a.id).toBe(b.id)
    expect(db.tables.job_invoices).toHaveLength(1)
    expect(db.tables.job_invoice_items).toHaveLength(1)
  })

  it('deposit, then Create invoice (full): bills only what the contract has left, never deposit + 100%', async () => {
    const db = seedDb([inv({ id: 'dep', invoice_kind: 'deposit', status: 'paid', total_cents: 257_280 })])
    const full = await createInvoiceForJob(db.client as never, 'j1', 'u1', true, { requestKey: 'f' })
    expect(full.total_cents).toBe(257_280)
    expect(db.tables.job_invoice_items.find((i) => i.invoice_id === full.id)?.description).toContain('balance after earlier invoices')
    await expect(createInvoiceForJob(db.client as never, 'j1', 'u1', true, { requestKey: 'g' })).rejects.toMatchObject({ code: 'already_invoiced' })
  })

  it('a change order raises the sale amount: the next full invoice bills the difference only', async () => {
    const db = seedDb()
    await createInvoiceForJob(db.client as never, 'j1', 'u1', true, { requestKey: 'a' })
    ;(db.tables.production_jobs[0] as Record<string, unknown>).sale_amount = 6145.6
    const co = await createInvoiceForJob(db.client as never, 'j1', 'u1', true, { requestKey: 'b' })
    expect(co.total_cents).toBe(100_000)
  })

  it('an insurance claim step (noContractCap) may bill past the sale amount', async () => {
    const db = createFakeDb({ production_jobs: [job({ sale_amount: 10000, job_source: 'insurance' })], job_invoices: [inv({ total_cents: 1_000_000 })], job_invoice_items: [] })
    const sup = await createCustomAmountInvoice(db.client as never, 'j1', 'u1', 150_000, 'Supplement', { noContractCap: true })
    expect(sup.total_cents).toBe(150_000)
  })

  it('a void invoice frees the contract; a custom amount past what is left is refused', async () => {
    const db = seedDb([inv({ id: 'old', status: 'void', total_cents: 514_560 })])
    await createCustomAmountInvoice(db.client as never, 'j1', 'u1', 300_000, 'Progress', { requestKey: 'p1' })
    await expect(createCustomAmountInvoice(db.client as never, 'j1', 'u1', 300_000, 'Progress', { requestKey: 'p2' })).rejects.toMatchObject({ code: 'over_contract' })
    await createCustomAmountInvoice(db.client as never, 'j1', 'u1', 214_560, 'Progress', { requestKey: 'p3' })
    expect(db.tables.job_invoices.filter((i) => i.status !== 'void')).toHaveLength(2)
  })
})

describe('status words', () => {
  it('an open invoice owing $0 by the balance rule reads "Paid (job collected)"', () => {
    const { invoiceStatusLabel } = jest.requireActual('@/lib/types/invoices') as typeof import('@/lib/types/invoices')
    const { invoiceStandingLabel } = jest.requireActual('@/lib/invoice-list') as typeof import('@/lib/invoice-list')
    expect(invoiceStatusLabel('sent', 0)).toBe('Paid (job collected)')
    expect(invoiceStatusLabel('partially_paid', 500)).toBe('Partially Paid')
    expect(invoiceStatusLabel('sent')).toBe('Sent')
    expect(invoiceStandingLabel({ status: 'sent', balanceCents: 0, daysOverdue: 0 })).toBe('Paid (job collected)')
    expect(invoiceStandingLabel({ status: 'paid', balanceCents: 0, daysOverdue: 0 })).toBe('Paid')
  })
})
