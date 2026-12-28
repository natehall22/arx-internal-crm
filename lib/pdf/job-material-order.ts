/**
 * "Materials Order Sheet" PDF — emailed or handed to the supplier.
 *
 * Visual sibling of the Job Run Sheet PDF, in violet instead of magenta, so the two documents ops
 * sends are instantly tellable apart on a desk. One page when it fits; never cuts content: a long
 * order flows onto further pages (small "continued" header, "Page N of M"), and the received-by
 * signature lines sit on the LAST page. A supplier must never get an order with rows missing.
 */
import { jsPDF } from 'jspdf'

import type { JobMaterialOrderData } from '@/lib/job-material-order'
import { materialQtyDiffers } from '@/lib/materials-order-overrides'

/** Deliberately loud, and deliberately not the run sheet's magenta. */
const ACCENT: [number, number, number] = [112, 0, 224]
const ACCENT_TINT: [number, number, number] = [242, 233, 255]
const INK: [number, number, number] = [44, 44, 42]
const MUTED: [number, number, number] = [107, 107, 102]
const RULE: [number, number, number] = [214, 212, 206]

const PAGE_W = 612
const PAGE_H = 792
const MARGIN = 32
const CONTENT_W = PAGE_W - MARGIN * 2
/** Nothing may draw below this — the footer owns the rest. A row that would cross it starts a new page. */
const BODY_FLOOR = PAGE_H - 64
/** Where content starts on a continuation page, under its small header. */
const CONT_TOP = 56

function setFill(doc: jsPDF, c: [number, number, number]) {
  doc.setFillColor(c[0], c[1], c[2])
}
function setText(doc: jsPDF, c: [number, number, number]) {
  doc.setTextColor(c[0], c[1], c[2])
}
function setDraw(doc: jsPDF, c: [number, number, number]) {
  doc.setDrawColor(c[0], c[1], c[2])
}

/**
 * jsPDF's built-in Helvetica is WinAnsi-encoded, so characters outside it (notably the U+2212
 * minus that the materials list uses in "ridge 80.9 LF − 3' each end") render as garbage. Map the
 * few we actually emit down to their ASCII equivalents.
 */
