/**
 * Pricing a quote with optional items — THE one function (client-safe, pure), used by the customer page (live), the
 * server check at approval and the staff save. It adds no maths of its own: it picks which lines count and hands them to
 * `computeProposalTotals` (lib/proposal-pricing-visibility.ts → lib/sales-tax.ts), so a quote with no optional items
 * prices exactly as it always did.
 */
import { computeProposalTotals, type ProposalTaxLineItem } from '@/lib/proposal-pricing-visibility'
import { overridesOf, smallOrderCharges, type SmallOrder, type SmallOrderOverride } from '@/lib/price-list'
import type { TaxRateInput } from '@/lib/sales-tax'

export type QuoteLine = ProposalTaxLineItem & {
  id: string
  is_optional?: boolean | null
  optional_default_on?: boolean | null
  /** What the customer reads — part of the fingerprint so a rename or a quantity change after the page opened is not approved blind. */
  name?: string | null
  description?: string | null
  quantity?: number | null
  /** The price-book item the line came from; the small-order charge counts quantities by it. */
  pricebook_item_id?: string | null
  /** 'small_order' = an automatic charge (rebuilt from the price book, never typed). */
  auto_kind?: string | null
  /** Recurring line (lib/quotes/recurring.ts): tied to a service plan template, never part of the one-time price. */
  service_plan_template_id?: string | null
  /** Template id + version + start + weekday the customer relied on; part of the fingerprint. Set only on recurring lines. */
  recurring_key?: string | null
}

/** Small-order rules by price-book item id (what the customer page needs to re-work the charge for the lines they pick). */
export type SmallOrderRules = Record<string, { rule: SmallOrder; taxable: boolean | null; override?: SmallOrderOverride }>

export type QuoteTaxMode =
  /** `off` = the company switched sales tax off: no $0 or "exempt" row is shown (rates a sent quote kept still show). */
  | { kind: 'rates'; rates: readonly TaxRateInput[]; exempt: boolean; off?: true }
  | { kind: 'legacy'; percent: number; off?: true }

export function isOptionalLine(l: Pick<QuoteLine, 'is_optional'>): boolean {
  return l.is_optional === true
}

/**
 * Is this line part of the quote's STORED price? Every required line, and an optional one only when it starts ticked.
 * Staff views and documents that show a quote nobody has approved yet (the proposal PDF) use this whatever the company
 * switch says, so an unticked option never prints as sold. No optional lines (every roofing quote) = always true.
 */
export function isCountedLine(l: { is_optional?: boolean | null; optional_default_on?: boolean | null }): boolean {
  return l.is_optional !== true || l.optional_default_on === true
}

/** The optional lines that are ticked when nobody has chosen yet. */
export function defaultSelectedIds(lines: readonly QuoteLine[]): string[] {
  return lines.filter((l) => isOptionalLine(l) && l.optional_default_on === true).map((l) => l.id)
}

/** Lines that count toward the ONE-TIME price: every required line + the ticked optional ones. Recurring lines never do. Order is kept. */
export function includedLines<T extends QuoteLine>(lines: readonly T[], selectedOptionalIds: Iterable<string>): T[] {
  const picked = new Set(selectedOptionalIds)
  return lines.filter((l) => !l.service_plan_template_id && (!isOptionalLine(l) || picked.has(l.id)))
}

/**
 * THE $0 rule: no one-time total and nothing recurring to bill. The builder's save question, the send gate, "Mark as presented or sent"
 * and the customer's approval all ask this. A recurring-only quote (one-time total rightly $0) is never a $0 quote.
 */
export function nothingToCharge(oneTimeCents: number, recurringCents: number): boolean {
  return !(oneTimeCents > 0) && !(recurringCents > 0)
}

/** What a $0 quote is told when it does have something to sell, but only as options nobody has ticked. */
export const TICK_AN_OPTION = 'Check at least one option to start with.'

type PricedLine = Pick<QuoteLine, 'service_plan_template_id' | 'unit' | 'quantity' | 'unit_price' | 'line_total'>

