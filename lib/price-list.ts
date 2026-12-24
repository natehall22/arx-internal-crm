/**
 * Price lists, size options and "what does this line cost" — THE one place (pure, client-safe).
 *
 * - A company keeps one or more price lists (`pricebooks`). A customer may point at one (`customers.pricebook_id`, e.g.
 *   "Builder"), and so may a quote (`proposals.pricebook_id`) and a builder's development (`development_price_lists`: the
 *   builder's lots in one community). No pointer = the default list. `resolvePriceList` is the only rule for which list a
 *   quote, a lot's work or a lot-work invoice uses.
 * - An item may carry named size options (`pricebook_items.price_options`, e.g. Small lot $45 / Medium lot $60). The rep
 *   taps one; the line stores the option's name and price. No formulas: a price is a number somebody typed.
 * - `resolveLinePrice` is the only function that turns (item, chosen option, typed price) into a line's unit price. The
 *   quote builder, the server save and the hourly-billing rates all call it, so an item without options prices exactly
 *   as it always did (`unit_price`).
 *
 * The option shape (key, label, price) is the core of a service-plan `PricingTier` (lib/service-plans.ts) on purpose, but
 * it is NOT that type: tiers carry conditions and billing bases, and a quote must not depend on service plans.
 */

export const MAX_PRICE_OPTIONS = 12
const MAX_LABEL = 60
const MAX_PRICE = 1_000_000

export type PriceOption = { key: string; label: string; price: number }

const roundMoney = (n: number) => Math.round(n * 100) / 100

function moneyValue(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.replace(/[$,\s]/g, '')) : NaN
  return Number.isFinite(n) && n >= 0 && n <= MAX_PRICE ? roundMoney(n) : null
}

/** Lenient read of stored options: a bad row never crashes a screen. Order is kept. */
export function readPriceOptions(raw: unknown): PriceOption[] {
  if (!Array.isArray(raw)) return []
  const out: PriceOption[] = []
  for (const o of raw) {
    if (!o || typeof o !== 'object') continue
    const r = o as Record<string, unknown>
    const label = typeof r.label === 'string' ? r.label.trim().slice(0, MAX_LABEL) : ''
    const price = moneyValue(r.price)
    const key = typeof r.key === 'string' && r.key.trim() ? r.key.trim() : ''
    if (!label || price === null || !key || out.some((x) => x.key === key)) continue
    out.push({ key, label, price })
  }
  return out
}

/** A stable key for a new option (never changes when the label is edited, so an open quote keeps pointing at it). */
function newOptionKey(taken: ReadonlySet<string>): string {
  let i = taken.size + 1
  while (taken.has(`o${i}`)) i++
  return `o${i}`
}

/**
 * A save from the editor → clean options, or why not. Empty / missing = no options (null). Labels must be unique
 * (case-insensitive) so the rep never sees two identical buttons.
 */
export function cleanPriceOptions(raw: unknown): { ok: true; value: PriceOption[] | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null }
  if (!Array.isArray(raw)) return { ok: false, error: 'Options must be a list' }
  if (raw.length === 0) return { ok: true, value: null }
  if (raw.length > MAX_PRICE_OPTIONS) return { ok: false, error: `At most ${MAX_PRICE_OPTIONS} options` }
  const taken = new Set<string>()
  for (const o of raw) {
    const k = o && typeof o === 'object' ? (o as Record<string, unknown>).key : null
    if (typeof k === 'string' && k.trim()) taken.add(k.trim())
  }
  const seenKeys = new Set<string>()
  const seenLabels = new Set<string>()
  const out: PriceOption[] = []
  for (const o of raw) {
    const r = o && typeof o === 'object' ? (o as Record<string, unknown>) : {}
    const label = typeof r.label === 'string' ? r.label.trim() : ''
    if (!label) return { ok: false, error: 'Each option needs a name' }
    if (label.length > MAX_LABEL) return { ok: false, error: `“${label.slice(0, 20)}…” is too long (up to ${MAX_LABEL} characters)` }
    const price = moneyValue(r.price)
    if (price === null) return { ok: false, error: `Enter a price for “${label}”` }
    if (seenLabels.has(label.toLowerCase())) return { ok: false, error: `“${label}” is listed twice` }
    let key = typeof r.key === 'string' && r.key.trim() ? r.key.trim() : ''
    if (!key || seenKeys.has(key)) {
      key = newOptionKey(new Set([...Array.from(taken), ...Array.from(seenKeys)]))
    }
    seenKeys.add(key)
    seenLabels.add(label.toLowerCase())
    out.push({ key, label, price })
  }
  return { ok: true, value: out }
}

