/** @jest-environment node */
/** "Show line prices on the invoice" in the claim package: what is previewed, opened and emailed follow the one choice, and a hidden price is not in the PDF. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

process.env.SMTP_HOST = 'smtp.test'
const ORG = 'org-a'
type Mail = { text: string; attachments: { filename: string; content: Buffer }[] }
const mails: Mail[] = []
const notes: string[] = []
jest.mock('@/lib/setter-email', () => ({
  getCrmEmailFrom: async () => 'Co <office@co.test>',
  getMailTransport: () => ({ sendMail: async (m: never) => { mails.push(m) } }),
  pickValidEmail: (v: string | null) => v,
}))
jest.mock('@/lib/support/send-guard', () => ({ assertNoSupportSend: async () => undefined }))
jest.mock('@/lib/threads/job-notes', () => ({ writeJobNote: async (_a: unknown, n: { body: string }) => { notes.push(n.body) } }))
jest.mock('@/lib/completion-certificate', () => ({ generateCompletionCertificateDocument: async () => ({ document: { storage_path: 'org-a/jobs/j1/documents/cert.pdf', filename: 'certificate.pdf' } }) }))

/** Set = the next invoice PDF cannot be drawn. */
let mockPdfFails = false
jest.mock('@/lib/invoice-paper-colors', () => {
  const real = jest.requireActual('@/lib/invoice-paper-colors')
  return { ...real, paperColors: (c: string) => { if (mockPdfFails) throw new Error('cannot draw'); return real.paperColors(c) } }
})

import { PACKAGE_MAX_BYTES, previewPackage, previewPackageInvoice, sendPackage } from '@/lib/insurance-claims/package'

const INV = '11111111-1111-4111-8111-111111111111'
const LINES = [
  { description: 'Laminated shingles', qty: 31, unit_price_cents: 28_753, line_total_cents: 891_343 },
  { description: 'Ridge vent', qty: 1, unit_price_cents: 41_207, line_total_cents: 41_207, taxable: true },
]
const PRICES = ['287.53', '8,913.43', '412.07']
/** `showLinePrices` = the company's own setting for customers: the choice here is about this package, whatever that says. */
function seed(lines: Record<string, unknown>[] = LINES, showLinePrices = false) {
  const subtotal = lines.reduce((s, l) => s + Number(l.line_total_cents), 0)
  const db = createFakeDb({
    orgs: [{ id: ORG, name: 'Co', email: 'office@co.test', settings: { insuranceClaims: { packageEnabled: true }, proposalContent: { showLinePrices } }, timezone: 'America/New_York' }],
    production_jobs: [{ id: 'j1', org_id: ORG, job_number: '26-1', status: 'complete', job_source: 'insurance', insurance_stage: 'job_complete', claim_number: 'C-1', address_text: '1 Main St', customer_id: 'c1', sale_amount: 50_000 }],
    customers: [{ id: 'c1', org_id: ORG, name: 'Pat Doe' }],
    job_insurance_claims: [{ id: 'claim1', org_id: ORG, job_id: 'j1', adjuster_email: 'adj@carrier.test', updated_at: 't', package_sending_at: null, package_sent_at: null }],
    job_claim_invoices: [{ id: 'ci', org_id: ORG, job_id: 'j1', kind: 'final', invoice_id: INV }],
    job_invoices: [{ id: INV, org_id: ORG, job_id: 'j1', invoice_number: 'INV-7', invoice_kind: 'final', status: 'sent', issued_at: '2026-12-15', due_at: '2027-01-14', created_at: '2026-12-15T00:00:00Z', subtotal_cents: subtotal, taxable_subtotal_cents: 41_207, tax_cents: 2_884, tax_lines: [{ id: null, name: 'Sales tax', percent: 7, amount_cents: 2_884 }], total_cents: subtotal + 2_884 }],
    job_invoice_items: lines.map((l, i) => ({ id: `i${i}`, invoice_id: INV, sort_order: i, ...l })),
    invoice_payments: [], job_payments: [], photos: [], users: [], projects: [], proposals: [],
  }, { relations: { job_claim_invoices: { job_invoices: { table: 'job_invoices', fk: 'invoice_id' } }, job_invoices: { production_jobs: { table: 'production_jobs', fk: 'job_id' } } } })
  ;(db.client as unknown as { storage: unknown }).storage = { from: () => ({ download: async () => ({ data: { arrayBuffer: async () => new ArrayBuffer(8) }, error: null }) }) }
  return db
}
const actor = { id: 'u1', full_name: 'Sam' }
/** The words of a PDF: jsPDF writes them plain, so a price that is in the file is found. The day it was made is not one of its words. */
const words = (b: Buffer) => b.toString('latin1').replace(/\/(CreationDate|ID) .*/g, '')

