/**
 * Quote margin panel, overhead, sod waste and the distance trip rule (2026-12-16, Nathan: Precision Maintenance quotes in the proposal
 * builder instead of their own calculator). PURE: no database, no React. Money is integer cents everywhere.
 *
 * Company setting `orgs.settings.quoteMargin` (owners, Settings → Quotes → Margin and travel; ONE writer `/api/admin/quote-margin`
 * through mergeOrgSettings path ['quoteMargin']). Nothing stored = everything off: no panel, no waste box, no trip rule (the original company and every
 * existing company: the builder is unchanged).
 *
 * The panel is staff-only: the builder route sends it only to people who may see price-book costs (`canSeeFinancials`, the same gate
 * that strips cost columns). It is never stored, printed or shown on the customer's quote.
 */
import { readKitComponents, resolveLinePrice, type PriceableItem } from '@/lib/price-list'
import { proposalLineCents } from '@/lib/proposal-pricing-visibility'
import { isUuid } from '@/lib/uuid'


export const QUOTE_MARGIN_SETTINGS_KEY = 'quoteMargin'

export type QuoteMarginSettings = {
  /** Show the margin and break-even panel to people who may see costs. */
  panel: boolean
  /** Quick pricing Items step: service chips, summary tiles, one-tap packages and kits, Bill each / Our cost / Qty rows. */
  quickPricing: boolean
  /** Goal margin (percent of the sale). The calculator's default is 30. */
  targetPercent: number
  /** Company overhead added to every quote's cost in the panel (insurance, equipment, payroll taxes...). */
  overheadCents: number
  /** Default waste % when a quantity is worked out from square feet (sod). null = no waste box (the builder works as before). */
  sodWastePercent: number | null
  /** Travel rule: suggest the travel item when the job is this many miles or more from the company's office address. null = no rule. */
  tripMinMiles: number | null
  /** The price-book item the travel rule adds (its name and price are what the customer sees; the amount is edited on that item). */
  tripItemId: string | null
}

export const DEFAULT_QUOTE_MARGIN_SETTINGS: QuoteMarginSettings = {
  panel: false,
  quickPricing: false,
  targetPercent: 30,
  overheadCents: 0,
  sodWastePercent: null,
  tripMinMiles: null,
  tripItemId: null,
}

const MAX_TARGET = 90
const MAX_WASTE = 50
const MAX_MILES = 1000
const MAX_OVERHEAD_CENTS = 10_000_000 // $100,000

const finite = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** The stored setting, cleaned. Anything unreadable falls back to the default (off). */
export function readQuoteMarginSettings(orgSettings: unknown): QuoteMarginSettings {
  const raw = (orgSettings as Record<string, unknown> | null | undefined)?.[QUOTE_MARGIN_SETTINGS_KEY]
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_QUOTE_MARGIN_SETTINGS }
  const s = raw as Record<string, unknown>
  const target = finite(s.targetPercent)
  const overhead = finite(s.overheadCents)
  const waste = finite(s.sodWastePercent)
  const miles = finite(s.tripMinMiles)
  const tripItemId = isUuid(s.tripItemId) ? s.tripItemId : null
  return {
    panel: s.panel === true,
    quickPricing: s.quickPricing === true,
    targetPercent: target !== null && target >= 0 && target <= MAX_TARGET ? target : DEFAULT_QUOTE_MARGIN_SETTINGS.targetPercent,
    overheadCents: overhead !== null && overhead >= 0 && overhead <= MAX_OVERHEAD_CENTS ? Math.round(overhead) : 0,
    sodWastePercent: waste !== null && waste >= 0 && waste <= MAX_WASTE ? waste : null,
    // A rule needs both the distance and the item; half a rule is no rule (the screen never promises a charge it cannot add).
    tripMinMiles: miles !== null && miles >= 0 && miles <= MAX_MILES && tripItemId ? miles : null,
    tripItemId: miles !== null && miles >= 0 && miles <= MAX_MILES ? tripItemId : null,
  }
}

/**
 * An owner's save `{ quoteMargin: { panel?, quickPricing?, targetPercent?, overheadCents?, sodWastePercent?, tripMinMiles?, tripItemId? } }`.
 * `null` clears a value (waste box off, trip rule off). Unknown keys are refused.
 */
