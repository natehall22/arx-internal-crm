/**
 * One-page "Materials Order Sheet" PDF — emailed or handed to the supplier.
 *
 * Visual sibling of the Job Run Sheet PDF, in violet instead of magenta, so the two documents ops
 * sends are instantly tellable apart on a desk. Same hard rule: it fits on one page. Rows draw into
 * a bounded cursor and stop rather than spilling onto a second sheet a supplier will never see.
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
/** Nothing may draw below this — the footer owns the rest. */
const BODY_FLOOR = PAGE_H - 64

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

/** Most wrapped lines a PRODUCT / ACCESSORIES block prints before it says how many it left off. */
export const SPEC_MAX_LINES = 6

export function capSpecLines(all: string[], max: number = SPEC_MAX_LINES): { lines: string[]; hidden: number } {
  if (all.length <= max) return { lines: all, hidden: 0 }
  // The "+ N more" marker takes the last slot, so the block never grows past `max` rows.
  const lines = all.slice(0, max - 1)
  return { lines, hidden: all.length - lines.length }
}

export function generateJobMaterialOrderPDF(data: JobMaterialOrderData): Buffer {
  return renderJobMaterialOrderPDF(data).pdf
}

/**
 * Same renderer, also reporting whether rows were trimmed to fit one page. A purchase order
 * that was trimmed must not be emailed — the supplier cannot see "the rest is in the CRM".
 */
