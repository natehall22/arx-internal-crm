/** @jest-environment node */
/** What a paper says beyond its totals: the amount that was taxed and the day it was paid, only when the saved data proves them; and its color. */
import { contrast, CUSTOMER_INK, customerPageVars, paperColorOf, quoteColor } from '@/lib/company-look'
import { loadInvoiceDocument, restDocument } from '@/lib/invoice-document'
import { renderInvoiceEmail } from '@/lib/invoice-email'
import { loadPaidOn, paidOnDay } from '@/lib/invoice-paid-on'
import { loadPayPageView } from '@/lib/online-payments/public'
import { computeSalesTax, invoiceTaxRows } from '@/lib/sales-tax'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { INVOICES } from '../../e2e/invoice-fixtures'

const line = (line_total_cents: number, taxable?: boolean | null) => ({ line_total_cents, taxable })
const saved = (items: ReturnType<typeof line>[], percents = [7]) => {
  const t = computeSalesTax({ lines: items.map((i) => ({ amountCents: i.line_total_cents, taxable: i.taxable === true })), rates: percents.map((percent) => ({ name: 'Sales tax', percent })) })
  return { tax_lines: t.taxLines, taxable_subtotal_cents: t.taxableCents, subtotal_cents: t.subtotalCents }
}

describe('the taxed amount', () => {
  const part = [line(1_642_000), line(488_000, true)]
  it('only part is taxed: every rate names the amount', () => {
    expect(invoiceTaxRows(saved(part), part)).toEqual([{ label: 'Sales tax (7% of $4,880.00)', amountCents: 34_160 }])
    expect(invoiceTaxRows(saved(part, [4.75, 2.25]), part).map((r) => r.label)).toEqual(['Sales tax (4.75% of $4,880.00)', 'Sales tax (2.25% of $4,880.00)'])
  })
  it('all taxed, or not proven by the saved lines: as before', () => {
    const all = [line(488_000, true)]
    const plain = ['Sales tax (7%)']
    const labels = (i: Parameters<typeof invoiceTaxRows>[0], items?: ReturnType<typeof line>[]) => invoiceTaxRows(i, items).map((r) => r.label)
    expect(labels(saved(all), all)).toEqual(plain)
    expect(labels(saved(part))).toEqual(plain) // no lines read
    expect(labels({ ...saved(part), taxable_subtotal_cents: null }, part)).toEqual(plain)
    expect(labels({ ...saved(part), taxable_subtotal_cents: 480_000 }, part)).toEqual(plain)
    expect(labels({ ...saved(part), subtotal_cents: 1 }, part)).toEqual(plain)
    expect(labels({ ...saved(part), tax_lines: [{ id: null, name: 'Sales tax', percent: 7, amount_cents: 34_161 }] }, part)).toEqual(plain)
  })
})

