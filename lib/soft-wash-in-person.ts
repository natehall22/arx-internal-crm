/**
 * The door soft wash signed ON THE REP'S PHONE (server only) — the light version (owner, 2026-12-21). Thin: the checks are the
 * shared in-person path (lib/signing/in-person.ts) and the signature is the SAME `approveQuote` the link path uses (capacity
 * re-check, one approval per quote, one plan), so a double submit or a rep-phone + link race still makes one plan.
 *
 *   check  the customer's own email (+ mobile) is not a staff member's (office bell on a match) and is saved on the quote
 *   code   (company setting "Require a code when signing in person") a 6-digit code to the customer
 *   sign   checkInPerson → approveQuote(..., { inPerson: evidence }); its finalize makes the certificate, events and filing
 *
 * Who: the signed-in rep, through `softWashGate` (crew refused; field roles may sell), and only a soft wash quote of THEIR
 * company opened through the one customer-quote door. Nothing about money is returned beyond what the rep already typed.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { doorSaleCancelNotice, DOOR_SALE_CANCEL_STATEMENT } from '@/lib/contracts/terms'
import { approveQuote, loadApproval } from '@/lib/quotes/approve'
import { quoteAgreeLabel, quoteDueLine, quoteDueText, quoteOpenState, quoteTaxRows } from '@/lib/quotes/customer-wording'
import { openCustomerQuote } from '@/lib/quotes/customer-quote'
import { QUOTE_HOLD_WORDS } from '@/lib/quotes/customer-wording'
import type { QuoteLinkRow } from '@/lib/quotes/links'
import { buildQuoteView, companyForQuote, priceForSelection, type QuoteContext } from '@/lib/quotes/load'
import { softWashCancelFacts } from '@/lib/soft-wash-notice'
import { esignDisclosure } from '@/lib/signing/consent'
import { checkInPerson, inPersonConsentFor, refuseStaffContact, sendInPersonCode } from '@/lib/signing/in-person'
import { loadSigningSettings } from '@/lib/signing/settings-server'
import { maskEmail, readInPersonInput, type InPersonInput } from '@/lib/signing/in-person-rules'
import { companyAsksForCard } from '@/lib/online-payments/door-card'
import { softWashGate, type SoftWashActor } from '@/lib/soft-wash-db'
import { orgDb } from '@/lib/supabase/org-db'

export type InPersonAnswer = { status: number; body: Record<string, unknown> }

const TITLE = 'a soft wash agreement'

async function repName(admin: SupabaseClient, who: SoftWashActor): Promise<string> {
  const { data } = await orgDb(admin, who.org_id).from('users').select('full_name').eq('id', who.id).maybeSingle()
  return String((data as { full_name?: string | null } | null)?.full_name ?? '').trim()
}

async function openForRep(admin: SupabaseClient, who: SoftWashActor, token: unknown): Promise<{ link: QuoteLinkRow; ctx: QuoteContext } | InPersonAnswer> {
  const gate = await softWashGate(admin, who)
  if (!gate.ok) return { status: gate.status, body: { error: gate.error } }
  const opened = typeof token === 'string' && token ? await openCustomerQuote(admin, token) : null
  // Another company's link, a revoked link, or a quote that is not a door soft wash: the same plain answer.
  if (!opened || opened.link.org_id !== who.org_id || !opened.ctx.softWash) return { status: 404, body: { error: 'This sale isn’t open. Start it again from the pin.' } }
  if (opened.hold) return { status: 409, body: { error: QUOTE_HOLD_WORDS[opened.hold] } }
  return opened
}

/** The contact the rep typed becomes the quote's, while it is still unsigned (the signed copy and the confirmation go there). */
async function saveContact(admin: SupabaseClient, ctx: QuoteContext, input: InPersonInput): Promise<void> {
  const p = ctx.proposal
  if (!['draft', 'sent', 'viewed'].includes(String(p.status))) return
  const phoneChanged = input.customerPhone && (p.customer_phone ?? '').replace(/\D/g, '').slice(-10) !== input.customerPhone
  if ((p.customer_email ?? '').trim().toLowerCase() === input.customerEmail && !phoneChanged) return
  if (await loadApproval(admin, p.org_id, p.id)) return
  await orgDb(admin, p.org_id).from('proposals').update({ customer_email: input.customerEmail, ...(phoneChanged ? { customer_phone: input.customerPhone } : {}) }).eq('id', p.id).in('status', ['draft', 'sent', 'viewed'])
}