export function renderJobMaterialOrderPDF(data: JobMaterialOrderData): { pdf: Buffer; truncated: boolean } {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const po = data.purchaseOrder
  /** A PO block line that did not fit — reported like a trimmed row. */
  let truncatedSpec = false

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
  let y = 62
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
      doc.text(label, MARGIN, y)
      setText(doc, INK)
      doc.setFont('helvetica', label === 'DELIVER ON' ? 'bold' : 'normal')
      doc.setFontSize(10)
      const { lines, hidden } = capSpecLines(doc.splitTextToSize(safe(body), CONTENT_W - 110) as string[], 3)
      lines.forEach((line, i) => doc.text(line, MARGIN + 110, y + i * 12))
      if (hidden > 0) truncatedSpec = true
      y += Math.max(1, lines.length) * 12 + 6
    }
    if (po.changes.length > 0) {
      y += 4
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
      const { lines, hidden } = capSpecLines(changeLines, 8)
      lines.forEach((line, i) => doc.text(line, MARGIN, y + i * 11))
      if (hidden > 0) truncatedSpec = true
      y += lines.length * 11 + 6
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
    doc.text(label, MARGIN, y)
    setText(doc, INK)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    // Capped so a long review answer can never push the order itself off the page — but never
    // silently: a dropped accessory line is an item the supplier never sees.
    const { lines, hidden } = capSpecLines(doc.splitTextToSize(safe(body), CONTENT_W - 110) as string[])
    lines.forEach((line, i) => doc.text(line, MARGIN + 110, y + i * 12))
    if (hidden > 0) {
      truncatedSpec = true
      setText(doc, ACCENT)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(9)
      doc.text(`+ ${hidden} more line${hidden === 1 ? '' : 's'} - see the job in the CRM`, MARGIN + 110, y + lines.length * 12)
    }
    y += (Math.max(1, lines.length) + (hidden > 0 ? 1 : 0)) * 12 + 6
  }
  if (data.product || data.accessories) y += 10

  // Change orders are dollars + free text — nothing they add or remove is in the quantities below,
  // so they print loudly above the order rather than as a footnote.
  if (data.changeOrders.length > 0) {
    setText(doc, ACCENT)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9)
    doc.text('CHANGE ORDERS - NOT IN THE QUANTITIES BELOW, ADJUST BEFORE ORDERING', MARGIN, y)
    y += 6
    setDraw(doc, ACCENT)
    doc.setLineWidth(1)
    doc.line(MARGIN, y, PAGE_W - MARGIN, y)
    y += 13
    // Capped so a CO-heavy job still leaves room for the order itself.
    for (const co of data.changeOrders.slice(0, 4)) {
      setText(doc, INK)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(9)
      doc.text(safe(co.label), MARGIN, y)
      doc.setFont('helvetica', 'normal')
      // Capped, but never silently — a dropped CO line is work the supplier never hears about.
      const { lines, hidden } = capSpecLines(doc.splitTextToSize(safe(co.body), CONTENT_W - 170) as string[], 3)
      lines.forEach((line, i) => doc.text(line, MARGIN + 170, y + i * 11))
      if (hidden > 0) {
        truncatedSpec = true
        setText(doc, ACCENT)
        doc.setFont('helvetica', 'bold')
        doc.text(`+ ${hidden} more line${hidden === 1 ? '' : 's'} - see the job in the CRM`, MARGIN + 170, y + lines.length * 11)
      }
      y += (Math.max(1, lines.length) + (hidden > 0 ? 1 : 0)) * 11 + 5
    }
    if (data.changeOrders.length > 4) {
      truncatedSpec = true
      setText(doc, MUTED)
      doc.setFontSize(8)
      doc.text(`+ ${data.changeOrders.length - 4} more - see the job in the CRM`, MARGIN, y)
      y += 11
    }
    y += 12
  }

  // ---- Sections -------------------------------------------------------------
  const QTY_X = PAGE_W - MARGIN
  let truncated = false

  if (data.isEmpty) {
    setText(doc, MUTED)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    doc.text(
      'No measurement or sold scope on this job yet, so there is nothing to order.',
      MARGIN,
      y
    )
    doc.text('Add a roof measure in the CRM, then reprint.', MARGIN, y + 14)
    y += 34
  }

  for (const section of data.sections) {
    if (truncated) break
    if (y + 40 > BODY_FLOOR) {
      truncated = true
      break
    }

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
      if (y + 24 > BODY_FLOOR) {
        truncated = true
        break
      }

      setText(doc, INK)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(10)
      doc.text(safe(row.label), MARGIN, y)

      const qty = safe(row.qty || '-')
      doc.text(qty, QTY_X, y, { align: 'right' })

      // Reserve the right-hand column so a long detail never runs under the quantity.
      const qtyWidth = doc.getTextWidth(qty)
      const detailW = CONTENT_W - qtyWidth - 24
      y += 12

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
            if (y > BODY_FLOOR) {
              truncated = true
              break
            }
            doc.text(line, MARGIN, y)
            y += 9.5
          }
          if (truncated) break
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
      if (truncated) break
    }

    y += 12
  }

  // ---- Not on this order (supplier PO only) --------------------------------
  if (po && po.notOnThisOrder.length > 0 && !truncated) {
    if (y + 30 > BODY_FLOOR) {
      truncated = true
    } else {
      setText(doc, MUTED)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(8)
      doc.text('NOT ON THIS ORDER', MARGIN, y)
      y += 11
      doc.setFont('helvetica', 'normal')
      for (const line of po.notOnThisOrder) {
        if (y > BODY_FLOOR) {
          truncated = true
          break
        }
        doc.text(safe(line), MARGIN, y)
        y += 10
      }
      y += 6
    }
  }

  // ---- Received-by block ----------------------------------------------------
  if (!truncated && y + 54 < BODY_FLOOR) {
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
  }

  // ---- Footer ---------------------------------------------------------------
  setDraw(doc, RULE)
  doc.setLineWidth(0.5)
  doc.line(MARGIN, PAGE_H - 46, PAGE_W - MARGIN, PAGE_H - 46)

  setText(doc, MUTED)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7.5)
  doc.text(
    truncated
      ? safe(`Job ${data.jobNumber} · Trimmed to one page - full list is on the job in the CRM`)
      : safe(`Job ${data.jobNumber} · Confirm counts on site before the truck leaves`),
    MARGIN,
    PAGE_H - 33
  )
  doc.text(safe(data.orgName), PAGE_W - MARGIN, PAGE_H - 33, { align: 'right' })

  return { pdf: Buffer.from(doc.output('arraybuffer')), truncated: truncated || truncatedSpec }
}