export function parseQuoteMarginPatch(body: unknown): { set: Record<string, unknown>; remove: string[] } | { error: string } {
  const p = (body as { quoteMargin?: unknown } | null)?.quoteMargin
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { error: 'Nothing to save' }
  const set: Record<string, unknown> = {}
  const remove: string[] = []
  for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
    if (k === 'panel' || k === 'quickPricing') {
      if (typeof v !== 'boolean') return { error: 'Must be on or off' }
      set[k] = v
    } else if (k === 'targetPercent') {
      const n = finite(v)
      if (n === null || n < 0 || n > MAX_TARGET) return { error: `Goal margin must be between 0 and ${MAX_TARGET}%` }
      set.targetPercent = Math.round(n * 100) / 100
    } else if (k === 'overheadCents') {
      const n = finite(v)
      if (n === null || n < 0 || n > MAX_OVERHEAD_CENTS) return { error: 'Overhead must be $0 or more' }
      set.overheadCents = Math.round(n)
    } else if (k === 'sodWastePercent') {
      if (v === null) { remove.push('sodWastePercent'); continue }
      const n = finite(v)
      if (n === null || n < 0 || n > MAX_WASTE) return { error: `Waste must be between 0 and ${MAX_WASTE}%` }
      set.sodWastePercent = Math.round(n * 100) / 100
    } else if (k === 'tripMinMiles') {
      if (v === null) { remove.push('tripMinMiles'); continue }
      const n = finite(v)
      if (n === null || n < 0 || n > MAX_MILES) return { error: `Miles must be between 0 and ${MAX_MILES}` }
      set.tripMinMiles = Math.round(n * 10) / 10
    } else if (k === 'tripItemId') {
      if (v === null) { remove.push('tripItemId'); continue }
      if (!isUuid(v)) return { error: 'Pick the trip charge from your price book' }
      set.tripItemId = v
    } else {
      return { error: `Unknown setting: ${k}` }
    }
  }
  if (Object.keys(set).length === 0 && remove.length === 0) return { error: 'Nothing to save' }
  return { set, remove }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Cost of a line
// ---------------------------------------------------------------------------------------------------------------------------------

/** The cost fields of a price-book item (present only for people who may see costs; stripped by stripPricebookCosts otherwise). */
export type CostedItem = {
  id: string
  cost_price?: number | string | null
  material_cost?: number | string | null
  labor_cost?: number | string | null
  components?: unknown
}

const cents = (v: unknown): number | null => {
  const n = finite(v)
  return n === null ? null : Math.round(n * 100)
}

/** One item's own cost in cents: cost_price when above 0, else material + labor when either is filled in. Blank is not zero: null. */
function ownCostCents(item: CostedItem): number | null {
  const total = cents(item.cost_price)
  if (total !== null && total > 0) return total
  const m = cents(item.material_cost)
  const l = cents(item.labor_cost)
  if (m === null && l === null) return total === 0 ? null : total
  return (m ?? 0) + (l ?? 0)
}

/**
 * Unit cost of a price-book item in cents. A kit with no cost of its own costs the sum of its parts (part cost x part qty, from the
 * same price list); if any part has no cost the kit has none (null), so the panel never shows a kit cheaper than it is.
 */
export function itemUnitCostCents(item: CostedItem, itemsById: ReadonlyMap<string, CostedItem>): number | null {
  const own = ownCostCents(item)
  if (own !== null) return own
  const parts = readKitComponents(item.components)
  if (parts.length === 0) return null
  let sum = 0
  for (const p of parts) {
    const part = itemsById.get(p.itemId)
    const c = part ? ownCostCents(part) : null
    if (c === null) return null
    sum += Math.round(c * p.qty)
  }
  return sum
}

export type MarginLine = {
  pricebook_item_id?: string | null
  quantity: number
  /** The server's automatic small-order charge: a fee with no cost of its own (counts as $0 cost, not as "no cost"). */
  auto_kind?: string | null
  unit?: string | null
  price_type?: string | null
  /** The line's own total in dollars, already on the quote (pre-tax). Read only to draw a section dial. */
  line_total?: number | null
  unit_price?: number | null
  /** The tapped price option, to find the line's list price (`linesBelowBook`). */
  price_option_key?: string | null
  /** Fallback section when the price-book item is not in the map (a typed line). */
  category?: string | null
}

