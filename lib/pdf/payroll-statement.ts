import { sanitizeDocText } from '@/lib/pdf/pdf-text'
import { existsSync, readFileSync } from 'fs'
import { PRODUCT_NAME } from '@/lib/product'
import { join } from 'path'
import { jsPDF } from 'jspdf'
import type { LogoImage } from '@/lib/pdf/logo-fit'
import { BAND_H, dateWords, drawPayBand, payColors, type Rgb } from '@/lib/pdf/pay-band'
import type { PayrollStatementPayload } from '@/lib/payroll-statement'
import { usesOriginalCompanyAssets, type OrgBrand } from '@/lib/org-brand'
import { formatPayrollMoney } from '@/lib/payroll-format'
import { adjustmentPayTypeLabel, adjustmentReasonVisible, DEFAULT_PAY_SHEET, jobLineLabel, type PaySheetSettings } from '@/lib/payroll-pay-sheet'

/** Alert colors only: everything else (band, borders, ink) is the company's own pay-sheet colors. */
const RED: Rgb = [185, 28, 28]
const ALERT_BG: Rgb = [254, 242, 242]

const LOGO_PATH = join(process.cwd(), 'public', 'brand', 'arx-shield.png') // the original company's artwork only (see usesOriginalCompanyAssets)

/** ASCII hyphen-minus — avoids garbled U+2212 in Helvetica */
export function formatNegativePayrollMoney(n: number): string {
  const abs = Math.abs(Number(n) || 0)
  if (Math.round(abs * 100) === 0) return formatPayrollMoney(0) // never "-$0.00"
  return `-${abs.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}`
}

