/** @jest-environment node */
/** A fixed-price job's invoice names the work and the total, never a price per line: when prices stay, and that a hidden one is nowhere in what a customer gets. */
import { renderToStaticMarkup } from 'react-dom/server'

import InvoicePaper from '@/components/invoices/InvoicePaper'
import { loadInvoiceDocument, restDocument, type InvoiceDocument } from '@/lib/invoice-document'
import { renderInvoiceEmail } from '@/lib/invoice-email'
import { hidesLinePrices, withoutLinePrices } from '@/lib/invoice-line-prices'
import { invoicePaper } from '@/lib/invoice-paper'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import type { JobInvoice } from '@/lib/types/invoices'

jest.mock('next/navigation', () => ({ notFound: () => { throw new Error('not found') }, useRouter: () => ({}), usePathname: () => '/', redirect: () => { throw new Error('redirect') } }))
let mockAdmin: unknown
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockAdmin }))
jest.mock('@/lib/portal/server', () => ({ getPortalSession: async () => ({ orgId: 'o', customerId: 'c' }) }))
jest.mock('@/lib/online-payments/accounts', () => ({ loadOnlinePayments: async () => ({ featureOn: false, ready: false, settings: { allowPartial: false, bankPayments: true, autopay: false }, account: null }) }))

const ON = { proposalContent: { showLinePrices: true } }
type Line = Record<string, unknown>
const LINES: Line[] = [
  { description: 'Roof replacement\nTear off and cleanup', qty: 1, unit_price_cents: 1_234_567 },
  { description: 'Gutters', qty: 164, unit_price_cents: 1_153, taxable: true },
]

/** A company, its customer's job and one invoice on it. Totals and tax are saved as the writer saves them. */
function world(lines: Line[] = LINES, o: { settings?: unknown; job?: Record<string, unknown> | null; tax?: number; invoice?: Record<string, unknown> } = {}) {
  const items = lines.map((l, i) => ({ id: `i${i}`, invoice_id: 'inv', sort_order: 100 + i, ...l, line_total_cents: Math.round(Number(l.qty) * Number(l.unit_price_cents)) }) as Line)
  const sum = (rows: Line[]) => rows.reduce((s, r) => s + Number(r.line_total_cents), 0)
  const taxed = sum(items.filter((i) => i.taxable))
  const tax = o.tax ? Math.round(taxed * (o.tax / 100)) : 0
  const job = o.job === null ? null : { id: 'j', org_id: 'o', customer_id: 'c', address_text: '1 Elm', job_number: '26-1', sale_amount: 0, ...o.job }
  const db = createFakeDb({
    orgs: [{ id: 'o', name: 'Summit', phone: '7045550100', email: 'a@summit.test', address: '1 Main', settings: o.settings ?? {} }],
    customers: [{ id: 'c', org_id: 'o', name: 'Pat Doe', email: 'pat@mail.test' }],
    production_jobs: job ? [job] : [],
    job_invoices: [{ id: 'inv', org_id: 'o', job_id: job ? 'j' : null, customer_id: job ? null : 'c', invoice_number: 'INV-1', status: 'sent', issued_at: '2026-12-15', due_at: '2027-01-14', created_at: '2026-12-15T00:00:00Z', subtotal_cents: sum(items), taxable_subtotal_cents: taxed, tax_cents: tax, tax_lines: o.tax ? [{ id: null, name: 'Sales tax', percent: o.tax, amount_cents: tax }] : [], total_cents: sum(items) + tax, ...o.invoice }],
    job_invoice_items: items, invoice_payments: [], job_payments: [], projects: [], proposals: [],
  })
  mockAdmin = db.client
  return db
}
const load = (db: ReturnType<typeof world>, opts?: Parameters<typeof loadInvoiceDocument>[3]) => loadInvoiceDocument(db.client as never, 'o', db.tables.job_invoices[0] as unknown as JobInvoice, opts)
const paperHtml = (doc: InvoiceDocument) => renderToStaticMarkup(<InvoicePaper view={invoicePaper(doc)} logoHref={null} color="" />)
/** What must never be there: each line's unit price and amount, as cents and as people read them. */
const SECRETS = ['1234567', '12,345.67', '1153', '11.53', '189092', '1,890.92']
const clean = (s: string) => { for (const x of SECRETS) expect(s).not.toContain(x) }