beforeEach(() => { mails.length = 0; notes.length = 0; mockPdfFails = false })

it.each([[true, false], [false, false], [true, true], [false, true]])('choice %s (company shows line prices to customers: %s): preview, opened copy and email agree', async (linePrices, company) => {
  const db = seed(LINES, company)
  const p = (await previewPackage(db.client as never, ORG, 'j1', 'Sam', linePrices))!
  expect([p.blockers, p.linePrices, p.attachments.map((a) => a.name)]).toEqual([[], linePrices, ['Certificate of completion', 'Invoice INV-7']])
  const opened = (await previewPackageInvoice(db.client as never, ORG, 'j1', linePrices))!
  expect(await sendPackage(db.client as never, ORG, actor, 'j1', { fingerprint: p.fingerprint, resend: false, linePrices })).toMatchObject({ ok: true })
  const sent = mails[0].attachments.find((a) => a.filename === 'invoice-INV-7.pdf')!
  expect(opened.filename).toBe(sent.filename)
  expect(words(sent.content)).toBe(words(opened.content))
  for (const x of ['Laminated shingles', 'Ridge vent', '31', '$9,354.34', 'Sales tax']) expect(words(sent.content)).toContain(x)
  for (const x of [...PRICES, 'Unit price']) (linePrices ? expect(words(sent.content)) : expect(words(sent.content)).not).toContain(x)
  expect(mails[0].text).toBe(p.text) // the email to the carrier reads the same either way
  expect(p.text).not.toMatch(/price/i)
  expect(/without line prices/.test(notes[0])).toBe(!linePrices)
})

it('on by default, for a preview and for a send that does not say', async () => {
  const db = seed()
  const p = (await previewPackage(db.client as never, ORG, 'j1', 'Sam'))!
  expect(p.linePrices).toBe(true)
  await sendPackage(db.client as never, ORG, actor, 'j1', { fingerprint: p.fingerprint, resend: false })
  for (const x of PRICES) expect(words(mails[0].attachments[1].content)).toContain(x)
})

it('a send with another choice than the one reviewed is refused, both ways', async () => {
  const db = seed()
  for (const linePrices of [true, false]) {
    const p = (await previewPackage(db.client as never, ORG, 'j1', 'Sam', linePrices))!
    expect(await sendPackage(db.client as never, ORG, actor, 'j1', { fingerprint: p.fingerprint, resend: false, linePrices: !linePrices })).toMatchObject({ ok: false, status: 409 })
  }
  expect(mails).toHaveLength(0)
})

it('off holds for hourly lines too, and a credit keeps its amount', async () => {
  const db = seed([{ description: 'Crew', qty: 14.5, unit: 'hour', unit_price_cents: 8_519, line_total_cents: 123_526 }, { description: 'Discount', qty: 1, unit_price_cents: -5_000, line_total_cents: -5_000 }])
  const text = words((await previewPackageInvoice(db.client as never, ORG, 'j1', false))!.content)
  for (const x of ['14.5 hrs', '-$50.00']) expect(text).toContain(x)
  for (const x of ['85.19', '1,235.26']) expect(text).not.toContain(x)
})

