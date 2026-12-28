/** @jest-environment node */
import { jsPDF } from 'jspdf'

import { renderPurchaseOrderPDF, type PurchaseOrderPdfData } from '@/lib/pdf/purchase-order'

const LONG = 'CertainTeed MainStreet Double 5 in (D5) traditional lap vinyl siding, Pacific Blue'
const order = (lines: Array<[string, number, string, number]>): PurchaseOrderPdfData => ({
  heading: 'PO 26-0053-A', orgName: 'Test Co', orgPhone: null, vendorName: 'QXO', accountNumber: null, contactName: null, reference: '26-0053', customerName: 'Sample',
  dateKind: 'delivery', date: null, address: '1 Sample St', note: null, changes: [], generatedAt: '2026-12-28T12:00:00Z',
  lines: lines.map(([description, quantity, unit, unitCostCents]) => ({ description, quantity, unit, unitCostCents, costCode: null })),
})

/** Every piece of text with where it starts and ends, read back from the PDF itself (jsPDF writes it uncompressed). */
function pieces(pdf: Buffer) {
  const measure = new jsPDF({ unit: 'pt', format: 'letter' })
  const out: Array<{ text: string; x: number; y: number; end: number }> = []
  const re = /\/F(\d+) ([\d.]+) Tf[\s\S]*?([\d.]+) ([\d.]+) Td\s*\(((?:\\.|[^\\)])*)\) Tj/g
  for (let m = re.exec(pdf.toString('latin1')); m; m = re.exec(pdf.toString('latin1'))) {
    const text = m[5].replace(/\\([()\\])/g, '$1')
    measure.setFont('helvetica', m[1] === '2' ? 'bold' : 'normal')
    measure.setFontSize(Number(m[2]))
    out.push({ text, x: Number(m[3]), y: Number(m[4]), end: Number(m[3]) + measure.getTextWidth(text) })
  }
  return out
}

function overlaps(pdf: Buffer): string[] {
  const all = pieces(pdf)
  return all.flatMap((a) => all.filter((b) => b !== a && b.y === a.y && b.x >= a.x && b.x < a.end + 4 && b.text.trim()).map((b) => `${a.text} | ${b.text}`))
}

describe('purchase order PDF', () => {
  it('a long first item never prints over its quantity', () => {
    for (const price of [0, 12500]) {
      const { pdf } = renderPurchaseOrderPDF(order([[LONG, 27, 'sq', price], [LONG, 12345.5, 'linear feet', price], ['House wrap', 3, 'roll', price]]))
      expect(pieces(pdf).some((p) => p.text === '27 sq')).toBe(true)
      expect(overlaps(pdf)).toEqual([])
    }
  })

  it('an order with no prices has no price columns and no $0.00 total', () => {
    const words = pieces(renderPurchaseOrderPDF(order([['House wrap', 3, 'roll', 0]])).pdf).map((p) => p.text)
    expect(words).toContain('3 roll')
    for (const w of ['EACH', 'TOTAL', '$0.00', '-']) expect(words).not.toContain(w)
  })

  it('priced orders keep their total; a part-priced one says what the total covers', () => {
    const full = pieces(renderPurchaseOrderPDF(order([['House wrap', 2, 'roll', 5000]])).pdf).map((p) => p.text)
    expect(full).toEqual(expect.arrayContaining(['EACH', 'TOTAL', '$100.00']))
    const part = pieces(renderPurchaseOrderPDF(order([['House wrap', 2, 'roll', 5000], ['Starter strip', 24, 'pc', 0]])).pdf).map((p) => p.text)
    expect(part).toEqual(expect.arrayContaining(['PRICED ITEMS', '$100.00']))
  })
})