/** The lowest option price: what the item's own `unit_price` holds when it has options ("from $45"). */
export function optionsFloorPrice(options: readonly PriceOption[]): number {
  return options.length ? Math.min(...options.map((o) => o.price)) : 0
}

// ---------------------------------------------------------------------------------------------------------------------
// Which list
// ---------------------------------------------------------------------------------------------------------------------

export type PriceListRef = { id: string; name?: string; is_default?: boolean | null }

/**
 * Pure: the list a quote uses. The quote's own choice, else the lot's development list (a builder priced by community, e.g.
 * "D.R. Horton · Wesley Park"), else the customer's list, else the company default. A pointer to a list that is not in
 * `lists` (deleted, or another company's id) is ignored and the next rule applies, so a stale pointer can never price a quote
 * from the wrong place. No lists at all = `none` (the caller falls back to every item, as before).
 */
export function resolvePriceList(input: {
  quoteListId?: string | null
  /** The list set for the lot's development (`development_price_lists`), when the quote / lot work is for a lot. */
  developmentListId?: string | null
  customerListId?: string | null
  lists: readonly PriceListRef[]
}): { id: string | null; source: 'quote' | 'development' | 'customer' | 'default' | 'none' } {
  const has = (id: string | null | undefined): id is string => !!id && input.lists.some((l) => l.id === id)
  if (has(input.quoteListId)) return { id: input.quoteListId, source: 'quote' }
  if (has(input.developmentListId)) return { id: input.developmentListId, source: 'development' }
  if (has(input.customerListId)) return { id: input.customerListId, source: 'customer' }
  const def = input.lists.find((l) => l.is_default) ?? input.lists[0]
  return def ? { id: def.id, source: 'default' } : { id: null, source: 'none' }
}

/**
 * Pure: which items a quote may offer. One list (every company today, roofing included) = every item, exactly as before.
 * Several lists = only the chosen list's items.
 */
export function itemsForList<T extends { pricebook_id?: string | null }>(items: readonly T[], listCount: number, listId: string | null): T[] {
  if (listCount <= 1 || !listId) return [...items]
  return items.filter((i) => i.pricebook_id === listId)
}

// ---------------------------------------------------------------------------------------------------------------------
// What a line costs
// ---------------------------------------------------------------------------------------------------------------------

export type PriceableItem = { unit_price: number | string | null; price_options?: unknown; quantity_breaks?: unknown }

export type PricedLine = {
  unitPrice: number
  /** The tapped option (null when the item has none or the rep typed a price without choosing). */
  optionKey: string | null
  optionName: string | null
  /** That option's LIST price. `unitPrice` differs when the rep overrode it. */
  optionPrice: number | null
  /** The item's list price for this line (option price, quantity-break price, or unit_price). `unitPrice` differs when the rep overrode it. */
  listPrice: number
  /** The quantity break that set the list price (null = the item's own unit_price, or an option). */
  breakMinQty: number | null
  source: 'item' | 'option' | 'manual'
}

/**
 * Pure: the unit price of a quote line. THE one price rule: the builder (screen and server save), lot work, one-off invoices.
 *   no options, no breaks → the item's unit_price (qty is not read: every item priced before breaks existed prices as it did)
 *   quantity breaks (items without options only) → the highest break whose minQty is ≤ qty, else unit_price
 *   options             → the tapped option's price (an item with options needs one; nothing is guessed)
 *   typed price (manual) → that price wins, as it does today; the tapped option is still remembered
 */
