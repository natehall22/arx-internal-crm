import { readFileSync } from 'fs'
import { join } from 'path'

import { PRICEBOOK_COST_FIELDS, stripPricebookCosts } from '@/lib/pricebook-costs'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('price-book cost is for people with reports:financials only (Nathan 2026-12-17)', () => {
  it('stripPricebookCosts removes every cost field for a viewer without financials and keeps them for one with', () => {
    const row = { id: 'a', name: 'Sod', unit_price: 5, cost_price: 2, material_cost: 1, labor_cost: 1, profit_margin_percent: 50, components: [], labor_hours_per_unit: 1 }
    const out = stripPricebookCosts([row], false)[0]
    for (const f of PRICEBOOK_COST_FIELDS) expect(out).not.toHaveProperty(f)
    expect(out).toMatchObject({ id: 'a', unit_price: 5 })
    expect(stripPricebookCosts([row], true)[0]).toEqual(row)
  })

  it('the builder payload strips items by the canSeeFinancials answer and sends the margin payload only with it', () => {
    const route = read('app/api/proposals/builder/route.ts')
    expect(route).toMatch(/costsOk = await canSeeFinancials/)
    expect(route).toMatch(/stripPricebookCosts\(items as .*costsOk\)/)
    expect(read('lib/quote-margin-server.ts')).toMatch(/s\.panel && opts\.costsOk/)
  })

  it('the price-book editor route ignores cost fields from anyone without financials, on add AND edit', () => {
    const route = read('app/api/admin/proposals/route.ts')
    expect((route.match(/const mayWriteCosts = await canSeeFinancials/g) ?? []).length).toBe(2)
    for (const v of ['insertData', 'updateData']) {
      for (const f of ['cost_price', 'material_cost', 'labor_cost', 'profit_margin_percent']) {
        const at = route.indexOf(`${v}.${f} =`)
        expect(at).toBeGreaterThan(0)
        expect(route.slice(Math.max(0, at - 90), at)).toContain('mayWriteCosts')
      }
    }
  })

  it('the editor shows the cost inputs, markup and calculated price only when canSeeCosts', () => {
    const page = read('app/admin/proposals/page.tsx')
    const gate = page.indexOf('{canSeeCosts && (')
    const costs = page.indexOf('Your Costs (per')
    const markup = page.indexOf('Profit Markup')
    const price = page.indexOf('Calculated Selling Price')
    const direct = page.indexOf('or set price directly')
    expect(gate).toBeGreaterThan(0)
    for (const at of [costs, markup, price, direct]) expect(at).toBeGreaterThan(gate)
  })

  it('Quick pricing has no cost input: the quote never writes a cost', () => {
    const src = read('components/proposals/QuickPricing.tsx')
    expect(src).not.toMatch(/Enter cost/)
    expect(src).toMatch(/No cost set/)
  })
})