/** Does any line, optional and recurring ones too, carry a price the customer could pay? (A discount or a percent alone does not.)
 * A line's own total counts too: a rate under half a cent is kept as 0 beside a total above it. */
export function hasPricedLine(lines: ReadonlyArray<PricedLine>): boolean {
  return lines.some((l) => (l.unit !== 'percent' && Number(l.line_total) > 0) || (Number(l.unit_price) > 0 && (!!l.service_plan_template_id || (l.unit !== 'percent' && Number(l.quantity) > 0))))
}

/**
 * May the customer SEE this quote's content (a different question from "may we send it", `zeroQuoteProblem`)? Judged by what the
 * lines and fees work out to, never by the saved total alone. Priced counted or recurring lines = show. Else a saved total above
 * $0, or no lines at all, is 'saving' (a save is between removing the lines and writing them back). Both $0: 'unpriced', unless
 * an option still carries a price for the customer to tick.
 */
export function nothingToShow(lines: ReadonlyArray<PricedLine & Pick<QuoteLine, 'is_optional' | 'optional_default_on'>>, savedTotal: number, workedOutCents: number): 'unpriced' | 'saving' | null {
  if (lines.length === 0) return 'saving'
  if (workedOutCents > 0 || hasPricedLine(lines.filter((l) => !!l.service_plan_template_id || isCountedLine(l)))) return null
  if (savedTotal > 0) return 'saving'
  return hasPricedLine(lines) ? null : 'unpriced'
}

/** The staff PDF's "Draft, not priced": the same rule, with the price worked out from the lines that count. No lines but a saved total (old quotes) prints as before. */
export function staffPdfUnpriced(lines: readonly QuoteLine[], savedTotal: number, discountPercent?: number | null, discountAmount?: number | null): boolean {
  if (lines.length === 0) return !(savedTotal > 0)
  const workedOut = priceQuote({ lines, selectedOptionalIds: defaultSelectedIds(lines), discountPercent, discountAmount, tax: { kind: 'legacy', percent: 0 } }).totalCents
  return nothingToShow(lines, savedTotal, workedOut) !== null
}

/** A line with a price that is only an option nobody has ticked. */
export function hasUntickedPricedOption(lines: ReadonlyArray<PricedLine & Pick<QuoteLine, 'is_optional' | 'optional_default_on'>>): boolean {
  return hasPricedLine(lines.filter((l) => !isCountedLine(l)))
}

export type QuotePrice = {
  subtotalCents: number
  discountCents: number
  taxCents: number
  totalCents: number
  taxableCents: number
  taxLines: Array<{ id: string | null; name: string; percent: number; amount_cents: number }>
  legacy: boolean
  exempt: boolean
  /** Each included line's own amount in cents, keyed by line id. */
  lineCents: Record<string, number>
  /** Automatic small-order charges that apply to THIS selection (already inside the totals above). */
  autoLines: Array<{ id: string; itemId: string; name: string; cents: number; taxable: boolean | null }>
}