export function resolveLinePrice(input: {
  item: PriceableItem
  optionKey?: string | null
  manualPrice?: number | null
  qty?: number | null
}): { ok: true; line: PricedLine } | { ok: false; error: 'choose_option' | 'unknown_option' } {
  const options = readPriceOptions(input.item.price_options)
  const itemPrice = roundMoney(Number(input.item.unit_price) || 0)
  const manual = input.manualPrice != null && Number.isFinite(Number(input.manualPrice)) && Number(input.manualPrice) >= 0 ? roundMoney(Number(input.manualPrice)) : null

  let option: PriceOption | null = null
  if (input.optionKey) {
    option = options.find((o) => o.key === input.optionKey) ?? null
    if (!option) return { ok: false, error: 'unknown_option' }
  } else if (options.length > 0 && manual === null) {
    return { ok: false, error: 'choose_option' }
  }

  const brk = !option && options.length === 0 ? breakFor(readQuantityBreaks(input.item.quantity_breaks), input.qty) : null
  const listPrice = option ? option.price : brk ? brk.price : itemPrice
  const unitPrice = manual !== null ? manual : listPrice
  return {
    ok: true,
    line: {
      unitPrice,
      optionKey: option?.key ?? null,
      optionName: option?.label ?? null,
      optionPrice: option?.price ?? null,
      listPrice,
      breakMinQty: brk?.minQty ?? null,
      source: manual !== null && manual !== listPrice ? 'manual' : option ? 'option' : 'item',
    },
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Item pricing rules (migration 202612030010): quantity breaks, small-order charge, coverage, labor hours, kits.
// Every column is nullable; null = the item prices exactly as it always did.
// ---------------------------------------------------------------------------------------------------------------------

export const MAX_QUANTITY_BREAKS = 6
export const MAX_KIT_COMPONENTS = 20

export type QuantityBreak = { minQty: number; price: number }

/** Lenient read of stored breaks: bad rows are dropped, order is ascending by minQty, a repeated minQty keeps the first. */
export function readQuantityBreaks(raw: unknown): QuantityBreak[] {
  if (!Array.isArray(raw)) return []
  const out: QuantityBreak[] = []
  for (const b of raw) {
    if (!b || typeof b !== 'object') continue
    const r = b as Record<string, unknown>
    const minQty = Number(r.minQty)
    const price = moneyValue(r.price)
    if (!Number.isFinite(minQty) || minQty <= 0 || minQty > 1_000_000 || price === null || out.some((x) => x.minQty === minQty)) continue
    out.push({ minQty, price })
  }
  return out.sort((a, b) => a.minQty - b.minQty).slice(0, MAX_QUANTITY_BREAKS)
}

/** The break that applies at `qty` (highest minQty ≤ qty); null when qty is missing, below the first break, or there are none. */
function breakFor(breaks: readonly QuantityBreak[], qty: number | null | undefined): QuantityBreak | null {
  const q = Number(qty)
  if (!breaks.length || !Number.isFinite(q) || q <= 0) return null
  let hit: QuantityBreak | null = null
  for (const b of breaks) if (b.minQty <= q) hit = b
  return hit
}

/** Plain words for the break list, "10+ pallets $195 · 50+ $180", for the rep and the editor. */
export function describeQuantityBreaks(breaks: readonly QuantityBreak[], unit?: string | null): string {
  return breaks.map((b, i) => `${b.minQty}+${i === 0 && unit ? ` ${unitLabel(unit)}` : ''} $${b.price.toLocaleString(undefined, { maximumFractionDigits: 2 })}`).join(' · ')
}

/** A save from the editor → clean breaks, or why not. Empty / missing = none (null). Ascending, no repeats, at most 6, not with size options. */
export function cleanQuantityBreaks(raw: unknown, hasOptions: boolean): { ok: true; value: QuantityBreak[] | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null }
  if (!Array.isArray(raw)) return { ok: false, error: 'Quantity breaks must be a list' }
  if (raw.length === 0) return { ok: true, value: null }
  if (hasOptions) return { ok: false, error: 'An item with sizes cannot also have quantity breaks. Use one or the other.' }
  if (raw.length > MAX_QUANTITY_BREAKS) return { ok: false, error: `At most ${MAX_QUANTITY_BREAKS} quantity breaks` }
  const out: QuantityBreak[] = []
  for (const b of raw) {
    const r = b && typeof b === 'object' ? (b as Record<string, unknown>) : {}
    const minQty = typeof r.minQty === 'number' ? r.minQty : typeof r.minQty === 'string' && r.minQty.trim() ? Number(r.minQty) : NaN
    const price = moneyValue(r.price)
    if (!Number.isFinite(minQty) || minQty <= 0 || minQty > 1_000_000) return { ok: false, error: 'Each quantity break needs a quantity above zero' }
    if (price === null) return { ok: false, error: `Enter a price for ${minQty}+` }
    if (out.length && minQty <= out[out.length - 1].minQty) return { ok: false, error: 'Quantity breaks must go up: each one starts at a higher quantity than the one before' }
    out.push({ minQty, price })
  }
  return { ok: true, value: out }
}

export type SmallOrder = { belowQty: number; price: number; label: string }
export const DEFAULT_SMALL_ORDER_LABEL = 'Small order charge'

export function readSmallOrder(raw: unknown): SmallOrder | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const belowQty = Number(r.belowQty)
  const price = moneyValue(r.price)
  if (!Number.isFinite(belowQty) || belowQty <= 0 || belowQty > 1_000_000 || price === null || price <= 0) return null
  const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, MAX_LABEL) : DEFAULT_SMALL_ORDER_LABEL
  return { belowQty, price, label }
}

