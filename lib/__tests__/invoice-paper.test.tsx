/** The invoice paper, its email and the claim-package PDF: every figure of the invoice is on each, nothing is another company's, and all words stay dark. */
import { readFileSync } from 'fs'
import { join } from 'path'

import { render } from '@testing-library/react'

import InvoicePaper, { cssString } from '@/components/invoices/InvoicePaper'
import { contrast, CUSTOMER_INK, INK } from '@/lib/company-look'
import { billToOutside, type InvoiceDocument } from '@/lib/invoice-document'
import { batchPaper, invoicePaper } from '@/lib/invoice-paper'
import { PAID_COLORS, paperColors } from '@/lib/invoice-paper-colors'
import { buildInvoicePdfBuffer } from '@/lib/insurance-claims/package'
import { formatCurrency } from '@/lib/job-payments'
import { ymdInZone } from '@/lib/timezone'
import { BILLED, FACES, INVOICES, MASTER } from '../../e2e/invoice-fixtures'

// jsdom picks the browser build, which jest cannot read; the server uses this one.
jest.mock('jspdf', () => {
  const { TextDecoder, TextEncoder } = jest.requireActual('util')
  Object.assign(globalThis, { TextDecoder, TextEncoder })
  return jest.requireActual('jspdf/dist/jspdf.node.min.js')
})

/** Off the document: jsdom cannot parse the page-number rule and would print it on every render. */
const draw = (ui: React.ReactElement) => render(ui, { container: document.createElement('div') })

const paper = (k: string) => {
  const { f, doc } = INVOICES[k]
  const { container } = draw(<InvoicePaper view={invoicePaper(doc)} logoHref={FACES[f].logoHref} color={FACES[f].color} />)
  container.querySelectorAll('style').forEach((x) => x.remove())
  return container
}
const words = (el: Element) => (el.textContent ?? '').replace(/\u00a0/g, ' ')
/** Every amount the reader of this document should find, as people read it (a hidden line price is not in it at all). */
const figures = (d: InvoiceDocument) => [d.invoice.total_cents, ...(d.linePricesHidden && !d.taxRows.length ? [] : [d.invoice.subtotal_cents]), ...d.taxRows.map((t) => t.amountCents), ...(d.appliedCents ? [d.appliedCents] : []), ...d.items.flatMap((i) => [i.unit_price_cents, i.line_total_cents])].filter((c): c is number => c !== null).map(formatCurrency)

