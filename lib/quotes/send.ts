/**
 * The two emails a quote sends (server only): the quote link (staff taps Send) and the approval confirmation. Both are
 * one-off messages from the COMPANY (its own name + email, postal address in the footer) in the shared customer layout
 * (lib/customer-email-layout.ts) over the shared email channel — no second sender. A company with no name / email /
 * address on file gets a plain "fix this first" answer and nothing is sent (the staff screen still shows the link to copy).
 */
import { formatDate } from '@/lib/format'
import { randomUUID } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

import { tryOrgAppUrl } from '@/lib/company-links'
import { renderCustomerEmail } from '@/lib/customer-email-layout'
import { emailChannel, normalizeEmail } from '@/lib/customer-message-channels'
import { BLOCK_REASON_TEXT, companyIdentity } from '@/lib/customer-messages-db'
import { formatCents } from '@/lib/format'
import { longDayLabel } from '@/lib/door-sale-cancel'
import type { ApprovalRow } from '@/lib/quotes/approve'
import { approvalOneTimeCents } from '@/lib/quotes/recurring'
import { companyAsksForCard } from '@/lib/online-payments/door-card'
import { loadEmailLogo } from '@/lib/email-logo'
import { saveCardLinkFor, type QuotePlanResult } from '@/lib/quotes/recurring-plans'

/** `unknown` = the mail server never answered, so it may have gone out. */
export type SendResult = { ok: true } | { ok: false; error: string; unknown?: boolean; /** `error` is the mail server's own words. */ transport?: boolean }

type Attachment = { filename: string; content: Buffer; contentType: string }

async function send(admin: SupabaseClient, orgId: string, to: string, build: (company: ReturnType<typeof companyIdentity>['company']) => { subject: string; heading: string; paragraphs: string[]; rows?: Array<{ label: string; value: string }>; button?: { label: string; href: string } | null; footnote?: string }, attachments: Attachment[] = [], replyTo: string | null = null): Promise<SendResult> {
  const addr = normalizeEmail(to)
  if (!addr) return { ok: false, error: 'This customer has no usable email address.' }
  if (!emailChannel.available()) return { ok: false, error: 'Email is not set up on this server.' }
  const { data: org } = await admin.from('orgs').select('id, name, address, phone, email, settings, logo_url').eq('id', orgId).maybeSingle()
  if (!org) return { ok: false, error: 'Company not found.' }
  const appUrl = await tryOrgAppUrl(orgId, 'quote email')
  const id = companyIdentity(org as Parameters<typeof companyIdentity>[0])
  if (id.missing.length > 0) return { ok: false, error: BLOCK_REASON_TEXT[id.missing[0]] }
  id.company.logo = await loadEmailLogo(admin, org as Parameters<typeof companyIdentity>[0], appUrl)
  const m = build(id.company)
  const { html, text } = renderCustomerEmail({ company: id.company, heading: m.heading, paragraphs: m.paragraphs, rows: m.rows, button: m.button, footnote: m.footnote, preheader: m.paragraphs[0] })
  const domain = id.from.address.split('@')[1] ?? 'localhost'
  const out = await emailChannel.send(addr, { subject: m.subject, html, text, sms: '' }, { orgId, from: id.from, replyTo: replyTo || id.company.email || null, messageId: `<quote-${randomUUID()}@${domain}>`, unsubscribeUrl: null, unsubscribePostUrl: null, ...(attachments.length ? { attachments } : {}) })
  return out.ok ? { ok: true } : { ok: false, error: out.error, transport: true, ...(out.unknown ? { unknown: true } : {}) }
}

function hi(name: string | null | undefined): string {
  const first = (name ?? '').trim().split(/\s+/)[0]
  return first ? `Hi ${first},` : 'Hello,'
}

export async function sendQuoteLinkEmail(
  admin: SupabaseClient,
  orgId: string,
  a: { to: string; customerName: string | null; url: string; title: string; expiresAt: string; proposalWord: string }
): Promise<SendResult> {
  const exp = formatDate(a.expiresAt)
  return send(admin, orgId, a.to, (c) => ({
    subject: `Your ${a.proposalWord.toLowerCase()} from ${c.name}`,
    heading: `Your ${a.proposalWord.toLowerCase()} is ready`,
    paragraphs: [`${hi(a.customerName)}`, `${a.title ? `${a.title}: ` : ''}your ${a.proposalWord.toLowerCase()} is ready to look over. You can pick any optional items, see your total, and approve it right from your phone.`],
    button: { label: `View and approve`, href: a.url },
    footnote: `This link works until ${exp}. Questions? Just reply to this email${c.phone ? ` or call ${c.phone}` : ''}.`,
  }))
}