describe('what was reviewed is what goes', () => {
  type Db = ReturnType<typeof seed>
  const send = (db: Db, fingerprint: string, linePrices = true) => sendPackage(db.client as never, ORG, actor, 'j1', { fingerprint, resend: false, linePrices })
  const leaseBack = (db: Db) => expect((db.tables.job_insurance_claims[0] as Record<string, unknown>).package_sending_at).toBeNull()

  // The total stays the same in every one of these but the payment.
  it.each<[string, (db: Db) => void]>([
    ['a line reworded', (db) => { db.tables.job_invoice_items[0].description = 'Other shingles' }],
    ['a quantity', (db) => { db.tables.job_invoice_items[0].qty = 32 }],
    ['a unit price', (db) => { db.tables.job_invoice_items[0].unit_price_cents = 28_754 }],
    ['money moved between two lines', (db) => { db.tables.job_invoice_items[0].line_total_cents = 891_243; db.tables.job_invoice_items[1].line_total_cents = 41_307 }],
    ['a line added at no charge', (db) => { db.tables.job_invoice_items.push({ id: 'n', invoice_id: INV, sort_order: 9, description: 'Cleanup', qty: 1, unit_price_cents: 0, line_total_cents: 0 }) }],
    ['a payment', (db) => { db.tables.invoice_payments.push({ id: 'a', invoice_id: INV, job_payment_id: 'p', applied_cents: 10_000 }); db.tables.job_payments.push({ id: 'p', job_id: 'j1', amount_cents: 4_990_000, paid_at: '2026-12-20', funding_status: 'cleared' }) }],
    ['back to a draft', (db) => { db.tables.job_invoices[0].status = 'draft' }],
    ['voided', (db) => { db.tables.job_invoices[0].status = 'void' }],
  ])('%s after the review: look again, with prices on or off, and nothing goes', async (_n, change) => {
    for (const linePrices of [true, false]) {
      const db = seed()
      const p = (await previewPackage(db.client as never, ORG, 'j1', 'Sam', linePrices))!
      expect((await previewPackage(db.client as never, ORG, 'j1', 'Sam', linePrices))!.fingerprint).toBe(p.fingerprint)
      change(db)
      expect(await send(db, p.fingerprint, linePrices)).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/Review the package again/) })
      leaseBack(db)
    }
    expect(mails).toHaveLength(0)
  })

  it('a PDF that cannot be made: the send is refused in plain words', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const db = seed()
    const p = (await previewPackage(db.client as never, ORG, 'j1', 'Sam'))!
    mockPdfFails = true
    expect(await send(db, p.fingerprint)).toEqual({ ok: false, status: 500, error: 'Could not make the invoice PDF, so nothing was sent. Try again.' })
    leaseBack(db)
    mockPdfFails = false
    expect(await send(db, p.fingerprint)).toMatchObject({ ok: true }) // and it can simply be tried again
    expect(mails).toHaveLength(1)
    quiet.mockRestore()
  })

  it('no room left for the invoice: the send is refused, never sent without it', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const db = seed()
    ;(db.client as unknown as { storage: unknown }).storage = { from: () => ({ download: async () => ({ data: { arrayBuffer: async () => new ArrayBuffer(PACKAGE_MAX_BYTES - 10) }, error: null }) }) }
    const p = (await previewPackage(db.client as never, ORG, 'j1', 'Sam'))!
    expect(await send(db, p.fingerprint)).toMatchObject({ ok: false, status: 500, error: expect.stringMatching(/invoice is too large/) })
    leaseBack(db)
    expect(mails).toHaveLength(0)
    quiet.mockRestore()
  })

  it('an invoice whose lines cannot be read blocks the package', async () => {
    const db = seed()
    db.tables.job_invoice_items.length = 0
    const p = (await previewPackage(db.client as never, ORG, 'j1', 'Sam'))!
    expect(p.blockers).toEqual([expect.stringMatching(/could not be read/)])
    expect(await send(db, p.fingerprint)).toMatchObject({ ok: false, status: 409 })
    expect(mails).toHaveLength(0)
  })

  it('a draft is said in the preview and does not block', async () => {
    const db = seed()
    expect((await previewPackage(db.client as never, ORG, 'j1', 'Sam'))!.warnings.join()).not.toContain('draft')
    db.tables.job_invoices[0].status = 'draft'
    const p = (await previewPackage(db.client as never, ORG, 'j1', 'Sam'))!
    expect([p.blockers, p.warnings.filter((w) => w.startsWith('This invoice is a draft'))]).toEqual([[], [expect.any(String)]])
    expect(await send(db, p.fingerprint)).toMatchObject({ ok: true })
    expect(words(mails[0].attachments[1].content)).toContain('Draft invoice')
  })
})