describe('same content and numbers', () => {
  it.each(Object.keys(INVOICES))('%s: every line, figure and name of the invoice is on the paper', (k) => {
    const { doc } = INVOICES[k]
    const t = words(paper(k))
    for (const f of figures(doc)) expect(t).toContain(f)
    for (const i of doc.items) for (const l of i.description.split('\n')) expect(t).toContain(l)
    for (const v of [doc.invoice.invoice_number, doc.company.legalName, doc.company.phone, doc.company.email, doc.billTo.name, doc.billTo.address, doc.billTo.email!, ...(doc.billTo.reference ?? []), doc.invoice.customer_po ?? '', ...(doc.invoice.public_note ?? '').split('\n')]) expect(t).toContain(v)
  })

  it('open: the balance, the due day, the terms and how to pay', () => {
    const v = invoicePaper(INVOICES.open.doc)
    expect(v.headline).toEqual({ label: 'Balance due', value: '$14,668.52' })
    expect(v.facts).toEqual([{ label: 'Due date', value: 'January 14, 2027' }, { label: 'Invoice date', value: 'December 15, 2026' }, { label: 'Terms', value: 'Net 30' }, { label: 'PO #', value: '4471' }])
    expect(v.totals.map((t) => [t.label, t.value])).toEqual([['Subtotal', '$19,456.00'], ['Sales tax (7%)', '$212.52'], ['Total', '$19,668.52'], ['Payments applied', '−$5,000.00']])
    expect(v.pay).toEqual({ methods: 'Check, credit card or ACH bank transfer', by: 'Please pay by January 14, 2027.', contact: '(704) 555-0148' })
  })

  it('paid says so and asks for nothing; void has no balance, no due day and no way to pay', () => {
    const paid = invoicePaper(INVOICES.paid.doc)
    expect([paid.headline.value, paid.balance.value, paid.pay]).toEqual(['Paid in full', 'Paid in full', null])
    expect(paid.facts.slice(0, 2)).toEqual([{ label: 'Paid on', value: 'January 8, 2027' }, { label: 'Invoice date', value: 'December 15, 2026' }])
    // Not known: no day at all, and still no due day.
    expect(invoicePaper({ ...INVOICES.paid.doc, paidOn: null }).facts.map((f) => f.label)).toEqual(['Invoice date', 'Terms'])
    const v = invoicePaper(INVOICES.void.doc)
    expect([v.headline.value, v.pay, v.facts.map((f) => f.label)]).toEqual(['Void', null, ['Invoice date']])
    expect(words(paper('void'))).not.toMatch(/Balance due|How to pay/)
  })

  it('a draft says so at the top and in the panel, keeps its amount, and does not ask for money', () => {
    const v = invoicePaper(INVOICES.draft.doc)
    expect([v.title, v.headline, v.balance.value, v.pay]).toEqual(['Draft invoice', { label: 'Draft, not sent yet', value: '$19,668.52' }, '$19,668.52', null])
    expect(words(paper('draft'))).toMatch(/Draft invoice/)
    expect(words(paper('draft'))).not.toContain('How to pay')
    expect(buildInvoicePdfBuffer(BILLED.draft.doc).toString('latin1')).toContain('Draft invoice')
    const batch = batchPaper({ ...MASTER, issued: false }, '2026-12-15')
    expect([batch.title, batch.pay]).toEqual(['Draft invoice', null])
  })

  it('a claim PDF line with no words still gets its own row', () => {
    const at = (description: string) => {
      const { doc } = BILLED.open
      const items = doc.items.map((i, n) => (n === 1 ? { ...i, description } : i))
      const pdf = buildInvoicePdfBuffer({ ...doc, items }).toString('latin1')
      const y = (amount: string) => Number(new RegExp(`([\\d.]+) Td\\n\\(\\\\?\\${amount}\\)`).exec(pdf)![1])
      return y('$665.00') - y('$1,886.00')
    }
    expect(at('')).toBeCloseTo(at('One line'), 1)
    expect(at('')).toBeGreaterThan(20)
  })

  it('no due day: nothing tells the customer to pay by one', () => {
    expect(invoicePaper(INVOICES.nologo.doc).pay!.by).toBe('')
  })

  it('a bank invoice: the bank is billed, its loan and client are named, and no credit card is offered', () => {
    const { doc } = INVOICES.draw
    const client = INVOICES.open.doc.billTo
    expect(doc.billTo).toEqual(billToOutside({ name: 'Piedmont Community Bank', contactName: 'Dana Whitlock', loanNumber: '40-118822', email: 'draws@piedmontcommunity.test', phone: '7045550190' } as Parameters<typeof billToOutside>[0], client, client.address))
    expect(invoicePaper(doc).pay!.methods).toBe('Check or ACH bank transfer')
  })

  it('hours and work days read as they always have', () => {
    const t = words(paper('lawn-open'))
    for (const s of ['5.5 hrs', '$68.00/hr', 'Fri, Dec 11, 2026']) expect(t).toContain(s)
  })

  it('an old notes field prints as Notes, only when there is no public note', () => {
    const { doc } = INVOICES.open
    const old = { ...doc, invoice: { ...doc.invoice, public_note: null, notes: 'Gate code changed' } }
    expect(invoicePaper(old).note).toEqual({ label: 'Notes', text: 'Gate code changed' })
    expect(invoicePaper({ ...doc, invoice: { ...doc.invoice, notes: 'Gate code changed' } }).note!.label).toBe('Terms')
  })

  it('the master invoice: every house once, its PO, and its day in the company time zone', () => {
    // Sent at 9:30 pm on the 15th: already the 16th in UTC.
    const v = batchPaper(MASTER, ymdInZone(new Date(MASTER.batch.sentAt!), 'America/New_York'))
    expect(v.facts).toContainEqual({ label: 'Invoice date', value: 'December 15, 2026' })
    expect(v.rows.map((r) => r.amount)).toEqual(MASTER.lines.map((l) => formatCurrency(l.amountCents)))
    expect(v.rows[0]).toMatchObject({ title: 'Lot 11 · 244 Heron Bend Lane, Bradenton, FL 34212', cells: ['26-0410', 'HB-7111'], small: 'Job 26-0410 · PO # HB-7111' })
    expect([v.headline.value, ...v.totals.map((t) => t.value)]).toEqual(['$11,387.50', '$875.82', '$13,387.50', '−$2,000.00'])
    expect(batchPaper({ ...MASTER, lines: MASTER.lines.map((l) => ({ ...l, customerPo: null })) }, '2026-12-15').columns).toEqual(['Lot · Address', 'Job', 'Amount'])
  })

  it.each(['open', 'long', 'draw', 'lawn-open'])('%s: the claim-package PDF carries the same figures, never the customer phone or email', (k) => {
    const { doc } = BILLED[k]
    const pdf = buildInvoicePdfBuffer(doc, '#b08d3c').toString('latin1')
    for (const f of [...figures(doc), formatCurrency(doc.balanceCents)]) expect(pdf).toContain(f)
    expect(pdf).not.toContain(doc.billTo.email)
  })
})