describe('the day it was paid in full', () => {
  const p = (day: string, cents: number, pending = false) => ({ day, cents, pending })
  it('is the day of the payment that covered it', () => {
    expect(paidOnDay(1000, [p('2026-12-10', 600), p('2026-12-01', 400)])).toBe('2026-12-10')
    expect(paidOnDay(1000, [p('2026-12-01', 1000), p('2026-12-20', 50)])).toBe('2026-12-01')
    // Paid, given back, paid again.
    expect(paidOnDay(1000, [p('2026-12-01', 1000), p('2026-12-05', -1000), p('2026-12-09', 1000)])).toBe('2026-12-09')
    expect(paidOnDay(1000, [p('2026-12-01', 1000), p('2026-12-05', -10)])).toBeNull()
  })
  it('is not guessed: not covered, not cleared, no day, or nothing to pay', () => {
    expect(paidOnDay(1000, [p('2026-12-01', 900)])).toBeNull()
    expect(paidOnDay(1000, [p('2026-12-01', 1000, true)])).toBeNull()
    expect(paidOnDay(1000, [p('', 1000)])).toBeNull()
    expect(paidOnDay(0, [])).toBeNull()
  })

  const seed = (over: Record<string, unknown> = {}, rows: Record<string, Record<string, unknown>[]> = {}) => createFakeDb({
    orgs: [{ id: 'o', name: 'Co', settings: {} }],
    customers: [{ id: 'c', org_id: 'o', name: 'Pat' }],
    job_invoices: [{ id: 'i', org_id: 'o', job_id: null, customer_id: 'c', invoice_number: 'INV-1', status: 'paid', total_cents: 1000, subtotal_cents: 1000, created_at: '2026-12-01T00:00:00Z', ...over }],
    job_invoice_items: [],
    invoice_payments: [{ id: 'a', invoice_id: 'i', job_payment_id: 'p', applied_cents: 1000 }],
    job_payments: [{ id: 'p', org_id: 'o', paid_at: '2026-12-09', amount_cents: 1000, funding_status: 'cleared' }],
    ...rows,
  })
  const doc = async (db: ReturnType<typeof seed>) => loadInvoiceDocument(db.client as never, 'o', db.tables.job_invoices[0] as never)
  it('is on the invoice; still owing or partly paid in an old system has none', async () => {
    expect((await doc(seed())).paidOn).toBe('2026-12-09')
    expect((await doc(seed({ status: 'partially_paid', total_cents: 1500 }))).paidOn).toBeNull()
    expect((await doc(seed({ paid_outside_cents: 500 }))).paidOn).toBeNull()
  })
  const pay = (id: string, paid_at: string, amount_cents: number, idempotency_key: string | null = null) => ({ id, org_id: 'o', job_id: 'j', paid_at, amount_cents, funding_status: 'cleared', idempotency_key })
  const app = (job_payment_id: string, applied_cents: number) => ({ id: `a-${job_payment_id}`, invoice_id: 'i', job_payment_id, applied_cents })
  const paidOn = async (job_payments: ReturnType<typeof pay>[], invoice_payments: ReturnType<typeof app>[]) => (await doc(seed({ job_id: 'j' }, { job_payments, invoice_payments, production_jobs: [{ id: 'j', org_id: 'o', customer_id: 'c' }] }))).paidOn
  it('a payment typed with the wrong day, undone and typed again: the right day, not the wrong one', async () => {
    expect(await paidOn([pay('p', '2026-12-01', 1000), pay('u', '2026-12-29', -1000, 'undo:p'), pay('q', '2026-12-15', 1000)], [app('p', 1000), app('u', -1000), app('q', 1000)])).toBe('2026-12-15')
  })
  it('a bounced check whose replacement came in before the bounce was undone: the day of the replacement', async () => {
    const pays = [pay('check', '2026-12-01', 1000), pay('new', '2026-12-10', 1000), pay('u', '2026-12-15', -1000, 'undo:check')]
    expect(await paidOn(pays, [app('check', 1000), app('u', -1000), app('new', 1000)])).toBe('2026-12-10')
    // The replacement was never put on the invoice: not known.
    expect(await paidOn(pays, [app('check', 1000), app('u', -1000)])).toBeFalsy()
  })
  it('an undo saved but not taken off the invoice, or only partly: not known', async () => {
    const pays = [pay('p', '2026-12-01', 1000), pay('u', '2026-12-05', -1000, 'undo:p')]
    expect(await paidOn(pays, [app('p', 1000)])).toBeFalsy()
    expect(await paidOn([...pays, pay('q', '2026-12-06', 400)], [app('p', 1000), app('u', -400), app('q', 400)])).toBeFalsy()
  })
  it('the undo is looked for on the invoice job only', async () => {
    expect(await paidOn([pay('p', '2026-12-01', 1000), { ...pay('u', '2026-12-05', -1000, 'undo:p'), job_id: 'other' }], [app('p', 1000)])).toBe('2026-12-01')
  })
  it('a real refund stays on its own day: paid, refunded, paid again', async () => {
    expect(await paidOn([pay('p', '2026-12-01', 1000), pay('r', '2026-12-05', -1000, 'stripe-refund:re_1'), pay('q', '2026-12-09', 1000)], [app('p', 1000), app('r', -1000), app('q', 1000)])).toBe('2026-12-09')
  })
  it('the rest of a short draw never shows the day of the bank money', async () => {
    const whole = await doc(seed())
    expect(whole.paidOn).toBe('2026-12-09')
    expect(restDocument(whole, { label: 'Rest of Draw 1', totalCents: 300, paidCents: 300 }).paidOn).toBeNull()
  })
  it('a failed read leaves it off and never stops the invoice', async () => {
    const bad = { from: () => ({ select: () => ({ in: async () => ({ data: null, error: { message: 'timeout' } }) }) }) }
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    expect((await loadPaidOn(bad as never, [{ id: 'i', total_cents: 1 }])).size).toBe(0)
    quiet.mockRestore()
  })
})

describe('the paper color', () => {
  it('nothing chosen is near-black; a chosen button or look wins; quotes are unchanged', () => {
    for (const s of [{}, null, undefined, { look: null }, { look: {} }]) expect(paperColorOf(s)).toBe(CUSTOMER_INK)
    expect(paperColorOf({ look: { customerButton: '#2f7d46' } })).toBe('#2f7d46')
    expect(paperColorOf({ look: { preset: 'pearl_sage' } })).toBe(quoteColor({ look: { preset: 'pearl_sage' } }))
    expect(quoteColor({})).not.toBe(CUSTOMER_INK)
  })
})

it('the pay page button and the email Pay button are the same color for every look, and their words read', async () => {
  for (const settings of [{}, { look: { preset: 'pearl_sage' } }, { look: { preset: 'navy_gold' } }, { look: { preset: 'plain' } }, { look: { preset: 'pearl_sage', customerButton: '#2f7d46' } }]) {
    const db = createFakeDb({ orgs: [{ id: 'o', name: 'Co', settings }], customers: [{ id: 'c', org_id: 'o', name: 'Pat' }] })
    const view = (await loadPayPageView(db.client as never, { id: 'l', org_id: 'o', kind: 'save_card', customer_id: 'c', invoice_id: null } as never, { ready: false, settings: { allowPartial: false, bankPayments: false, autopay: false }, account: null } as never))!
    const page = customerPageVars(view.company.color)
    const email = renderInvoiceEmail(INVOICES.open.doc, { color: paperColorOf(settings), payUrl: 'https://pay.test/x' }).html
    expect(email).toContain(`background:${page['--cust-btn']};color:${page['--cust-btn-text']};padding:14px 24px`)
    expect(contrast(page['--cust-btn'], page['--cust-btn-text'])).toBeGreaterThanOrEqual(4.5)
  }
})
