/** @jest-environment node */
import { NextRequest } from 'next/server'
import { buildMaterialsOrderList } from '@/lib/materials-order-list'
import { resolveMaterialsCoverageOverrides, parseMaterialsOrderPatch } from '@/lib/materials-coverage-overrides'
import { applyMaterialOrderOverrides } from '@/lib/materials-order-overrides'
import { generateJobMaterialOrderPDF } from '@/lib/pdf/job-material-order'
import type { JobMaterialOrderData } from '@/lib/job-material-order'
import { parseOrderQuantity } from '@/lib/suppliers/abc/quantity'
import { mergeOrgSettings } from '@/lib/org-settings'
import { buildCompanyMaterialOrder } from '@/lib/job-run-sheet'

const nails = (sq: number | null, settings?: unknown) =>
  buildMaterialsOrderList({
    totalSquaresWithWaste: sq,
    linear: null,
    coverageOverrides: resolveMaterialsCoverageOverrides(settings === undefined ? null : { settings }),
  }).filter((i) => i.key === 'coil_nails' || i.key === 'cap_nails')

describe('nail lines', () => {
  it('defaults: 36 sq = 2 coil boxes (36/20) and 3 cap boxes (36/15), math in the detail, bare "N boxes" qty', () => {
    const [coil, cap] = nails(36)
    expect(coil).toMatchObject({ key: 'coil_nails', label: 'Roofing nails (coil)', qty: '2 boxes', detail: '36.0 sq ÷ 20 sq per box', status: 'ready' })
    expect(cap).toMatchObject({ key: 'cap_nails', label: 'Button cap nails', qty: '3 boxes', detail: '36.0 sq ÷ 15 sq per box', status: 'ready' })
  })

  it('rounds up, never down; exact multiples do not add a box; singular for one', () => {
    expect(nails(20.1)[0].qty).toBe('2 boxes')
    expect(nails(20)[0].qty).toBe('1 box')
    expect(nails(15.01)[1].qty).toBe('2 boxes')
    expect(nails(0.5).map((i) => i.qty)).toEqual(['1 box', '1 box'])
  })

  it('no sold squares = no nail lines (same base as shingles / underlayment)', () => {
    expect(nails(null)).toEqual([])
    expect(nails(0)).toEqual([])
  })

  it('company settings override the defaults; junk / zero / negative fall back', () => {
    const [coil, cap] = nails(36, { materialsOrder: { coilNailSqPerBox: 12, capNailSqPerBox: 9 } })
    expect(coil.qty).toBe('3 boxes')
    expect(coil.detail).toBe('36.0 sq ÷ 12 sq per box')
    expect(cap.qty).toBe('4 boxes')
    const bad = resolveMaterialsCoverageOverrides({ settings: { materialsOrder: { coilNailSqPerBox: 0, capNailSqPerBox: 'x' } } })
    expect([bad.coilNailSqPerBox, bad.capNailSqPerBox]).toEqual([20, 15])
    expect(resolveMaterialsCoverageOverrides({ settings: null })).toMatchObject({ coilNailSqPerBox: 20, capNailSqPerBox: 15 })
    expect(resolveMaterialsCoverageOverrides({ settings: { materialsOrder: [] } })).toMatchObject({ coilNailSqPerBox: 20 })
  })

  it('sit in the Order group (ready), after the shingle lines, and the existing lines are unchanged', () => {
    const items = buildMaterialsOrderList({ totalSquaresWithWaste: 36, linear: null })
    expect(items.map((i) => i.key)).toEqual(['field_shingles', 'underlayment', 'coil_nails', 'cap_nails', 'pipe_boots'])
    expect(items.find((i) => i.key === 'field_shingles')?.qty).toBe('36.0 sq · 108 bundles')
  })

  it('ops edit / exclude work through the stable keys', () => {
    const items = buildMaterialsOrderList({ totalSquaresWithWaste: 36, linear: null })
    const row = (item_key: string, excluded: boolean, qty_text: string | null) => ({
      id: item_key, job_id: 'j', item_key, qty_text, excluded, note: null, updated_by: null, updated_at: '2026-12-09T00:00:00Z',
    })
    const out = applyMaterialOrderOverrides(items, [row('coil_nails', false, '4 boxes'), row('cap_nails', true, null)])
    expect(out.find((i) => i.key === 'coil_nails')).toMatchObject({ qty: '4 boxes', computedQty: '2 boxes', isEdited: true })
    expect(out.find((i) => i.key === 'cap_nails')).toMatchObject({ isExcluded: true, qty: null })
  })

  it('"N boxes" reads for the ABC quantity parser, one box included', () => {
    expect(parseOrderQuantity('2 boxes', 'boxes')).toBe(2)
    expect(parseOrderQuantity('1 box', 'boxes')).toBe(1)
    expect(parseOrderQuantity('3 boxes', 'box')).toBe(3)
    expect(parseOrderQuantity('2 rolls', 'boxes')).toBeNull()
    expect(parseOrderQuantity('20 sq · 58 bundles', 'bundle')).toBe(58)
  })

  it('the printed PDF carries both lines', () => {
    const rows = applyMaterialOrderOverrides(buildMaterialsOrderList({ totalSquaresWithWaste: 36, linear: null }), [])
    const data: JobMaterialOrderData = {
      jobId: 'j1', orgName: 'Org', orgPhone: null, jobNumber: '26-0052', customerName: 'C', address: '1 St',
      proposalNumber: null, product: null, accessories: null, changeOrders: [], sections: [{ title: 'Order', rows }], isEmpty: false,
      generatedAt: '2026-12-09T12:00:00.000Z',
    }
    const text = generateJobMaterialOrderPDF(data).toString('latin1')
    expect(text).toContain('Roofing nails')
    expect(text).toContain('Button cap nails')
    expect(text).toContain('2 boxes')
    expect(text).toContain('3 boxes')
  })
})

