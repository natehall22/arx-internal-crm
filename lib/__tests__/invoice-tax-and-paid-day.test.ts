/** @jest-environment node */
/** What a paper says beyond its totals: the amount that was taxed and the day it was paid, only when the saved data proves them; and its color. */
import { CUSTOMER_INK, paperColorOf, quoteColor } from '@/lib/company-look'
import { loadInvoiceDocument } from '@/lib/invoice-document'
import { loadPaidOn, paidOnDay } from '@/lib/invoice-paid-on'
import { computeSalesTax, invoiceTaxRows } from '@/lib/sales-tax'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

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