export function cleanSmallOrder(raw: unknown): { ok: true; value: SmallOrder | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null }
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'The small order charge is not valid' }
  const r = raw as Record<string, unknown>
  const empty = (r.belowQty === '' || r.belowQty == null) && (r.price === '' || r.price == null)
  if (empty) return { ok: true, value: null }
  const belowQty = typeof r.belowQty === 'number' ? r.belowQty : typeof r.belowQty === 'string' && r.belowQty.trim() ? Number(r.belowQty) : NaN
  const price = moneyValue(r.price)
  if (!Number.isFinite(belowQty) || belowQty <= 0 || belowQty > 1_000_000) return { ok: false, error: 'Small order charge: enter the quantity it applies below' }
  if (price === null || price <= 0) return { ok: false, error: 'Small order charge: enter the charge amount' }
  if (typeof r.label === 'string' && r.label.trim().length > MAX_LABEL) return { ok: false, error: `The small order name is too long (up to ${MAX_LABEL} characters)` }
  const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim() : DEFAULT_SMALL_ORDER_LABEL
  return { ok: true, value: { belowQty, price, label } }
}

/** Sq ft one unit covers (sod: 475 per pallet) or labor hours per unit: a positive number, or none. */
export function cleanPositiveNumber(raw: unknown, what: string, max: number, opts: { allowZero?: boolean } = {}): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null }
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.replace(/[,\s]/g, '')) : NaN
  if (!Number.isFinite(n) || n < 0 || n > max || (n === 0 && !opts.allowZero)) return { ok: false, error: `${what} must be a number above zero` }
  return { ok: true, value: Math.round(n * 1_000_000) / 1_000_000 }
}

export type KitComponent = { itemId: string; qty: number }

export function readKitComponents(raw: unknown): KitComponent[] {
  if (!Array.isArray(raw)) return []
  const out: KitComponent[] = []
  for (const c of raw) {
    const r = c && typeof c === 'object' ? (c as Record<string, unknown>) : {}
    const qty = Number(r.qty)
    if (typeof r.itemId !== 'string' || !r.itemId || !Number.isFinite(qty) || qty <= 0 || out.some((x) => x.itemId === r.itemId)) continue
    out.push({ itemId: r.itemId, qty })
  }
  return out.slice(0, MAX_KIT_COMPONENTS)
}

/** Shape check only (the server also checks every item is this company's, is not the kit itself and is not a kit). */
export function cleanKitComponents(raw: unknown): { ok: true; value: KitComponent[] | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null }
  if (!Array.isArray(raw)) return { ok: false, error: 'Kit items must be a list' }
  if (raw.length === 0) return { ok: true, value: null }
  if (raw.length > MAX_KIT_COMPONENTS) return { ok: false, error: `At most ${MAX_KIT_COMPONENTS} items in a kit` }
  const out: KitComponent[] = []
  for (const c of raw) {
    const r = c && typeof c === 'object' ? (c as Record<string, unknown>) : {}
    const qty = typeof r.qty === 'number' ? r.qty : typeof r.qty === 'string' && r.qty.trim() ? Number(r.qty) : NaN
    if (typeof r.itemId !== 'string' || !r.itemId) return { ok: false, error: 'Pick an item for every kit row' }
    if (!Number.isFinite(qty) || qty <= 0 || qty > 100_000) return { ok: false, error: 'Every kit item needs a quantity above zero' }
    if (out.some((x) => x.itemId === r.itemId)) return { ok: false, error: 'An item is listed twice in the kit' }
    out.push({ itemId: r.itemId, qty })
  }
  return { ok: true, value: out }
}

/**
 * Whole units needed to cover an area: sod at 475 sq ft a pallet, 4,200 sq ft → 9 pallets (rounded up, never 0 for a real area).
 * `wastePercent` (company default, editable per line; lib/quote-margin.ts) is added to the area BEFORE rounding up:
 * 4,200 sq ft + 10% = 4,620 → 10 pallets. Null when there is no coverage rule or no area.
 */
export function unitsForArea(sqft: unknown, coverageSqft: unknown, wastePercent: unknown = 0): number | null {
  const area = Number(sqft)
  const per = Number(coverageSqft)
  if (!Number.isFinite(area) || area <= 0 || !Number.isFinite(per) || per <= 0) return null
  const w = Number(wastePercent)
  const waste = Number.isFinite(w) && w > 0 ? w : 0
  const adjusted = waste > 0 ? (area * (100 + waste)) / 100 : area
  return Math.max(1, Math.ceil(Number((adjusted / per).toFixed(6))))
}

/** A per-quote edit of a small-order charge: the amount this quote charges instead of the price book's, and why (the price lock asks for it). */
export type SmallOrderOverride = { price: number; reason: string | null }
export type SmallOrderOverrides = Record<string, SmallOrderOverride>
/** `price` is what the quote CHARGES; `listPrice` is the price book's own amount (the default the owner set). They differ only when the quote edited it. */
export type SmallOrderCharge = { itemId: string; label: string; price: number; listPrice: number; reason: string | null; taxable: boolean | null; belowQty: number; qty: number }