describe('non-roofing companies', () => {
  it('a company not priced by the roof gets no list at all, so no nail lines either', () => {
    expect(buildCompanyMaterialOrder(false, { totalSquaresWithWaste: 36, linear: null }, [])).toEqual([])
    expect(buildCompanyMaterialOrder(true, { totalSquaresWithWaste: 36, linear: null }, []).map((i) => i.key)).toContain('coil_nails')
  })
})

describe('settings patch + save', () => {
  it('parse: numbers kept, blank removes, junk refused', () => {
    expect(parseMaterialsOrderPatch({ coilNailSqPerBox: '25', capNailSqPerBox: '' })).toEqual({ ok: true, set: { coilNailSqPerBox: 25 }, remove: ['capNailSqPerBox'] })
    expect(parseMaterialsOrderPatch({})).toEqual({ ok: true, set: {}, remove: [] })
    for (const bad of ['0', '-3', 'abc', '5000']) expect(parseMaterialsOrderPatch({ coilNailSqPerBox: bad }).ok).toBe(false)
  })

  it('mergeOrgSettings refuses the key at the top level and writes it per key at [materialsOrder]', async () => {
    const rpc = jest.fn(async () => ({ data: null, error: null }))
    const client = { rpc } as never
    expect((await mergeOrgSettings(client, 'o', { materialsOrder: { a: 1 } })).error).toMatch(/materialsOrder/)
    expect(rpc).not.toHaveBeenCalled()
    await mergeOrgSettings(client, 'o', { coilNailSqPerBox: 25 }, { path: ['materialsOrder'] })
    expect(rpc).toHaveBeenCalledWith('merge_org_settings', { p_org_id: 'o', p_path: ['materialsOrder'], p_set: { coilNailSqPerBox: 25 }, p_remove: [] })
  })
})

describe('box rate floor (review L4)', () => {
  it('refuses a rate under 1 square per box', () => {
    const { parseMaterialsOrderPatch } = jest.requireActual('@/lib/materials-coverage-overrides')
    expect(parseMaterialsOrderPatch({ coilNailSqPerBox: 0.01 }).ok).toBe(false)
    expect(parseMaterialsOrderPatch({ coilNailSqPerBox: 1 }).ok).toBe(true)
  })
})