/** Signed: may this phone offer "Save a card for payment"? Nothing is added while the company's setting is off. */
async function askForCard(admin: SupabaseClient, who: SoftWashActor): Promise<{ saveCard?: true }> {
  return (await companyAsksForCard(admin, who.org_id)) ? { saveCard: true } : {}
}

export async function softWashInPerson(admin: SupabaseClient, who: SoftWashActor, body: Record<string, unknown>, req: { ip: string; userAgent: string | null; pageUrl: string | null }): Promise<InPersonAnswer> {
  const opened = await openForRep(admin, who, body.token)
  if ('status' in opened) return opened
  const { link, ctx } = opened
  const input = readInPersonInput(body)
  if ('error' in input) return { status: 400, body: { error: input.error } }
  const name = await repName(admin, who)
  const dealLink = ctx.proposal.opportunity_id ? `/opportunities/${ctx.proposal.opportunity_id}` : `/proposals/${ctx.proposal.id}`
  const subject = { kind: 'quote' as const, id: ctx.proposal.id }

  if (body.action === 'check' || body.action === 'code') {
    const staff = await refuseStaffContact(admin, who.org_id, { email: input.customerEmail, phone: input.customerPhone }, { actorUserId: who.id, actorName: name, link: dealLink, what: TITLE })
    if (!staff.ok) return { status: staff.status, body: { error: staff.error, code: staff.code } }
    await saveContact(admin, ctx, input)
    if (body.action === 'check') {
      const settings = await loadSigningSettings(admin, who.org_id)
      return { status: 200, body: { ok: true, codeRequired: settings.inPersonCode, sentTo: maskEmail(input.customerEmail) } }
    }
    const sent = await sendInPersonCode(admin, { orgId: who.org_id, subject, email: input.customerEmail, phone: input.customerPhone, actorUserId: who.id, documentTitle: TITLE })
    if (!sent.ok) return { status: sent.status, body: { error: sent.error, code: sent.code } }
    return { status: 200, body: { ok: true, sentTo: sent.sentTo, channels: sent.channels } }
  }

  if (body.action !== 'sign') return { status: 400, body: { error: 'Unknown step' } }
  // Already signed (a double tap, a retry, or the link path won): the first approval back through the same function, and no
  // second set of checks, code tries, photos or events.
  if (await loadApproval(admin, who.org_id, ctx.proposal.id)) {
    const again = await approveQuote(admin, link, { typedName: body.typedName, selectedIds: body.selectedIds, fingerprint: body.fingerprint, agreed: body.agreed, ip: req.ip, userAgent: req.userAgent, pageUrl: req.pageUrl, signature: body.signature })
    if (!again.ok) return { status: again.status, body: { error: again.error } }
    return { status: 200, body: { ok: true, already: true, finalized: again.finalized, ...(await askForCard(admin, who)) } }
  }
  const check = await checkInPerson(admin, { orgId: who.org_id, actor: { id: who.id, name }, input, subject, documentTitle: TITLE, ip: req.ip, userAgent: req.userAgent, link: dealLink })
  if (!check.ok) return { status: check.status, body: { error: check.error, code: check.code } }
  await saveContact(admin, ctx, input)
  // THE approve function — the link path's own (capacity hold, one approval per quote, one plan).
  const result = await approveQuote(admin, link, {
    typedName: body.typedName,
    selectedIds: body.selectedIds,
    fingerprint: body.fingerprint,
    agreed: body.agreed,
    ip: req.ip,
    userAgent: req.userAgent,
    pageUrl: req.pageUrl,
    signature: body.signature,
    inPerson: check.evidence,
  })
  if (!result.ok) return { status: result.status, body: { error: result.error, changed: result.changed === true } }
  // The certificate and the filing are made inside finalizeApproval, right after the PDF (lib/signing/in-person.ts `completeInPersonQuote`).
  return { status: 200, body: { ok: true, already: result.already, finalized: result.finalized, ...(await askForCard(admin, who)) } }
}