/** One edit as typed or stored: a money amount of zero or more (zero waives the charge) and an optional reason. Anything else is no edit. */
export function readSmallOrderOverride(raw: unknown): SmallOrderOverride | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const price = typeof r.price === 'number' || typeof r.price === 'string' ? moneyValue(r.price) : null
  if (price === null || price < 0 || price > 10_000_000) return null
  const reason = typeof r.reason === 'string' && r.reason.trim() ? r.reason.trim().slice(0, 300) : null
  return { price, reason }
}
type ChargeLine = { pricebook_item_id?: unknown; quantity?: unknown; is_optional?: unknown; optional_default_on?: unknown; auto_kind?: unknown; service_plan_template_id?: unknown; unit?: unknown }

/**
 * Pure: the small-order charges a quote (or a lot) owes. One per item that has the rule and whose TOTAL quantity across the lines
 * is above zero but below `belowQty` ("1–9 pallets: $75 once"). Options that do not start ticked, recurring plan lines
 * and earlier automatic charges are not counted (the same rule as the stored total). The browser shows these and the server stamps them (never taken from the browser).
 */
export function smallOrderCharges(lines: readonly ChargeLine[], items: ReadonlyMap<string, { small_order?: unknown; is_taxable?: boolean | null }>, overrides?: SmallOrderOverrides): SmallOrderCharge[] {
  const qtyByItem = new Map<string, number>()
  for (const l of lines) {
    // The SAME counted rule as the stored total (lib/quotes/pricing.ts isCountedLine): required lines and options that start ticked. A caller pricing a customer's choice passes only the lines they picked.
    if (l.unit === 'percent') continue // a percentage line has no quantity to count
    if (l.auto_kind || (l.is_optional === true && l.optional_default_on !== true) || l.service_plan_template_id) continue
    const id = typeof l.pricebook_item_id === 'string' ? l.pricebook_item_id : null
    const q = Number(l.quantity)
    if (!id || !Number.isFinite(q) || q <= 0) continue
    qtyByItem.set(id, (qtyByItem.get(id) ?? 0) + q)
  }
  const out: SmallOrderCharge[] = []
  qtyByItem.forEach((qty, itemId) => {
    const item = items.get(itemId)
    const rule = item ? readSmallOrder(item.small_order) : null
    const ov = overrides?.[itemId]
    // An edit equal to the price book's amount is no edit.
    const edit = ov && Math.round(ov.price * 100) !== Math.round((rule?.price ?? 0) * 100) ? ov : null
    if (item && rule && qty < rule.belowQty) out.push({ itemId, label: rule.label, price: edit ? edit.price : rule.price, listPrice: rule.price, reason: edit ? edit.reason : null, taxable: typeof item.is_taxable === 'boolean' ? item.is_taxable : null, belowQty: rule.belowQty, qty })
  })
  return out
}

export type FrozenSmallOrderRules = Record<string, { rule: SmallOrder; taxable: boolean | null; /** This quote's own amount for the charge (frozen with it); absent = the price book's. */ override?: SmallOrderOverride }>

/**
 * The small-order rule of every price-book item a saved quote uses, copied onto the quote when the builder saves it. From then on the
 * customer page, the fingerprint and the approval read ONLY this copy: a later price-book edit never changes a quote that was saved or sent.
 * Items with no rule are left out. An empty result means "no rules" (stored as null).
 */
export function freezeSmallOrderRules(lines: readonly { pricebook_item_id?: unknown; unit?: unknown; auto_kind?: unknown }[], items: ReadonlyMap<string, { small_order?: unknown; is_taxable?: boolean | null }>, overrides?: SmallOrderOverrides): FrozenSmallOrderRules {
  const out: FrozenSmallOrderRules = {}
  for (const l of lines) {
    const id = typeof l.pricebook_item_id === 'string' ? l.pricebook_item_id : null
    if (!id || l.auto_kind || l.unit === 'percent' || out[id]) continue
    const item = items.get(id)
    const rule = item ? readSmallOrder(item.small_order) : null
    if (item && rule) {
      const ov = overrides?.[id]
      out[id] = { rule, taxable: typeof item.is_taxable === 'boolean' ? item.is_taxable : null, ...(ov && Math.round(ov.price * 100) !== Math.round(rule.price * 100) ? { override: ov } : {}) }
    }
  }
  return out
}

/** The frozen copy as stored (`proposals.small_order_rules`); anything malformed reads as no rule for that item. */
export function readFrozenSmallOrderRules(raw: unknown): FrozenSmallOrderRules {
  const out: FrozenSmallOrderRules = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue
    const rule = readSmallOrder((v as Record<string, unknown>).rule)
    const t = (v as Record<string, unknown>).taxable
    const ov = readSmallOrderOverride((v as Record<string, unknown>).override)
    if (rule) out[id] = { rule, taxable: typeof t === 'boolean' ? t : null, ...(ov ? { override: ov } : {}) }
  }
  return out
}

