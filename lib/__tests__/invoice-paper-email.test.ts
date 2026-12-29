/** The invoice email: same figures as the paper, the company's own look, dark words. */
import { contrast, INK } from '@/lib/company-look'
import { renderInvoiceEmail } from '@/lib/invoice-email'
import { PAID_COLORS } from '@/lib/invoice-paper-colors'
import { renderBatchEmail } from '@/lib/invoice-paper-email'
import { formatCurrency } from '@/lib/job-payments'
import { INVOICES, MASTER } from '../../e2e/invoice-fixtures'

it.each(['open', 'paid', 'long', 'draw', 'lawn-open'])('%s: every line and figure; never the customer phone or email', (k) => {
  const { doc } = INVOICES[k]
  const { html } = renderInvoiceEmail(doc)
  const cents = [doc.invoice.total_cents, ...doc.taxRows.map((t) => t.amountCents), ...doc.items.flatMap((i) => [i.unit_price_cents, i.line_total_cents])].filter((c): c is number => c !== null)
  for (const c of cents) expect(html).toContain(formatCurrency(c))
  for (const i of doc.items) for (const l of i.description.split('\n')) expect(html).toContain(l)
  expect(html).toContain(doc.isPaid ? 'Paid in full' : formatCurrency(doc.balanceCents))
  expect(html).not.toContain(doc.billTo.email)
})

it('the master invoice: every house, its job and PO, and the balance', () => {
  const { html } = renderBatchEmail(MASTER)
  for (const l of MASTER.lines) for (const s of [formatCurrency(l.amountCents), l.jobNumber, l.customerPo!]) expect(html).toContain(s)
  expect(html).toContain('$11,387.50')
})

it('the old office notes field stays off it, and typed text is escaped', () => {
  const { doc } = INVOICES.open
  const { html } = renderInvoiceEmail({ ...doc, invoice: { ...doc.invoice, public_note: null, notes: 'Gate code changed' }, company: { ...doc.company, legalName: '<b>Co</b>' } }, { payUrl: 'https://pay.test/x', logo: { url: 'javascript:alert(1)', width: 10, height: 10 } })
  expect(html).not.toMatch(/Gate code|<b>|javascript:/)
  expect(html).toContain('href="https://pay.test/x"')
})

it('a draft on its way out reads as the invoice it becomes; a paid one says the day, in both forms', () => {
  const draft = renderInvoiceEmail(INVOICES.draft.doc)
  expect(draft.html + draft.text).not.toMatch(/draft/i)
  expect(renderBatchEmail({ ...MASTER, issued: false }).html).not.toMatch(/draft/i)
  const paid = renderInvoiceEmail(INVOICES.paid.doc)
  for (const s of [paid.html, paid.text]) { expect(s).toContain('Paid Fri, Jan 8, 2027'); expect(s).not.toContain('Due ') }
  expect(renderInvoiceEmail({ ...INVOICES.paid.doc, paidOn: null }).text).toContain('Invoice INV-26-0142\n')
})

it('dark words whatever the company color; the pay button reads on its own fill', () => {
  for (const color of ['#ffff66', '#101010', '#b08d3c', null]) for (const k of ['open', 'paid']) {
    const { html } = renderInvoiceEmail(INVOICES[k].doc, { color, payUrl: k === 'open' ? 'https://pay.test/x' : null })
    const btn = /display:inline-block;background:(#\w{6});color:(#\w{6})/.exec(html)
    if (k === 'open') expect(contrast(btn![1], btn![2])).toBeGreaterThanOrEqual(4.5)
    const used = Array.from(html.replace(btn?.[0] ?? '-', '').matchAll(/(?<![-\w])color:\s*([^;"}]+)/g), (m) => m[1].trim())
    expect(used.filter((c) => c !== INK && c !== PAID_COLORS.ink)).toEqual([])
  }
})