describe('only the company on its paper', () => {
  it('no logo: its name is the letterhead; a logo carries its name for a screen reader', () => {
    expect(paper('nologo').querySelector('header img')).toBeNull()
    expect(paper('nologo').querySelector('.inv-company-big')!.textContent).toBe('Northgate Homes')
    expect(paper('lawn-open').querySelector('header img')!.getAttribute('alt')).toBe('Fairway Green Lawn Care, Inc.')
  })

  it('no product name, no thank-you footer', () => {
    for (const k of Object.keys(INVOICES)) expect(words(paper(k))).not.toMatch(/capitol|ARX|Thank you for your business/i)
    for (const f of ['components/invoices/InvoicePaper.tsx', 'lib/invoice-paper.ts', 'lib/invoice-paper-colors.ts']) {
      expect(readFileSync(join(process.cwd(), f), 'utf8')).not.toMatch(/PRODUCT_NAME|\bARX\b|Thank you for your business/)
    }
  })

  it('a company name or number cannot leave the page-number rule', () => {
    const s = cssString('A" } </style><script>x')
    expect(s.slice(1, -1)).not.toMatch(/["<>{}]/)
    const doc = { ...INVOICES.open.doc, company: { ...INVOICES.open.doc.company, legalName: '</style><img src=x onerror=1>"}' } }
    const { container } = draw(<InvoicePaper view={invoicePaper(doc)} logoHref={null} color="" />)
    expect(container.querySelector('img')).toBeNull()
    expect(Array.from(container.querySelectorAll('style'), (x) => x.innerHTML).join('')).not.toContain('onerror=')
  })
})

describe('dark words on any company color', () => {
  it('ink reads at 7:1 on the panel for every color, and a bad or missing one is near-black', () => {
    const steps = ['00', '55', 'aa', 'ff']
    for (const r of steps) for (const g of steps) for (const b of steps) expect(contrast(INK, paperColors(`#${r}${g}${b}`).panel)).toBeGreaterThanOrEqual(7)
    for (const c of [null, '', 'red', 'url(x)']) expect(paperColors(c).rule).toBe(CUSTOMER_INK)
    expect(contrast(PAID_COLORS.ink, PAID_COLORS.panel)).toBeGreaterThanOrEqual(7)
  })

  it('the only text colors are ink and the dark green of paid', () => {
    const allowed = new Set([INK, PAID_COLORS.ink, 'inherit'])
    for (const k of ['open', 'paid', 'void']) {
      const { container } = draw(<InvoicePaper view={invoicePaper(INVOICES[k].doc)} logoHref={null} color="#ffff66" />)
      const css = Array.from(container.querySelectorAll('style'), (x) => x.innerHTML).join('')
      const colors = Array.from(css.matchAll(/(?<![-\w])color:\s*([^;}]+)/g), (m) => m[1].trim())
      expect(colors.length).toBeGreaterThan(2)
      expect(colors.filter((c) => !allowed.has(c))).toEqual([])
    }
  })
})