function titleCaseStatus(status: string): string {
  return status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

/**
 * Lines of `text` (jsPDF splitTextToSize) that each fit `width` at the document's CURRENT font and size. Breaks at spaces; a single word
 * wider than the width (a long link) is broken inside the word, so no line can ever run past its column. Always at least one line.
 */
export function wrapToWidth(doc: jsPDF, text: string, width: number): string[] {
  const out: string[] = []
  for (const line of doc.splitTextToSize(String(text ?? ''), width) as string[]) {
    // splitTextToSize leaves a single word wider than the column whole; break such a word (a long link) inside itself.
    let rest = line
    while (doc.getTextWidth(rest) > width && rest.length > 1) {
      let n = rest.length - 1
      while (n > 1 && doc.getTextWidth(rest.slice(0, n)) > width) n -= 1
      out.push(rest.slice(0, n))
      rest = rest.slice(n)
    }
    out.push(rest)
  }
  return out.length > 0 ? out : ['']
}

/** What the pay statement is drawn with: the company's pay-sheet look (colors, plain-word labels, math switch) and its logo. */
export type StatementLook = Pick<PaySheetSettings, 'colors' | 'showMath' | 'labels'> & {
  /** The company's own logo bytes; null = draw none; left out = the original company's bundled artwork (nobody else's). */
  logo?: LogoImage | null
}

function buildActivitySummary(statement: PayrollStatementPayload): string | null {
  const parts: string[] = []
  if (statement.deals.length > 0) {
    parts.push(`${statement.deals.length} commission deal${statement.deals.length === 1 ? '' : 's'}`)
  }
  if (statement.periodUnits && statement.periodUnits.total > 0) {
    const sit = statement.periodUnits.sitCount
    const sale = statement.periodUnits.saleCount
    if (sit > 0) parts.push(`${sit} sit${sit === 1 ? '' : 's'}`)
    if (sale > 0) parts.push(`${sale} sale${sale === 1 ? '' : 's'}`)
  }
  if (statement.hourly && statement.hourly.total > 0) {
    const h = statement.hourly
    parts.push(`${h.regularHours + h.overtimeHours} hourly hrs`)
  }
  if (statement.chargebacks.length > 0) {
    parts.push(`${statement.chargebacks.length} chargeback${statement.chargebacks.length === 1 ? '' : 's'}`)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

type SummaryRow = { label: string; detail?: string; amount: string; red?: boolean }

/** The earnings rows. Fixes are one row each, in the pay sheet's words (a fix tied to a job is that job's Commission or Withholding, with its job label). The typed reason prints under it per `adjustmentReasonVisible` (always for a fix / withholding; the weekly-minimum math only with "show math"). Pure. */
export function buildSummaryRows(statement: PayrollStatementPayload, look: Pick<PaySheetSettings, 'labels' | 'showMath'>): SummaryRow[] {
  const rows: SummaryRow[] = [{ label: 'Commission', amount: formatPayrollMoney(statement.totals.grossCommission) }]

  if (statement.hourly) {
    const h = statement.hourly
    rows.push({
      label: 'Hourly',
      amount: formatPayrollMoney(statement.totals.hourlyEarnings),
      detail: h.total > 0 ? `${h.regularHours} reg + ${h.overtimeHours} OT hrs @ ${formatPayrollMoney(h.hourlyRate)}/hr` : undefined,
    })
  } else {
    rows.push({ label: 'Hourly', amount: formatPayrollMoney(statement.totals.hourlyEarnings) })
  }

  if (statement.totals.periodUnitEarnings > 0 && statement.periodUnits) {
    const unitParts = statement.periodUnits.components.filter((c) => c.count > 0).map((c) => `${c.count} ${c.label.toLowerCase()}`)
    rows.push({ label: 'Sit / sale pay', amount: formatPayrollMoney(statement.totals.periodUnitEarnings), detail: unitParts.length > 0 ? unitParts.join(', ') : undefined })
  }

  if (statement.totals.bonusEarnings > 0) rows.push({ label: 'Bonuses', amount: formatPayrollMoney(statement.totals.bonusEarnings) })

  for (const a of statement.adjustments ?? []) {
    if (Math.round(a.amount * 100) === 0) continue
    const who = a.jobId ? jobLineLabel({ jobNumber: a.jobNumber, customer: a.customer, address: a.address }) : ''
    const reason = adjustmentReasonVisible(a.kind, look.showMath) ? a.reason.trim() : ''
    rows.push({
      label: adjustmentPayTypeLabel({ kind: a.kind, jobId: a.jobId, amount: a.amount }, look.labels),
      detail: [who, reason].filter(Boolean).join(' — ') || undefined,
      amount: formatPayrollMoney(a.amount),
    })
  }

  rows.push({ label: 'Chargebacks', amount: formatNegativePayrollMoney(statement.totals.chargebacksApplied), red: statement.totals.chargebacksApplied > 0 })
  return rows
}

/**
 * The pay statement summary: landscape letter like the pay sheet, the same header band, the company's own colors and logo. Laid out
 * top-down: every block's height is measured from its wrapped text before the next one is placed, so nothing can overlap whatever the
 * text length; a long list continues on a new page with its header repeated. No footer. Customer/deal detail lives in the CRM link.
 */
export function buildPayrollStatementPdfBuffer(
  statement: PayrollStatementPayload,
  opts: { statementUrl?: string; brand: OrgBrand; look?: StatementLook }
): Buffer {
  const look = opts.look ?? { ...DEFAULT_PAY_SHEET }
  const c = payColors(look.colors)
  let logo: LogoImage | null = null
  if (look.logo !== undefined) logo = look.logo
  else if (usesOriginalCompanyAssets(opts.brand) && existsSync(LOGO_PATH)) {
    try {
      logo = { data: `data:image/png;base64,${readFileSync(LOGO_PATH).toString('base64')}`, format: 'PNG' }
    } catch {
      logo = null /* skip broken logo */
    }
  }

  const doc = sanitizeDocText(new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' }))
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 36
  const contentW = W - 2 * M
  const bottom = H - M
  const ink = (col: Rgb) => doc.setTextColor(col[0], col[1], col[2])
  const fill = (col: Rgb) => doc.setFillColor(col[0], col[1], col[2])
  const stroke = (col: Rgb) => doc.setDrawColor(col[0], col[1], col[2])
  const font = (bold: boolean, size: number) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal')
    doc.setFontSize(size)
  }

  drawPayBand(doc, { pageW: W, margin: M, primary: c.primary, logo, companyName: opts.brand.name, subtitle: 'Pay statement summary', person: statement.rep.name, payDateLine: `Pay date ${dateWords(statement.period.payDate)}` })
  let y = BAND_H + 24

  // Meta card: period / pay date / status, each value wrapped inside its own cell.
  const metaRows: Array<[string, string]> = [
    ['Period', statement.period.label],
    ['Pay date', dateWords(statement.period.payDate)],
    ['Status', titleCaseStatus(statement.period.status)],
  ]
  const metaCellW = contentW / 3
  font(true, 10)
  const metaLines = metaRows.map(([, v]) => wrapToWidth(doc, v, metaCellW - 24))
  const metaH = 14 + 11 + Math.max(...metaLines.map((l) => l.length)) * 13 + 8
  fill(c.light)
  stroke(c.accent)
  doc.setLineWidth(0.5)
  doc.rect(M, y, contentW, metaH, 'FD')
  metaRows.forEach(([label], i) => {
    const mx = M + 12 + i * metaCellW
    font(false, 8)
    ink(c.text)
    doc.text(label.toUpperCase(), mx, y + 15)
    font(true, 10)
    doc.text(metaLines[i], mx, y + 28, { lineHeightFactor: 1.3 })
  })
  y += metaH + 16

  if (statement.totals.hasDeficit) {
    const title = 'Deficit — chargebacks exceed earnings'
    font(false, 9)
    const bodyLines = wrapToWidth(doc, `Net payout ${formatPayrollMoney(statement.totals.netPayout)} after ${formatNegativePayrollMoney(statement.totals.chargebacksApplied)} in chargebacks.`, contentW - 24)
    const h = 14 + 14 + bodyLines.length * 12 - 2
    fill(ALERT_BG)
    stroke(RED)
    doc.setLineWidth(1)
    doc.rect(M, y, contentW, h, 'FD')
    font(true, 9)
    ink(RED)
    doc.text(title, M + 12, y + 16)
    font(false, 9)
    doc.text(bodyLines, M + 12, y + 30, { lineHeightFactor: 12 / 9 })
    y += h + 16
  }

  // Earnings table: Category | Detail | Amount. A row is as tall as its tallest wrapped cell.
  const cols = [
    { key: 'label', title: 'Category', width: 190 },
    { key: 'detail', title: 'Detail', width: contentW - 190 - 130 },
    { key: 'amount', title: 'Amount', width: 130, right: true },
  ] as const
  const drawHeader = () => {
    fill(c.light)
    stroke(c.accent)
    doc.setLineWidth(0.5)
    doc.rect(M, y, contentW, 24, 'FD')
    font(true, 10)
    ink(c.text)
    let cx = M
    for (const col of cols) {
      if (cx !== M) doc.line(cx, y, cx, y + 24)
      if ('right' in col) doc.text(col.title, cx + col.width - 8, y + 16, { align: 'right' })
      else doc.text(col.title, cx + 8, y + 16)
      cx += col.width
    }
    y += 24
  }
  drawHeader()
  for (const row of buildSummaryRows(statement, look)) {
    font(false, 10)
    const labelLines = wrapToWidth(doc, row.label, cols[0].width - 16)
    font(false, 9)
    const detailLines = row.detail ? wrapToWidth(doc, row.detail, cols[1].width - 16) : ['']
    const n = Math.max(labelLines.length, detailLines.length)
    const rowH = 14 + n * 12
    if (y + rowH > bottom) {
      doc.addPage()
      y = M
      drawHeader()
    }
    stroke(c.accent)
    doc.setLineWidth(0.5)
    doc.rect(M, y, contentW, rowH, 'S')
    doc.line(M + cols[0].width, y, M + cols[0].width, y + rowH)
    doc.line(M + cols[0].width + cols[1].width, y, M + cols[0].width + cols[1].width, y + rowH)
    ink(c.text)
    font(false, 10)
    doc.text(labelLines, M + 8, y + 17, { lineHeightFactor: 1.2 })
    font(false, 9)
    if (row.detail) doc.text(detailLines, M + cols[0].width + 8, y + 17, { lineHeightFactor: 12 / 9 })
    font(false, 10)
    ink(row.red ? RED : c.text)
    doc.text(row.amount, M + contentW - 8, y + 17, { align: 'right' })
    y += rowH
  }
  y += 16

  const activity = buildActivitySummary(statement)
  if (activity) {
    font(false, 9)
    const lines = wrapToWidth(doc, `Period activity: ${activity}`, contentW)
    const h = lines.length * 12
    if (y + h > bottom) {
      doc.addPage()
      y = M
    }
    ink(c.text)
    doc.text(lines, M, y + 9, { lineHeightFactor: 12 / 9 })
    y += h + 12
  }

  // Bottom row: the CRM pointer (left) and the net payout block (right, same block as the pay sheet's total). Each is measured first;
  // the row is as tall as the taller one and moves to a new page whole when it does not fit.
  const netW = 300
  const calloutW = contentW - netW - 20
  font(false, 9)
  const detailLines = wrapToWidth(
    doc,
    `Deal-level commission, sit/sale line items, and chargeback detail are available in ${PRODUCT_NAME} using the link in your pay statement email.`,
    calloutW - 24
  )
  font(false, 8)
  const linkLines = opts.statementUrl ? wrapToWidth(doc, opts.statementUrl, calloutW - 24) : []
  const calloutH = 14 + 14 + detailLines.length * 12 + (linkLines.length > 0 ? 6 + linkLines.length * 10 : 0) + 6
  const rowH = Math.max(calloutH, 46)
  if (y + rowH > bottom) {
    doc.addPage()
    y = M
  }
  fill(c.light)
  stroke(c.accent)
  doc.setLineWidth(0.5)
  doc.rect(M, y, calloutW, calloutH, 'FD')
  font(true, 9)
  ink(c.text)
  doc.text('Full statement detail', M + 12, y + 16)
  font(false, 9)
  doc.text(detailLines, M + 12, y + 30, { lineHeightFactor: 12 / 9 })
  if (linkLines.length > 0) {
    font(false, 8)
    doc.text(linkLines, M + 12, y + 30 + detailLines.length * 12 + 6, { lineHeightFactor: 10 / 8 })
  }

  fill(c.primary)
  doc.rect(W - M - netW, y, netW, 46, 'F')
  ink([255, 255, 255])
  font(true, 11)
  doc.text('NET PAYOUT', W - M - netW + 14, y + 28)
  font(true, 20)
  doc.text(formatPayrollMoney(statement.totals.netPayout), W - M - 14, y + 31, { align: 'right' })

  return Buffer.from(doc.output('arraybuffer'))
}

export function payrollStatementPdfFilename(periodLabel: string, userId: string): string {
  const safeLabel = periodLabel.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'period'
  return `pay-statement-${safeLabel}-${userId.slice(0, 8)}.pdf`
}