/**
 * A proposal emailed with its PDF (companies without online approval). The words are the rep's own, plain text; the layout
 * escapes them. Replies go to the rep, else the company.
 */
export async function sendProposalPdfEmail(
  admin: SupabaseClient,
  orgId: string,
  a: { to: string; message: string; proposalWord: string; pdf: Buffer; filename: string; replyTo: string | null }
): Promise<SendResult> {
  const word = a.proposalWord.toLowerCase()
  return send(admin, orgId, a.to, (c) => ({
    subject: `Your ${word} from ${c.name}`,
    heading: `Your ${word} is attached`,
    paragraphs: a.message.split(/\n{2,}/),
  }), [{ filename: a.filename, content: a.pdf, contentType: 'application/pdf' }], a.replyTo)
}

export async function sendApprovalConfirmation(admin: SupabaseClient, orgId: string, approval: ApprovalRow, to: string, pageUrl: string | null, copyUrl: string | null = null, plans: QuotePlanResult[] = [], attachments: Attachment[] = []): Promise<boolean> {
  const dep = approval.deposit_cents
  const oneTime = approvalOneTimeCents(approval)
  const chosen = approval.snapshot.lines.filter((l) => l.chosen).map((l) => l.name)
  const recurring = (approval.snapshot.recurring ?? []).filter((r) => r.chosen)
  const firstVisit = plans.map((p) => p.firstVisit).filter((d): d is string => !!d).sort()[0] ?? null
  // A door sale, while the company asks for a card at signing: the link is for this sale only. Otherwise the ordinary automatic-payments link.
  const oneSale = !!approval.snapshot.doorSaleCancel && (await companyAsksForCard(admin, orgId))
  const cardUrl = plans.length > 0 ? await saveCardLinkFor(admin, orgId, plans[0].customerId, oneSale ? approval.proposal_id : undefined) : null
  const terms = Array.from(new Set(recurring.map((r) => r.termsLine)))
  const r = await send(admin, orgId, to, (c) => ({
    subject: `Approved: thank you, ${approval.typed_name.split(' ')[0]}`,
    heading: 'Your quote is approved',
    paragraphs: [
      `Thank you! ${c.name} has your approval and will be in touch to schedule the work.`,
      dep > 0 ? `A deposit of ${formatCents(dep)} is due. You can pay it by card from your quote page.` : oneTime > 0 ? 'No deposit is due now.' : 'Nothing is due now.',
      // A door sale: where the signed copy is, and the cancel-by day (16 CFR 429), from what was signed.
      ...(approval.snapshot.doorSaleCancel ? [`${attachments.length ? 'Your signed agreement and two copies of the Notice of Cancellation are attached.' : 'Your signed agreement and the Notice of Cancellation are in your copy.'} You may cancel until midnight of ${longDayLabel(approval.snapshot.doorSaleCancel.cancelBy)}.`] : []),
      ...(recurring.length > 0 ? [`Your recurring service is set up${firstVisit ? `, with the first visit planned for ${formatDate(firstVisit)}` : ''}. ${terms.join(' ')}`] : []),
    ],
    rows: [
      { label: 'Approved by', value: approval.typed_name },
      ...(chosen.length > 0 ? [{ label: 'Work included', value: chosen.join('\n') }] : []),
      ...(oneTime > 0 ? [{ label: 'Total', value: formatCents(oneTime) }] : []),
      ...(recurring.length > 0 ? [{ label: 'Recurring service', value: recurring.map((x) => `${x.name}: ${x.detail}`).join('\n') }] : []),
      ...(firstVisit ? [{ label: 'First visit', value: formatDate(firstVisit) }] : []),
      ...(dep > 0 ? [{ label: 'Deposit', value: formatCents(dep) }] : []),
    ],
    button: copyUrl ? { label: 'Download your approved copy (PDF)', href: copyUrl } : pageUrl ? { label: 'Open your quote', href: pageUrl } : null,
    footnote: [
      copyUrl && pageUrl ? `You can also open your quote page: ${pageUrl}` : '',
      cardUrl && oneSale ? `Optional: save a card and we charge it once, when the work is done. You see the amount first and enter the card yourself on a secure page: ${cardUrl}` : cardUrl ? `Optional: save a card so your service invoices are paid automatically. You enter it yourself on a secure page and can say no: ${cardUrl}` : '',
    ].filter(Boolean).join('\n\n') || undefined,
  }), attachments)
  if (!r.ok) console.error('quote approval confirmation not sent:', r.error)
  return r.ok
}
