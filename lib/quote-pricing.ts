/**
 * Price lock, discount band and approval for quotes (pure, client-safe). The database side is lib/quote-pricing-db.ts.
 *
 * Stored at `orgs.settings.quotePricing`, written ONLY by `/api/admin/quote-pricing` (owners) through mergeOrgSettings path
 * ['quotePricing']. NOTHING STORED = lock OFF = quotes save exactly as they always did. Owners turn it on per company.
 *
 * The rule (Nathan, 2026-12-01): a rep quotes at list, or within the owner's band measured on the WHOLE quote (list total vs quoted
 * total after any discount). Past the band the quote needs an owner's OK before it can go out. An owner may price anything, but needs
 * a reason, and every price change is logged. An approval is tied to the quote's content (the fingerprint, server side in
 * lib/quote-pricing-db.ts): any later change voids it. The send gate recomputes everything from the STORED lines every time.
 */
import { priceChangeRefusal } from '@/lib/price-list'
import { priceQuote, type QuoteLine } from '@/lib/quotes/pricing'

export const QUOTE_PRICING_SETTINGS_KEY = 'quotePricing'
export const BAND_RANGE = { min: 0, max: 20 } as const

export type QuotePricingSettings = {
  /** Reps must quote at the price book price or inside the band; beyond it an owner approves. OFF until an owner turns it on. */
  lockPrices: boolean
  /** How far below the price book the WHOLE quote may go for a rep, in percent (0–20). */
  repBandPercent: number
  /** Whether a rep may add a line that is not from the price book without approval. */
  repTypedLines: boolean
}

export const DEFAULT_QUOTE_PRICING: Readonly<QuotePricingSettings> = Object.freeze({ lockPrices: false, repBandPercent: 5, repTypedLines: false })

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** Stored (whole settings or the key itself) → settings; anything invalid reads as its default. Nothing stored = lock off. */
export function readQuotePricing(stored: unknown): QuotePricingSettings {
  const whole = obj(stored)
  const s = QUOTE_PRICING_SETTINGS_KEY in whole ? obj(whole[QUOTE_PRICING_SETTINGS_KEY]) : whole
  const band = Number(s.repBandPercent)
  return {
    lockPrices: s.lockPrices === true,
    repBandPercent: Number.isFinite(band) && band >= BAND_RANGE.min && band <= BAND_RANGE.max ? band : DEFAULT_QUOTE_PRICING.repBandPercent,
    repTypedLines: s.repTypedLines === true,
  }
}

/** A settings patch from the owner screen: only the keys sent, each checked. */
export function parseQuotePricingPatch(body: unknown): { set: Record<string, unknown> } | { error: string } {
  const r = obj(obj(body).settings)
  const set: Record<string, unknown> = {}
  if ('lockPrices' in r) {
    if (typeof r.lockPrices !== 'boolean') return { error: 'Choose on or off' }
    set.lockPrices = r.lockPrices
  }
  if ('repBandPercent' in r) {
    const n = Number(r.repBandPercent)
    if (!Number.isFinite(n) || n < BAND_RANGE.min || n > BAND_RANGE.max) return { error: `The band is ${BAND_RANGE.min} to ${BAND_RANGE.max} percent` }
    set.repBandPercent = Math.round(n * 100) / 100
  }
  if ('repTypedLines' in r) {
    if (typeof r.repTypedLines !== 'boolean') return { error: 'Choose on or off' }
    set.repTypedLines = r.repTypedLines
  }
  return Object.keys(set).length === 0 ? { error: 'Nothing to save' } : { set }
}

export type PricedLine = {
  name?: string | null
  quantity?: number | null
  unit?: string | null
  unit_price?: number | null
  line_total?: number | null
  pricebook_item_id?: string | null
  /** The price book's unit price for this line's size option / quantity (stamped by the server). */
  list_price?: number | null
  price_reason?: string | null
  is_optional?: boolean | null
  optional_default_on?: boolean | null
  auto_kind?: string | null
  description?: string | null
  service_plan_template_id?: string | null
  taxable?: boolean | null
  price_type?: string | null
}

export type PriceChange = { name: string; itemId: string | null; quantity: number; listCents: number; priceCents: number; reason: string; belowPercent: number }

