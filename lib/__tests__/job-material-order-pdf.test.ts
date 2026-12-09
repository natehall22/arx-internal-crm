/** @jest-environment node */
import type { JobMaterialOrderData } from '@/lib/job-material-order'
import { generateJobMaterialOrderPDF } from '@/lib/pdf/job-material-order'

describe('generateJobMaterialOrderPDF', () => {
  const base: JobMaterialOrderData = {
    jobId: 'j1',
    orgName: 'ARX Roofing & Exteriors',
    orgPhone: null,
    jobNumber: '26-0000',
    customerName: 'Test Customer',
    address: '1 Test St',
    proposalNumber: 'P-00001',
    product: 'IKO Dual Black Shingles',
    accessories: null,
    changeOrders: [],
    sections: [],
    isEmpty: true,
    generatedAt: '2026-09-29T12:00:00.000Z',
  }

  const pageCount = (pdf: string) => (pdf.match(/\/Type \/Page(?!s)/g) ?? []).length
  const mkRow = (i: number) => ({
    key: `r${i}`, label: `Item ${i}`, qty: `${i} EA`, detail: `detail ${i}`, status: 'ready' as const, note: null,
    computedQty: `${i} EA`, computedDetail: null, computedNote: null, isExcluded: false, isEdited: false, overrideNote: null,
  })

  it('prints a long accessory list and long change orders in full, no "more lines" marker', () => {
    const accessories = Array.from({ length: 12 }, (_, i) => `Accessory ${i + 1}`).join('\n')
    const body = Array.from({ length: 9 }, (_, i) => `CO item ${i + 1}`).join('\n')
    const changeOrders = Array.from({ length: 6 }, (_, i) => ({ label: `Change order CO-00${i + 1}`, body }))
    const pdf = generateJobMaterialOrderPDF({ ...base, accessories, changeOrders }).toString('latin1')
    expect(pdf).toContain('Accessory 12')
    expect(pdf).toContain('Change order CO-006')
    expect(pdf).toContain('CO item 9')
    expect(pdf).not.toContain('more line')
  })

  it('prints a short accessory list whole on one page with no page numbers', () => {
    const pdf = generateJobMaterialOrderPDF({ ...base, accessories: '1 Pipe Boot\nChimney flashing' }).toString('latin1')
    expect(pdf).toContain('Chimney flashing')
    expect(pageCount(pdf)).toBe(1)
    expect(pdf).not.toContain('Page 1 of')
    expect(pdf).toContain('Delivered / received by')
  })

  it('a long order flows onto more pages with every row, a continued header, and signatures on the last page only', () => {
    const rows = Array.from({ length: 80 }, (_, i) => mkRow(i + 1))
    const pdf = generateJobMaterialOrderPDF({ ...base, isEmpty: false, sections: [{ title: 'Shingles', rows }] }).toString('latin1')
    const total = pageCount(pdf)
    expect(total).toBeGreaterThanOrEqual(2)
    for (let i = 1; i <= 80; i += 1) expect(pdf).toContain(`(Item ${i})`)
    for (let n = 1; n <= total; n += 1) expect(pdf).toContain(`(Page ${n} of ${total})`)
    expect(pdf).toContain(`continued`)
    expect(pdf.split('(Delivered / received by)').length - 1).toBe(1)
    expect(pdf.indexOf('(Delivered / received by)')).toBeGreaterThan(pdf.indexOf('(Item 80)'))
    expect(pdf).not.toContain('Trimmed to one page')
  })
})