/** The edits a frozen copy carries, by item. */
export function overridesOf(rules: FrozenSmallOrderRules): SmallOrderOverrides {
  const out: SmallOrderOverrides = {}
  for (const [id, r] of Object.entries(rules)) if (r.override) out[id] = r.override
  return out
}

/** The quote line a small-order charge is stored as (the server's row; `auto_kind` marks it so a re-save rebuilds it). */
export function smallOrderQuoteLine(c: SmallOrderCharge, opts: { withList?: boolean } = {}) {
  const edited = Math.round(c.price * 100) !== Math.round(c.listPrice * 100)
  return {
    // The price book's amount and the reason are written only when this quote changed the charge AND the price lock is on (the columns exist then).
    ...(edited && opts.withList ? { list_price: c.listPrice, price_reason: c.reason } : {}),
    pricebook_item_id: null,
    category: 'Charges',
    name: c.label,
    description: '',
    unit: 'each',
    quantity: 1,
    unit_price: c.price,
    line_total: c.price,
    is_adder: false,
    show_to_customer: true,
    price_type: 'fixed' as const,
    taxable: c.taxable,
    auto_kind: 'small_order' as const,
  }
}

/** A catalog item (cents) at a quantity: what the New invoice sheet and the lot card show before the server prices the line. */
export function catalogUnitCents(item: { unitPriceCents: number | null; options: ReadonlyArray<{ key: string; priceCents: number | null }>; breaks?: readonly QuantityBreak[] }, optionKey: string | null | undefined, qty: number): number | null {
  const opt = optionKey ? item.options.find((o) => o.key === optionKey) : undefined
  if (opt) return opt.priceCents
  if (item.options.length === 0 && item.breaks?.length) {
    const b = breakFor(item.breaks, qty)
    if (b) return Math.round(b.price * 100)
  }
  return item.unitPriceCents
}

/** "Standard yard mowing (Medium lot)" — the name a quote line shows, so every document that prints the name prints the size. */
export function lineNameWithOption(name: string, optionName: string | null | undefined): string {
  const o = (optionName ?? '').trim()
  return o ? `${name} (${o})` : name
}

type LineWithOption = Record<string, unknown> & { pricebook_item_id?: unknown; price_option_key?: unknown }

/**
 * Pure: make the stored option fields on a save come from the price book, not from the browser. A line that names an
 * item and one of its options gets that option's name and list price; anything else (no item, item gone, option gone)
 * gets none, and the line's name is rebuilt as `item name (option)` from the price book. The typed unit price is left
 * alone — overriding a price is allowed, as it always was.
 */