export type QuoteAssessment = {
  listTotalCents: number
  quotedNetCents: number
  /** How far below the price book the whole quote is (0 when at or above list). */
  belowPercent: number
  changes: PriceChange[]
  typedCount: number
  beyondBand: boolean
  /** With the lock on, this quote is past what a rep may send (beyond the band, or typed lines the owner has not allowed). */
  exceedsRepLimit: boolean
  /** True when a REP's quote needs an owner before it can go out. An owner's own quote never does. */
  needsApproval: boolean
  /** A line price that differs from the price book has no reason: the save is refused with this sentence. */
  refusal: string | null
}

const cents = (n: unknown) => Math.round((Number(n) || 0) * 100)
const roundPct = (n: number) => Math.round(n * 100) / 100

/** What each selection of optional lines is worth, in cents: the price book total and what is quoted after the discount. */
type SelectionTotals = { list: number; net: number }

/**
 * Pure: the whole-quote check. `free` = the person may price anything (owner / admin with price book edit).
 *
 * The band must hold for EVERY selection a customer can make: the required lines alone (with the discount), the lines ticked by default,
 * the required lines plus each optional line alone, and each optional line by itself. What counts as "typed" (no price book price to
 * compare with, so the rep limit on typed lines applies): a line with no price-book item, a price-book line whose price could not be
 * resolved (unknown option, size not chosen), and a percent line whose percentage differs from the item's. A negative amount is a
 * discount from $0. Recurring (service plan) lines are priced against the template and count in the band like any other line.
 */
