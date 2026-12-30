/**
 * Whether a customer's invoice names a price on each line (Nathan, 2026-12-29: a fixed-price job shows the work and the total, like the
 * quote; prices per line only when the price IS the lines). ONE rule for the printed paper, the email, the portal and the pay page, and
 * ONE setting: "Show line prices to customers" (`showsLinePrices`). Pure, client-safe.
 */
import type { InvoiceDocument } from '@/lib/invoice-document'
import { showsLinePrices } from '@/lib/proposal-content'
import { invoiceTaxRows } from '@/lib/sales-tax'
import type { JobInvoiceItem } from '@/lib/types/invoices'

/** A line as a document carries it: null = its price is not for the reader and is not in the data either. */
export type InvoiceDocItem = Omit<JobInvoiceItem, 'unit_price_cents' | 'line_total_cents'> & { unit_price_cents: number | null; line_total_cents: number | null }

/** This line's price is what was agreed to pay by: hours, a service visit, a plan month, or a builder's lot work. */
const billedByLine = (i: Partial<InvoiceDocItem>): boolean =>
  i.unit === 'hour' || !!i.service_date || !!i.work_order_id || !!i.service_plan_id || !!i.billing_month || !!i.lot_work_line_id

/**
 * The company does not show line prices AND this is a fixed-price job's invoice. `billingMode` = the job's (`time_materials` = billed by
 * the hour, the closest thing to cost-plus). Unreadable settings hide, as on the quote. Which lines: `withoutLinePrices`.
 */
export function hidesLinePrices(i: { settings: unknown; jobId: string | null | undefined; billingMode?: string | null }): boolean {
  return !!i.jobId && !showsLinePrices(i.settings) && i.billingMode !== 'time_materials'
}

/**
 * The document with no hidden price in it at all, so none can reach a page's data. A line billed by itself (hours, a visit, lot work)
 * keeps its price and never uncovers the lines beside it; `every` hides those too (a person asked for no line prices). A credit keeps its
 * amount. The tax row goes back to the plain rate: "7% of $4,880.00" would give the split away. Nothing to hide = the document as it is.
 */
export function withoutLinePrices(doc: InvoiceDocument, opts: { every?: boolean } = {}): InvoiceDocument {
  const keeps = (it: InvoiceDocItem) => !opts.every && billedByLine(it)
  if (doc.items.length > 0 && doc.items.every(keeps)) return doc
  return {
    ...doc,
    linePricesHidden: true,
    invoice: { ...doc.invoice, taxable_subtotal_cents: null },
    items: doc.items.map((it) => (keeps(it) ? { ...it, taxable: null } : { ...it, unit_price_cents: null, line_total_cents: (it.line_total_cents ?? 0) < 0 ? it.line_total_cents : null, taxable: null })),
    // Only the rate and its amount; the rest of a short draw has no tax row and keeps none.
    taxRows: doc.taxRows.length > 0 ? invoiceTaxRows({ tax_lines: doc.invoice.tax_lines }) : [],
  }
}

/** "Qty 164", or '' for a line that is simply one. */
export const quantityNote = (qty: number | string | null | undefined): string => (Number(qty ?? 1) === 1 ? '' : `Qty ${Number(qty)}`)
