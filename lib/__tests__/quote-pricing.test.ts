/** @jest-environment node */
// Price lock rules (pure): nothing stored = off, the whole-quote band, reasons, typed lines, the content fingerprint, the send gate.
import { assessQuote, parseQuotePricingPatch, priceFingerprint, readQuotePricing, sendBlock, type PricedLine, type QuotePricingSettings } from '@/lib/quote-pricing'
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

describe('fingerprint and the send gate', () => {
  const lines = [line()]
  const fp = priceFingerprint(lines, {})
  it('is the content, not the row ids: an unchanged re-save keeps it; any price, quantity, line or discount change moves it', () => {
    expect(priceFingerprint([line()], {})).toBe(fp)
    expect(priceFingerprint([line({ unit_price: 199, line_total: 1990 })], {})).not.toBe(fp)
    expect(priceFingerprint([line({ quantity: 11, line_total: 2200 })], {})).not.toBe(fp)
    expect(priceFingerprint([line(), line({ name: 'More' })], {})).not.toBe(fp)
    expect(priceFingerprint(lines, { percent: 3 })).not.toBe(fp)
  })
  it('lock off = never blocked', () => {
    expect(sendBlock({ lockOn: false, state: 'needed', approvedFingerprint: null, fingerprintNow: fp })).toBeNull()
  })
  it('needed blocks; approved holds only for the approved content', () => {
    expect(sendBlock({ lockOn: true, state: 'needed', approvedFingerprint: null, fingerprintNow: fp })).toMatch(/needs an owner/)
    expect(sendBlock({ lockOn: true, state: 'approved', approvedFingerprint: fp, fingerprintNow: fp })).toBeNull()
    expect(sendBlock({ lockOn: true, state: 'approved', approvedFingerprint: fp, fingerprintNow: priceFingerprint([line({ unit_price: 150, line_total: 1500 })], {}) })).toMatch(/changed after/)
    expect(sendBlock({ lockOn: true, state: null, approvedFingerprint: null, fingerprintNow: fp })).toBeNull()
  })
})
