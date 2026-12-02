/**
 * Price lock, discount band and approval for quotes (pure, client-safe). The database side is lib/quote-pricing-db.ts.
 *
 * Stored at `orgs.settings.quotePricing`, written ONLY by `/api/admin/quote-pricing` (owners) through mergeOrgSettings path
 * ['quotePricing']. NOTHING STORED = lock OFF = quotes save exactly as they always did. Owners turn it on per company.
 *
 * The rule (Nathan, 2026-12-01): a rep quotes at list, or within the owner's band measured on the WHOLE quote (list total vs quoted
 * total after any discount). Past the band the quote needs an owner's OK before it can go out. An owner may price anything, but needs
 * a reason, and every price change is logged. An approval is tied to the quote's content (`priceFingerprint`): any later change voids it.
 */
import { priceChangeRefusal } from '@/lib/price-list'
import { defaultSelectedIds, priceQuote, quoteFingerprint, type QuoteLine } from '@/lib/quotes/pricing'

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

/** Pure: the whole-quote check. `free` = the person may price anything (owner / admin with price book edit). */
export function assessQuote(input: { lines: readonly PricedLine[]; discountAmount?: number | null; discountPercent?: number | null; settings: QuotePricingSettings; free: boolean }): QuoteAssessment {
  const lines = input.lines.filter((l) => !l.service_plan_template_id)
  const qlines: QuoteLine[] = lines.map((l, i) => ({ id: String(i), name: l.name ?? '', quantity: l.quantity ?? null, unit: l.unit ?? 'each', unit_price: Number(l.unit_price) || 0, line_total: Number(l.line_total) || 0, taxable: l.taxable ?? null, price_type: l.price_type ?? undefined, is_optional: l.is_optional === true, optional_default_on: l.optional_default_on === true, auto_kind: l.auto_kind ?? null, pricebook_item_id: l.pricebook_item_id ?? null }))
  const price = priceQuote({ lines: qlines, selectedOptionalIds: defaultSelectedIds(qlines), discountAmount: input.discountAmount, discountPercent: input.discountPercent, tax: { kind: 'legacy', percent: 0 } })

  let listTotal = 0
  let typedCount = 0
  const changes: PriceChange[] = []
  let refusal: string | null = null
  lines.forEach((l, i) => {
    const counted = Object.prototype.hasOwnProperty.call(price.lineCents, String(i))
    const quoted = price.lineCents[String(i)] ?? 0
    const hasList = typeof l.list_price === 'number' && Number.isFinite(l.list_price) && !!l.pricebook_item_id && !l.auto_kind && l.unit !== 'percent'
    const qty = Number(l.quantity) > 0 ? Number(l.quantity) : 1
    if (counted) {
      if (hasList) listTotal += Math.round(cents(l.list_price) * qty)
      else {
        listTotal += quoted // a typed, automatic or percentage line has no price book price: it counts at face value, so it never looks like a discount
        if (!l.auto_kind && l.unit !== 'percent' && !l.pricebook_item_id) typedCount++
      }
    }
    if (!hasList) return
    const listCents = cents(l.list_price)
    const priceCents = cents(l.unit_price)
    if (priceCents === listCents) return
    const below = priceCents < listCents
    const reason = (l.price_reason ?? '').trim()
    // Below the list always needs a reason. Above it only an owner (who may price anything) must say why, and it is logged.
    if (below || input.free) {
      const no = priceChangeRefusal({ listCents, priceCents, mayChangePrice: true, reason })
      if (no && !refusal) refusal = `${l.name || 'A line'}: ${no}`
    }
    changes.push({ name: l.name ?? '', itemId: l.pricebook_item_id ?? null, quantity: qty, listCents, priceCents, reason, belowPercent: below ? roundPct(((listCents - priceCents) / listCents) * 100) : 0 })
  })

  const quotedNet = price.subtotalCents - price.discountCents
  const belowPercent = listTotal > 0 && quotedNet < listTotal ? roundPct(((listTotal - quotedNet) / listTotal) * 100) : 0
  // A whole cent of slack: rounding a line must never push a quote at exactly the band over it.
  const beyondBand = listTotal > 0 && listTotal - quotedNet > Math.round((listTotal * input.settings.repBandPercent) / 100) + 1
  const typedBlocked = typedCount > 0 && !input.settings.repTypedLines
  const exceedsRepLimit = input.settings.lockPrices && (beyondBand || typedBlocked)
  return { listTotalCents: listTotal, quotedNetCents: quotedNet, belowPercent, changes, typedCount, beyondBand, exceedsRepLimit, needsApproval: exceedsRepLimit && !input.free, refusal }
}

/**
 * Pure: what the approval is tied to — the quote's content, NOT its row ids (a re-save with nothing changed keeps its approval;
 * any change to a line, a price, a quantity, an option's state or the discount voids it). Same hash function as the customer page.
 */
export function priceFingerprint(lines: readonly PricedLine[], discount: { amount?: number | null; percent?: number | null }): string {
  const q: QuoteLine[] = lines.map((l, i) => ({ id: String(i), name: l.name ?? '', quantity: l.quantity ?? null, unit: l.unit ?? 'each', unit_price: Number(l.unit_price) || 0, line_total: Number(l.line_total) || 0, taxable: l.taxable ?? null, price_type: l.price_type ?? undefined, is_optional: l.is_optional === true, optional_default_on: l.optional_default_on === true, auto_kind: l.auto_kind ?? null, pricebook_item_id: l.pricebook_item_id ?? null }))
  return quoteFingerprint({ lines: q, discountAmount: discount.amount, discountPercent: discount.percent, tax: { kind: 'legacy', percent: 0 } })
}

export type PriceApprovalState = 'needed' | 'approved' | null

/**
 * Pure: is this quote cleared to go out? Lock off = always. Lock on: 'needed' blocks; 'approved' only while the content is the
 * content that was approved (any change since voids it, whatever route made the change).
 */
export function sendBlock(input: { lockOn: boolean; state: PriceApprovalState; approvedFingerprint: string | null; fingerprintNow: string }): string | null {
  if (!input.lockOn) return null
  if (input.state === 'needed') return 'This quote is priced below your limit and needs an owner’s OK before it goes out.'
  if (input.state === 'approved' && input.approvedFingerprint !== input.fingerprintNow) return 'This quote changed after the owner approved it. Ask the owner to approve it again.'
  return null
}