describe('when a price per line shows', () => {
  const rule = (o: Partial<Parameters<typeof hidesLinePrices>[0]>) => hidesLinePrices({ settings: {}, jobId: 'j', ...o })
  it('a fixed-price job hides them, also when the settings are blank or cannot be read', () => {
    for (const settings of [{}, null, undefined, { proposalContent: { showLinePrices: false } }]) expect(rule({ settings })).toBe(true)
    expect(rule({ billingMode: 'fixed' })).toBe(true)
  })
  it.each([
    ['the owner turned them on', { settings: ON }],
    ['the job is billed by the hour', { billingMode: 'time_materials' }],
    ['no job', { jobId: null }],
  ])('shows: %s', (_n, o) => expect(rule(o)).toBe(false))
})

describe('a fixed-price job invoice', () => {
  it('its price is not in the document, the paper, the email or its text', async () => {
    const db = world(LINES, { tax: 7 })
    for (const doc of [await load(db), await load(db, { office: true })]) {
      expect(doc.linePricesHidden).toBe(true)
      clean(JSON.stringify(doc))
      clean(JSON.stringify(invoicePaper(doc)))
      clean(paperHtml(doc))
      const mail = renderInvoiceEmail(doc)
      clean(mail.html)
      clean(mail.text)
      for (const s of [paperHtml(doc), mail.html, mail.text]) for (const w of ['Roof replacement', 'Tear off and cleanup', 'Gutters', '164']) expect(s).toContain(w)
    }
  })

  it('the portal page and the pay page: the work and the total, no line price in what is sent', async () => {
    world(LINES, { tax: 7 })
    const { default: Page } = await import('@/app/portal/invoices/[id]/page')
    const html = renderToStaticMarkup(await Page({ params: { id: 'inv' } }))
    clean(html)
    for (const w of ['Gutters', 'Qty 164', 'Sales tax (7%)', '$14,368.95']) expect(html).toContain(w)
    const { loadPayPageView } = await import('@/lib/online-payments/public')
    clean(JSON.stringify(await loadPayPageView(mockAdmin as never, { id: 'l', org_id: 'o', kind: 'invoice', invoice_id: 'inv', customer_id: null } as never)))
  })

  it('tax: the plain rate, a subtotal, and nothing about which part was taxed', async () => {
    const v = invoicePaper(await load(world(LINES, { tax: 7 })))
    expect(v.totals).toEqual([{ label: 'Subtotal', value: '$14,236.59' }, { label: 'Sales tax (7%)', value: '$132.36' }, { label: 'Total', value: '$14,368.95', strong: true }])
  })

  it('no tax: no subtotal, on paper and in the email text', async () => {
    const doc = await load(world())
    expect(invoicePaper(doc).totals.map((t) => t.label)).toEqual(['Total'])
    expect(renderInvoiceEmail(doc).text).not.toContain('Subtotal')
  })

  it('a credit keeps its amount, the lines beside it stay blank', async () => {
    const doc = await load(world([...LINES, { description: 'Neighbor discount', qty: 1, unit_price_cents: -50_000 }]))
    const v = invoicePaper(doc)
    expect([v.columns, v.rows.map((r) => r.amount)]).toEqual([['Description', 'Qty', 'Amount'], ['', '', '-$500.00']])
    expect(renderInvoiceEmail(doc).text).toContain('Neighbor discount: -$500.00')
    clean(JSON.stringify(doc))
  })

  it('one line: the work, with no empty column beside it', async () => {
    const doc = await load(world([{ description: 'Roof replacement', qty: 1, unit_price_cents: 1_234_567 }]))
    expect(invoicePaper(doc)).toMatchObject({ columns: ['Description'], rows: [{ title: 'Roof replacement', cells: [], small: '', amount: '' }], headline: { value: '$12,345.67' } })
    expect(renderInvoiceEmail(doc).text).toContain('\nRoof replacement\n')
    expect(paperHtml(doc).match(/<t[hd]\b/g)).toHaveLength(2)
  })

  it('twelve lines: all listed in order, a quantity only where it is not 1', async () => {
    const v = invoicePaper(await load(world(Array.from({ length: 12 }, (_, i) => ({ description: `Step ${i + 1}`, qty: i === 4 ? 3 : 1, unit_price_cents: 100_100 + i })))))
    expect(v.rows.map((r) => r.title)).toEqual(Array.from({ length: 12 }, (_, i) => `Step ${i + 1}`))
    expect(v.rows.map((r) => r.cells[0]).filter(Boolean)).toEqual(['3'])
  })

  it('the rest of a short draw: its one line, and still no tax row of the whole draw', async () => {
    const whole = await load(world(LINES, { tax: 7 }), { linePrices: true })
    const v = invoicePaper(withoutLinePrices(restDocument(whole, { label: 'Rest of Draw 1', totalCents: 300_000, paidCents: 0 })))
    expect([v.rows.map((r) => r.title), v.totals.map((t) => `${t.label} ${t.value}`)]).toEqual([['Rest of Draw 1'], ['Total $3,000.00']])
  })
})

