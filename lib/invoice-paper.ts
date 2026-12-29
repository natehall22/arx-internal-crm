/**
 * What the invoice paper says, once: every label and figure of a single invoice and of a master invoice, ready to draw. The page
 * (components/invoices/InvoicePaper.tsx) and the PDF attached to a claim package (lib/insurance-claims/package.ts) only lay it out.
 * Figures come from the invoice models as they are; nothing is added up here. Pure, client-safe.
 */
import { formatPhone } from '@/lib/format'
import { batchLineWhere, type BatchDocument } from '@/lib/invoice-batch'
import type { InvoiceDocument } from '@/lib/invoice-document'
import { quantityNote, type InvoiceDocItem } from '@/lib/invoice-line-prices'
import { invoiceItemDateLabel, invoiceItemPriceLabel, invoiceItemQtyLabel } from '@/lib/invoice-lines'
import { invoicePrintState, type InvoicePrintState } from '@/lib/invoice-print-state'
import { formatCurrency, formatInvoiceDisplayDate } from '@/lib/job-payments'
import { termsLabelFor } from '@/lib/payment-terms'

export type PaperFact = { label: string; value: string }
/** `title` = a line's first line, `sub` = the rest of it and the day the work was done. `cells` = the columns between the first and the last. `small` = those same cells as one line, for a phone. */
export type PaperRow = { id: string; title: string; sub: string; cells: string[]; small: string; amount: string }

export type InvoicePaperView = {
  number: string
  title: 'Invoice' | 'Draft invoice'
  kind: InvoicePrintState['kind']
  company: { name: string; address: string; phone: string; email: string }
  billTo: { name: string; lines: string[] }
  /** The one thing to see first: what is owed, or that nothing is. */
  headline: { label: string; value: string }
  facts: PaperFact[]
  columns: string[]
  /** The last column is an amount. False = the invoice lists the work with no price per line, and there is no such column. */
  amounts: boolean
  rows: PaperRow[]
  totals: Array<PaperFact & { strong?: boolean }>
  balance: PaperFact
  note: { label: string; text: string } | null
  pay: { methods: string; by: string; contact: string } | null
}

const PAID = 'Paid in full'
const applied = (cents: number): PaperFact[] => (cents > 0 ? [{ label: 'Payments applied', value: `−${formatCurrency(cents)}` }] : [])
const fact = (label: string, value: string | null | undefined): PaperFact[] => (value ? [{ label, value }] : [])

const paidOn = (kind: InvoicePaperView['kind'], day: string | null | undefined) => (kind === 'paid' && day ? formatInvoiceDisplayDate(day) : '')

function owed(kind: InvoicePaperView['kind'], balanceCents: number, totalCents: number): Pick<InvoicePaperView, 'headline' | 'balance'> {
  if (kind === 'void') return { headline: { label: 'Status', value: 'Void' }, balance: { label: 'Status', value: 'Void' } }
  if (kind === 'paid') return { headline: { label: `Total ${formatCurrency(totalCents)}`, value: PAID }, balance: { label: 'Balance due', value: PAID } }
  const value = formatCurrency(balanceCents)
  return { headline: { label: kind === 'draft' ? 'Draft, not sent yet' : 'Balance due', value }, balance: { label: 'Balance due', value } }
}

function payBlock(company: InvoicePaperView['company'], due: string, outside: boolean): InvoicePaperView['pay'] {
  return {
    methods: outside ? 'Check or ACH bank transfer' : 'Check, credit card or ACH bank transfer',
    by: due ? `Please pay by ${due}.` : '',
    contact: company.phone || company.email || 'our office',
  }
}

const companyOf = (c: InvoiceDocument['company']): InvoicePaperView['company'] => ({ name: c.legalName, address: c.address, phone: c.phone, email: c.email })

/** Title = a line's first line, then its other lines and the day the work was done. */
function lineWords(it: InvoiceDocItem): Pick<PaperRow, 'id' | 'title' | 'sub'> {
  const [title, ...detail] = String(it.description ?? '').split('\n')
  return { id: it.id, title, sub: [...detail, invoiceItemDateLabel(it.service_date)].filter((l) => l.trim()).join('\n') }
}

function pricedRows(doc: InvoiceDocument): Pick<InvoicePaperView, 'columns' | 'rows' | 'amounts'> {
  return {
    columns: ['Description', 'Qty', 'Unit price', 'Amount'],
    amounts: true,
    rows: doc.items.map((it) => {
      const qty = invoiceItemQtyLabel(it)
      const price = invoiceItemPriceLabel({ unit: it.unit, unit_price_cents: it.unit_price_cents ?? 0 })
      return { ...lineWords(it), cells: [qty, price], small: `${qty} × ${price}`, amount: formatCurrency(it.line_total_cents ?? 0) }
    }),
  }
}

