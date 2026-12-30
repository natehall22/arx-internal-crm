import type { OrgBrand } from '@/lib/org-brand'
import { PRODUCT_NAME } from '@/lib/product'
import { getAppUrl, type AppUrlOrg } from '@/lib/app-url'
import type { PayrollStatementPayload } from '@/lib/payroll-statement'
import { formatPayrollMoney } from '@/lib/payroll-format'
import { hasAdvanceBack, payTaxLine, payTotalWord } from '@/lib/paid-as'
import { payWord } from '@/lib/payroll-pay-sheet'
import {
  buildPayrollStatementPdfBuffer,
  buildSummaryRows,
  payrollStatementPdfFilename,
  type StatementLook,
} from '@/lib/pdf/payroll-statement'
import { getCrmEmailFrom, getMailTransport } from '@/lib/setter-email'

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** `linkOrg` = the paying company (loadOrgForLinks), so the link opens on its own address. */
export function buildPayrollStatementEmailUrl(periodId: string, linkOrg?: AppUrlOrg): string {
  return `${getAppUrl(linkOrg)}/commissions/statement/${periodId}`
}

export function buildPayrollStatementEmailSubject(statement: PayrollStatementPayload): string {
  return `Pay statement — ${statement.period.label} — ${formatPayrollMoney(statement.totals.netPayout)}`
}

export function buildPayrollStatementEmailHtml(input: {
  recipientName: string
  statement: PayrollStatementPayload
  statementUrl: string
  pdfAttached: boolean
  /** The company's own pay-type words (pay sheet labels), so the summary says what the PDF says. */
  labels?: Record<string, string>
  /** The company's pay-sheet "show math" switch: the reason money was taken back and the weekly-minimum math print only with it (as in the PDF). */
  showMath?: boolean
}): string {
  const { recipientName, statement, statementUrl, pdfAttached } = input
  const { period, totals } = statement

  const head: Array<{ label: string; value: string }> = [
    { label: 'Pay period', value: period.label },
    { label: 'Pay date', value: period.payDate },
    { label: payTotalWord(statement.paidAs, 'Net payout', hasAdvanceBack(statement.adjustments)), value: formatPayrollMoney(totals.netPayout) },
  ]
  const cell = 'padding: 8px 0; vertical-align: top;'
  const rowHtml = (label: string, value: string, detail?: string) =>
    `<tr><td style="${cell} color: #374151; width: 180px;">${escapeHtml(label)}</td><td style="${cell} color: #111827;">${escapeHtml(value)}${
      detail ? `<div style="color: #374151; font-size: 13px; margin-top: 4px;">${detail.split('\n').map(escapeHtml).join('<br>')}</div>` : ''
    }</td></tr>`
  // The earnings rows and where each comes from are the PDF's own rows (buildSummaryRows): one source for both.
  const earnings = buildSummaryRows(statement, { labels: input.labels ?? {}, showMath: input.showMath ?? false })
  const rowsHtml = [
    ...head.map((r) => rowHtml(r.label, r.value)),
    ...earnings.map((r) => rowHtml(r.label, r.amount, r.detail)),
    rowHtml('Period status', period.status),
  ].join('')

  const deficitHtml = totals.hasDeficit
    ? `<p style="color: #B91C1C; font-weight: 600;">Note: ${escapeHtml(payWord('commission_adjustments', input.labels).toLowerCase())} exceed earnings this period.</p>`
    : ''

  const taxLine = payTaxLine(statement.paidAs, hasAdvanceBack(statement.adjustments))
  const taxHtml = taxLine ? `<p style="color: #111827;">${escapeHtml(taxLine)}</p>` : ''

  const attachmentNote = pdfAttached
    ? 'A PDF summary is attached. Use the button below for the full statement in the CRM.'
    : 'Use the link below to view the full breakdown in the CRM.'

  return `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; padding: 20px; color: #111827;">
      <h2 style="margin: 0 0 16px;">Your pay statement</h2>
      <p style="color: #374151;">Hi ${escapeHtml(recipientName)},</p>
      <p style="color: #374151;">
        Your pay statement for <strong>${escapeHtml(period.label)}</strong> is ready.
        ${attachmentNote}
      </p>
      <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
        ${rowsHtml}
      </table>
      ${deficitHtml}${taxHtml}
      <p style="margin-top: 16px;">
        <a href="${escapeHtml(statementUrl)}" style="display: inline-block; background: #4F46E5; color: #fff; padding: 10px 16px; border-radius: 8px; text-decoration: none; font-weight: 600;">
          View pay statement in CRM
        </a>
      </p>
      <p style="color: #6B7280; font-size: 12px; margin-top: 16px;">
        This is an automated message from ${PRODUCT_NAME}. If you have questions, contact your manager or payroll admin.
      </p>
    </div>
  `
}

export async function sendPayrollStatementEmail(input: {
  to: string
  recipientName: string
  recipientUserId: string
  statement: PayrollStatementPayload
  /** The paying company's identity for the PDF header (getOrgBrand). */
  brand: OrgBrand
  /** The paying company's link target (lib/company-links loadOrgForLinks): the statement link uses its address. */
  linkOrg: AppUrlOrg
  /** The company's pay-document look (loadPayDocumentLook); left out = neutral colors and no math, the original company's bundled logo. */
  look?: StatementLook
  attachPdf?: boolean
  /** The paying company: a demo company's mail is logged, never sent. */
  orgId: string | null
}): Promise<{ statementUrl: string; pdfAttached: boolean }> {
  if (!process.env.SMTP_HOST) {
    throw new Error('SMTP is not configured')
  }

  const statementUrl = buildPayrollStatementEmailUrl(input.statement.period.id, input.linkOrg)
  let pdfAttached = false
  const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = []

  if (input.attachPdf !== false) {
    try {
      const pdfBuffer = buildPayrollStatementPdfBuffer(input.statement, { statementUrl, brand: input.brand, look: input.look })
      attachments.push({
        filename: payrollStatementPdfFilename(input.statement.period.label, input.recipientUserId),
        content: pdfBuffer,
        contentType: 'application/pdf',
      })
      pdfAttached = true
    } catch (err) {
      console.error('payroll statement PDF generation failed', err)
    }
  }

  const fromAddress = await getCrmEmailFrom(input.orgId)
  const html = buildPayrollStatementEmailHtml({
    recipientName: input.recipientName,
    statement: input.statement,
    statementUrl,
    pdfAttached,
    labels: input.look?.labels,
    showMath: input.look?.showMath,
  })

  await getMailTransport(input.orgId).sendMail({
    from: fromAddress,
    to: input.to,
    subject: buildPayrollStatementEmailSubject(input.statement),
    html,
    attachments,
  })

  return { statementUrl, pdfAttached }
}
