/**
 * Emailing an invoice to the customer, rendered from THE invoice model (lib/invoice-document.ts) — the company's own
 * name, address, phone and email (never the product's). Every invoice — a job's or a recurring service's — is really
 * emailed by `sendCustomerInvoice` (the office's "Send invoice" used to only mark a job invoice sent; nothing reached the
 * customer). With online payments on, `sendCustomerInvoiceOnline` (lib/online-payments/autopay.ts) passes a pay link
 * (`payUrl`) while anything is still owed, and charges a card on file first for invoices without a job.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { buyerEmailsOf } from '@/lib/funding/invoice-payer'
import { formatCurrency } from '@/lib/job-payments'
import { lotPoRefusal } from '@/lib/lot-jobs'
import { finalizeAndSendInvoice, issueDatesFor } from '@/lib/invoices'
import { loadEmailLogo } from '@/lib/email-logo'
import { quantityNote, type InvoiceDocItem } from '@/lib/invoice-line-prices'
import { invoicePaper, showsSubtotal } from '@/lib/invoice-paper'
import { invoiceEmailHtml, type EmailFace } from '@/lib/invoice-paper-email'
import { paperColorOf, settingsOfRow } from '@/lib/company-look'
import { invoiceItemDateLabel, invoiceItemPriceLabel, invoiceItemQtyLabel } from '@/lib/invoice-lines'
import { isUsableCustomerEmail, loadInvoiceDocument, type InvoiceDocument } from '@/lib/invoice-document'
import { dueLabel } from '@/lib/payment-terms'
import type { EmailCompany } from '@/lib/customer-email-layout'
import { tryOrgAppUrl } from '@/lib/company-links'
import { companyIdentity } from '@/lib/customer-messages-db'
import { normalizeEmail } from '@/lib/customer-message-channels'
import { suppressionOf } from '@/lib/customer-message-suppressions'
import { isMissingColumn } from '@/lib/supabase/errors'
import { getMailTransport } from '@/lib/setter-email'
import { formatFromHeader } from '@/lib/crm-email-from'
import { orgDb } from '@/lib/supabase/org-db'
import type { JobInvoice } from '@/lib/types/invoices'

const money = formatCurrency

/** A house on a master invoice goes out with it, never on its own (checked on the invoice row itself, so it fails closed). */
export const ON_MASTER_INVOICE = 'This invoice is part of a master invoice. Send the master invoice instead.'

function dateLabel(ymd: string | null | undefined): string {
  return invoiceItemDateLabel(ymd ?? null)
}

/** One line of the plain text: with its price, or the work alone (its quantity when not 1, its amount when it is a credit). */
function lineText(it: InvoiceDocItem, hidden: boolean): string {
  const words = `${it.description}${it.service_date ? ` (${dateLabel(it.service_date)})` : ''}`
  if (!hidden) return `${words}: ${invoiceItemQtyLabel(it)} × ${invoiceItemPriceLabel({ unit: it.unit, unit_price_cents: it.unit_price_cents ?? 0 })} = ${money(it.line_total_cents ?? 0)}`
  const qty = quantityNote(it.qty)
  return `${words}${qty ? ` (${qty})` : ''}${it.line_total_cents === null ? '' : `: ${money(it.line_total_cents)}`}`
}

/** Pure: subject + HTML + plain text for one invoice. `payUrl` is the hook for online payment (null today). */
export function renderInvoiceEmail(doc: InvoiceDocument, opts: { payUrl?: string | null } & EmailFace = {}): { subject: string; html: string; text: string } {
  const { invoice, company, billTo } = doc
  const from = company.legalName || 'us'
  const subject = `Invoice ${invoice.invoice_number}${company.legalName ? ` from ${company.legalName}` : ''}`
  // Paid: the day it was paid in full, or nothing when that is not known. Never a due day for money that is already in.
  const due = doc.isPaid ? (doc.paidOn ? `Paid ${dateLabel(doc.paidOn)}` : '') : dueLabel(invoice.issued_at, invoice.due_at, dateLabel)
  // An invoice on its way out is never a draft: sending issues it right after (sendCustomerInvoice).
  const view = invoicePaper(invoice.status === 'draft' ? { ...doc, invoice: { ...invoice, status: 'sent' } } : doc)
  const html = invoiceEmailHtml(
    // The old office-only notes field stays off the email, as before; so do the customer's own phone and email.
    { ...view, note: invoice.public_note ? view.note : null, billTo: { name: billTo.name, lines: [...(billTo.reference ?? []), billTo.address].filter(Boolean) } },
    { ...opts, due, button: opts.payUrl ? { label: `Pay ${money(doc.balanceCents)}`, href: opts.payUrl } : null }
  )
  const text = [
    company.legalName,
    `Invoice ${invoice.invoice_number}${due ? ` — ${due}` : ''}`,
    `${billTo.name}${billTo.address ? `, ${billTo.address}` : ''}`,
    ...(billTo.reference ?? []),
    ...(invoice.customer_po ? [`PO # ${invoice.customer_po}`] : []),
    '',
    ...doc.items.map((it) => lineText(it, !!doc.linePricesHidden)),
    '',
    ...(showsSubtotal(doc) ? [`Subtotal ${money(invoice.subtotal_cents)}`] : []),
    ...doc.taxRows.map((r) => `${r.label} ${money(r.amountCents)}`),
    `Total ${money(invoice.total_cents)}`,
    `Balance due ${doc.isPaid ? 'Paid — thank you' : money(doc.balanceCents)}`,
    ...(opts.payUrl ? ['', `Pay online: ${opts.payUrl}`] : []),
    ...(invoice.public_note ? ['', invoice.public_note] : []),
    '',
    `Questions? Reply to this email${company.phone ? ` or call ${company.phone}` : ''}. — ${from}`,
  ].join('\n')
  return { subject, html, text }
}

