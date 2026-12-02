/** @jest-environment node */
// Price lock rules (pure): nothing stored = off, the whole-quote band, reasons, typed lines, the content fingerprint, the send gate.
import { assessQuote, parseQuotePricingPatch, readQuotePricing, type PricedLine, type QuotePricingSettings } from '@/lib/quote-pricing'
import { priceChangeRefusal } from '@/lib/lot-work'
import { priceChangeRefusal as sharedRefusal } from '@/lib/price-list'

const on: QuotePricingSettings = { lockPrices: true, repBandPercent: 5, repTypedLines: false }
const line = (over: Partial<PricedLine> = {}): PricedLine => ({ name: 'Sod pallet', quantity: 10, unit: 'pallet', unit_price: 200, line_total: 2000, pricebook_item_id: 'sod', list_price: 200, ...over })
const assess = (lines: PricedLine[], over: Partial<{ free: boolean; discountAmount: number; discountPercent: number; settings: QuotePricingSettings }> = {}) =>
  assessQuote({ lines, settings: on, free: false, ...over })

describe('settings', () => {
  it('nothing stored = lock OFF (ARX today)', () => {
    expect(readQuotePricing(undefined).lockPrices).toBe(false)
    expect(readQuotePricing({}).lockPrices).toBe(false)
    expect(readQuotePricing({ quotePricing: { lockPrices: 'yes' } }).lockPrices).toBe(false)
    expect(readQuotePricing({ quotePricing: { lockPrices: true, repBandPercent: 8 } })).toMatchObject({ lockPrices: true, repBandPercent: 8 })
  })
  it('a patch checks each key', () => {
    expect(parseQuotePricingPatch({ settings: { repBandPercent: 25 } })).toHaveProperty('error')
    expect(parseQuotePricingPatch({ settings: { lockPrices: 'on' } })).toHaveProperty('error')
    expect(parseQuotePricingPatch({ settings: {} })).toHaveProperty('error')
    expect(parseQuotePricingPatch({ settings: { lockPrices: true, repBandPercent: 5 } })).toEqual({ set: { lockPrices: true, repBandPercent: 5 } })
  })
})

describe('whole-quote band', () => {
  it('at the price book price: nothing to approve', () => {
    const a = assess([line()])
    expect(a).toMatchObject({ belowPercent: 0, needsApproval: false, beyondBand: false })
  })
  it('inside the band (a line 4% low): no approval, but the change is listed with its reason', () => {
    const a = assess([line({ unit_price: 192, line_total: 1920, price_reason: 'repeat customer' })])
    expect(a.belowPercent).toBe(4)
    expect(a.needsApproval).toBe(false)
    expect(a.changes).toEqual([expect.objectContaining({ listCents: 20000, priceCents: 19200, reason: 'repeat customer' })])
  })
  it('beyond the band (10% low): a rep needs approval, an owner does not (but the quote is flagged past the rep limit)', () => {
    const lines = [line({ unit_price: 180, line_total: 1800, price_reason: 'match competitor' })]
    expect(assess(lines).needsApproval).toBe(true)
    const owner = assess(lines, { free: true })
    expect(owner.needsApproval).toBe(false)
    expect(owner.exceedsRepLimit).toBe(true)
  })
  it('the band is checked on the WHOLE quote: one line low is fine when the quote overall is within the band', () => {
    // 10 pallets at 200 (2000) + a second item at list 1000: the first is 20% low = 400 off 3000 = 13.3% -> beyond. Make the other bigger.
    const lines = [line({ unit_price: 160, line_total: 1600, price_reason: 'x' }), line({ name: 'Install', pricebook_item_id: 'inst', quantity: 1, unit: 'each', unit_price: 8000, line_total: 8000, list_price: 8000 })]
    const a = assess(lines)
    expect(a.belowPercent).toBe(4) // 400 of 10000
    expect(a.needsApproval).toBe(false)
  })
  it('a discount counts like a lower price (same band)', () => {
    expect(assess([line()], { discountPercent: 4 }).needsApproval).toBe(false)
    expect(assess([line()], { discountPercent: 7 }).needsApproval).toBe(true)
    expect(assess([line()], { discountAmount: 300 }).needsApproval).toBe(true) // 300 of 2000 = 15%
  })
  it('a price ABOVE the price book never needs approval', () => {
    expect(assess([line({ unit_price: 250, line_total: 2500, price_reason: 'rush' })]).needsApproval).toBe(false)
  })
  it('exactly at the band is inside it (a whole cent of rounding slack)', () => {
    expect(assess([line({ unit_price: 190, line_total: 1900, price_reason: 'x' })]).needsApproval).toBe(false) // 5.00%
    expect(assess([line({ unit_price: 189.9, line_total: 1899, price_reason: 'x' })]).needsApproval).toBe(true)
  })
  it('an unticked optional line is not part of the quote total; the small-order charge and typed lines count at face value', () => {
    const lines = [line(), line({ name: 'Option', is_optional: true, optional_default_on: false, unit_price: 100, line_total: 1000, list_price: 100 }), { name: 'Small order charge', auto_kind: 'small_order', quantity: 1, unit: 'each', unit_price: 75, line_total: 75 } as PricedLine]
    const a = assess(lines)
    expect(a.listTotalCents).toBe(200000 + 7500)
    expect(a.quotedNetCents).toBe(200000 + 7500)
  })
})

describe('typed lines', () => {
  const typed = { name: 'Custom job', quantity: 1, unit: 'each', unit_price: 500, line_total: 500 } as PricedLine
  it('need approval for a rep unless the owner allows them', () => {
    expect(assess([line(), typed]).needsApproval).toBe(true)
    expect(assess([line(), typed], { settings: { ...on, repTypedLines: true } }).needsApproval).toBe(false)
    expect(assess([line(), typed], { free: true }).needsApproval).toBe(false)
  })
})

