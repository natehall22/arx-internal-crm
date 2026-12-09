/**
 * Sold add-ons as materials order lines (Nathan, 2026-12-09: "add-ons do need to be able to have their own supplier").
 *
 * ONE rule for "is this sold line an add-on someone installs" — the crew run sheet's ADD-ONS SOLD text (`formatAddOns`) and the
 * materials order lines both call it, so the two can never disagree about what counts:
 *   - `isSoldAdder`: an adder with a quantity that is not a pricing modifier (`percent` unit, or a price tier such as
 *     "Premier Pricing" — the price book has no flag for that, so it is the name);
 *   - `isPhysicalAddOn`: a sold adder that is also not flagged Labor in the price book (`isLaborLine`).
 *
 * Pure and client-safe: the server order list (lib/job-run-sheet.ts) and the Materials Order List card build the same rows.
 */
import { isLaborLine } from '@/lib/labor-line'
import type { MaterialsOrderItem } from '@/lib/materials-order-list'

/** Every add-on order line key starts with this; the rest is the price book item id (or the proposal line id when there is none). */
export const ADD_ON_LINE_KEY_PREFIX = 'addon:'

/**
 * Price-tier adders nobody installs. The pricebook has no flag for this (Premier Pricing is an `each`-unit "addon" like OSB), so
 * it has to be the name. It used to be caught only by the `percent` check, which Premier Pricing never matched.
 */
export const PRICING_ONLY_ADDER = /\bpricing\b/i

export const ADDER_UNIT_LABELS: Record<string, string> = {
  square: 'sq',
  lf: 'LF',
  per_sqft: 'sq ft',
  each: 'ea',
}

export type SoldAdderLine = {
  id?: string | null
  name: string | null
  quantity: unknown
  unit: string | null
  is_adder: boolean
  is_labor?: boolean | null
  pricebook_item_id?: string | null
  category?: string | null
}

function positiveNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

function cleanName(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** A sold adder (not a pricing modifier). Labor lines still count here: the run sheet keeps their names to stop contract echoes. */
export function isSoldAdder(item: SoldAdderLine): boolean {
  if (!item.is_adder) return false
  if (positiveNumber(item.quantity) == null) return false
  if ((item.unit || '').toLowerCase() === 'percent') return false
  const name = cleanName(item.name)
  return !!name && !PRICING_ONLY_ADDER.test(name)
}

/** Something a crew installs or a supplier delivers: a sold adder that is not a labor charge. */
export function isPhysicalAddOn(item: SoldAdderLine): boolean {
  return isSoldAdder(item) && !isLaborLine(item)
}

/** "85 ea", "145 LF", "2.5 sq" — the text both the crew sheet and the supplier order print. */
export function addOnQuantityText(item: Pick<SoldAdderLine, 'quantity' | 'unit'>): string {
  const qty = positiveNumber(item.quantity) ?? 0
  const unit = (item.unit || '').toLowerCase()
  const unitLabel = ADDER_UNIT_LABELS[unit] ?? item.unit ?? ''
  const n = Number.isInteger(qty) ? qty.toFixed(0) : String(Number(qty.toFixed(2)))
  return [n, unitLabel].filter(Boolean).join(' ')
}

export function isAddOnLineKey(key: string): boolean {
  return key.startsWith(ADD_ON_LINE_KEY_PREFIX)
}

/**
 * One order line per physical add-on, in proposal order. Key: `addon:<price book item id>` (stable across re-quotes, so a supplier
 * pick or an ABC item number set once keeps working), or `addon:<proposal line id>` for a hand-typed line or a second line sold from
 * the same price book item.
 */
export function buildAddOnOrderItems(lineItems: readonly SoldAdderLine[]): MaterialsOrderItem[] {
  const out: MaterialsOrderItem[] = []
  const used = new Set<string>()
  for (const item of lineItems) {
    if (!isPhysicalAddOn(item)) continue
    const pb = typeof item.pricebook_item_id === 'string' && item.pricebook_item_id ? item.pricebook_item_id : null
    const lineId = typeof item.id === 'string' && item.id ? item.id : null
    let key = pb ? `${ADD_ON_LINE_KEY_PREFIX}${pb}` : null
    if (!key || used.has(key)) key = lineId ? `${ADD_ON_LINE_KEY_PREFIX}${lineId}` : null
    if (!key || used.has(key)) continue
    used.add(key)
    out.push({
      key,
      label: cleanName(item.name)!,
      qty: addOnQuantityText(item),
      detail: 'Sold add-on',
      status: 'ready',
      note: null,
      addOn: { pricebookItemId: pb, category: cleanName(item.category) },
    })
  }
  return out
}

/** The trade an add-on line is ordered under: its category when that is one of the company's trades, else the job's trade. */
export function addOnTrade(category: string | null | undefined, tradeSlugs: readonly string[], jobTrade: string): string {
  const c = (category ?? '').trim().toLowerCase()
  return c && tradeSlugs.includes(c) ? c : jobTrade
}