describe('a line billed by itself on a fixed-price job', () => {
  it.each([
    ['hours', { unit: 'hour' }], ['a service visit', { work_order_id: 'w' }], ['a dated visit', { service_date: '2026-12-02' }],
    ['a plan', { service_plan_id: 'p' }], ['a plan month', { billing_month: '2026-12-01' }], ["a builder's lot work", { lot_work_line_id: 'l' }],
  ])('%s: only that line names its price, everywhere', async (_n, mark) => {
    const db = world([...LINES, { description: 'Extra', qty: 6.5, unit_price_cents: 8_519, ...mark }], { tax: 7 })
    const doc = await load(db)
    const v = invoicePaper(doc)
    expect(v.columns).toEqual(['Description', 'Qty', 'Unit price', 'Amount'])
    expect(v.rows.map((r) => [r.cells[1], r.amount])).toEqual([['', ''], ['', ''], [expect.stringContaining('$85.19'), '$553.74']])
    expect(v.totals[1].label).toBe('Sales tax (7%)')
    const mail = renderInvoiceEmail(doc)
    const { default: Page } = await import('@/app/portal/invoices/[id]/page')
    for (const s of [JSON.stringify(doc), paperHtml(doc), mail.html, mail.text, renderToStaticMarkup(await Page({ params: { id: 'inv' } }))]) clean(s)
    for (const s of [paperHtml(doc), mail.html, mail.text]) expect(s).toContain('$553.74')
  })

  it('every line billed by itself: the invoice reads as it always has, taxed amount included', async () => {
    const doc = await load(world([{ description: 'Sod', qty: 10, unit_price_cents: 900, lot_work_line_id: 'a', taxable: true }, { description: 'Mulch', qty: 2, unit_price_cents: 5_000, lot_work_line_id: 'b' }], { tax: 7 }))
    expect(doc.linePricesHidden).toBeUndefined()
    expect(invoicePaper(doc).totals[1].label).toBe('Sales tax (7% of $90.00)')
  })
})

describe('prices stay', () => {
  it('billed by the hour, the owner setting, no job, and the insurance carrier copy', async () => {
    const hourly = [{ description: 'Crew', qty: 14.5, unit_price_cents: 8_500, unit: 'hour' }]
    expect(invoicePaper(await load(world(hourly, { job: { billing_mode: 'time_materials' } }))).rows[0]).toMatchObject({ cells: ['14.5 hrs', '$85.00/hr'], amount: '$1,232.50' })
    for (const doc of [await load(world(LINES, { job: { billing_mode: 'time_materials' } })), await load(world(LINES, { settings: ON })), await load(world(LINES, { job: null })), await load(world(), { office: true, linePrices: true })]) {
      expect(doc.linePricesHidden).toBeUndefined()
      expect(invoicePaper(doc)).toMatchObject({ columns: ['Description', 'Qty', 'Unit price', 'Amount'], rows: [{ amount: '$12,345.67' }, { cells: ['164', '$11.53'], amount: '$1,890.92' }] })
    }
  })
})