type InvoiceSender = { ok: true; from: string; replyTo: string; company: EmailCompany; /** Its logo and paper color, for the invoice email. */ face: EmailFace } | { ok: false; status: 400 | 409 | 503; error: string }

/**
 * Who an invoice email comes from and whether it may go: the SAME rules as customer messages (lib/customer-messages-db.ts) —
 * From and Reply-To are the company's own email (never the product's `getCrmEmailFrom` fallback), the address must not be on
 * the opt-out / bounce list (`customer_message_suppressions`) and the customer must not have turned messages off.
 */
export async function resolveInvoiceSender(admin: SupabaseClient, orgId: string, address: string): Promise<InvoiceSender> {
  if (!process.env.SMTP_HOST) return { ok: false, status: 503, error: 'Email is not set up for this company yet' }
  const { data: org } = await admin.from('orgs').select('id, name, address, phone, email, settings, logo_url').eq('id', orgId).maybeSingle()
  if (!org) return { ok: false, status: 503, error: 'Email is not set up for this company yet' }
  const id = companyIdentity(org as Parameters<typeof companyIdentity>[0])
  if (id.missing.includes('missing_company_email') || id.missing.includes('missing_company_name')) {
    return { ok: false, status: 503, error: 'Add your company name and email in Settings → Company settings: invoices are sent from it and replies go to it.' }
  }
  const to = normalizeEmail(address)
  if (to && (await suppressionOf(admin, orgId, 'email', to))) return { ok: false, status: 409, error: 'This customer opted out of email or the address bounced, so the invoice was not sent. Send it another way.' }
  if (to) {
    const { data, error } = await orgDb(admin, orgId).from('customers').select('messages_off_at').ilike('email', to).not('messages_off_at', 'is', null).limit(1)
    if (!error && (data ?? []).length > 0) return { ok: false, status: 409, error: 'This customer turned off email, so the invoice was not sent. Send it another way.' }
    if (error && !isMissingColumn(error, 'messages_off_at')) throw new Error(`invoice email: ${error.message}`)
  }
  const company = { ...id.company, logo: await loadEmailLogo(admin, org as Parameters<typeof companyIdentity>[0], await tryOrgAppUrl(orgId, 'customer email logo')) }
  return { ok: true, from: formatFromHeader(id.from.name, id.from.address), replyTo: id.from.address, company, face: { logo: company.logo, color: paperColorOf(settingsOfRow(org)) } }
}

/** The job's own customer, or the buyer on its funding plan, has this email address. A failed read throws: nothing is sent on a guess. */
async function isClientEmail(admin: SupabaseClient, orgId: string, jobId: string | null, address: string): Promise<boolean> {
  if (!jobId) return false
  const db = orgDb(admin, orgId)
  const { data: job, error } = await db.from('production_jobs').select('customer_id').eq('id', jobId).maybeSingle()
  if (error) throw new Error(`invoice email: ${error.message}`)
  const customerId = (job as { customer_id: string | null } | null)?.customer_id
  const same = (e: string | null | undefined) => !!e && normalizeEmail(e) === normalizeEmail(address)
  if ((await buyerEmailsOf(admin, orgId, jobId)).some(same)) return true
  if (!customerId) return false
  const { data: c, error: customerError } = await db.from('customers').select('email').eq('id', customerId).maybeSingle()
  if (customerError) throw new Error(`invoice email: ${customerError.message}`)
  return same((c as { email: string | null } | null)?.email)
}

export type SendInvoiceResult = { ok: true; invoice: JobInvoice } | { ok: false; status: 400 | 409 | 503; error: string }

/**
 * Email an invoice (a job's or not) to its customer (`to` defaults to the customer's email), then mark it sent. A draft is
 * issued (finalizeAndSendInvoice); an invoice already sent is simply sent again. Refuses a void or $0 invoice.
 * Email first, status second: a failed send never leaves an invoice marked "sent" that nobody received.
 */
