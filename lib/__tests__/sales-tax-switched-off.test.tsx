/** @jest-environment node */
/** Owner 2026-12-23: a company whose prices already include tax sees nothing about sales tax in the proposal builder. */
import { readFileSync } from 'fs'
import { join } from 'path'
import { renderToStaticMarkup } from 'react-dom/server'

import SalesTaxPicker from '@/components/proposals/SalesTaxPicker'
import { computeProposalTotals } from '@/lib/proposal-pricing-visibility'
import { quoteTaxRows } from '@/lib/quotes/customer-wording'
import { billsTax, initialQuoteTaxRateIds, keptTaxRates, taxRatesByIds, type SalesTaxSettings } from '@/lib/sales-tax'
import { proposalSalesTaxFields } from '@/lib/sales-tax-server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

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
    expect(src).toContain('totals.taxRows.filter((row) => chargesTax || row.amount > 0)')
    expect(src).toContain('taxRateIds !== null && salesTax?.enabled && !customerTaxExempt')
  })
})

describe('quotes that already carry tax, and "+ tax"', () => {
  const stored = [{ id: 'fl', name: 'Florida', percent: 6, amount_cents: 6000 }]
  const line = [{ line_total: 1000, unit_price: 1000, quantity: 1, unit: 'each' }]
  const db = (salesTax?: SalesTaxSettings) => createFakeDb({ orgs: [{ id: 'o', settings: salesTax ? { salesTax } : {} }] }).client
  const save = (salesTax: SalesTaxSettings, sent: { tax_lines: unknown } | null) => proposalSalesTaxFields(db(salesTax), 'o', { tax_lines: [{ id: 'fl' }] }, line, sent)

  it('a sent quote keeps its total on a re-save; an unsent one drops the tax (the builder asks first)', async () => {
    expect(await save(OFF, { tax_lines: stored })).toMatchObject({ total: 1060, tax_amount: 60 })
    expect(await save(OFF, null)).toMatchObject({ total: 1000, tax_amount: 0, tax_exempt: false })
    expect(await save({ ...OFF, enabled: true }, { tax_lines: stored })).toMatchObject({ total: 1060 })
  })

  it('ARX (no salesTax setting) is exactly as before', async () => {
    expect(keptTaxRates(null, stored)).toBeNull()
    expect(billsTax(null, true)).toBe(true)
    expect(await proposalSalesTaxFields(db(), 'o', { tax_lines: [{ id: 'fl' }] }, line, { tax_lines: stored })).toBeNull()
    const legacy = { legacy: true, exempt: false, taxCents: 0, taxLines: [] }
    expect(quoteTaxRows(legacy, { kind: 'legacy', percent: 0 })).toHaveLength(1)
    expect(quoteTaxRows(legacy, { kind: 'legacy', percent: 0, off: true })).toEqual([])
  })

  it('tax off: no "+ tax" and no exempt row', () => {
    expect(billsTax(OFF, true)).toBe(false)
    expect(quoteTaxRows({ legacy: false, exempt: true, taxCents: 0, taxLines: [] }, { kind: 'rates', rates: [], exempt: true, off: true })).toEqual([])
  })
})
