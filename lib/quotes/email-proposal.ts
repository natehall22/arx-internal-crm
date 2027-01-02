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
import { BLOCK_REASON_TEXT, companyIdentity } from '@/lib/customer-messages-db'
import { loadOrgProfile, t } from '@/lib/org-profile'
import { getOrgFeatureState } from '@/lib/org-features-server'
import { loadProposalPageData } from '@/lib/proposal-page-data'
import { buildProposalSnapshot, proposalPdfFilename } from '@/lib/proposal-pdf-data'
import { isSatellitePhoto, renderProposalPdfBuffer } from '@/lib/proposal-pdf-server'
import { saveProposalSnapshot } from '@/lib/proposal-snapshots'
import { quotePriceBlock } from '@/lib/quote-pricing-db'
import { loadQuoteContext, zeroQuoteProblem } from '@/lib/quotes/load'
import { sendProposalPdfEmail } from '@/lib/quotes/send'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { orgDb } from '@/lib/supabase/org-db'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { ymdInZone } from '@/lib/timezone'

export const MESSAGE_MAX = 2000
const SENDS_MAX = 200
const SENDS_PER_HOUR = 10
const PERSON_PER_HOUR = 30
const UNCHECKED = 'Could not check this just now. Try again.'
const BUSY = 'This is being sent, or was just tried. Close this and check before sending again.'
/** The three shapes of a send's note (written below). */
const SEND_NOTE = /^(Emailed .+ to \S+@\S+\. Sent by |Sending .+ by email to |Not confirmed: .+ to \S+@)/
/** How a finished send's note starts. Written and read only here. */
const SENT = 'Emailed '

type Caller = { id: string; org_id: string; role: string }
type Fail = { ok: false; status: number; error: string; /** A question: send again with the answer. */ ask?: 'expired' | 'no_photo'; /** Another send got there first. */ already?: boolean }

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

/** Is "Email proposal" a thing for this company at all? */
async function switchedOff(caller: Caller): Promise<Fail | boolean> {
  const state = await getOrgFeatureState(caller.org_id)
  if (state.failed && !state.entitled) return { ok: false, status: 503, error: UNCHECKED }
  return state.features.quoteApproval
}

type Problem = { status: number; error: string }