describe('reasons', () => {
  it('below the price book needs a reason, for a rep and for an owner', () => {
    expect(assess([line({ unit_price: 190, line_total: 1900 })]).refusal).toMatch(/Say why/)
    expect(assess([line({ unit_price: 190, line_total: 1900 })], { free: true }).refusal).toMatch(/Say why/)
    expect(assess([line({ unit_price: 190, line_total: 1900, price_reason: ' ' })]).refusal).toMatch(/Say why/)
  })
  it('an owner pricing ABOVE the price book needs a reason too (logged); a rep does not', () => {
    const up = line({ unit_price: 250, line_total: 2500 })
    expect(assess([up], { free: true }).refusal).toMatch(/Say why/)
    expect(assess([up]).refusal).toBeNull()
  })
  it('the one refusal rule is shared with lot work', () => {
    expect(priceChangeRefusal).toBe(sharedRefusal)
  })
})

describe('what counts as typed, and what is a discount', () => {
  it('a price-book line whose price could not be resolved (no list price) counts as typed', () => {
    const unresolved = line({ list_price: null, unit_price: 500, line_total: 500, quantity: 1 })
    const a = assess([line(), unresolved])
    expect(a.typedCount).toBe(1)
    expect(a.needsApproval).toBe(true)
    expect(assess([line(), unresolved], { free: true }).needsApproval).toBe(false)
  })
  it('a percent line that follows its item is not typed; one with another percentage is', () => {
    const pct = (price: number): PricedLine => ({ name: 'Permit fee', unit: 'percent', quantity: 1, unit_price: price, line_total: price * 20, pricebook_item_id: 'permit', list_price: 3 })
    expect(assess([line(), pct(3)]).typedCount).toBe(0)
    expect(assess([line(), pct(3)]).needsApproval).toBe(false)
    expect(assess([line(), pct(1)]).typedCount).toBe(1)
    expect(assess([line(), pct(1)]).needsApproval).toBe(true)
  })
  it('a negative amount is a discount from $0: it counts against the band like any discount', () => {
    const credit = { name: 'Goodwill credit', quantity: 1, unit: 'each', unit_price: -300, line_total: -300 } as PricedLine
    const a = assess([line(), credit], { settings: { ...on, repTypedLines: true } })
    expect(a.listTotalCents).toBe(200000) // the credit has no price book value
    expect(a.quotedNetCents).toBe(170000)
    expect(a.beyondBand).toBe(true)
    expect(a.needsApproval).toBe(true)
  })
  it('a negative price-book line is also a discount from $0, never a price "at list"', () => {
    const a = assess([line(), line({ name: 'Credit', pricebook_item_id: 'cr', unit_price: -300, line_total: -300, quantity: 1, list_price: -300 })])
    expect(a.beyondBand).toBe(true)
  })
})

describe('the band holds for every selection the customer can make', () => {
  const big = (over: Partial<PricedLine> = {}) => line({ name: 'Big option', pricebook_item_id: 'big', quantity: 1, unit: 'each', unit_price: 9000, line_total: 9000, list_price: 9000, is_optional: true, optional_default_on: true, ...over })
  it('a discount that looks small with a big default-on option ticked is judged on the required lines alone too', () => {
    // required 2000 list with a $300 discount = 15% of the required lines; with the 9000 option ticked it is only 2.7%.
    const a = assess([line(), big()], { discountAmount: 300 })
    expect(a.beyondBand).toBe(true)
    expect(a.needsApproval).toBe(true)
    expect(assess([line(), big()], { discountAmount: 50 }).needsApproval).toBe(false)
  })
  it('each optional line must be inside the band by itself, not hidden in a big quote', () => {
    const small = line({ name: 'Edging', pricebook_item_id: 'edge', quantity: 1, unit: 'each', unit_price: 50, line_total: 50, list_price: 100, is_optional: true, optional_default_on: true, price_reason: 'x' })
    const a = assess([line({ quantity: 100, unit_price: 200, line_total: 20000, list_price: 200 }), small])
    expect(a.beyondBand).toBe(true) // 50% off the option, though only 0.25% of the whole quote
    expect(a.needsApproval).toBe(true)
  })
  it('an unticked option that is cut deeply still counts (the customer can tick it)', () => {
    const cut = big({ optional_default_on: false, unit_price: 4000, line_total: 4000, price_reason: 'x' })
    expect(assess([line(), cut]).needsApproval).toBe(true)
  })
})

describe('recurring (service plan) lines count in the band against the plan price', () => {
  const plan = (over: Partial<PricedLine> = {}): PricedLine => ({ name: 'Weekly mowing', quantity: 1, unit: 'visit', unit_price: 100, line_total: 0, list_price: 100, service_plan_template_id: 'tpl-1', ...over })
  it('at the plan price: nothing to approve', () => {
    expect(assess([plan()]).needsApproval).toBe(false)
  })
  it('well below the plan price needs approval and a reason', () => {
    const cut = plan({ unit_price: 70 })
    expect(assess([cut]).needsApproval).toBe(true)
    expect(assess([cut]).refusal).toMatch(/Say why/)
    expect(assess([plan({ unit_price: 70, price_reason: 'neighbour discount' })]).changes[0]).toMatchObject({ listCents: 10000, priceCents: 7000 })
  })
  it('a recurring line with no plan price to compare with is typed', () => {
    expect(assess([plan({ list_price: null, unit_price: 80 })]).typedCount).toBe(1)
  })
})
