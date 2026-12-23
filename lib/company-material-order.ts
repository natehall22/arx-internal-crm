/**
 * The job's computed materials list, built in ONE place for the server (lib/job-run-sheet.ts) and the Materials Order List card.
 * Pure and client-safe.
 */
import { buildMaterialsOrderList, type MaterialsOrderInput } from '@/lib/materials-order-list'
import { applyAddOnReplacements, buildAddOnOrderItems, type SoldAdderLine } from '@/lib/materials-order-addons'
import { applyMaterialOrderOverrides, type DisplayMaterialsOrderItem, type JobMaterialOrderOverrideRow } from '@/lib/materials-order-overrides'
import type { MaterialsCoverageOverrides } from '@/lib/materials-coverage-overrides'
import type { JobSoldScope } from '@/lib/job-sold-scope'

/** What the list is computed from: the sold scope's squares, roof measure and extras. */
export function materialOrderInput(
  scope: Partial<Pick<JobSoldScope, 'total_squares' | 'roof_measurement_linear' | 'materials_extras'>> | null | undefined,
  coverageOverrides?: MaterialsCoverageOverrides | null
): MaterialsOrderInput {
  return {
    totalSquaresWithWaste: scope?.total_squares ?? null,
    linear: scope?.roof_measurement_linear ?? null,
    ridgeSegmentCount: scope?.materials_extras?.ridge_segment_count ?? null,
    lowSlopeAreaSqft: scope?.materials_extras?.low_slope_area_sqft ?? null,
    lowSlopeFacetCount: scope?.materials_extras?.low_slope_facet_count ?? null,
    penetrationCount: scope?.materials_extras?.penetration_count ?? null,
    coverageOverrides,
  }
}

/**
 * The roof list, then one line per sold physical add-on (lib/materials-order-addons.ts), each with ops edits applied. A job with no
 * roof work (`roofWork`, lib/job-run-sheet.ts `loadJobRoofWork`) gets the add-on lines only. A company that is not priced by the
 * roof (lawn, cleaning, builder: `squaresPricing` off) has none: no shingles, pipe boots or "no supplier yet" warning on a job with
 * no roof (they order sold lines through general POs).
 */
export function buildCompanyMaterialOrder(
  roofMaterials: boolean,
  input: MaterialsOrderInput,
  overrides: JobMaterialOrderOverrideRow[],
  soldLines: readonly SoldAdderLine[] = [],
  roofWork = true
): DisplayMaterialsOrderItem[] {
  if (!roofMaterials) return []
  // A sold add-on replaces a computed line only when its price book item says so, unless ops set that line by hand.
  return applyAddOnReplacements(
    applyMaterialOrderOverrides([...(roofWork ? buildMaterialsOrderList(input) : []), ...buildAddOnOrderItems(soldLines)], overrides),
    overrides,
    input.coverageOverrides?.addOnReplaces
  )
}