/** Why this one cannot go out now. Shown when the sheet opens, and checked again on Send. */
async function problemWith(admin: SupabaseClient, orgId: string, proposal: Record<string, any>): Promise<Problem | null> {
  const db = orgDb(admin, orgId)
  if (!proposal.opportunity_id) return { status: 409, error: 'Start this from the customer’s deal first.' }
  const unread = { status: 503, error: UNCHECKED }
  const { data: deal, error: dealError } = await db.from('opportunities').select('status').eq('id', proposal.opportunity_id).maybeSingle()
  if (dealError) return unread
  if ((deal as { status?: string } | null)?.status === 'lost') return { status: 409, error: 'This deal is marked lost. Reopen it before sending.' }
  const { data: projects, error: projectError } = await db.from('projects').select('id').eq('opportunity_id', proposal.opportunity_id)
  if (projectError) return unread
  const projectIds = ((projects ?? []) as Array<{ id: string }>).map((p) => p.id)
  if (projectIds.length > 0) {
    const { data: jobs, error: jobError } = await db.from('production_jobs').select('status').in('project_id', projectIds)
    if (jobError) return unread
    const rows = (jobs ?? []) as Array<{ status: string | null }>
    if (rows.length > 0 && rows.every((j) => j.status === 'cancelled')) return { status: 409, error: 'The job on this deal was cancelled.' }
  }
  const { data: org } = await admin.from('orgs').select('id, name, address, phone, email, settings, logo_url').eq('id', orgId).maybeSingle()
  if (!org) return unread
  const missing = companyIdentity(org as Parameters<typeof companyIdentity>[0]).missing[0]
  if (missing) return { status: 409, error: BLOCK_REASON_TEXT[missing] }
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

async function isExpired(admin: SupabaseClient, orgId: string, proposal: Record<string, any>): Promise<boolean> {
  if (proposal.status === 'expired') return true
  const until = String(proposal.valid_until ?? proposal.expiry_date ?? '').slice(0, 10)
  if (!until) return false
  return until < ymdInZone(new Date(), await loadOrgTimeZone(admin, orgId))
}

async function sender(admin: SupabaseClient, caller: Caller): Promise<{ name: string; email: string | null }> {
  const { data } = await orgDb(admin, caller.org_id).from('users').select('full_name, email').eq('id', caller.id).maybeSingle()
  const u = data as { full_name?: string | null; email?: string | null } | null
  return { name: u?.full_name?.trim() ?? '', email: normalizeEmail(u?.email) }
}

export async function proposalEmailStatus(admin: SupabaseClient, caller: Caller, proposalId: string) {
  const off = await switchedOff(caller)
  if (typeof off === 'object') return off
  const none = { ok: true as const, canEmail: false as const }
  if (off) return none
  const unread: Fail = { ok: false, status: 503, error: UNCHECKED }
  // Only what the sheet needs: the page has already loaded the proposal itself.
  const db = orgDb(admin, caller.org_id)
  const { data: row, error } = await db.from('proposals').select('*').eq('id', proposalId).maybeSingle()
  if (error) return unread
  if (!row) return { ok: false, status: 404, error: 'Proposal not found' } as Fail
  const proposal = row as Record<string, any>
  const { data: signed, error: signedError } = await db.from('order_form_contracts').select('id').eq('proposal_id', proposalId).in('agreement_type', SALE_AGREEMENT_TYPES).eq('status', 'completed').limit(1)
  if (signedError) return unread
  if (proposal.status === 'declined' || (signed ?? []).length > 0) return none
  const notes = await sendNotes(admin, caller.org_id, proposalId)
  if (!notes) return unread
  const last = [...notes].reverse().find((n) => n.body.startsWith(SENT))
  // The newest try has no answer on record: it may have reached the customer.
  const newest = notes[notes.length - 1]
  const me = await sender(admin, caller)
  const word = t(await loadOrgProfile(admin, caller.org_id), 'proposal')
  const first = String(proposal.customer_name ?? '').trim().split(/\s+/)[0]
  return {
    ok: true as const,
    canEmail: true as const,
    to: String(proposal.customer_email ?? ''),
    seen: newest ? newest.n + 1 : 0,
    last: last ? { to: addressIn(last.body), at: last.created_at } : null,
    unconfirmed: newest && !newest.body.startsWith(SENT) ? { to: addressIn(newest.body) } : null,
    filename: proposalPdfFilename(proposal as never),
    message: `${first ? `Hi ${first},` : 'Hello,'}\n\nYour ${word.toLowerCase()} is attached. Reply to this email with any questions.\n\nThank you${me.name ? `,\n${me.name}` : ''}`,
    noDeal: !proposal.opportunity_id,
    expired: await isExpired(admin, caller.org_id, proposal),
    problem: (await problemWith(admin, caller.org_id, proposal))?.error ?? null,
  }
}

export async function emailProposal(
  admin: SupabaseClient,
  caller: Caller,
  proposalId: string,
  input: { to?: unknown; message?: unknown; seen?: unknown; expiredOk?: unknown; withoutPhoto?: unknown }
): Promise<Fail | { ok: true }> {
  const fail = (status: number, error: string, more: { ask?: Fail['ask']; already?: boolean } = {}): Fail => ({ ok: false, status, error, ...more })
  const off = await switchedOff(caller)
  if (typeof off === 'object') return off
  if (off) return fail(404, 'Not found')
  const orgId = caller.org_id
  const page = await loadProposalPageData(admin, caller, proposalId)
  if (!page.ok) return fail(page.status, page.error)
  const { data } = page
  const proposal = data.proposal as Record<string, any>
  if (proposal.status === 'declined' || data.has_completed_installation_contract) return fail(404, 'Not found')

  const to = normalizeEmail(typeof input.to === 'string' ? input.to : '')
  if (!to) return fail(400, 'Enter one email address.')
  const message = cleanMessage(input.message)
  if (!message) return fail(400, 'Write a short message.')
  if (message.length > MESSAGE_MAX) return fail(400, `Keep the message under ${MESSAGE_MAX} characters.`)
  const seen = Number(input.seen)
  if (!Number.isInteger(seen) || seen < 0 || seen >= SENDS_MAX) return fail(400, 'Close this and open it again.')
  const problem = await problemWith(admin, orgId, proposal)
  if (problem) return fail(problem.status, problem.error)
  if (input.expiredOk !== true && (await isExpired(admin, orgId, proposal))) return fail(409, 'This has expired. Send it anyway?', { ask: 'expired' })

  const snapshot = buildProposalSnapshot({
    // The same JSON the page receives, so the copy kept and the PDF match the download.
    ...(JSON.parse(JSON.stringify({ proposal, lineItems: data.lineItems, measurement: data.measurement, company: data.company, content: data.content ?? null, rep: data.rep })) as { proposal: any; lineItems: any[]; measurement: any; company: any; content: any; rep: any }),
    inspectionNotes: Array.isArray(proposal.inspection_notes) ? proposal.inspection_notes : [],
    satelliteHidden: data.satelliteHidden === true,
    theme: 'print',
  })
  if ((snapshot.data as { unpriced?: boolean }).unpriced) return fail(409, 'Add a price before sending.')
  // The record kept is what really went.
  const photos = (snapshot.data as { photos?: { property?: string } }).photos
  if (input.withoutPhoto === true && photos && isSatellitePhoto(photos.property)) delete photos.property

  const notes = await sendNotes(admin, orgId, proposalId)
  if (!notes) return fail(503, 'Could not check this just now. Nothing was sent.')
  const next = notes.length ? notes[notes.length - 1].n + 1 : 0
  // Never answered "Emailed": the note cannot say whether it was this message.
  const held = notes.find((n) => n.n === seen)
  if (held) return held.body.startsWith(SENT) ? fail(409, `An email already went to ${addressIn(held.body)} while this was open, so nothing more was sent. Close this to check.`, { already: true }) : fail(409, BUSY, { already: true })
  if (seen !== next) return fail(409, 'Close this and open it again.')
  if (notes.filter((n) => Date.parse(n.created_at) > Date.now() - 3_600_000).length >= SENDS_PER_HOUR) return fail(429, 'Too many emails for this one in the last hour.')
  const { data: mine, error: mineError } = await orgDb(admin, orgId).from('activities').select('body').eq('user_id', caller.id).eq('origin', 'system').gte('created_at', new Date(Date.now() - 3_600_000).toISOString()).limit(500)
  if (mineError) return fail(503, 'Could not check this just now. Nothing was sent.')
  if (((mine ?? []) as Array<{ body: string | null }>).filter((r) => SEND_NOTE.test(r.body ?? '')).length >= PERSON_PER_HOUR) return fail(429, 'You have sent a lot of email in the last hour. Try again later.')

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
    if (claim.code === '23505') return fail(409, BUSY, { already: true })
    console.error('[proposal-email] note not written', claim.code)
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
      return fail(409, rendered.error, rendered.photoFailed ? { ask: 'no_photo' } : {})
    }
    sent = await sendProposalPdfEmail(admin, orgId, { to, message, proposalWord: word, pdf: rendered.pdf, filename: proposalPdfFilename(proposal as never), replyTo: me.email })
  } catch (e) {
    console.error('[proposal-email] not sent', e instanceof Error ? e.name : 'error')
    await takeBack()
    return fail(500, 'Not sent: the email could not be made. Nothing was marked sent.')
  }
  if (!sent.ok) {
    // The mail server's words can carry the customer's address: neither shown nor logged.
    console.error('[proposal-email] not sent', { proposalId, unknown: !!sent.unknown })
    if (sent.unknown) {
      await setNote(`Not confirmed: ${what} to ${to} may or may not have arrived. The mail server did not answer.`)
      return fail(502, 'The mail server did not answer, so the email may or may not have arrived. Check with the customer before sending again.')
    }
    await takeBack()
    return fail(502, `Not sent. ${sent.transport ? 'The mail server did not take it. Check the address and try again.' : sent.error} Nothing was marked sent.`)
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
