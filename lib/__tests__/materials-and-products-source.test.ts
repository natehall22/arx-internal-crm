import type { JobSoldScope } from '@/components/ops/JobSoldScopeSummary'
import { resolveMaterialsAndProducts } from '@/lib/job-contract'
import { buildJobRoofingBrief } from '@/lib/job-roofing-brief'

const scope = {
  total_squares: 20, total_squares_source: 'proposal_enriched', measured_squares: 20, waste_percent: 10,
  measure_suggested_waste_percent: null, source: 'proposal', proposal_id: 'p-1', proposal_number: '26-0052',
  line_items: [], roof_measurement_linear: null, materials_extras: null,
} as unknown as JobSoldScope

const review = (materialsAndProducts: string) => ({ answers: { materialsAndProducts } })

describe('one source for "Materials & products"', () => {
  it('contract only gives the contract text', () => {
    expect(resolveMaterialsAndProducts({ contractText: 'IKO - Summit Grey' })).toBe('IKO - Summit Grey')
  })
  it('ops override wins over review, summary and contract', () => {
    expect(
      resolveMaterialsAndProducts({ override: 'IKO Dynasty - Summit Grey', review: 'R', productSummary: 'S', contractText: 'IKO - Summit Grey' })
    ).toBe('IKO Dynasty - Summit Grey')
  })
  it('review wins over summary and contract', () => {
    expect(resolveMaterialsAndProducts({ review: 'Review text', productSummary: 'S', contractText: 'C' })).toBe('Review text')
  })
  it('nothing gives null', () => {
    expect(resolveMaterialsAndProducts({ override: ' ', review: '', productSummary: null, contractText: undefined })).toBeNull()
  })
})

describe('job materials brief shingle color', () => {
  it('shows the run sheet value (contract-filled) when the project has nothing', () => {
    const f = buildJobRoofingBrief({ scope, project: { product_summary: null, project_review: null }, materialsAndProducts: 'IKO - Summit Grey' })
    expect(f.shingleColor.value).toBe('IKO - Summit Grey')
  })
  it('the run sheet value (override) beats the project review', () => {
    const f = buildJobRoofingBrief({
      scope, project: { project_review: review('Old review') }, materialsAndProducts: 'IKO Dynasty - Summit Grey',
    })
    expect(f.shingleColor.value).toBe('IKO Dynasty - Summit Grey')
  })
  it('without a run sheet value the review is used, then the summary', () => {
    expect(buildJobRoofingBrief({ scope, project: { product_summary: 'S', project_review: review('R') } }).shingleColor.value).toBe('R')
    expect(buildJobRoofingBrief({ scope, project: { product_summary: 'S' } }).shingleColor.value).toBe('S')
  })
  it('nothing at all is empty ("Not on file")', () => {
    expect(buildJobRoofingBrief({ scope, project: null }).shingleColor.value).toBeNull()
  })
  it('never carries a dollar amount', () => {
    const f = buildJobRoofingBrief({ scope, materialsAndProducts: 'IKO - Summit Grey - $1,395.20' })
    expect(f.shingleColor.value).toBe('IKO - Summit Grey')
  })
})
