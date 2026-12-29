/**
 * The invoice in an email: the same view and the same company color as the paper (lib/invoice-paper.ts), for a single and a master
 * invoice. Tables and inline styles only, and two columns, so it holds in every mail app and on a phone. Pure.
 */
import { PAID_COLORS, paperColors } from '@/lib/invoice-paper-colors'
import { customerButton, INK } from '@/lib/company-look'
import { emailLogoImg, type EmailLogo } from '@/lib/customer-email-layout'
import { escapeHtml } from '@/lib/html'
import { batchLineWhere, type BatchDocument } from '@/lib/invoice-batch'
import { invoiceItemDateLabel } from '@/lib/invoice-lines'
import { batchPaper, type InvoicePaperView } from '@/lib/invoice-paper'
import { formatCurrency } from '@/lib/job-payments'

/** The company's own logo (lib/email-logo.ts) and paper color. Neither = its name and near-black. */
export type EmailFace = { logo?: EmailLogo | null; color?: string | null }

const LINE = '#e5e3dc'
const lines = (s: string) => escapeHtml(s).replace(/\n/g, '<br>')

export function invoiceEmailHtml(v: InvoicePaperView, o: EmailFace & { due: string; button: { label: string; href: string } | null }): string {
  const paid = v.kind === 'paid'
  const { rule, panel } = paperColors(o.color)
  const btn = customerButton(o.color)
  const logo = emailLogoImg(o.logo, v.company.name, 12)
  const text = `font-size:15px;line-height:1.5;color:${INK};`
  const label = `font-size:14px;line-height:1.5;color:${INK};`
  const td = `padding:12px 0;border-bottom:1px solid ${LINE};vertical-align:top;${text}`
  const row = (a: string, b: string, style = '') => `<tr><td style="padding:5px 0;${text}${style}">${escapeHtml(a)}</td><td style="padding:5px 0 5px 16px;text-align:right;white-space:nowrap;${text}${style}">${escapeHtml(b)}</td></tr>`
  const table = 'role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;'
  const po = v.facts.find((f) => f.label === 'PO #')
  const last = `border-top:2px solid ${paid ? PAID_COLORS.solid : rule};padding-top:12px;font-size:19px;font-weight:700;`
  const phone = v.company.phone
  return `<div style="font-family:Inter,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px 16px;color:${INK};background:#ffffff;">
  ${logo}
  <div style="font-size:${logo ? 15 : 21}px;line-height:1.4;font-weight:700;color:${INK};">${escapeHtml(v.company.name)}</div>
  ${v.company.address ? `<div style="${text}">${lines(v.company.address)}</div>` : ''}
  ${phone || v.company.email ? `<div style="${text}">${[phone, v.company.email].filter(Boolean).map(escapeHtml).join(' · ')}</div>` : ''}
  <h1 style="font-size:24px;line-height:1.3;margin:24px 0 12px;color:${INK};">Invoice ${escapeHtml(v.number)}</h1>
  <table ${table}border-collapse:separate;background:${paid ? PAID_COLORS.panel : panel};border-radius:14px;"><tr><td style="padding:18px 20px;">
    <div style="${label}">${escapeHtml(v.headline.label)}</div>
    <div style="font-size:32px;line-height:1.25;font-weight:700;color:${paid ? PAID_COLORS.ink : INK};">${escapeHtml(v.headline.value)}</div>
    ${o.due ? `<div style="${text}font-weight:600;">${escapeHtml(o.due)}</div>` : ''}
    ${o.button ? `<div style="margin-top:14px;"><a href="${escapeHtml(o.button.href)}" style="display:inline-block;background:${btn.fill};color:${btn.text};padding:14px 24px;border-radius:10px;text-decoration:none;font-size:16px;font-weight:700;">${escapeHtml(o.button.label)}</a></div>` : ''}
  </td></tr></table>
  <div style="margin-top:22px;${label}">Bill to</div>
  <div style="${text}font-weight:700;">${escapeHtml(v.billTo.name)}</div>
  ${v.billTo.lines.map((l) => `<div style="${text}">${lines(l)}</div>`).join('')}
  ${po ? `<div style="${text}font-weight:700;">PO # ${escapeHtml(po.value)}</div>` : ''}
  <table ${table}margin:24px 0 10px;">
    <tr><th style="text-align:left;padding:0 0 8px;font-size:14px;color:${INK};border-bottom:2px solid ${rule};">${escapeHtml(v.columns[0])}</th>${v.amounts ? `<th style="text-align:right;padding:0 0 8px;font-size:14px;color:${INK};border-bottom:2px solid ${rule};">${escapeHtml(v.columns[v.columns.length - 1])}</th>` : ''}</tr>
    ${v.rows.map((r) => `<tr><td style="${td}"><div style="font-weight:600;">${escapeHtml(r.title)}</div>${r.sub ? `<div>${lines(r.sub)}</div>` : ''}${r.small ? `<div>${escapeHtml(r.small)}</div>` : ''}</td>${v.amounts ? `<td style="${td}padding-left:16px;text-align:right;white-space:nowrap;font-weight:600;">${escapeHtml(r.amount)}</td>` : ''}</tr>`).join('')}
  </table>
  <table ${table}">${v.totals.map((t) => row(t.label, t.value, t.strong ? 'font-weight:700;' : '')).join('')}${row(v.balance.label, v.balance.value, last)}</table>
  ${v.note ? `<div style="margin-top:22px;${text}">${lines(v.note.text)}</div>` : ''}
  <div style="margin-top:22px;${text}">Questions about this invoice? Reply to this email${phone ? ` or call ${escapeHtml(phone)}` : ''}.</div>
</div>`
}

/** Pure: the master invoice email (subject, HTML, plain text). `portalUrl` = the one portal page for the whole thing. */
export function renderBatchEmail(doc: BatchDocument, opts: { portalUrl?: string | null } & EmailFace = {}): { subject: string; html: string; text: string } {
  const money = formatCurrency
  const { company, billTo } = doc
  const showCommunity = !doc.development
  const subject = `Invoice ${doc.batch.number}${doc.development ? ` — ${doc.development}` : ''}${company.legalName ? ` from ${company.legalName}` : ''}`
  const html = invoiceEmailHtml(batchPaper({ ...doc, issued: true }, ''), {
    ...opts,
    due: `${doc.lines.length} job${doc.lines.length === 1 ? '' : 's'}${doc.balanceCents <= 0 ? (doc.paidOn ? ` · paid ${invoiceItemDateLabel(doc.paidOn)}` : '') : doc.dueAt ? ` · due ${invoiceItemDateLabel(doc.dueAt)}` : ''}`,
    button: opts.portalUrl ? { label: 'View this invoice online', href: opts.portalUrl } : null,
  })
  const text = [
    company.legalName,
    `Invoice ${doc.batch.number}${doc.development ? ` — ${doc.development}` : ''}`,
    billTo.name,
    '',
    ...doc.lines.map((l) => `${batchLineWhere(l, showCommunity) || `Job ${l.jobNumber}`} (job ${l.jobNumber}${l.customerPo ? `, PO ${l.customerPo}` : ''}): ${money(l.amountCents)}`),
    '',
    `Total ${money(doc.totalCents)}`,
    `Balance due ${doc.balanceCents <= 0 ? 'Paid — thank you' : money(doc.balanceCents)}`,
    ...(opts.portalUrl ? ['', `View online: ${opts.portalUrl}`] : []),
    ...(doc.batch.publicNote ? ['', doc.batch.publicNote] : []),
    '',
    `Questions? Reply to this email${company.phone ? ` or call ${company.phone}` : ''}.`,
  ].join('\n')
  return { subject, html, text }
}