export function assessQuote(input: { lines: readonly PricedLine[]; discountAmount?: number | null; discountPercent?: number | null; settings: QuotePricingSettings; free: boolean }): QuoteAssessment {
  const lines = input.lines
  const isRecurring = (l: PricedLine) => !!l.service_plan_template_id
  const toQuoteLine = (l: PricedLine, i: number): QuoteLine => ({ id: String(i), name: l.name ?? '', quantity: l.quantity ?? null, unit: l.unit ?? 'each', unit_price: Number(l.unit_price) || 0, line_total: Number(l.line_total) || 0, taxable: l.taxable ?? null, price_type: l.price_type ?? undefined, is_optional: l.is_optional === true, optional_default_on: l.optional_default_on === true, auto_kind: l.auto_kind ?? null, pricebook_item_id: l.pricebook_item_id ?? null })
  const qlines: QuoteLine[] = []
  lines.forEach((l, i) => { if (!isRecurring(l)) qlines.push(toQuoteLine(l, i)) })
  const allowance = (list: number) => Math.round((list * input.settings.repBandPercent) / 100) + 1 // a whole cent of slack: rounding a line must never push a quote at exactly the band over it

  const qtyOf = (l: PricedLine) => (Number(l.quantity) > 0 ? Number(l.quantity) : 1)
  const listUnitCents = (l: PricedLine) => (typeof l.list_price === 'number' && Number.isFinite(l.list_price) && !l.auto_kind && (!!l.pricebook_item_id || isRecurring(l)) ? cents(l.list_price) : null)
  const quotedOf = (l: PricedLine, priced: number | undefined) => (isRecurring(l) ? cents(l.unit_price) : priced ?? 0)
  /** The price-book value of a line that counts: its list price x quantity; a typed / automatic / percent line has none, so it counts at face value; a negative amount is a discount from $0. */
  const listOf = (l: PricedLine, quoted: number): number => {
    if (quoted < 0 || Number(l.unit_price) < 0) return 0
    const lu = listUnitCents(l)
    if (lu == null || l.unit === 'percent') return quoted
    return Math.round(lu * (isRecurring(l) ? 1 : qtyOf(l)))
  }

  const evalSelection = (picked: ReadonlySet<string>): SelectionTotals => {
    const price = priceQuote({ lines: qlines, selectedOptionalIds: picked, discountAmount: input.discountAmount, discountPercent: input.discountPercent, tax: { kind: 'legacy', percent: 0 } })
    let list = 0
    let quoted = price.subtotalCents
    lines.forEach((l, i) => {
      const id = String(i)
      if (isRecurring(l)) {
        if (l.is_optional === true && !picked.has(id)) return
        const q = quotedOf(l, undefined)
        quoted += q
        list += listOf(l, q)
      } else if (Object.prototype.hasOwnProperty.call(price.lineCents, id)) {
        list += listOf(l, price.lineCents[id])
      }
    })
    return { list, net: quoted - price.discountCents }
  }

  const optionalIds = lines.map((l, i) => (l.is_optional === true ? String(i) : null)).filter((x): x is string => x !== null)
  const defaultIds = lines.map((l, i) => (l.is_optional === true && l.optional_default_on === true ? String(i) : null)).filter((x): x is string => x !== null)
  const base = evalSelection(new Set(defaultIds))
  const selections: SelectionTotals[] = [base, evalSelection(new Set())]
  for (const id of optionalIds) selections.push(evalSelection(new Set([id])))

  let beyondBand = selections.some((t) => t.list > 0 && t.list - t.net > allowance(t.list))
  let belowPercent = 0
  for (const t of selections) if (t.list > 0 && t.net < t.list) belowPercent = Math.max(belowPercent, roundPct(((t.list - t.net) / t.list) * 100))

  let typedCount = 0
  const changes: PriceChange[] = []
  let refusal: string | null = null
  let chargeBelowDefault = false
  const lineCentsAll = priceQuote({ lines: qlines, selectedOptionalIds: new Set(optionalIds), discountAmount: 0, discountPercent: 0, tax: { kind: 'legacy', percent: 0 } }).lineCents
  lines.forEach((l, i) => {
    if (l.auto_kind) {
      // The server's own automatic charge is never "typed" and never part of the band. The ONE thing a quote may do to it is change its amount
      // (the price book's amount is stamped as `list_price`): any change needs a reason, and an amount below the price book's needs an owner.
      if (l.auto_kind === 'small_order' && typeof l.list_price === 'number' && Number.isFinite(l.list_price) && cents(l.list_price) !== cents(l.unit_price)) {
        const lu = cents(l.list_price)
        const pc = cents(l.unit_price)
        const no = priceChangeRefusal({ listCents: lu, priceCents: pc, mayChangePrice: true, reason: (l.price_reason ?? '').trim() })
        if (no && !refusal) refusal = `${l.name || 'The small order charge'}: ${no}`
        const below = pc < lu
        if (below) chargeBelowDefault = true
        changes.push({ name: l.name ?? '', itemId: null, quantity: 1, listCents: lu, priceCents: pc, reason: (l.price_reason ?? '').trim(), belowPercent: below && lu > 0 ? roundPct(((lu - pc) / lu) * 100) : 0 })
      }
      return
    }
    const lu = listUnitCents(l)
    const priceCents = cents(l.unit_price)
    const quoted = quotedOf(l, lineCentsAll[String(i)])
    if (l.unit === 'percent') {
      if (lu == null || lu !== priceCents) typedCount++
      return
    }
    if (lu == null) {
      typedCount++
      return
    }
    // Each optional line must be inside the band by itself (a big discount on a small option cannot hide in a large quote).
    if (l.is_optional === true) {
      const list = listOf(l, quoted)
      if (list > 0 && list - quoted > allowance(list)) beyondBand = true
    }
    if (priceCents === lu) return
    const below = priceCents < lu
    const reason = (l.price_reason ?? '').trim()
    // Below the list always needs a reason. Above it only an owner (who may price anything) must say why, and it is logged.
    if (below || input.free) {
      const no = priceChangeRefusal({ listCents: lu, priceCents, mayChangePrice: true, reason })
      if (no && !refusal) refusal = `${l.name || 'A line'}: ${no}`
    }
    changes.push({ name: l.name ?? '', itemId: l.pricebook_item_id ?? null, quantity: isRecurring(l) ? 1 : qtyOf(l), listCents: lu, priceCents, reason, belowPercent: below ? roundPct(((lu - priceCents) / lu) * 100) : 0 })
  })

  if (chargeBelowDefault) {
    beyondBand = true // a charge cut below the price book's amount is always an owner's call, whatever the band says
    for (const c of changes) if (c.itemId === null && c.belowPercent > belowPercent) belowPercent = c.belowPercent
  }
  const typedBlocked = typedCount > 0 && !input.settings.repTypedLines
  const exceedsRepLimit = input.settings.lockPrices && (beyondBand || typedBlocked)
  return { listTotalCents: base.list, quotedNetCents: base.net, belowPercent, changes, typedCount, beyondBand, exceedsRepLimit, needsApproval: exceedsRepLimit && !input.free, refusal }
}

export type PriceApprovalState = 'needed' | 'approved' | null
