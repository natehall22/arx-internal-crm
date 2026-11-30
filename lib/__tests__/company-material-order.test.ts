jest.mock('@/lib/pdf/job-material-order', () => ({
  renderJobMaterialOrderPDF: () => ({ pdf: Buffer.from('%PDF-test'), truncated: false }),
}))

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

// ---- the whole run sheet / supplier context against a fake database ----
import { buildJobRunSheet } from '@/lib/job-run-sheet'
import { loadSupplierOrderContext } from '@/lib/supplier-orders'
import { loadHasRoofMaterials, profileHasRoofMaterials } from '@/lib/org-profile'

type Opts = { profile?: unknown; orgsError?: boolean }
function fakeAdmin(o: Opts) {
  const job = { id: 'j1', org_id: 'o1', job_number: '26-1', job_type: 'roofing', status: 'sold', address_text: '1 Main', project_id: null, customer: null, assigned_crew: null, assigned_sub: null, salesperson: null, project: null }
  const make = (table: string) => {
    const state = { single: false }
    const result = () => {
      if (table === 'orgs') {
        if (o.orgsError) return { data: null, error: { message: 'boom' } }
        return { data: { name: 'Co', phone: null, profile: o.profile }, error: null }
      }
      if (table === 'production_jobs') return { data: job, error: null }
      return { data: state.single ? null : [], error: null }
    }
    const b: any = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === 'then') return (res: (v: unknown) => unknown) => res(result())
        if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(((state.single = true), result()))
        return () => b
      },
    })
    return b
  }
  return { from: make } as any
}

describe('run sheet + supplier context by company', () => {
  const withScope = { roofMaterials: undefined }
  it('lawn profile: no roofing lines at all', async () => {
    const sheet = await buildJobRunSheet(fakeAdmin({ profile: { id: 'lawn_landscape', version: 1 } }), 'o1', 'j1', withScope)
    expect(sheet?.materialOrder).toEqual([])
  })
  it('roofing profile and no profile: list is built', async () => {
    for (const profile of [{ id: 'roofing', version: 1 }, null]) {
      const sheet = await buildJobRunSheet(fakeAdmin({ profile }), 'o1', 'j1')
      expect(sheet?.materialOrder.length).toBeGreaterThan(0)
    }
  })
  it('a failing profile read keeps the roofing list (never all off)', async () => {
    const admin = fakeAdmin({ orgsError: true })
    expect(await loadHasRoofMaterials(admin, 'o1')).toBe(true)
  })
  it('a caller can pass the answer in', async () => {
    const sheet = await buildJobRunSheet(fakeAdmin({ profile: { id: 'lawn_landscape', version: 1 } }), 'o1', 'j1', { roofMaterials: true })
    expect(sheet?.materialOrder.length).toBeGreaterThan(0)
    expect(profileHasRoofMaterials({ id: 'home_builder' })).toBe(false)
    expect(profileHasRoofMaterials(null)).toBe(true)
  })
  it('lawn supplier context has no lines, so no "no supplier yet" blocker', async () => {
    const loaded = await loadSupplierOrderContext(fakeAdmin({ profile: { id: 'lawn_landscape', version: 1 } }), 'o1', 'j1')
    if (loaded.ok) expect(loaded.ctx.lines).toEqual([])
    else expect(loaded.reason).toBeDefined()
  })
})

import { evaluateJobHealth, formatYmdWeekday } from '@/lib/data-health'

describe('"materials aren\'t ordered" problem follows the materialOrdering switch', () => {
  const base = {
    job: { id: 'j', status: 'scheduled', scheduled_date: '2026-12-02', materials_status: 'not_ordered' } as any,
    contractTotal: null, changeOrderDelta: 0, commissionableChangeOrderDelta: 0, paidCents: 0, costLineCount: 0, deal: null, trades: [], todayYmd: '2026-11-30',
  }
  const codes = (materialsStep?: boolean) => evaluateJobHealth({ ...base, materialsStep }).map((p) => p.code)
  it('roofing (on or unspecified) still gets it, with a readable date', () => {
    expect(codes(undefined)).toContain('materials_not_ordered')
    expect(codes(true)).toContain('materials_not_ordered')
    const p = evaluateJobHealth({ ...base }).find((x) => x.code === 'materials_not_ordered')
    expect(p?.message).toBe("Crew starts Wed, Dec 2 and materials aren't marked ordered.")
  })
  it('a lawn company (switch off) never does', () => {
    expect(codes(false)).not.toContain('materials_not_ordered')
  })
  it('formats a date-only day without a zone shift', () => {
    expect(formatYmdWeekday('2026-12-02')).toBe('Wed, Dec 2')
    expect(formatYmdWeekday('bad')).toBe('bad')
  })
})