function safe(value: string): string {
  return value
    .replace(/[\u2212\u2013]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
}

function formatPhone(phone: string | null): string | null {
  if (!phone) return null
  const digits = phone.replace(/\D/g, '')
  if (digits.length === 10) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`
  if (digits.length === 11 && digits.startsWith('1')) {
    return `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`
  }
  return phone
}

export function generateJobMaterialOrderPDF(data: JobMaterialOrderData): Buffer {
  return renderJobMaterialOrderPDF(data).pdf
}

/** Same renderer; the sheet never trims, so there is no "truncated" answer to check any more. */
export function renderJobMaterialOrderPDF(data: JobMaterialOrderData): { pdf: Buffer } {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const po = data.purchaseOrder

  // `y` is the cursor; `ensure` starts a new page rather than drawing past BODY_FLOOR.
  let y = 0
  const ensure = (h: number): void => {
    if (y + h > BODY_FLOOR) {
      doc.addPage()
      y = CONT_TOP
    }
  }
  /** Draws wrapped lines at x, one per `lineH`, carrying over to the next page as needed. */
  const drawLines = (lines: string[], x: number, lineH: number): void => {
    for (const line of lines) {
      ensure(lineH)
      doc.text(line, x, y)
      y += lineH
    }
  }

  // ---- Masthead -------------------------------------------------------------
  setFill(doc, ACCENT)
  doc.rect(0, 0, PAGE_W, 62, 'F')

  setText(doc, [255, 255, 255])
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(17)
  doc.text(safe(po ? po.heading.toUpperCase() : 'MATERIALS ORDER SHEET'), MARGIN, 27)

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.text(safe(`Job ${data.jobNumber}`), MARGIN, 44)

  const orgLine = [data.orgName, formatPhone(data.orgPhone)].filter(Boolean).join('  ·  ')
  doc.setFontSize(9)
  doc.text(safe(orgLine), PAGE_W - MARGIN, 44, { align: 'right' })

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.text(safe(data.customerName), PAGE_W - MARGIN, 27, { align: 'right' })

  // ---- Job facts strip ------------------------------------------------------
  y = 62
  setFill(doc, ACCENT_TINT)
  doc.rect(0, y, PAGE_W, 34, 'F')

  const printedAt = new Date(data.generatedAt).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })

  setText(doc, INK)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  const address = safe(data.address || '-')
  doc.text(doc.splitTextToSize(address, CONTENT_W - 180)[0] ?? '—', MARGIN, y + 14)
  doc.text(
    safe(`Proposal ${data.proposalNumber || '-'}   ·   Printed ${printedAt}`),
    MARGIN,
    y + 26
  )

  setText(doc, ACCENT)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(8)
  doc.text(safe(po ? `FOR ${po.supplierName.toUpperCase()}` : 'SEND TO SUPPLIER'), PAGE_W - MARGIN, y + 14, { align: 'right' })
  setText(doc, MUTED)
  doc.setFont('helvetica', 'normal')
  doc.text(
    safe(po ? [po.accountNumber ? `Acct ${po.accountNumber}` : null, po.branch].filter(Boolean).join('  ·  ') || ' ' : 'Quantities from sold scope + roof measure'),
    PAGE_W - MARGIN,
    y + 26,
    { align: 'right' }
  )

  y += 34 + 20

  // ---- Purchase order block (supplier PO only) -----------------------------
  if (po) {
    const rows: [string, string | null][] = [
      ['DELIVER ON', po.deliveryDate],
      ['DELIVER TO', po.deliveryAddress],
      ['DELIVERY NOTES', po.deliveryNotes],
      ['NOTE', po.note],
    ]
    for (const [label, body] of rows) {
      if (!body) continue
      setText(doc, ACCENT)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(8)
      ensure(14)
      doc.text(label, MARGIN, y)
      setText(doc, INK)
      doc.setFont('helvetica', label === 'DELIVER ON' ? 'bold' : 'normal')
      doc.setFontSize(10)
      const lines = doc.splitTextToSize(safe(body), CONTENT_W - 110) as string[]
      const top = y
      drawLines(lines, MARGIN + 110, 12)
      if (y === top) y += 12
      y += 6
    }
    if (po.changes.length > 0) {
      y += 4
      ensure(40)
      setText(doc, ACCENT)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(9)
      doc.text('WHAT CHANGED SINCE THE LAST PO', MARGIN, y)
      y += 6
      setDraw(doc, ACCENT)
      doc.setLineWidth(1)
      doc.line(MARGIN, y, PAGE_W - MARGIN, y)
      y += 12
      setText(doc, INK)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(9)
      const changeLines = po.changes.flatMap((c) => doc.splitTextToSize(safe(`- ${c}`), CONTENT_W) as string[])
      drawLines(changeLines, MARGIN, 11)
      y += 6
    }
    y += 8
  }

  // ---- Product + sold accessories ------------------------------------------
  // Same text the crew's run sheet prints (ops edits included). A supplier order with bundle
  // counts but no product line is not an order.
  const specs: [string, string | null][] = [
    ['PRODUCT', data.product],
    ['ACCESSORIES SOLD', data.accessories],
  ]
  for (const [label, body] of specs) {
    if (!body) continue
    setText(doc, ACCENT)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    ensure(14)
    doc.text(label, MARGIN, y)
    setText(doc, INK)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    // Every line prints; a long answer flows onto the next page rather than being cut.
    const lines = doc.splitTextToSize(safe(body), CONTENT_W - 110) as string[]
    const top = y
    drawLines(lines, MARGIN + 110, 12)
    if (y === top) y += 12
    y += 6
  }
  if (data.product || data.accessories) y += 10

  // Change orders are dollars + free text — nothing they add or remove is in the quantities below,
  // so they print loudly above the order rather than as a footnote.
  if (data.changeOrders.length > 0) {
    ensure(40)
    setText(doc, ACCENT)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9)
    doc.text('CHANGE ORDERS - NOT IN THE QUANTITIES BELOW, ADJUST BEFORE ORDERING', MARGIN, y)
    y += 6
    setDraw(doc, ACCENT)
    doc.setLineWidth(1)
    doc.line(MARGIN, y, PAGE_W - MARGIN, y)
    y += 13
    // Every change order prints in full — a dropped CO line is work the supplier never hears about.
    for (const co of data.changeOrders) {
      ensure(24)
      setText(doc, INK)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(9)
      doc.text(safe(co.label), MARGIN, y)
      doc.setFont('helvetica', 'normal')
      const lines = doc.splitTextToSize(safe(co.body), CONTENT_W - 170) as string[]
      const top = y
      drawLines(lines, MARGIN + 170, 11)
      if (y === top) y += 11
      y += 5
    }
    y += 12
  }

  // ---- Sections -------------------------------------------------------------
  const QTY_X = PAGE_W - MARGIN

  if (data.isEmpty) {
    setText(doc, MUTED)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    ensure(34)
    doc.text(
      'No measurement or sold scope on this job yet, so there is nothing to order.',
      MARGIN,
      y
    )
    doc.text('Add a roof measure in the CRM, then reprint.', MARGIN, y + 14)
    y += 34
  }

  for (const section of data.sections) {
    ensure(40)

    setText(doc, ACCENT)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9)
    doc.text(safe(section.title.toUpperCase()), MARGIN, y)
    y += 6
    setDraw(doc, ACCENT)
    doc.setLineWidth(1)
    doc.line(MARGIN, y, PAGE_W - MARGIN, y)
    y += 14

    for (const row of section.rows) {
      // A row needs its label line plus at least one detail line to be worth starting.
      ensure(24)

      setText(doc, INK)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(10)
      const qty = safe(row.qty || '-')
      // Reserve the right-hand column so a long name or detail never runs under the quantity.
      const qtyWidth = doc.getTextWidth(qty)
      const detailW = CONTENT_W - qtyWidth - 24
      const [first = '', ...more] = doc.splitTextToSize(safe(row.label), detailW) as string[]
      doc.text(first, MARGIN, y)
      doc.text(qty, QTY_X, y, { align: 'right' })
      y += 12
      drawLines(more, MARGIN, 12)

      const detailParts: string[] = []
      if (row.detail) detailParts.push(row.detail)
      if (row.note) detailParts.push(row.note)
      if (row.isEdited && row.computedQty && materialQtyDiffers(row.qty, row.computedQty)) {
        detailParts.push(`Edited — CRM computed ${row.computedQty}`)
      }

      if (detailParts.length > 0) {
        setText(doc, MUTED)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(8)
        for (const part of detailParts) {
          const lines = doc.splitTextToSize(safe(part), detailW) as string[]
          for (const line of lines) {
            ensure(9.5)
            doc.text(line, MARGIN, y)
            y += 9.5
          }
        }
      }

      y += 6
      if (y < BODY_FLOOR) {
        setDraw(doc, RULE)
        doc.setLineWidth(0.5)
        doc.line(MARGIN, y, PAGE_W - MARGIN, y)
      }
      // Clear of the rule before the next row's baseline, or the line strikes through its text.
      y += 15
    }

    y += 12
  }

  // ---- Not on this order (supplier PO only) --------------------------------
  if (po && po.notOnThisOrder.length > 0) {
    ensure(30)
    setText(doc, MUTED)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.text('NOT ON THIS ORDER', MARGIN, y)
    y += 11
    doc.setFont('helvetica', 'normal')
    for (const line of po.notOnThisOrder) {
      ensure(10)
      doc.text(safe(line), MARGIN, y)
      y += 10
    }
    y += 6
  }

  // ---- Received-by block (last page only) -----------------------------------
  if (y + 54 >= BODY_FLOOR) {
    doc.addPage()
    y = CONT_TOP
  }
  setDraw(doc, RULE)
  doc.setLineWidth(0.5)
  const lineY = y + 26
  doc.line(MARGIN, lineY, MARGIN + 200, lineY)
  doc.line(MARGIN + 224, lineY, MARGIN + 344, lineY)
  setText(doc, MUTED)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.text('Delivered / received by', MARGIN, lineY + 11)
  doc.text('Date', MARGIN + 224, lineY + 11)

  // ---- Footer on every page; "continued" header + page numbers when there is more than one ----
  const total = doc.getNumberOfPages()
  for (let n = 1; n <= total; n += 1) {
    doc.setPage(n)
    if (n > 1) {
      setText(doc, INK)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(8.5)
      const head = safe(`Job ${data.jobNumber} · ${data.address || '-'} · continued · page ${n} of ${total}`)
      doc.text(doc.splitTextToSize(head, CONTENT_W)[0] ?? head, MARGIN, 26)
      setDraw(doc, RULE)
      doc.setLineWidth(0.6)
      doc.line(MARGIN, 33, PAGE_W - MARGIN, 33)
    }

    setDraw(doc, RULE)
    doc.setLineWidth(0.5)
    doc.line(MARGIN, PAGE_H - 46, PAGE_W - MARGIN, PAGE_H - 46)

    setText(doc, MUTED)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.text(safe(`Job ${data.jobNumber} · Confirm counts on site before the truck leaves`), MARGIN, PAGE_H - 33)
    doc.text(safe(data.orgName), PAGE_W - MARGIN, PAGE_H - 33, { align: 'right' })
    if (total > 1) doc.text(`Page ${n} of ${total}`, PAGE_W / 2, PAGE_H - 20, { align: 'center' })
  }

  return { pdf: Buffer.from(doc.output('arraybuffer')) }
}