export async function sendCustomerInvoice(
  admin: SupabaseClient,
  orgId: string,
  invoice: JobInvoice,
  to?: string | null,
  opts: { payUrl?: string | null } = {}
): Promise<SendInvoiceResult> {
  if (invoice.status === 'void') return { ok: false, status: 409, error: 'This invoice is void' }
  if (invoice.batch_id) return { ok: false, status: 409, error: ON_MASTER_INVOICE }
  // A builder's lot job is invoiced only with the builder's PO # — asked BEFORE the email goes out.
  const poRefusal = invoice.job_id ? await lotPoRefusal(admin, invoice.job_id, orgId) : null
  if (poRefusal) return { ok: false, status: 409, error: poRefusal }
  const doc = await loadInvoiceDocument(admin, orgId, invoice)
  const address = (to ?? doc.billTo.email ?? '').trim()
  // A bank's invoice goes to the bank with no pay link, and never to the client's own address (an old tab still offers it).
  const outside = !!doc.billTo.reference
  if (outside && !isUsableCustomerEmail(address)) return { ok: false, status: 400, error: `${doc.billTo.name} has no email address. Add one under Funding, or type one here.` }
  if (outside && (await isClientEmail(admin, orgId, invoice.job_id, address))) return { ok: false, status: 409, error: `This invoice is billed to ${doc.billTo.name}, so it is not emailed to the client. Use ${doc.billTo.name}'s email address.` }
  if (!isUsableCustomerEmail(address)) return { ok: false, status: 400, error: 'This customer has no email address' }
  if (doc.items.length === 0 || invoice.total_cents <= 0) return { ok: false, status: 400, error: 'This invoice has nothing to bill' }
  const sender = await resolveInvoiceSender(admin, orgId, address)
  if (!sender.ok) return sender
  // A draft is issued AFTER the email goes out: render the issue / due day it is about to get, so the first email names the terms.
  const dates = invoice.status === 'draft' ? await issueDatesFor(admin, doc.invoice) : null
  const mail = renderInvoiceEmail(dates ? { ...doc, invoice: { ...doc.invoice, issued_at: dates.issuedAt, due_at: dates.dueAt } } : doc, { ...sender.face, payUrl: doc.isPaid || outside ? null : opts.payUrl ?? null })
  await getMailTransport(orgId).sendMail({
    from: sender.from,
    to: address,
    replyTo: sender.replyTo,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
  })
  if (invoice.status === 'draft') {
    return { ok: true, invoice: await finalizeAndSendInvoice(admin, invoice.id, address, dates ? { dates } : {}) }
  }
  // org-scope-ok: invoice was found in orgId by the caller (findOrgInvoice); job_invoices.org_id is set on every row (trigger, migration 202611100040)
  const { data, error } = await admin
    .from('job_invoices')
    .update({ sent_at: new Date().toISOString(), sent_to_email: address })
    .eq('id', invoice.id)
    .eq('org_id', orgId)
    .select()
    .single()
  if (error || !data) throw new Error(`Failed to record the send: ${error?.message ?? 'unknown'}`)
  return { ok: true, invoice: data as JobInvoice }
}

/**
 * Online payments: email any invoice (job or not) with its pay link — the office's "Email pay link". The same document
 * and wording as the invoice email; nothing about the invoice changes. Refuses a void / paid invoice or no email.
 */
export async function emailInvoicePayLink(
  admin: SupabaseClient,
  orgId: string,
  invoice: JobInvoice,
  payUrl: string,
  to?: string | null
): Promise<{ ok: true; to: string } | { ok: false; status: 400 | 409 | 503; error: string }> {
  if (invoice.status === 'void') return { ok: false, status: 409, error: 'This invoice is void' }
  if (invoice.batch_id) return { ok: false, status: 409, error: ON_MASTER_INVOICE }
  const doc = await loadInvoiceDocument(admin, orgId, invoice)
  if (doc.billTo.reference) return { ok: false, status: 409, error: `This invoice is billed to ${doc.billTo.name}, not the client, so it has no pay link.` }
  if (doc.isPaid) return { ok: false, status: 409, error: 'This invoice is already paid' }
  const address = (to ?? doc.billTo.email ?? '').trim()
  if (!isUsableCustomerEmail(address)) return { ok: false, status: 400, error: 'This customer has no email address' }
  const sender = await resolveInvoiceSender(admin, orgId, address)
  if (!sender.ok) return sender
  const mail = renderInvoiceEmail(doc, { ...sender.face, payUrl })
  await getMailTransport(orgId).sendMail({
    from: sender.from,
    to: address,
    replyTo: sender.replyTo,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
  })
  return { ok: true, to: address }
}