/** The work with no price per line: a quantity only where it is not 1, an amount only for a credit, and no column that nothing fills. A line billed by itself (hours, a visit) reads in full beside them. */
function workRows(doc: InvoiceDocument): Pick<InvoicePaperView, 'columns' | 'rows' | 'amounts'> {
  const amounts = doc.items.some((it) => it.line_total_cents !== null)
  const prices = doc.items.some((it) => it.unit_price_cents !== null)
  const quantities = prices || doc.items.some((it) => quantityNote(it.qty))
  return {
    columns: ['Description', ...(quantities ? ['Qty'] : []), ...(prices ? ['Unit price'] : []), ...(amounts ? ['Amount'] : [])],
    amounts,
    rows: doc.items.map((it) => {
      const price = it.unit_price_cents === null ? '' : invoiceItemPriceLabel({ unit: it.unit, unit_price_cents: it.unit_price_cents })
      const qty = price || quantityNote(it.qty) ? invoiceItemQtyLabel(it) : ''
      return { ...lineWords(it), cells: [...(quantities ? [qty] : []), ...(prices ? [price] : [])], small: price ? `${qty} × ${price}` : quantityNote(it.qty), amount: it.line_total_cents === null ? '' : formatCurrency(it.line_total_cents) }
    }),
  }
}

export const showsSubtotal = (doc: InvoiceDocument): boolean => !doc.linePricesHidden || doc.taxRows.some((t) => t.amountCents !== 0)

export function invoicePaper(doc: InvoiceDocument): InvoicePaperView {
  const { invoice, billTo } = doc
  const state = invoicePrintState(invoice.status, doc.balanceCents)
  const company = companyOf(doc.company)
  const due = state.showDueDate && invoice.due_at ? formatInvoiceDisplayDate(invoice.due_at) : ''
  // A public note wins over the old notes field, as it always has.
  const note = invoice.public_note ? { label: 'Terms', text: invoice.public_note } : invoice.notes ? { label: 'Notes', text: invoice.notes } : null
  return {
    title: state.kind === 'draft' ? 'Draft invoice' : 'Invoice',
    number: String(invoice.invoice_number ?? ''),
    kind: state.kind,
    company,
    billTo: { name: billTo.name, lines: [...(billTo.reference ?? []), billTo.address, billTo.phone ? formatPhone(billTo.phone) : '', billTo.email ?? ''].filter(Boolean) },
    ...owed(state.kind, doc.balanceCents, invoice.total_cents),
    facts: [
      ...fact('Paid on', paidOn(state.kind, doc.paidOn)),
      ...fact('Due date', due),
      ...fact('Invoice date', formatInvoiceDisplayDate(invoice.issued_at)),
      ...fact('Terms', state.kind === 'void' ? '' : termsLabelFor(invoice.issued_at, invoice.due_at)),
      ...fact('PO #', invoice.customer_po),
    ],
    ...(doc.linePricesHidden ? workRows(doc) : pricedRows(doc)),
    totals: [
      // With no price per line a subtotal says something only when tax comes on top of it.
      ...(showsSubtotal(doc) ? [{ label: 'Subtotal', value: formatCurrency(invoice.subtotal_cents) }] : []),
      ...doc.taxRows.map((t) => ({ label: t.label, value: formatCurrency(t.amountCents) })),
      { label: 'Total', value: formatCurrency(invoice.total_cents), strong: true },
      ...applied(doc.appliedCents),
    ],
    note,
    pay: state.showPayInstructions ? payBlock(company, due, !!billTo.reference) : null,
  }
}

/** The master invoice: a line per house. `issuedYmd` = its day in the company's own time zone (the stored value is a moment, not a day). */
export function batchPaper(doc: BatchDocument, issuedYmd: string): InvoicePaperView {
  const { kind } = invoicePrintState(doc.issued ? 'sent' : 'draft', doc.balanceCents)
  const company = companyOf(doc.company)
  const due = doc.dueAt && kind !== 'paid' ? formatInvoiceDisplayDate(doc.dueAt) : ''
  const showCommunity = !doc.development
  const anyPo = doc.lines.some((l) => l.customerPo)
  return {
    title: kind === 'draft' ? 'Draft invoice' : 'Invoice',
    number: doc.batch.number,
    kind,
    company,
    billTo: { name: doc.billTo.name, lines: doc.development ? [doc.development] : [] },
    ...owed(kind, doc.balanceCents, doc.totalCents),
    facts: [...fact('Paid on', paidOn(kind, doc.paidOn)), ...fact('Due date', due), ...fact('Invoice date', formatInvoiceDisplayDate(issuedYmd))],
    amounts: true,
    columns: [showCommunity ? 'Development · Lot · Address' : 'Lot · Address', 'Job', ...(anyPo ? ['PO #'] : []), 'Amount'],
    rows: doc.lines.map((l) => ({
      id: l.invoiceId,
      title: batchLineWhere(l, showCommunity) || `Job ${l.jobNumber}`,
      sub: '',
      cells: [l.jobNumber, ...(anyPo ? [l.customerPo ?? ''] : [])],
      small: [`Job ${l.jobNumber}`, l.customerPo ? `PO # ${l.customerPo}` : ''].filter(Boolean).join(' · '),
      amount: formatCurrency(l.amountCents),
    })),
    totals: [
      ...(doc.taxCents > 0 ? [{ label: 'Includes sales tax', value: formatCurrency(doc.taxCents) }] : []),
      { label: 'Total', value: formatCurrency(doc.totalCents), strong: true },
      ...applied(doc.paidCents),
    ],
    note: doc.batch.publicNote ? { label: 'Terms', text: doc.batch.publicNote } : null,
    pay: kind === 'due' ? payBlock(company, due, false) : null,
  }
}