export function priceQuote(input: {
  lines: readonly QuoteLine[]
  selectedOptionalIds: Iterable<string>
  discountPercent?: number | null
  discountAmount?: number | null
  tax: QuoteTaxMode
  /**
   * When given, the small-order charge follows what the customer APPROVES: stored automatic lines are set aside and the charge is
   * worked out again from the lines that count (required + ticked options), by the same smallOrderCharges the builder and the
   * server save use. Left out, stored lines are priced exactly as they always were.
   */
  smallOrderRules?: SmallOrderRules
}): QuotePrice {
  const rules = input.smallOrderRules && Object.keys(input.smallOrderRules).length > 0 ? input.smallOrderRules : null
  const base = rules ? input.lines.filter((l) => l.auto_kind !== 'small_order') : input.lines
  let inc: QuoteLine[] = includedLines(base, input.selectedOptionalIds)
  const autoLines: QuotePrice['autoLines'] = []
  if (rules) {
    const items = new Map(Object.entries(rules).map(([id, r]) => [id, { small_order: r.rule, is_taxable: r.taxable }]))
    for (const c of smallOrderCharges(inc.map((l) => ({ ...l, is_optional: false })), items, overridesOf(rules))) {
      const id = `auto:small_order:${c.itemId}`
      autoLines.push({ id, itemId: c.itemId, name: c.label, cents: Math.round(c.price * 100), taxable: c.taxable })
      inc = [...inc, { id, unit: 'each', unit_price: c.price, line_total: c.price, taxable: c.taxable, name: c.label, quantity: 1, auto_kind: 'small_order' }]
    }
  }
  const t = computeProposalTotals({
    items: inc,
    discountPercent: input.discountPercent,
    discountAmount: input.discountAmount,
    rates: input.tax.kind === 'rates' ? input.tax.rates : null,
    legacyRatePercent: input.tax.kind === 'legacy' ? input.tax.percent : 0,
    exempt: input.tax.kind === 'rates' ? input.tax.exempt : false,
  })
  const lineCents: Record<string, number> = {}
  inc.forEach((l, i) => {
    lineCents[l.id] = t.lineCents[i]
  })
  return {
    subtotalCents: t.subtotalCents,
    discountCents: t.discountCents,
    taxCents: t.taxCents,
    totalCents: t.totalCents,
    taxableCents: t.taxableCents,
    taxLines: t.taxLines,
    legacy: t.legacy,
    exempt: t.exempt,
    lineCents,
    autoLines,
  }
}

/**
 * A short fingerprint of everything the customer's number depends on. The page sends it back with the approval; the
 * server compares it with a fresh one, so a price changed by the office after the page was opened is never approved blind.
 * Pure string (FNV-1a), no crypto needed: it is a change detector, not a secret.
 */
export function quoteFingerprint(input: {
  lines: readonly QuoteLine[]
  discountPercent?: number | null
  discountAmount?: number | null
  tax: QuoteTaxMode
  deposit?: { mode: string; percent: number; fixedCents: number }
  terms?: string
  /** The scope text the customer reads. */
  scope?: string
  /** Left out (or empty) = the fingerprint of a quote with no small-order rules, unchanged. */
  smallOrderRules?: SmallOrderRules
},
/** The server passes a KEYED digest (`fingerprintOf`): the result goes to the browser and covers prices the browser may not see. */
digest: (body: string) => string = fnv1a
): string {
  const body = JSON.stringify({
    l: input.lines.map((l) => [l.id, Math.round((Number(l.line_total) || 0) * 100), Math.round((Number(l.unit_price) || 0) * 100), l.unit ?? '', l.price_type ?? '', l.taxable ?? null, l.is_optional === true, l.optional_default_on === true, l.name ?? '', l.description ?? '', l.quantity ?? null, ...(l.recurring_key ? [l.recurring_key] : [])]),
    dp: Number(input.discountPercent) || 0,
    da: Math.round((Number(input.discountAmount) || 0) * 100),
    t: input.tax.kind === 'legacy' ? ['legacy', input.tax.percent] : ['rates', input.tax.exempt, input.tax.rates.map((r) => [r.id ?? '', r.percent])],
    d: input.deposit ? [input.deposit.mode, input.deposit.percent, input.deposit.fixedCents] : null,
    tm: input.terms ?? '',
    sc: input.scope ?? '',
    ...(input.smallOrderRules && Object.keys(input.smallOrderRules).length > 0 ? { so: Object.entries(input.smallOrderRules).sort(([a], [b]) => a.localeCompare(b)).map(([id, r]) => [id, r.rule.belowQty, r.rule.price, r.rule.label, r.taxable, ...(r.override ? [r.override.price] : [])]), pq: input.lines.map((l) => [l.id, l.pricebook_item_id ?? null]) } : {}),
  })
  return digest(body)
}

function fnv1a(body: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < body.length; i++) {
    h ^= body.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}
