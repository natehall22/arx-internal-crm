/**
 * The priced work on a builder's lot job (pure, client-safe; the database side is lib/lot-work-db.ts).
 *
 * Why a small table and not the existing line stores: a lot has no quote or contract (the development agreement covers it), so
 * `proposal_line_items` (Sold Scope) would need a fake proposal; a draft job invoice would hide ops's work behind billing access and
 * cannot say "added by / on which day" or "price changed because…". `lot_work_lines` is the lot's running list; invoicing a lot
 * turns its un-invoiced lines into ONE ordinary job invoice (createInvoiceForJob + addInvoiceItem), so tax, PO copy, payments,
 * QuickBooks and paid-in-full all run through the writers that already exist.
 */
import { lineTotalCents } from '@/lib/invoice-lines'
import { unitAllowsFraction } from '@/lib/price-list'

export type LotWorkLine = {
  id: string
  jobId: string
  itemId: string | null
  description: string
  unit: string | null
  qty: number
  /** Money fields are null for a person without money access. */
  unitPriceCents: number | null
  listPriceCents: number | null
  totalCents: number | null
  taxable: boolean
  lineDate: string
  addedBy: string | null
  addedByName: string | null
  priceReason: string | null
  invoiceId: string | null
  /** An invoiced line is locked (void its invoice to free it). */
  locked: boolean
  /** An automatic small-order charge: not edited or removed by hand, it follows the item's quantity. */
  auto?: boolean
}

export const MAX_LOT_LINE_QTY = 100_000

/** The quantity rule: more than zero, two decimals at most, and a whole number unless the unit is sold in part-amounts (acre / yard / hour). */
export function checkLotQty(qty: unknown, unit: string | null | undefined): { ok: true; qty: number } | { ok: false; error: string } {
  if (typeof qty !== 'number' || !Number.isFinite(qty) || qty <= 0 || qty > MAX_LOT_LINE_QTY) return { ok: false, error: 'Quantity must be more than zero' }
  const hundredths = Math.round(qty * 100)
  if (Math.abs(hundredths - qty * 100) > 1e-6) return { ok: false, error: 'Quantity can have two decimals at most' }
  if (!unitAllowsFraction(unit) && !Number.isInteger(qty)) return { ok: false, error: 'This item is sold in whole units' }
  return { ok: true, qty: hundredths / 100 }
}

/** Pure: what a line is worth. */
export const lotLineTotalCents = (l: { qty: number; unitPriceCents: number }): number => lineTotalCents(l.qty, l.unitPriceCents)

/** Pure: the running "Work to bill" = every live line not yet on an invoice. */
export function workToBillCents(lines: ReadonlyArray<{ qty: number; unitPriceCents: number | null; invoiceId: string | null }>): number {
  return lines.reduce((t, l) => (l.invoiceId || l.unitPriceCents == null ? t : t + lineTotalCents(l.qty, l.unitPriceCents)), 0)
}

/** Pure: a price differing from the list needs money access AND a reason. Returns the sentence, or null when fine. */
export function priceChangeRefusal(a: { listCents: number; priceCents: number | null | undefined; mayChangePrice: boolean; reason: string | null | undefined }): string | null {
  if (a.priceCents == null || a.priceCents === a.listCents) return null
  if (!a.mayChangePrice) return 'Changing a price needs billing access. Ask the office.'
  if (!(a.reason ?? '').trim()) return 'Say why the price is different from the price list'
  return null
}
