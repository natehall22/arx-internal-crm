/**
 * "Email proposal" (server only): the proposal's PDF, emailed from the company, for companies WITHOUT online quote approval
 * (those send the quote link instead). The one function behind `GET/POST /api/proposals/[id]/email`; the route does the sign-in,
 * sales-document and category checks first.
 *
 * ONE TAP = ONE EMAIL with no new table: the timeline note is written first, with an id made from (quote, how many sends the
 * sheet knew about). A second tap, a retry or a second tab carries the same number, hits the same id and sends nothing. A send
 * that fails takes its note back; a mail server that never answered keeps it, saying the email may or may not have arrived.
 */
import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

import { normalizeEmail } from '@/lib/customer-message-channels'
import { loadOrgProfile, t } from '@/lib/org-profile'
import { getOrgFeatureState } from '@/lib/org-features-server'
import { loadProposalPageData } from '@/lib/proposal-page-data'
import { buildProposalSnapshot, proposalPdfFilename } from '@/lib/proposal-pdf-data'
import { renderProposalPdfBuffer } from '@/lib/proposal-pdf-server'
import { saveProposalSnapshot } from '@/lib/proposal-snapshots'
import { quotePriceBlock } from '@/lib/quote-pricing-db'
import { loadQuoteContext, zeroQuoteProblem } from '@/lib/quotes/load'
import { sendProposalPdfEmail } from '@/lib/quotes/send'
import { orgDb } from '@/lib/supabase/org-db'

export const MESSAGE_MAX = 2000
const SENDS_MAX = 200
const SENDS_PER_HOUR = 10
/** How a finished send's note starts. Written and read only here. */
const SENT = 'Emailed '

type Caller = { id: string; org_id: string; role: string }
type Fail = { ok: false; status: number; error: string }