/** Cost of the counted lines in cents, and how many lines have no cost (typed lines, items without a cost). */
export function linesCostCents(lines: readonly MarginLine[], itemsById: ReadonlyMap<string, CostedItem>): { costCents: number; uncosted: number } {
  let costCents = 0
  let uncosted = 0
  for (const l of lines) {
    if (l.auto_kind) continue
    if (l.unit === 'percent' || l.price_type === 'percentage') continue // a percent line is a price rule, not a thing we buy
    const item = l.pricebook_item_id ? itemsById.get(l.pricebook_item_id) : undefined
    const unit = item ? itemUnitCostCents(item, itemsById) : null
    if (unit === null) { uncosted += 1; continue }
    costCents += Math.round((Number(l.quantity) || 0) * unit)
  }
  return { costCents, uncosted }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Margin, break-even and the goal price (the calculator's rules, exactly)
// ---------------------------------------------------------------------------------------------------------------------------------

export type MarginStatus = 'empty' | 'below_cost' | 'below_target' | 'target_met'

export type QuoteMargin = {
  saleCents: number
  costCents: number
  profitCents: number
  /** Margin in basis points (profit / sale x 10,000, rounded); null when nothing is sold. */
  marginBp: number | null
  /** How much more the quote must charge to cover its cost (0 when it does). */
  breakEvenShortCents: number
  /** The lowest price that reaches the goal margin: ceil(cost x 10,000 / (10,000 - goal in basis points)). 0 when there is no cost. */
  targetPriceCents: number
  /** How much more the quote must charge to reach the goal (0 when it does). */
  targetShortCents: number
  status: MarginStatus
}

/** Margin math in integer cents. `costCents` already includes overhead. Goal percent 0-90. */
export function computeQuoteMargin(input: { saleCents: number; costCents: number; targetPercent: number }): QuoteMargin {
  const sale = Math.round(input.saleCents)
  const cost = Math.max(0, Math.round(input.costCents))
  const targetBp = Math.min(MAX_TARGET * 100, Math.max(0, Math.round(input.targetPercent * 100)))
  const profit = sale - cost
  const targetPrice = cost > 0 ? Math.ceil((cost * 10000) / (10000 - targetBp)) : 0
  const status: MarginStatus = sale <= 0 && cost === 0 ? 'empty' : sale < cost ? 'below_cost' : sale < targetPrice ? 'below_target' : 'target_met'
  return {
    saleCents: sale,
    costCents: cost,
    profitCents: profit,
    marginBp: sale > 0 ? Math.round((profit * 10000) / sale) : null,
    breakEvenShortCents: Math.max(0, cost - sale),
    targetPriceCents: targetPrice,
    targetShortCents: Math.max(0, targetPrice - sale),
    status,
  }
}

/** "73.0%" from basis points (one decimal, like the calculator's ring); a dash when there is no sale. */
export function formatMarginBp(bp: number | null): string {
  if (bp === null) return '—'
  return `${(bp / 100).toFixed(1)}%`
}

/**
 * Where a speedometer needle sits for a margin in basis points: 0% at the left, 100% at the right, anything over 100% stays at the right.
 * Display only: it does not change `computeQuoteMargin`.
 */
export function marginShare(marginBp: number | null): number {
  if (marginBp === null || marginBp <= 0) return 0
  return Math.min(1, marginBp / 10000)
}

/**
 * Whether a section's cost is known: `all` = every costed-kind line has a price-book cost; `some_missing` = some do not
 * (the margin shown is too high); `none` = no line has a cost, so there is no margin to show (blank is not zero).
 * Percent lines and the automatic small-order fee are not things we buy and do not count either way (`linesCostCents`).
 */
export type SectionCostState = 'all' | 'some_missing' | 'none'

export type SectionDial = {
  key: string
  label: string
  /** 0..1 of the margin percent (`marginShare`). The goal is a mark on the dial, not the end of the arc. null = no cost at all: nothing to point at. */
  share: number | null
  /** This section's margin, `formatMarginBp`; "No cost" when no line has a cost. */
  caption: string
  status: MarginStatus
  /** Lines in this section with no price-book cost (`linesCostCents`). */
  uncosted: number
  cost: SectionCostState
  /** This section's own line amounts in cents (what the dial's margin is measured on). */
  saleCents: number
  /** This section's margin in basis points (null = no sale); colors the dial near/below the goal. */
  marginBp: number | null
}

/** The caption for a section whose lines all lack a cost. */
export const NO_COST_CAPTION = 'No cost'

type DialItem = CostedItem & { adder_category?: string | null; category?: string | null }

/**
 * One dial per price-list section on the counted lines. Sale cents are `proposalLineCents` (the quote's own line
 * amounts, before the quote discount and before sales tax). Cost is `linesCostCents` on those same lines; a section whose
 * lines have no cost reads "No cost" (no needle), one with some missing says so (`cost`), never a made-up margin.
 * Overhead is NOT included: it stays on the quote totals. Lines with no `line_total` return [] so the bar can draw
 * the one quote dial from the totals it already has. A zero quantity is left out.
 */
export function quoteSectionDials(
  lines: readonly MarginLine[],
  itemsById: ReadonlyMap<string, CostedItem>,
  targetPercent: number,
  labelOf: (raw: string) => string = (s) => s,
): SectionDial[] {
  const active = lines.filter((l) => (Number(l.quantity) || 0) > 0 || !!l.auto_kind)
  if (!active.some((l) => l.line_total !== undefined && l.line_total !== null)) return []
  const cents = proposalLineCents(active)
  const groups = new Map<string, { label: string; indexes: number[] }>()
  active.forEach((line, i) => {
    const item = (line.pricebook_item_id ? itemsById.get(line.pricebook_item_id) : undefined) as DialItem | undefined
    const raw = (item?.adder_category || item?.category || line.category || 'Other').trim() || 'Other'
    const label = (labelOf(raw) || raw).trim() || raw
    const id = label.toLowerCase()
    const g = groups.get(id)
    if (g) g.indexes.push(i)
    else groups.set(id, { label, indexes: [i] })
  })
  const used = new Set<string>()
  return Array.from(groups.entries()).map(([id, g]) => {
    const groupLines = g.indexes.map((i) => active[i])
    const saleCents = g.indexes.reduce((sum, i) => sum + (cents[i] ?? 0), 0)
    const { costCents, uncosted } = linesCostCents(groupLines, itemsById)
    const m = computeQuoteMargin({ saleCents, costCents, targetPercent })
    let key = id.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section'
    while (used.has(key)) key = `${key}-2`
    used.add(key)
    // Lines that have (or should have) a cost: the same ones linesCostCents looks at.
    const costable = groupLines.filter((l) => !l.auto_kind && l.unit !== 'percent' && l.price_type !== 'percentage').length
    const cost: SectionCostState = uncosted === 0 ? 'all' : uncosted >= costable ? 'none' : 'some_missing'
    const dial: SectionDial = cost === 'none'
      ? { key, label: g.label, share: null, caption: NO_COST_CAPTION, status: m.status, uncosted, cost, saleCents, marginBp: m.marginBp }
      : { key, label: g.label, share: marginShare(m.marginBp), caption: formatMarginBp(m.marginBp), status: m.status, uncosted, cost, saleCents, marginBp: m.marginBp }
    return dial
  })
}

/**
 * How many counted lines carry a unit price below their price-book list price (the one price rule, `resolveLinePrice`: option,
 * quantity break or unit_price). Typed lines (no price-book item), percent lines and automatic fees are never "below book".
 * A line priced exactly at (or above) its list price never counts, so a quote built from the price book unchanged reads 0.
 */
export function linesBelowBook(lines: readonly MarginLine[], itemsById: ReadonlyMap<string, CostedItem>): number {
  let n = 0
  for (const line of lines) {
    if ((Number(line.quantity) || 0) <= 0 || line.auto_kind || line.unit === 'percent' || line.price_type === 'percentage') continue
    const item = line.pricebook_item_id ? (itemsById.get(line.pricebook_item_id) as (CostedItem & Partial<PriceableItem>) | undefined) : undefined
    if (!item || item.unit_price === undefined) continue
    const price = finite(line.unit_price)
    if (price === null) continue
    const r = resolveLinePrice({ item: { unit_price: item.unit_price ?? null, price_options: item.price_options, quantity_breaks: item.quantity_breaks }, optionKey: line.price_option_key ?? null, qty: line.quantity })
    if (!r.ok || !(r.line.listPrice > 0)) continue
    if (Math.round(price * 100) < Math.round(r.line.listPrice * 100)) n += 1
  }
  return n
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Trip rule
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * True when the job is AT LEAST `minMiles` from the company's office (owner decision 2026-12-16: 70 miles or more gets the travel
 * fee, for every builder and homeowner alike; replaces the calculator's "over 25 miles from Crawfordville"). Blank miles = unknown,
 * never due (the screen asks instead of guessing).
 */
export function tripChargeDue(miles: unknown, minMiles: number | null): boolean {
  if (minMiles === null) return false
  const m = finite(miles)
  return m !== null && m >= minMiles
}
