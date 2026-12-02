/** @jest-environment node */
// The small-order charge follows what the customer APPROVES: one function (priceQuote → smallOrderCharges) for the builder save,
// the customer page and the approval, counting required lines + the options that are ticked.
import { smallOrderCharges } from '@/lib/price-list'
import { fingerprintOf, priceForSelection, type QuoteContext } from '@/lib/quotes/load'
import { priceQuote, quoteFingerprint, type QuoteLine, type SmallOrderRules } from '@/lib/quotes/pricing'

const rules: SmallOrderRules = { sod: { rule: { belowQty: 5, price: 75, label: 'Small order charge' }, taxable: true } }
const items = new Map([['sod', { small_order: rules.sod.rule, is_taxable: true }]])
const line = (id: string, qty: number, over: Partial<QuoteLine> = {}): QuoteLine => ({ id, pricebook_item_id: 'sod', quantity: qty, unit: 'pallet', unit_price: 200, line_total: 200 * qty, taxable: true, name: 'Sod pallet', ...over })
const tax = { kind: 'legacy', percent: 0 } as const
const price = (lines: QuoteLine[], picked: string[]) => priceQuote({ lines, selectedOptionalIds: picked, tax, smallOrderRules: rules })

describe('one counted rule', () => {
  it('stored total (builder save): required + options that start ticked; options that start unticked are not counted', () => {
    expect(smallOrderCharges([line('a', 3), line('b', 3, { is_optional: true, optional_default_on: false })], items)).toHaveLength(1) // 3 < 5
    expect(smallOrderCharges([line('a', 3), line('b', 3, { is_optional: true, optional_default_on: true })], items)).toHaveLength(0) // 6
  })
  it('a percentage line and an earlier automatic line never count', () => {
    expect(smallOrderCharges([line('a', 1, { unit: 'percent' })], items)).toEqual([])
    expect(smallOrderCharges([line('a', 1, { auto_kind: 'small_order' })], items)).toEqual([])
  })
})

describe('the customer approves the exact total (priceQuote with the rules)', () => {
  const lines = [line('req', 3), line('opt', 3, { is_optional: true, optional_default_on: false })]
  it('direction 1: an option ticked LIFTS the order past the minimum, so the charge goes away', () => {
    const without = price(lines, [])
    expect(without.autoLines).toHaveLength(1)
    expect(without.totalCents).toBe(60000 + 7500)
    const withOpt = price(lines, ['opt'])
    expect(withOpt.autoLines).toHaveLength(0)
    expect(withOpt.totalCents).toBe(120000)
  })
  it('direction 2: an option that started ticked and is UNTICKED drops the order below the minimum, so the charge appears', () => {
    const ls = [line('req', 3), line('opt', 3, { is_optional: true, optional_default_on: true })]
    expect(price(ls, ['opt']).autoLines).toHaveLength(0)
    const unticked = price(ls, [])
    expect(unticked.autoLines).toEqual([{ id: 'auto:small_order:sod', itemId: 'sod', name: 'Small order charge', cents: 7500, taxable: true }])
    expect(unticked.totalCents).toBe(67500)
    expect(unticked.lineCents['auto:small_order:sod']).toBe(7500)
  })
  it('a stored automatic line is set aside (never counted twice) when rules are given', () => {
    const stored = line('auto1', 1, { pricebook_item_id: null, auto_kind: 'small_order', unit: 'each', unit_price: 75, line_total: 75 })
    expect(price([line('req', 3), stored], []).totalCents).toBe(60000 + 7500)
  })
  it('with no rules a quote is priced exactly as before (stored lines count as any line)', () => {
    const stored = line('auto1', 1, { pricebook_item_id: null, auto_kind: 'small_order', unit: 'each', unit_price: 75, line_total: 75 })
    const r = priceQuote({ lines: [line('req', 3), stored], selectedOptionalIds: [], tax })
    expect(r.totalCents).toBe(60000 + 7500)
    expect(r.autoLines).toEqual([])
  })
  it('tax follows the item: the charge is taxed with the item\'s flag', () => {
    const r = priceQuote({ lines: [line('req', 3)], selectedOptionalIds: [], tax: { kind: 'legacy', percent: 10 }, smallOrderRules: rules })
    expect(r.taxCents).toBe(6750)
  })
})

describe('fingerprint', () => {
  it('is unchanged for a quote with no rules, and moves when a rule changes', () => {
    const base = { lines: [line('a', 3)], tax }
    const plain = quoteFingerprint(base)
    expect(quoteFingerprint({ ...base, smallOrderRules: {} })).toBe(plain)
    const a = quoteFingerprint({ ...base, smallOrderRules: rules })
    const b = quoteFingerprint({ ...base, smallOrderRules: { sod: { ...rules.sod, rule: { ...rules.sod.rule, price: 80 } } } })
    expect(a).not.toBe(plain)
    expect(a).not.toBe(b)
  })
})

describe('the approval path (priceForSelection over a loaded quote)', () => {
  const ctx = (lines: QuoteLine[]) => ({
    proposal: { discount_amount: 0, discount_percent: 0, tax_rate: 0, deposit_mode: null, deposit_value: null, scope_of_work: '', terms_conditions: 'terms' },
    lines,
    tax,
    settings: { depositMode: 'none', depositPercent: 0, depositFixedCents: 0, terms: '', linkDays: 14 },
    customerId: 'c1',
    today: '2027-01-01',
    recurring: {},
    smallOrderRules: rules,
  }) as unknown as QuoteContext
  it('prices the customer\'s choice with the same function the page uses, and the fingerprint covers the rules', () => {
    const c = ctx([line('req', 3), line('opt', 3, { is_optional: true, optional_default_on: false })])
    expect(priceForSelection(c, []).autoLines).toHaveLength(1)
    expect(priceForSelection(c, ['opt']).autoLines).toHaveLength(0)
    const before = fingerprintOf(c)
    const changed = { ...c, smallOrderRules: { sod: { ...rules.sod, rule: { ...rules.sod.rule, belowQty: 4 } } } } as QuoteContext
    expect(fingerprintOf(changed)).not.toBe(before)
  })
})
