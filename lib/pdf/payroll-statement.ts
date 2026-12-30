import { sanitizeDocText } from '@/lib/pdf/pdf-text'
import { existsSync, readFileSync } from 'fs'
import { PRODUCT_NAME } from '@/lib/product'
import { join } from 'path'
import { jsPDF } from 'jspdf'
import type { LogoImage } from '@/lib/pdf/logo-fit'
import { BAND_H, dateWords, drawPayBand, drawTotalWord, payColors, type Rgb } from '@/lib/pdf/pay-band'
import type { PayrollStatementPayload } from '@/lib/payroll-statement'
import { usesOriginalCompanyAssets, type OrgBrand } from '@/lib/org-brand'
import { formatPayrollMoney } from '@/lib/payroll-format'
import { hasAdvanceBack, payTaxLine, payTotalWord } from '@/lib/paid-as'
import { adjustmentPayTypeLabel, adjustmentReasonVisible, DEFAULT_PAY_SHEET, jobLineLabel, payWord, type PaySheetSettings } from '@/lib/payroll-pay-sheet'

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

/**
 * The commission payout lines grouped per job, in statement order: one job paid on two lines (closer + setter on a self-gen) is one
 * entry with the two amounts added. Display only — the amounts are the statement's own `dealTotal`s, never a second calculation.
 */
export function commissionByJob(statement: Pick<PayrollStatementPayload, 'deals'>): Array<{ label: string; amount: number }> {
  const byJob = new Map<string, { label: string; cents: number }>()
  for (const d of statement.deals ?? []) {
    const key = d.jobId || `line-${byJob.size}`
    const cur = byJob.get(key)
    const cents = Math.round((Number(d.dealTotal) || 0) * 100)
    if (cur) cur.cents += cents
    else byJob.set(key, { label: jobLineLabel({ jobNumber: d.jobNumber, customer: d.customerName, address: d.address }) || 'Job', cents })
  }
  return Array.from(byJob.values()).map((j) => ({ label: j.label, amount: j.cents / 100 }))
}

const signedMoney = (n: number) => (n < 0 ? formatNegativePayrollMoney(-n) : formatPayrollMoney(n))

