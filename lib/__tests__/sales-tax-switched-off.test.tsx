/** @jest-environment node */
/** Owner 2026-12-23: a company whose prices already include tax sees nothing about sales tax in the proposal builder. */
import { readFileSync } from 'fs'
import { join } from 'path'
import { renderToStaticMarkup } from 'react-dom/server'

import SalesTaxPicker from '@/components/proposals/SalesTaxPicker'
import { computeProposalTotals } from '@/lib/proposal-pricing-visibility'
import { initialQuoteTaxRateIds, taxRatesByIds, type SalesTaxSettings } from '@/lib/sales-tax'

const OFF: SalesTaxSettings = { enabled: false, rates: [{ id: 'fl', name: 'Florida', percent: 6, active: true }], defaultRateIds: ['fl'] }
const picker = (settings: SalesTaxSettings) => renderToStaticMarkup(<SalesTaxPicker settings={settings} selected={[]} exempt={false} onChange={() => {}} />)

describe('sales tax switched off', () => {
  it('the picker shows nothing; switched on it still shows the rates', () => {
    expect(picker(OFF)).toBe('')
    expect(picker({ ...OFF, enabled: true })).toContain('Florida')
  })

  it('a new quote starts with no rates and its total is the price as typed', () => {
    const { ids } = initialQuoteTaxRateIds({ settings: OFF, existing: false, savedTaxLines: null, savedExempt: false, customerExempt: false })
    expect(ids).toEqual([])
    const t = computeProposalTotals({ items: [{ line_total: 1000, unit_price: 1000, quantity: 1, unit: 'each' }] as never, rates: taxRatesByIds(OFF, ids ?? []), exempt: false } as never)
    expect([t.taxCents, t.totalCents]).toEqual([0, 100000])
  })

  it('the builder hides the Taxable box and every tax row; a company not set up (null) keeps its typed rate', () => {
    const src = readFileSync(join(process.cwd(), 'app/proposals/builder/page.tsx'), 'utf8')
    expect(src).toContain('const chargesTax = salesTax?.enabled !== false')
    expect(src).toContain('{chargesTax && <label')
    expect(src).toContain('{chargesTax && totals.taxRows.map')
    expect(src).toContain('taxRateIds !== null && salesTax?.enabled && !customerTaxExempt')
  })
})
