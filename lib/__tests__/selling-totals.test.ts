/** One total everywhere for the v1 sample ($15,221.45 at 7.25%): builder, quote page / PDF and the customer's link. */
import { computeProposalTotals, getProposalCustomerPricing, visibleTaxRows } from '@/lib/proposal-pricing-visibility'
import { priceQuote } from '@/lib/quotes/pricing'
import { formatUnitPrice } from '@/lib/format'

const lines = [
  { id: 'a', unit: 'square', quantity: 30.8, unit_price: 450, line_total: 13860 },
  { id: 'b', unit: 'each', quantity: 1, unit_price: 1361.45, line_total: 1361.45 },
]

it('builder, saved quote and customer link agree to the cent', () => {
  const builder = computeProposalTotals({ items: lines, rates: null, legacyRatePercent: 7.25 })
  const link = priceQuote({ lines, selectedOptionalIds: [], tax: { kind: 'legacy', percent: 7.25 } })
  const saved = getProposalCustomerPricing({ subtotal: builder.subtotalCents / 100, tax_rate: 7.25 })
  expect(builder.totalCents).toBe(1632501)
  expect(link.totalCents).toBe(1632501)
  expect(Math.round(saved.quotedTotal * 100)).toBe(1632501)
})

it('a zero tax row is listed only for a company with sales tax on', () => {
  expect(visibleTaxRows([{ amount: 0 }], false)).toHaveLength(1)
  expect(visibleTaxRows([{ amount: 0 }], true)).toHaveLength(0)
  expect(visibleTaxRows([{ amount: 5 }], true)).toHaveLength(1)
})

it('a price under a cent is shown as it is', () => {
  expect(formatUnitPrice(0.045)).toBe('$0.045')
  expect(formatUnitPrice(3.5)).toBe('$3.50')
  expect(formatUnitPrice(14130)).toBe('$14,130.00')
})