function buildActivitySummary(statement: PayrollStatementPayload, labels: Record<string, string>): string | null {
  const parts: string[] = []
  const jobs = commissionByJob(statement).length // the same entries the Commission row lists
  if (jobs > 0) parts.push(`${jobs} commission deal${jobs === 1 ? '' : 's'}`)
  if (statement.periodUnits && statement.periodUnits.total > 0) {
    const sit = statement.periodUnits.sitCount ?? 0
    const sale = statement.periodUnits.saleCount ?? 0
    if (sit > 0) parts.push(`${sit} sit${sit === 1 ? '' : 's'}`)
    if (sale > 0) parts.push(`${sale} sale${sale === 1 ? '' : 's'}`)
  }
  if (statement.hourly && statement.hourly.total > 0) {
    const h = statement.hourly
    parts.push(`${h.regularHours + h.overtimeHours} hourly hrs`)
  }
  if (statement.chargebacks.length > 0) {
    const n = new Set(statement.chargebacks.map((c) => c.chargebackId)).size
    parts.push(`${n} ${payWord(n === 1 ? 'commission_adjustment' : 'commission_adjustments', labels).toLowerCase()}`)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

/** `detail` = where the amount comes from; several items are separated by "\n" (each prints on its own line). */
export type SummaryRow = { label: string; detail?: string; amount: string; red?: boolean }

/**
 * The earnings rows, each with where its money comes from (Nathan, 2026-12-17: the Detail column was blank). Every detail is read from the
 * same statement fields that make the amount: Commission = one line per job (job · customer · street · amount); Hourly = hours × rate;
 * Sit / sale = count × rate; Bonuses = one line each; Commission adjustments (code: chargebacks) = the job each is against (its reason only with "show math", the same rule
 * as `redactStatementReasons`). Fixes are one row each, in the pay sheet's words (a fix tied to a job is that job's Commission or
 * Withholding, with its job label). The typed reason prints under it per `adjustmentReasonVisible`. Amounts unchanged. Pure.
 */
export function buildSummaryRows(statement: PayrollStatementPayload, look: Pick<PaySheetSettings, 'labels' | 'showMath'>): SummaryRow[] {
  const jobs = commissionByJob(statement)
  const rows: SummaryRow[] = [
    {
      label: payWord('statement_commission', look.labels),
      amount: formatPayrollMoney(statement.totals.grossCommission),
      detail: jobs.length > 0 ? jobs.map((j) => `${j.label} · ${signedMoney(j.amount)}`).join('\n') : 'No commission this week',
    },
  ]

  const h = statement.hourly
  const hourlyLines: string[] = []
  const hrs = (n: number, word: string) => `${n} ${word} ${n === 1 ? 'hr' : 'hrs'}`
  if (h && h.total > 0) {
    // The row's amount is the stored hourly pay. The hours × rate lines are shown only when they add up to it to the cent; otherwise
    // (stored pay differs from the computed split) one line gives the hours and the row's own amount, so the detail never disagrees.
    const splitCents = Math.round(h.regularEarnings * 100) + Math.round(h.overtimeEarnings * 100)
    if (splitCents === Math.round(h.total * 100)) {
      if (h.regularHours > 0) hourlyLines.push(`${hrs(h.regularHours, 'regular')} × ${formatPayrollMoney(h.hourlyRate)}/hr = ${formatPayrollMoney(h.regularEarnings)}`)
      if (h.overtimeHours > 0) hourlyLines.push(`${hrs(h.overtimeHours, 'overtime')} × ${formatPayrollMoney(h.overtimeEarnings / h.overtimeHours)}/hr = ${formatPayrollMoney(h.overtimeEarnings)}`)
    }
    if (hourlyLines.length === 0) {
      const parts = [h.regularHours > 0 ? hrs(h.regularHours, 'regular') : '', h.overtimeHours > 0 ? hrs(h.overtimeHours, 'overtime') : ''].filter(Boolean)
      hourlyLines.push(`${parts.length > 0 ? parts.join(' + ') : 'Hourly pay'} · ${formatPayrollMoney(h.total)}`)
    }
  }
  rows.push({ label: 'Hourly', amount: formatPayrollMoney(statement.totals.hourlyEarnings), detail: hourlyLines.length > 0 ? hourlyLines.join('\n') : 'No hours this week' })

  if (statement.totals.periodUnitEarnings > 0 && statement.periodUnits) {
    // A week approved before per-unit detail was stored has no components: the row then shows its amount only.
    const unitParts = (statement.periodUnits.components ?? []).filter((c) => c.count > 0).map((c) => `${c.count} ${c.label.toLowerCase()} × ${formatPayrollMoney(c.rate)} = ${formatPayrollMoney(c.amount)}`)
    rows.push({ label: 'Sit / sale pay', amount: formatPayrollMoney(statement.totals.periodUnitEarnings), detail: unitParts.length > 0 ? unitParts.join('\n') : undefined })
  }

  if (statement.totals.bonusEarnings > 0) {
    const items = (statement.bonuses ?? []).map((b) => `${(b.description ?? '').trim() || titleCaseStatus(b.bonusType)} · ${signedMoney(b.amount)}`)
    rows.push({ label: 'Bonuses', amount: formatPayrollMoney(statement.totals.bonusEarnings), detail: items.length > 0 ? items.join('\n') : undefined })
  }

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

  // Money taken back (code name: chargeback). Reps read "Commission adjustments" / "Advance recovered: <job>, <reason>" (Nathan 2026-12-17,
  // legal). One taken back across two payout lines is one entry (amounts added, in cents).
  const cbs = new Map<string, { label: string; cents: number }>()
  for (const c of statement.chargebacks ?? []) {
    const cur = cbs.get(c.chargebackId)
    const cents = Math.round((Number(c.appliedAmount) || 0) * 100)
    if (cur) {
      cur.cents += cents
      continue
    }
    const reason = look.showMath ? (c.reason ?? '').trim() : ''
    const what = [c.jobLabel, reason].filter(Boolean).join(', ')
    cbs.set(c.chargebackId, { label: `${payWord('advance_recovered', look.labels)}${what ? `: ${what}` : ''}`, cents })
  }
  rows.push({
    label: payWord('commission_adjustments', look.labels),
    amount: formatNegativePayrollMoney(statement.totals.chargebacksApplied),
    red: statement.totals.chargebacksApplied > 0,
    detail: cbs.size > 0 ? Array.from(cbs.values()).map((c) => `${c.label} · ${formatNegativePayrollMoney(c.cents / 100)}`).join('\n') : 'None',
  })
  return rows
}

/**
 * The pay statement summary: landscape letter like the pay sheet, the same header band, the company's own colors and logo. Laid out
 * top-down: every block's height is measured from its wrapped text before the next one is placed, so nothing can overlap whatever the
 * text length; a long list continues on a new page with its header repeated (a row longer than a page is split). No footer. The Detail
 * column says where each amount comes from (`buildSummaryRows`); the CRM link adds dates and hold status.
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
    const adjWord = payWord('commission_adjustments', look.labels).toLowerCase()
    const title = `Deficit — ${adjWord} exceed earnings`
    font(false, 9)
    const bodyLines = wrapToWidth(doc, `${payTotalWord(statement.paidAs, 'Net payout', hasAdvanceBack(statement.adjustments))} ${formatPayrollMoney(statement.totals.netPayout)} after ${formatNegativePayrollMoney(statement.totals.chargebacksApplied)} in ${adjWord}.`, contentW - 24)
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
  // A row is as tall as its tallest wrapped cell. A row taller than what is left of the page (a long list of jobs) is split: the lines that
  // fit are drawn, the rest continue on the next page under a repeated header as "<label> (continued)"; the amount prints once, on the first part.
  const LINE = 12
  const PAD = 14
  for (const row of buildSummaryRows(statement, look)) {
    font(false, 9)
    let detailLines = row.detail ? row.detail.split('\n').flatMap((item) => wrapToWidth(doc, item, cols[1].width - 16)) : ['']
    let first = true
    while (true) {
      font(false, 10)
      const labelLines = wrapToWidth(doc, first ? row.label : `${row.label} (continued)`, cols[0].width - 16)
      const fitsLines = Math.floor((bottom - y - PAD) / LINE)
      const need = Math.max(labelLines.length, detailLines.length)
      if (need > fitsLines) {
        // Split only a long list, and only when a useful part (3+ lines) fits; otherwise start the row on a fresh page.
        const canSplit = detailLines.length > labelLines.length && fitsLines >= Math.max(3, labelLines.length)
        if (!canSplit) {
          if (y > M + 24 + 0.01) {
            doc.addPage()
            y = M
            drawHeader()
            continue
          }
          // already at the top of a page: fall through and split at what fits
        }
      }
      const take = need > fitsLines ? Math.max(1, Math.max(fitsLines, labelLines.length)) : need
      const part = detailLines.slice(0, take)
      const n = Math.max(labelLines.length, part.length)
      const rowH = PAD + n * LINE
      stroke(c.accent)
      doc.setLineWidth(0.5)
      doc.rect(M, y, contentW, rowH, 'S')
      doc.line(M + cols[0].width, y, M + cols[0].width, y + rowH)
      doc.line(M + cols[0].width + cols[1].width, y, M + cols[0].width + cols[1].width, y + rowH)
      ink(c.text)
      font(false, 10)
      doc.text(labelLines, M + 8, y + 17, { lineHeightFactor: 1.2 })
      font(false, 9)
      if (row.detail && part.length > 0) doc.text(part, M + cols[0].width + 8, y + 17, { lineHeightFactor: LINE / 9 })
      if (first) {
        font(false, 10)
        ink(row.red ? RED : c.text)
        doc.text(row.amount, M + contentW - 8, y + 17, { align: 'right' })
      }
      y += rowH
      detailLines = detailLines.slice(take)
      first = false
      if (detailLines.length === 0) break
      doc.addPage()
      y = M
      drawHeader()
    }
  }
  y += 16

  const activity = buildActivitySummary(statement, look.labels)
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

  const taxLine = payTaxLine(statement.paidAs, hasAdvanceBack(statement.adjustments))
  if (taxLine) {
    font(false, 9)
    if (y + 12 > bottom) {
      doc.addPage()
      y = M
    }
    ink(c.text)
    doc.text(taxLine, M, y + 9)
    y += 24
  }

  // Bottom row: the CRM pointer (left) and the net payout block (right, same block as the pay sheet's total). Each is measured first;
  // the row is as tall as the taller one and moves to a new page whole when it does not fit.
  const netW = 300
  const calloutW = contentW - netW - 20
  font(false, 9)
  const detailLines = wrapToWidth(
    doc,
    `Every line with its dates and hold status is in ${PRODUCT_NAME}, using the link in your pay statement email.`,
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
  drawTotalWord(doc, payTotalWord(statement.paidAs, 'Net payout', hasAdvanceBack(statement.adjustments)).toUpperCase(), formatPayrollMoney(statement.totals.netPayout), { x: W - M - netW, y, width: netW })
  font(true, 20)
  doc.text(formatPayrollMoney(statement.totals.netPayout), W - M - 14, y + 31, { align: 'right' })

  return Buffer.from(doc.output('arraybuffer'))
}

export function payrollStatementPdfFilename(periodLabel: string, userId: string): string {
  const safeLabel = periodLabel.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'period'
  return `pay-statement-${safeLabel}-${userId.slice(0, 8)}.pdf`
}