const noteId = (proposalId: string, n: number) => {
  const h = createHash('sha256').update(`proposal-email:${proposalId}:${n}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

type Note = { n: number; body: string; created_at: string }

async function sendNotes(admin: SupabaseClient, orgId: string, proposalId: string): Promise<Note[] | null> {
  const ids = Array.from({ length: SENDS_MAX }, (_, n) => noteId(proposalId, n))
  const { data, error } = await orgDb(admin, orgId).from('activities').select('id, body, created_at').in('id', ids)
  if (error) return null
  return ((data ?? []) as Array<{ id: string; body: string | null; created_at: string }>)
    .map((r) => ({ n: ids.indexOf(r.id), body: r.body ?? '', created_at: r.created_at }))
    .sort((a, b) => a.n - b.n)
}

const addressIn = (body: string) => body.match(/ to ([^\s]+@[^\s]+?)(?=\.?(\s|$))/)?.[1] ?? ''

/** Plain text only: no control characters, one kind of line break. */
export const cleanMessage = (raw: unknown): string =>
  String(typeof raw === 'string' ? raw : '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim()

/** Loads what the send needs, or says why this quote is not one to email. `off` = the button is not offered at all. */
async function load(admin: SupabaseClient, caller: Caller, proposalId: string) {
  const state = await getOrgFeatureState(caller.org_id)
  if (state.failed && !state.entitled) return { fail: { ok: false, status: 503, error: 'Could not check this just now. Try again.' } as Fail }
  if (state.features.quoteApproval) return { off: true as const }
  const page = await loadProposalPageData(admin, caller, proposalId)
  if (!page.ok) return { fail: { ok: false, status: page.status, error: page.error } as Fail }
  const proposal = page.data.proposal as Record<string, any>
  if (proposal.status === 'declined' || page.data.has_completed_installation_contract) return { off: true as const }
  return { data: page.data, proposal }
}

async function problemWith(admin: SupabaseClient, orgId: string, proposal: Record<string, any>): Promise<{ status: number; error: string } | null> {
  if (!proposal.opportunity_id) return { status: 409, error: 'Start this from the customer’s deal first.' }
  const hold = await quotePriceBlock(admin, orgId, proposal.id)
  if (hold) return { status: hold.status, error: hold.error }
  // The same $0 check as "Mark as presented or sent".
  if (!(Number(proposal.total) > 0)) {
    const ctx = await loadQuoteContext(admin, orgId, proposal.id)
    if (!ctx) return { status: 503, error: 'Could not check the total just now. Try again.' }
    const zero = zeroQuoteProblem(ctx)
    if (zero) return { status: 409, error: zero }
  }
  return null
}

async function sender(admin: SupabaseClient, caller: Caller): Promise<{ name: string; email: string | null }> {
  const { data } = await orgDb(admin, caller.org_id).from('users').select('full_name, email').eq('id', caller.id).maybeSingle()
  const u = data as { full_name?: string | null; email?: string | null } | null
  return { name: u?.full_name?.trim() ?? '', email: normalizeEmail(u?.email) }
}

export async function proposalEmailStatus(admin: SupabaseClient, caller: Caller, proposalId: string) {
  const l = await load(admin, caller, proposalId)
  if ('fail' in l) return l.fail!
  if ('off' in l) return { ok: true as const, canEmail: false as const }
  const notes = await sendNotes(admin, caller.org_id, proposalId)
  if (!notes) return { ok: false, status: 503, error: 'Could not check this just now. Try again.' } as Fail
  const last = [...notes].reverse().find((n) => n.body.startsWith(SENT))
  const me = await sender(admin, caller)
  const word = t(await loadOrgProfile(admin, caller.org_id), 'proposal')
  const first = String(l.proposal.customer_name ?? '').trim().split(/\s+/)[0]
  return {
    ok: true as const,
    canEmail: true as const,
    to: String(l.proposal.customer_email ?? ''),
    seen: notes.length ? notes[notes.length - 1].n + 1 : 0,
    last: last ? { to: addressIn(last.body), at: last.created_at } : null,
    filename: proposalPdfFilename(l.proposal as never),
    message: `${first ? `Hi ${first},` : 'Hello,'}\n\nYour ${word.toLowerCase()} is attached. Reply to this email with any questions.\n\nThank you${me.name ? `,\n${me.name}` : ''}`,
    problem: (await problemWith(admin, caller.org_id, l.proposal))?.error ?? null,
  }
}

export async function emailProposal(
  admin: SupabaseClient,
  caller: Caller,
  proposalId: string,
  input: { to?: unknown; message?: unknown; seen?: unknown }
): Promise<Fail | { ok: true }> {
  const fail = (status: number, error: string): Fail => ({ ok: false, status, error })
  const l = await load(admin, caller, proposalId)
  if ('fail' in l) return l.fail!
  if ('off' in l) return fail(404, 'Not found')
  const orgId = caller.org_id
  const { data, proposal } = l

  const to = normalizeEmail(typeof input.to === 'string' ? input.to : '')
  if (!to) return fail(400, 'Enter one email address.')
  const message = cleanMessage(input.message)
  if (!message) return fail(400, 'Write a short message.')
  if (message.length > MESSAGE_MAX) return fail(400, `Keep the message under ${MESSAGE_MAX} characters.`)
  const seen = Number(input.seen)
  if (!Number.isInteger(seen) || seen < 0 || seen >= SENDS_MAX) return fail(400, 'Close this and open it again.')
  const problem = await problemWith(admin, orgId, proposal)
  if (problem) return fail(problem.status, problem.error)

  const snapshot = buildProposalSnapshot({
    // The same JSON the page receives, so the copy kept and the PDF match the download.
    ...(JSON.parse(JSON.stringify({ proposal, lineItems: data.lineItems, measurement: data.measurement, company: data.company, content: data.content ?? null, rep: data.rep })) as { proposal: any; lineItems: any[]; measurement: any; company: any; content: any; rep: any }),
    inspectionNotes: Array.isArray(proposal.inspection_notes) ? proposal.inspection_notes : [],
    satelliteHidden: data.satelliteHidden === true,
    theme: 'print',
  })
  if ((snapshot.data as { unpriced?: boolean }).unpriced) return fail(409, 'Add a price before sending.')

  const notes = await sendNotes(admin, orgId, proposalId)
  if (!notes) return fail(503, 'Could not check this just now. Nothing was sent.')
  const next = notes.length ? notes[notes.length - 1].n + 1 : 0
  const already = (n: Note): Fail | { ok: true } =>
    n.body.startsWith(SENT) && addressIn(n.body) === to ? { ok: true } : fail(409, 'This was just sent, or is being sent now. Close this and check before sending again.')
  const held = notes.find((n) => n.n === seen)
  if (held) return already(held)
  if (seen !== next) return fail(409, 'Close this and open it again.')
  if (notes.filter((n) => Date.parse(n.created_at) > Date.now() - 3_600_000).length >= SENDS_PER_HOUR) return fail(429, 'Too many emails for this one in the last hour.')

  const word = t(await loadOrgProfile(admin, orgId), 'proposal')
  const me = await sender(admin, caller)
  const what = `${word.toLowerCase()} ${proposal.proposal_number}`
  const { data: opp } = await orgDb(admin, orgId).from('opportunities').select('customer_id, lead_id').eq('id', proposal.opportunity_id).maybeSingle()
  const deal = opp as { customer_id?: string | null; lead_id?: string | null } | null
  const id = noteId(proposalId, seen)
  const { error: claim } = await orgDb(admin, orgId).from('activities').insert({
    id,
    opportunity_id: proposal.opportunity_id,
    customer_id: deal?.customer_id ?? null,
    lead_id: deal?.lead_id ?? null,
    user_id: caller.id,
    type: 'note',
    origin: 'system',
    audience: 'sales',
    body: `Sending ${what} by email to ${to}. Not confirmed yet.`,
    created_at: new Date().toISOString(),
  })
  if (claim) {
    if (claim.code === '23505') return fail(409, 'This was just sent, or is being sent now. Close this and check before sending again.')
    console.error('[proposal-email] note not written', claim)
    return fail(500, 'Not sent. Try again.')
  }
  const takeBack = async () => {
    const { error } = await orgDb(admin, orgId).from('activities').delete().eq('id', id)
    if (error) console.error('[proposal-email] note of a failed send not removed', error)
  }
  const setNote = async (body: string) => {
    const { error } = await orgDb(admin, orgId).from('activities').update({ body }).eq('id', id)
    if (error) console.error('[proposal-email] note not updated', error)
  }

  let sent: Awaited<ReturnType<typeof sendProposalPdfEmail>>
  try {
    const rendered = await renderProposalPdfBuffer(admin, orgId, snapshot)
    if (!rendered.ok) {
      await takeBack()
      return fail(409, rendered.error)
    }
    sent = await sendProposalPdfEmail(admin, orgId, { to, message, proposalWord: word, pdf: rendered.pdf, filename: proposalPdfFilename(proposal as never), replyTo: me.email })
  } catch (e) {
    console.error('[proposal-email] not sent', e)
    await takeBack()
    return fail(500, 'Not sent: the email could not be made. Nothing was marked sent.')
  }
  if (!sent.ok) {
    console.error('[proposal-email] not sent', sent.error)
    if (sent.unknown) {
      await setNote(`Not confirmed: ${what} to ${to} may or may not have arrived. The mail server did not answer.`)
      return fail(502, 'The mail server did not answer, so the email may or may not have arrived. Check with the customer before sending again.')
    }
    await takeBack()
    return fail(502, `Not sent. ${sent.error} Nothing was marked sent.`)
  }

  await setNote(`${SENT}${what} to ${to}. Sent by ${me.name || 'a team member'}.`)
  if (proposal.status === 'draft') {
    const { error } = await orgDb(admin, orgId).from('proposals').update({ status: 'sent', ...(proposal.sent_at ? {} : { sent_at: new Date().toISOString() }) }).eq('id', proposalId).eq('status', 'draft')
    if (error) console.error('[proposal-email] emailed, but the quote could not be marked sent', error)
  }
  // The record of what the customer was sent. It never undoes a send that happened.
  try {
    const saved = await saveProposalSnapshot(admin, { orgId, userId: caller.id, proposalId, reason: 'sent', snapshot })
    if (!saved.ok) console.error('[proposal-email] snapshot not saved', saved.error)
  } catch (e) {
    console.error('[proposal-email] snapshot not saved', e)
  }
  return { ok: true }
}
