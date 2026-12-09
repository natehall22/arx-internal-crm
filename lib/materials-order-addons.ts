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
import type { OrgTrade } from '@/lib/org-trades'

/** Where a price book item is usually supplied from when it is not bought (pricebook_items.default_material_source). */
export const ITEM_DEFAULT_SOURCES = ['installer', 'customer', 'stock'] as const
export type ItemDefaultSource = (typeof ITEM_DEFAULT_SOURCES)[number]
export function isItemDefaultSource(v: unknown): v is ItemDefaultSource {
  return typeof v === 'string' && (ITEM_DEFAULT_SOURCES as readonly string[]).includes(v)
}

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
  /** The price book item's usual supplier / source (lib/job-sold-scope.ts reads them). */
  default_vendor_id?: string | null
  default_material_source?: string | null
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
 * What a supplier sees. An add-on's "Confirm before ordering" is a staff-only marker (nobody has said where it comes from yet) — on
 * a PO, its PDF and email, and the printed order sheet it is a plain "Order" line. Every supplier-facing builder maps lines through this.
 */
export function supplierFacing<T extends { key: string; status: string }>(line: T): T {
  return isAddOnLineKey(line.key) && line.status === 'confirm' ? { ...line, status: 'ready' } : line
}

/**
 * One order line per physical add-on, in proposal order. A line whose price book item has a usual supplier or source is "Order";
 * one with neither is "Confirm before ordering" until someone picks where it comes from on the job (`applyMaterialOrderOverrides`
 * moves it to "Order" once the line has its own pick) — it is never silently put on the roof supplier's order as settled. Key: `addon:<price book item id>` (stable across re-quotes, so a supplier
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
    const defaultVendorId = typeof item.default_vendor_id === 'string' && item.default_vendor_id ? item.default_vendor_id : null
    const defaultSource = !defaultVendorId && isItemDefaultSource(item.default_material_source) ? item.default_material_source : null
    out.push({
      key,
      label: cleanName(item.name)!,
      qty: addOnQuantityText(item),
      detail: 'Sold add-on',
      status: defaultVendorId || defaultSource ? 'ready' : 'confirm',
      note: null,
      addOn: { pricebookItemId: pb, category: cleanName(item.category), defaultVendorId, defaultSource },
    })
  }
  return out
}

/**
 * The trade an add-on line is ordered under: its price book category when that is one of the company's trades, else the job's trade.
 * (No guessing from the name: "Gutter apron" is a roof part. An item the gutter sub supplies says so with its usual source.)
 */
export function addOnTrade(item: { category: string | null }, trades: readonly Pick<OrgTrade, 'slug'>[], jobTrade: string): string {
  const c = (item.category ?? '').trim().toLowerCase()
  return c && trades.some((t) => t.slug === c) ? c : jobTrade
}

function words(text: string): string[] {
  return text
    .replace(/\([^)]*\)/g, ' ')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3)
    .map((w) => (w.endsWith('s') && w.length > 3 ? w.slice(0, -1) : w))
}

/**
 * Computed lines that a sold add-on also covers (an "Upgraded 25 Year Pipe Boots" add-on beside the computed Pipe boots line): every
 * word of the computed label (brackets dropped, plurals folded) appears in the add-on's name. Only add-ons that are not excluded
 * count. Returns computed key → the covering add-on's label.
 */
export function addOnOverlaps(items: ReadonlyArray<Pick<MaterialsOrderItem, 'key' | 'label'> & { isExcluded?: boolean }>): Map<string, string> {
  const out = new Map<string, string>()
  const addOns = items.filter((i) => isAddOnLineKey(i.key) && !i.isExcluded)
  if (addOns.length === 0) return out
  for (const line of items) {
    if (isAddOnLineKey(line.key)) continue
    const need = words(line.label)
    if (need.length === 0) continue
    const match = addOns.find((a) => {
      const have = new Set(words(a.label))
      return need.every((w) => have.has(w))
    })
    if (match) out.set(line.key, match.label)
  }
  return out
}

/**
 * A sold add-on replaces a computed line ONLY when its price book item says so ("Replaces this order line", stored in
 * orgs.settings.materialsOrder: price book item id → computed key; lib/materials-order-lines.ts). Nathan 2026-12-09: the upgraded
 * pipe boots add-on replaces Pipe boots. Never inferred from names — "Field shingles - garage roof" or "Lead pipe boot" must not
 * remove a whole computed line.
 *   - the add-on must be sold (an order line) and not excluded; excluding it brings the computed line back;
 *   - explicit ops overrides win: a computed line with its own override row (an edit, an exclude, "Use this instead") is left as set;
 *   - the replaced line is excluded (off every PO, PDF and the order sheet) and marked `replacedBy` with the add-on's label.
 * Runs after `applyMaterialOrderOverrides`, on the server list and the card alike.
 */
export function applyAddOnReplacements<T extends Pick<MaterialsOrderItem, 'key' | 'label' | 'qty' | 'addOn'> & { isExcluded: boolean; replacedBy?: string | null }>(
  items: T[],
  overrides: ReadonlyArray<{ item_key: string }>,
  replaces: Readonly<Record<string, string>> | null | undefined
): T[] {
  if (!replaces) return items
  const target = new Map<string, string>() // computed key → replacing add-on label
  for (const item of items) {
    const pb = item.addOn?.pricebookItemId
    if (!isAddOnLineKey(item.key) || item.isExcluded || !pb) continue
    const key = replaces[pb]
    if (key && !target.has(key)) target.set(key, item.label)
  }
  if (target.size === 0) return items
  const explicit = new Set(overrides.map((o) => o.item_key))
  return items.map((item) => {
    const by = isAddOnLineKey(item.key) ? undefined : target.get(item.key)
    if (!by || item.isExcluded || explicit.has(item.key)) return item
    return { ...item, isExcluded: true, qty: null, replacedBy: by }
  })
}

/**
 * Staff-only heads-up on a computed line that is still being ordered while a sold add-on looks like the same thing (same words, or
 * its price book item replaces this line but ops kept the line by hand): both are ordered. Never removes anything, never printed for
 * a supplier.
 */
export function addOnKeptBothNotes(
  items: ReadonlyArray<Pick<MaterialsOrderItem, 'key' | 'label' | 'addOn'> & { isExcluded?: boolean }>,
  replaces?: Readonly<Record<string, string>> | null
): Map<string, string> {
  const by = addOnOverlaps(items)
  for (const item of items) {
    const pb = item.addOn?.pricebookItemId
    const key = pb && replaces ? replaces[pb] : undefined
    if (key && isAddOnLineKey(item.key) && !item.isExcluded && !by.has(key)) by.set(key, item.label)
  }
  const out = new Map<string, string>()
  for (const [key, label] of Array.from(by.entries())) {
    const line = items.find((i) => i.key === key)
    if (!line || line.isExcluded) continue
    out.set(key, `Ordered as well as the add-on ${label}. Exclude this line if that is ordering it twice.`)
  }
  return out
}