/**
 * What the rep's phone shows the customer before they sign (the iPhone app; the web reads the same facts from the `/q` page):
 * the agreement summary, the cancellation statement and notice, the e-sign notice, the code setting, and what the sign step must
 * send back (`fingerprint`, `selectedIds`). Same gate as the sign step; nothing here that the customer's own `/q` page does not show.
 * Already approved = `{ ok: true, already: true }` (treated as success by the app).
 */
export async function softWashInPersonView(admin: SupabaseClient, who: SoftWashActor, token: unknown): Promise<InPersonAnswer> {
  const opened = await openForRep(admin, who, token)
  if ('status' in opened) return opened
  const { ctx } = opened
  const p = ctx.proposal
  if (await loadApproval(admin, who.org_id, p.id)) return { status: 200, body: { ok: true, already: true } }
  if (quoteOpenState(p) !== 'open') return { status: 409, body: { error: 'This sale is no longer open. Start it again from the pin.' } }
  const facts = await softWashCancelFacts(admin, who.org_id).catch(() => null)
  const notice = facts ? doorSaleCancelNotice(facts) : null
  if (!notice) return { status: 409, body: { error: 'This agreement can’t be signed yet. Ask the office.' } }
  const company = await companyForQuote(admin, who.org_id)
  const inPerson = await inPersonConsentFor(admin, who.org_id).catch(() => ({ disclosure: esignDisclosure({ name: company.name, phone: company.phone, email: company.email }), codeRequired: true }))
  const view = buildQuoteView({ ctx, state: 'open', company, approval: null, doorNotice: notice, inPerson })
  if (view.state !== 'open') return { status: 409, body: { error: 'This sale is no longer open. Start it again from the pin.' } }
  const selectedIds = [...view.options.filter((o) => o.defaultOn).map((o) => o.id), ...view.recurring.filter((r) => r.optional && r.defaultOn).map((r) => r.id)]
  const price = priceForSelection(ctx, selectedIds)
  // Line prices off: the view holds none, and none is added here (the app gets the total, tax and deposit).
  const lineOf = (l: { id: string; name: string; description: string; cents?: number }) => ({ id: l.id, name: l.name, description: l.description, ...(l.cents === undefined ? {} : { cents: l.cents }) })
  return {
    status: 200,
    body: {
      ok: true,
      already: false,
      company: { name: view.company.name },
      customerName: view.customerName,
      address: view.address,
      title: view.title,
      number: view.number,
      scope: view.scope,
      lines: [...view.required.map(lineOf), ...view.options.filter((o) => selectedIds.includes(o.id)).map(lineOf)],
      recurring: view.recurring.filter((r) => !r.optional || selectedIds.includes(r.id)).map((r) => ({ id: r.id, name: r.name, description: r.description, detail: r.detail })),
      recurringTerms: view.recurringTerms,
      totalCents: price.totalCents,
      // Line prices off: no subtotal and no charge lines (both optional in the iPhone model; an AutoLine there requires `cents`).
      ...(view.hideLinePrices ? {} : { subtotalCents: price.subtotalCents }),
      discountCents: price.discountCents,
      taxRows: quoteTaxRows(price, view.tax),
      ...(view.hideLinePrices ? {} : { autoLines: price.autoLines.map((l) => ({ name: l.name, cents: l.cents })) }),
      hasOneTime: view.hasOneTime,
      dueText: quoteDueLine(quoteDueText({ hasOneTime: view.hasOneTime, totalCents: price.totalCents, deposit: { mode: view.depositMode, percent: view.depositPercent, fixedCents: view.depositFixedCents } })),
      terms: view.terms,
      agreeLabel: quoteAgreeLabel({ hasOneTime: view.hasOneTime, drawnSignature: !!view.drawnSignature, hasRecurring: view.recurring.length > 0, hasTerms: !!view.terms, totalCents: price.totalCents }),
      fingerprint: view.fingerprint,
      selectedIds,
      cancelStatement: DOOR_SALE_CANCEL_STATEMENT,
      notice: { title: notice.title, transactionDate: notice.transactionDate, paragraphs: notice.paragraphs, seller: notice.seller, deadlineLine: notice.deadlineLine, cancelLine: notice.cancelLine },
      disclosure: view.inPerson?.disclosure ?? null,
      codeRequired: view.inPerson?.codeRequired ?? true,
    },
  }
}