export function stampPriceOptions<T extends LineWithOption>(
  lines: readonly T[],
  itemsById: ReadonlyMap<string, { name?: string | null; price_options?: unknown }>
): Array<T & { price_option_key?: string; price_option_name?: string; price_option_price?: number }> {
  return lines.map((l) => {
    const { price_option_key: key, ...rest } = l
    const itemId = typeof l.pricebook_item_id === 'string' ? l.pricebook_item_id : null
    const item = itemId ? itemsById.get(itemId) : undefined
    const option = item && typeof key === 'string' ? readPriceOptions(item.price_options).find((o) => o.key === key) : undefined
    const { price_option_name: _n, price_option_price: _p, ...clean } = rest as Record<string, unknown>
    // The size on the line's name is the server's: item name + the stamped option, whatever name the browser sent. The typed
    // unit price is left alone (an override of the option's list price is allowed; price_option_price keeps the list price).
    const named = option && item?.name ? { name: lineNameWithOption(item.name, option.label) } : {}
    return (option ? { ...clean, ...named, price_option_key: option.key, price_option_name: option.label, price_option_price: option.price } : clean) as T & {
      price_option_key?: string
      price_option_name?: string
      price_option_price?: number
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// Units: THE one list and the one set of words (the builder, the add-on editor, the importer and the profiles read these)
// ---------------------------------------------------------------------------------------------------------------------

/** Service units from migration 202611100090. */
export const PROFILE_ONLY_UNITS: readonly string[] = ['visit', 'month', 'hour']
/** Price-sheet units from migration 202611220030 (NOT applied until the office's migration run). */
export const PRICE_SHEET_UNITS: readonly string[] = ['package', 'pallet', 'lot', 'home', 'load', 'service']
/** Land units from migration 202611300200: per acre (mowing, clearing, seeding) and per yard = cubic yard, as dirt and fill are sold (dirt, fill, grading). */
export const LAND_UNITS: readonly string[] = ['acre', 'yard']
/** Every unit a fixed-price item may be saved in, besides the roofing-only ones the roofing profile lists itself. */
export const IMPORTABLE_UNITS: readonly string[] = ['each', 'job', 'lf', 'per_sqft', ...PROFILE_ONLY_UNITS, ...PRICE_SHEET_UNITS, ...LAND_UNITS]
/** Which migration adds a service unit (for the "needs a database update" message). */
export const SERVICE_UNIT_MIGRATION: Readonly<Record<string, string>> = {
  ...Object.fromEntries(PROFILE_ONLY_UNITS.map((u) => [u, '202611100090'])),
  ...Object.fromEntries(PRICE_SHEET_UNITS.map((u) => [u, '202611220030'])),
  ...Object.fromEntries(LAND_UNITS.map((u) => [u, '202611300200'])),
}

const unitKey = (u?: string | null) => (u || '').trim().toLowerCase()

/** Service units: singular after "per" ("per pallet"), plural after a quantity ("3 pallets"). Derived from the two lists above. */
const SERVICE_UNIT_PLURAL: Record<string, string> = Object.fromEntries([...PROFILE_ONLY_UNITS, ...PRICE_SHEET_UNITS, ...LAND_UNITS].map((u) => [u, `${u}s`]))

/** Units where the rep types how many (the builder opens its quantity box). Roofing's own list is kept exactly. */
const QUANTITY_UNITS = new Set<string>([
  'each', 'sheet', 'sheets', 'bundle', 'bundles', 'roll', 'rolls', 'piece', 'pieces', 'unit', 'units', 'lf', 'linear foot', 'linear feet', 'per_sqft',
  'hours',
  ...PROFILE_ONLY_UNITS, 'visits', 'months',
  ...PRICE_SHEET_UNITS,
  ...LAND_UNITS,
])
/** Units that are measured, not counted: lengths, areas, volumes and hours (12.4 lf, 0.5 acres). They keep the decimal; each / bundle / sheet / job stay whole. */
const HALF_STEP_UNITS = new Set<string>([...LAND_UNITS, 'hour', 'hours'])
const FRACTION_UNITS = new Set<string>([...Array.from(HALF_STEP_UNITS), 'lf', 'linear foot', 'linear feet', 'per_sqft', 'sqft', 'sq ft', 'sf', 'square', 'squares', 'sq'])
export function unitAllowsFraction(unit?: string | null): boolean {
  return FRACTION_UNITS.has(unitKey(unit))
}
/** The quantity a line gets when someone types `n`, adding or editing: counted units are whole, at least one. A unit we don't know (typed by hand: "ton") is left as typed. */
export function quantityForUnit(unit: string | null | undefined, n: number): number {
  const counted = !unitAllowsFraction(unit) && (unitNeedsQuantity(unit) || unitKey(unit) === 'job')
  return counted && n > 0 ? Math.max(1, Math.round(n)) : n
}
/** What one tap of + or − moves. */
export function unitStep(unit?: string | null): number {
  return HALF_STEP_UNITS.has(unitKey(unit)) ? 0.5 : 1
}
/** One tap of −: never below one step, and never up. */
export function stepDown(unit: string | null | undefined, q: number): number {
  return Math.min(q, Math.max(unitStep(unit), Math.round((q - unitStep(unit)) * 100) / 100))
}
export function unitNeedsQuantity(unit?: string | null): boolean {
  return QUANTITY_UNITS.has(unitKey(unit))
}

/**
 * The word for a quantity of this unit ("3 pallets", "How many loads do you need?"). The old units keep the builder's
 * original words exactly (parity-tested); only the service units are new.
 */
export function unitLabel(unit: string): string {
  const u = unitKey(unit)
  if (SERVICE_UNIT_PLURAL[u]) return SERVICE_UNIT_PLURAL[u]
  switch (u) {
    case 'per_sqft':
    case 'sqft':
    case 'sq ft':
    case 'sf':
      return 'sq ft'
    case 'square':
    case 'sq':
    case 'squares':
      return 'squares'
    case 'lf':
      return 'linear ft'
    case 'each':
      return 'each'
    case 'job':
      return 'job'
    case 'watt':
      return 'watts'
    case 'bundle':
      return 'bundles'
    case 'roll':
      return 'rolls'
    case 'sheet':
      return 'sheets'
    case 'percent':
      return '% of total'
    default:
      return unit || 'units'
  }
}

/** A customer-facing quantity: "0.5 acres", "12 yards", "3 pallets"; '' for one, none or zero; no word for "each". The quote page and its PDF both use it. */
export function quantityWithUnit(q: number | null | undefined, unit: string | null | undefined): string {
  if (q == null || q === 1 || !(q > 0)) return ''
  const u = (unit || '').trim()
  return u && unitKey(u) !== 'each' ? `${q} ${unitLabel(u)}` : `${q}`
}

/** The old units whose usual label is a plural: after "per" they are singular ("per square"). */
const PER_SINGULAR: Record<string, string> = { square: 'square', sq: 'square', squares: 'square', bundle: 'bundle', bundles: 'bundle', roll: 'roll', rolls: 'roll', sheet: 'sheet', sheets: 'sheet', watt: 'watt', watts: 'watt' }

/** The word after "per": singular ("per pallet", "per square"), else the usual label. */
export function perUnitLabel(unit: string): string {
  const u = unitKey(unit)
  return PER_SINGULAR[u] ?? (SERVICE_UNIT_PLURAL[u] ? u : unitLabel(unit))
}

/** What follows a price: "per square", and just "each" for single items. */
export function perUnitPhrase(unit: string): string {
  return unitKey(unit) === 'each' ? 'each' : `per ${perUnitLabel(unit)}`
}

/** The unit as the add-on editor's tables and labels show it (stored value may be `per_sqft`, etc.). */
export function unitLabelForDisplay(unit: string): string {
  switch (unit) {
    case 'per_sqft':
      return 'sq ft'
    case 'sqft':
      return 'sq ft (roof auto)'
    default:
      return unit
  }
}

/**
 * Pure: a price differing from the list needs permission AND a reason. Returns the sentence, or null when fine.
 * ONE rule for lot work (lib/lot-work-db.ts) and quotes (lib/quote-pricing.ts); a quote caller always has `mayChangePrice` true
 * (the band, not this rule, decides whether a rep's price needs an owner).
 */
export function priceChangeRefusal(a: { listCents: number; priceCents: number | null | undefined; mayChangePrice: boolean; reason: string | null | undefined }): string | null {
  if (a.priceCents == null || a.priceCents === a.listCents) return null
  if (!a.mayChangePrice) return 'Changing a price needs billing access. Ask the office.'
  if (!(a.reason ?? '').trim()) return 'Say why the price is different from the price list'
  return null
}

/**
 * Lines priced on one price list, moved to another (Scratch pad → Save as quote for a builder with its own list): each price-book line
 * takes the item OF THE SAME NAME on the new list (trimmed, case ignored) at that item's price for the line's quantity (size option by
 * the same option name). A line with no same-name item, or whose size option is missing there, is kept as it was and flagged
 * `unmatched` so the screen can say so. Typed lines (no item) and automatic charges are left alone (the charges are rebuilt from the
 * new list's rules). Pure.
 */
export function moveLinesToList<L extends { pricebook_item_id?: string | null; name: string; quantity: number; unit_price: number; line_total?: number; auto_kind?: string | null; price_option_key?: string | null; price_option_name?: string | null }>(
  lines: readonly L[],
  newItems: ReadonlyArray<{ id: string; name: string; unit_price: number; price_options?: unknown; quantity_breaks?: unknown }>,
  oldItemName: (itemId: string) => string | null
): { lines: Array<L & { list_unmatched?: boolean }>; moved: number; unmatched: string[] } {
  const key = (n: string) => n.trim().toLowerCase()
  const byName = new Map(newItems.map((i) => [key(i.name), i] as const))
  const unmatched: string[] = []
  let moved = 0
  const out = lines.map((l) => {
    if (!l.pricebook_item_id || l.auto_kind) return { ...l }
    const baseName = oldItemName(l.pricebook_item_id) ?? l.name
    const item = byName.get(key(baseName))
    if (!item) { unmatched.push(l.name); return { ...l, list_unmatched: true } }
    const option = l.price_option_name ? readPriceOptions(item.price_options).find((o) => key(o.label) === key(l.price_option_name ?? '')) : null
    if (l.price_option_name && !option) { unmatched.push(l.name); return { ...l, list_unmatched: true } }
    const priced = resolveLinePrice({ item: { unit_price: item.unit_price, price_options: item.price_options, quantity_breaks: item.quantity_breaks }, optionKey: option?.key ?? null, qty: Number(l.quantity) })
    if (!priced.ok) { unmatched.push(l.name); return { ...l, list_unmatched: true } }
    moved += 1
    const unit = priced.line.unitPrice
    return { ...l, pricebook_item_id: item.id, name: lineNameWithOption(item.name, option?.label ?? null), unit_price: unit, line_total: Math.round(unit * Number(l.quantity) * 100) / 100, ...(option ? { price_option_key: option.key, price_option_name: option.label } : {}), list_unmatched: false }
  })
  return { lines: out, moved, unmatched }
}
