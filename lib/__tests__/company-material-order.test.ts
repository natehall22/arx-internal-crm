import { buildCompanyMaterialOrder, buildMeasurementStrip } from '@/lib/job-run-sheet'
import { buildMaterialsOrderList } from '@/lib/materials-order-list'
import { applyMaterialOrderOverrides } from '@/lib/materials-order-overrides'
import { resolveOrgFeatures } from '@/lib/org-features'

const input = { totalSquaresWithWaste: 30, linear: null }

describe('computed roofing materials list', () => {
  it('a roofing company gets exactly the list it always got', () => {
    const rows = buildCompanyMaterialOrder(true, input, [])
    expect(rows).toEqual(applyMaterialOrderOverrides(buildMaterialsOrderList(input), []))
    expect(rows.some((r) => r.key === 'field_shingles')).toBe(true)
  })

  it('a company not priced by the roof gets no shingles, pipe boots or any other line', () => {
    expect(buildCompanyMaterialOrder(false, input, [])).toEqual([])
    expect(buildCompanyMaterialOrder(false, { totalSquaresWithWaste: null, linear: null }, [])).toEqual([])
    expect(buildMeasurementStrip(null, [])).toEqual([])
  })

  it('the lawn / cleaning / builder profiles have the roof list off, roofing and no profile have it on', () => {
    for (const id of ['lawn_landscape', 'exterior_cleaning', 'home_builder']) {
      expect(resolveOrgFeatures({ profile: { id, version: 99 }, features: {} }, null).squaresPricing).toBe(false)
    }
    expect(resolveOrgFeatures({ features: {} }, null).squaresPricing).toBe(true)
    expect(resolveOrgFeatures({ profile: { id: 'roofing', version: 1 }, features: {} }, null).squaresPricing).toBe(true)
  })
})
