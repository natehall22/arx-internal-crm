/**
 * The door soft wash signed ON THE REP'S PHONE (server only) — the light version (owner, 2026-12-21). Thin: the checks are the
 * shared in-person path (lib/signing/in-person.ts) and the signature is the SAME `approveQuote` the link path uses (capacity
 * re-check, one approval per quote, one plan), so a double submit or a rep-phone + link race still makes one plan.
 *
 *   check  the customer's own email (+ mobile) is not a staff member's (office bell on a match) and is saved on the quote
 *   code   (company setting "Require a code when signing in person") a 6-digit code to the customer
 *   sign   checkInPerson → approveQuote(..., { inPerson: evidence }) → certificate + events (completeInPersonQuote)
 *
 * Who: the signed-in rep, through `softWashGate` (crew refused; field roles may sell), and only a soft wash quote of THEIR
 * company opened through the one customer-quote door. Nothing about money is returned beyond what the rep already typed.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { approveQuote, loadApproval } from '@/lib/quotes/approve'
import { approvalPdfPath } from '@/lib/quotes/approval-pdf-path'
import { openCustomerQuote } from '@/lib/quotes/customer-quote'
import type { QuoteLinkRow } from '@/lib/quotes/links'
import type { QuoteContext } from '@/lib/quotes/load'
import { checkInPerson, completeInPersonQuote, refuseStaffContact, sendInPersonCode } from '@/lib/signing/in-person'
import { loadSigningSettings } from '@/lib/signing/settings-server'
import { maskEmail, readInPersonInput, type InPersonInput } from '@/lib/signing/in-person-rules'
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
  const check = await checkInPerson(admin, { orgId: who.org_id, actor: { id: who.id, name }, input, subject, documentTitle: TITLE, readAloudRequired: true, ip: req.ip, userAgent: req.userAgent, link: dealLink })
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
  // The certificate belongs to the approval as recorded (a second tap completes the FIRST signature's evidence, never its own).
  const approval = await loadApproval(admin, who.org_id, ctx.proposal.id)
  const evidence = approval?.snapshot.inPerson
  if (approval && evidence) {
    const pdfPath = await approvalPdfPath(admin, who.org_id, approval)
    const { data: opp } = approval.opportunity_id ? await orgDb(admin, who.org_id).from('opportunities').select('customer_id').eq('id', approval.opportunity_id).maybeSingle() : { data: null }
    const customerId = (opp as { customer_id?: string | null } | null)?.customer_id ?? ctx.customerId ?? null
    const done = await completeInPersonQuote(admin, { orgId: who.org_id, proposalId: ctx.proposal.id, approvalId: approval.id, evidence, signerName: approval.typed_name, signedAt: approval.approved_at, pdfPath, documentTitle: `Soft wash agreement${ctx.proposal.proposal_number ? ` ${ctx.proposal.proposal_number}` : ''}`, documentNumber: ctx.proposal.proposal_number, customerId })
    if (!done.ok) console.error('[soft wash in person] certificate not made (the sale stands)', approval.id, done.error)
  }
  return { status: 200, body: { ok: true, already: result.already, finalized: result.finalized } }
}
