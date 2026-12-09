/** @jest-environment node */
import { buildMaterialsOrderList } from '@/lib/materials-order-list'
import { applyMaterialOrderOverrides, type JobMaterialOrderOverrideRow } from '@/lib/materials-order-overrides'
import { generateJobMaterialOrderPDF } from '@/lib/pdf/job-material-order'
import type { JobMaterialOrderData } from '@/lib/job-material-order'

const linear = {
  ridges_lf: 40, valleys_lf: 30, hips_lf: null, eaves_lf: 120, rakes_lf: 48,
  flashing_lf: null, step_flashing_lf: 20, wall_flashing_lf: null, drip_edge_lf: null,
}
const build = () => buildMaterialsOrderList({ totalSquaresWithWaste: 20, linear, penetrationCount: 3 })
const row = (item_key: string, qty_text: string | null, note: string | null): JobMaterialOrderOverrideRow => ({
  id: 'o1', job_id: 'j1', item_key, qty_text, excluded: false, note, updated_by: null, updated_at: '2026-12-08T00:00:00Z',
})

describe('materials order PDF "Edited" line', () => {
  const pdfBase: JobMaterialOrderData = {
    jobId: 'j1', orgName: 'Org', orgPhone: null, jobNumber: '26-0052', customerName: 'C', address: '1 St',
    proposalNumber: null, product: null, accessories: null, changeOrders: [], sections: [], isEmpty: false,
    generatedAt: '2026-12-08T12:00:00.000Z',
  }
  const pdfText = (overrides: JobMaterialOrderOverrideRow[]) => {
    const rows = applyMaterialOrderOverrides(build().filter((i) => i.key === 'pipe_boots'), overrides)
    return generateJobMaterialOrderPDF({ ...pdfBase, sections: [{ title: 'Manual', rows }] }).toString('latin1')
  }
  it('PDF: no "Edited" line for a note-only / same-amount edit, line for a real change', () => {
    const same = pdfText([row('pipe_boots', '3 (from measure)', '4, 25 year')])
    expect(same).toContain('4, 25 year')
    expect(same).not.toContain('Edited')
    expect(pdfText([row('pipe_boots', '4', null)])).toContain('Edited')
  })
})
