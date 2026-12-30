import { sanitizeDocText } from '@/lib/pdf/pdf-text'
import { jsPDF } from 'jspdf'

import type { PaySheet, PaySheetColors } from '@/lib/payroll-pay-sheet'
import type { LogoImage } from '@/lib/pdf/logo-fit'
import { dateWords, drawPayBand, drawTotalWord, rgb } from '@/lib/pdf/pay-band'

/**
 * The pay sheet PDF: landscape letter, a header band (logo + company name, person, pay date), a bordered table (customer, address,
 * pay type, amount, running total), a highlighted total block. Colors and logo are the company's own. A preview carries a large
 * "PREVIEW - not final" mark and the day it was made; an approved week carries neither. No footer.
 */
const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export type Logo = LogoImage | null

export function buildPersonPaySheetPdf(sheet: PaySheet, input: { companyName: string; colors: PaySheetColors; logo: Logo; /** YYYY-MM-DD on the company's own clock (never the server's UTC day). */ generatedOn: string }): Buffer {
  const doc = sanitizeDocText(new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' }))
  doc.setCreationDate(new Date('2000-01-01T00:00:00Z')) // the file bytes depend only on the sheet (golden test)
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 36
  const c = { primary: rgb(input.colors.primary), accent: rgb(input.colors.accent), text: rgb(input.colors.text), light: rgb(input.colors.light) }
  const fill = (col: [number, number, number]) => doc.setFillColor(col[0], col[1], col[2])
  const ink = (col: [number, number, number]) => doc.setTextColor(col[0], col[1], col[2])

  const band = () => drawPayBand(doc, { pageW: W, margin: M, primary: c.primary, logo: input.logo, companyName: input.companyName, subtitle: 'Pay sheet', person: sheet.person, payDateLine: `Pay date ${dateWords(sheet.payDate)}`, ...(sheet.preview ? { extraRight: `Preview made ${dateWords(input.generatedOn)}` } : {}) })
  const cols = sheet.showMath
    ? { customer: M, address: M + 120, type: M + 290, math: M + 430, amount: W - M - 90, running: W - M }
    : { customer: M, address: M + 190, type: M + 400, math: 0, amount: W - M - 120, running: W - M }
  const head = (y: number) => {
    fill(c.light)
    doc.rect(M, y - 14, W - 2 * M, 22, 'F')
    ink(c.text)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.text(sheet.employeeCopy ? 'Job / pay' : 'Job · customer · address', cols.customer + 6, y)
    doc.text('Pay type', cols.type, y)
    if (sheet.showMath) doc.text('How', cols.math, y)
    doc.text('Amount', cols.amount, y, { align: 'right' })
    doc.text('Running total', cols.running - 6, y, { align: 'right' })
    doc.setFont('helvetica', 'normal')
    return y + 24
  }
  const mark = () => {
    if (!sheet.preview) return
    doc.saveGraphicsState()
    doc.setGState(doc.GState({ opacity: 0.14 }))
    ink(c.accent)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(64)
    doc.text('PREVIEW - not final', W / 2, H / 2 + 40, { align: 'center', angle: 25 })
    doc.restoreGraphicsState()
  }

  band()
  mark()
  let y = head(122)
  doc.setFontSize(10)
  doc.setDrawColor(c.accent[0], c.accent[1], c.accent[2])
  doc.setLineWidth(0.5)
  let top = y - 38
  // Column widths stop 60pt short of the right-aligned amount (its widest text) and, with math on, the type column stops at the math column.
  const typeW = (sheet.showMath ? cols.math - 8 : cols.amount - 60) - cols.type
  const mathW = cols.amount - 60 - cols.math
  for (const r of sheet.rows) {
    const lead = doc.splitTextToSize(r.job || [r.customer, r.address].filter(Boolean).join(' · '), cols.type - cols.customer - 14) as string[]
    const typeLines = doc.splitTextToSize(r.payType, typeW) as string[]
    const mathLines = sheet.showMath && r.math ? (doc.splitTextToSize(r.math, mathW) as string[]) : []
    const rowH = 22 + (Math.max(lead.length, typeLines.length, mathLines.length, 1) - 1) * 12
    // Break on the row's own height, keeping room for the total block under the last row.
    if (y + rowH > H - M - 80 - (sheet.taxLine ? 22 : 0)) {
      doc.rect(M, top, W - 2 * M, y - 12 - top)
      doc.addPage()
      mark()
      y = head(M + 20)
      top = y - 38
    }
    ink(c.text)
    // The first column wraps (a long name or street never runs into the next column); the row is as tall as its tallest cell.
    doc.text(lead, cols.customer + 6, y, { lineHeightFactor: 1.2 })
    doc.text(typeLines, cols.type, y, { lineHeightFactor: 1.2 })
    if (mathLines.length) doc.text(mathLines, cols.math, y, { lineHeightFactor: 1.2 })
    doc.text(money(r.amount), cols.amount, y, { align: 'right' })
    doc.text(money(r.running), cols.running - 6, y, { align: 'right' })
    doc.line(M, y - 14 + rowH, W - M, y - 14 + rowH)
    y += rowH
  }
  doc.rect(M, top, W - 2 * M, Math.max(y - 12 - top, 24))
  if (sheet.carried > 0) {
    ink(c.text)
    doc.text(`${money(sheet.carried)} is carried to next week (a check cannot go below $0).`, M + 6, y + 6)
    y += 22
  }
  if (sheet.taxLine) {
    ink(c.text)
    doc.text(sheet.taxLine, M + 6, y + 6)
    y += 22
  }
  // The total block (right) and, beside it in the empty lower-left, the Notes: the typed reason of every fix / withholding.
  y = Math.min(y + 18, H - M - 52)
  const boxW = 300
  const notesW = W - 2 * M - boxW - 24
  const drawNotes = (x: number, y0: number, width: number, items: string[], title: string, bottom: number): string[] => {
    ink(c.text)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.text(title, x, y0 + 10)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    let ny = y0 + 26
    const left: string[] = []
    items.forEach((n) => {
      const ls = doc.splitTextToSize(n, width) as string[]
      if (left.length === 0 && ny + ls.length * 11 <= bottom) {
        doc.text(ls, x, ny, { lineHeightFactor: 11 / 9 })
        ny += ls.length * 11 + 4
      } else left.push(n) // a note moves whole to the next page
    })
    return left
  }
  fill(c.primary)
  doc.rect(W - M - boxW, y, boxW, 46, 'F')
  ink([255, 255, 255])
  doc.setFont('helvetica', 'bold')
  drawTotalWord(doc, (sheet.totalWord ?? 'Total to pay').toUpperCase(), money(sheet.total), { x: W - M - boxW, y, width: boxW })
  doc.setFontSize(20)
  doc.text(money(sheet.total), W - M - 14, y + 31, { align: 'right' })
  let rest = sheet.notes ?? []
  if (rest.length) rest = drawNotes(M, y - 6, notesW, rest, 'Notes', H - M)
  // What did not fit beside the total continues on fresh pages, full width.
  while (rest.length) {
    doc.addPage()
    mark()
    const before = rest.length
    rest = drawNotes(M, M, W - 2 * M, rest, 'Notes (continued)', H - M)
    if (rest.length === before) break // a single note taller than a page cannot be placed: stop rather than loop
  }
  return Buffer.from(doc.output('arraybuffer'))
}
