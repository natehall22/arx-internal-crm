/**
 * Price lock + approval — the database side (rules are pure, lib/quote-pricing.ts). Everything here is company-scoped (`orgDb`), runs with
 * the service client and is called only from routes that already checked who the person is.
 *
 * With the lock OFF (nothing stored, the default) none of this runs for a save, and the gate answers "clear" without reading a column.
 * Every read tolerates migration 202612030020 not being applied (missing column / table = no lock, logged), and the owner switch refuses
 * to turn the lock on until it is applied (`priceLockReady`).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { effectiveHasPermission, resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { assessQuote, priceFingerprint, readQuotePricing, sendBlock, type PriceApprovalState, type PricedLine, type QuoteAssessment, type QuotePricingSettings } from '@/lib/quote-pricing'
import { isSuperAdmin } from '@/lib/super-admin'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

type Actor = { id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null; full_name?: string | null; name?: string | null }
type Fail = { ok: false; status: number; error: string }

export async function loadQuotePricing(admin: SupabaseClient, orgId: string): Promise<QuotePricingSettings> {
  const { data } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  return readQuotePricing((data as { settings?: unknown } | null)?.settings)
}

/** An owner, or anyone with `pricebook:edit`: may price any line (with a reason) and approve a rep's quote. */
export async function mayPriceFreely(admin: SupabaseClient, actor: Actor): Promise<boolean> {
  if (isSuperAdmin(actor)) return true
  return effectiveHasPermission(await resolveEffectivePermissionNames(admin, actor.id, actor), 'pricebook:edit')
}

/** Has migration 202612030020 been applied? Reads no rows; any error reads as "not ready". */
export async function priceLockReady(admin: SupabaseClient): Promise<boolean> {
  // org-scope-ok: column / table probe only — limit(0) reads no rows of any company
  const a = await admin.from('proposals').select('price_approval, price_fingerprint').limit(0)
  // org-scope-ok: table probe only — limit(0) reads no rows of any company
  const b = await admin.from('proposal_price_changes').select('id').limit(0)
  if (a.error || b.error) {
    if (!(a.error && isMissingColumn(a.error, 'price_approval')) && !b.error?.code?.startsWith('42') && !b.error?.code?.startsWith('PGRST')) console.error('[quote-pricing] readiness check failed', a.error?.message ?? b.error?.message)
    return false
  }
  return true
}

type ProposalRow = { id: string; created_by?: string | null; discount_amount?: number | null; discount_percent?: number | null; price_approval?: string | null; price_approved_fingerprint?: string | null; price_approved_by?: string | null; price_approved_at?: string | null; price_fingerprint?: string | null; price_approval_requested_at?: string | null; price_approval_requested_by?: string | null; proposal_number?: string | null; customer_name?: string | null; status?: string | null; sent_at?: string | null }
const PROPOSAL_COLS = 'id, created_by, discount_amount, discount_percent, price_approval, price_approved_fingerprint, price_approved_by, price_approved_at, price_fingerprint, price_approval_requested_at, price_approval_requested_by, proposal_number, customer_name, status, sent_at'
const LINE_COLS = 'name, quantity, unit, unit_price, line_total, pricebook_item_id, list_price, price_reason, is_optional, optional_default_on, auto_kind, service_plan_template_id, taxable, price_type'

async function readProposal(admin: SupabaseClient, orgId: string, proposalId: string): Promise<{ proposal: ProposalRow; lines: PricedLine[] } | null | 'not_ready'> {
  const db = orgDb(admin, orgId)
  const { data: p, error } = await db.from('proposals').select(PROPOSAL_COLS).eq('id', proposalId).maybeSingle()
  if (error) {
    if (isMissingColumn(error, 'price_approval') || isMissingColumn(error, 'price_fingerprint')) return 'not_ready'
    throw new Error(`quote price: read proposal: ${error.message}`)
  }
  if (!p) return null
  const { data: l, error: lErr } = await db.from('proposal_line_items').select(LINE_COLS).eq('proposal_id', proposalId).order('sort_order', { ascending: true })
  if (lErr) throw new Error(`quote price: read lines: ${lErr.message}`)
  return { proposal: p as ProposalRow, lines: ((l ?? []) as Array<Record<string, unknown>>).map((r) => ({ ...r, quantity: r.quantity == null ? null : Number(r.quantity), unit_price: Number(r.unit_price) || 0, line_total: Number(r.line_total) || 0, list_price: r.list_price == null ? null : Number(r.list_price) })) as PricedLine[] }
}

const fingerprintOfRows = (r: { proposal: ProposalRow; lines: PricedLine[] }) => priceFingerprint(r.lines, { amount: r.proposal.discount_amount, percent: r.proposal.discount_percent })

/**
 * The send gate: null = this quote may go out. Used by the quote link, the contract send, the builder's "sent" stamp and the status
 * PATCH. Lock off (or the migration missing) = clear. Lock on: 'needed' blocks; 'approved' holds only for the approved content.
 */
export async function quotePriceBlock(admin: SupabaseClient, orgId: string, proposalId: string): Promise<string | null> {
  const settings = await loadQuotePricing(admin, orgId)
  if (!settings.lockPrices) return null
  const r = await readProposal(admin, orgId, proposalId)
  if (r === 'not_ready' || r === null) return null
  return sendBlock({ lockOn: true, state: (r.proposal.price_approval as PriceApprovalState) ?? null, approvedFingerprint: r.proposal.price_approved_fingerprint ?? null, fingerprintNow: fingerprintOfRows(r) })
}

/**
 * After a builder save with the lock on: decide and store the approval state, and log what changed. The saved rows are re-read, so the
 * fingerprint is exactly what the gate will compute later. Returns the state ('needed' blocks sending).
 *  - an owner (free) saving a quote past a rep's limit is the approval itself (their reasons are required and logged);
 *  - a rep's quote past the limit is 'needed', unless an owner approved THIS content already (a re-save with no change keeps it);
 *  - anything inside the limit needs nothing.
 */
export async function settlePriceState(admin: SupabaseClient, orgId: string, proposalId: string, actor: Actor, assessment: QuoteAssessment, free: boolean): Promise<{ state: PriceApprovalState; error?: string }> {
  const r = await readProposal(admin, orgId, proposalId)
  if (r === 'not_ready' || r === null) return { state: null, error: 'not_ready' }
  const db = orgDb(admin, orgId)
  const p = r.proposal
  const fp = fingerprintOfRows(r)
  const changedContent = fp !== (p.price_fingerprint ?? null)
  const keepsApproval = p.price_approval === 'approved' && p.price_approved_fingerprint === fp
  const state: PriceApprovalState = !assessment.exceedsRepLimit ? null : free ? 'approved' : keepsApproval ? 'approved' : 'needed'
  const now = new Date().toISOString()
  const patch: Record<string, unknown> = { price_fingerprint: fp, price_approval: state }
  if (state === 'approved' && !keepsApproval) Object.assign(patch, { price_approved_by: actor.id, price_approved_at: now, price_approved_fingerprint: fp })
  if (state !== 'approved') Object.assign(patch, { price_approved_by: null, price_approved_at: null, price_approved_fingerprint: null })
  // A voided approval (or a quote back inside the limit) asks again from the start.
  if (state === null || (state === 'needed' && p.price_approval === 'approved')) Object.assign(patch, { price_approval_requested_at: null, price_approval_requested_by: null })
  const { error } = await db.from('proposals').update(patch).eq('id', proposalId)
  if (error) {
    console.error('[quote-pricing] could not store the price state', error.message)
    return { state: null, error: error.message }
  }
  if (changedContent) {
    const rows: Array<Record<string, unknown>> = assessment.changes.map((c) => ({
      proposal_id: proposalId, item_id: c.itemId, line_name: c.name.slice(0, 200), kind: 'override', list_cents: c.listCents, new_cents: c.priceCents, quantity: c.quantity, below_percent: c.belowPercent, reason: c.reason || null,
      changes: [{ field: 'unit_price', label: c.name || 'Price', old: c.listCents / 100, new: c.priceCents / 100 }], by_user_id: actor.id,
    }))
    const discountCents = Math.round((Number(p.discount_amount) || 0) * 100)
    if (discountCents > 0 || Number(p.discount_percent) > 0) {
      rows.push({ proposal_id: proposalId, line_name: 'Discount', kind: 'discount', new_cents: discountCents || null, below_percent: assessment.belowPercent, reason: null, changes: [{ field: 'discount', label: 'Discount', old: null, new: discountCents ? discountCents / 100 : `${p.discount_percent}%` }], by_user_id: actor.id })
    }
    if (rows.length > 0) {
      const { error: logErr } = await db.from('proposal_price_changes').insert(rows)
      if (logErr) console.error('[quote-pricing] price change log failed', logErr.message)
    }
  }
  return { state }
}

async function ownerIds(admin: SupabaseClient, orgId: string, exceptId: string | null): Promise<string[]> {
  const { data } = await orgDb(admin, orgId).from('users').select('id').eq('is_super_admin', true).eq('active', true)
  return ((data ?? []) as Array<{ id: string }>).map((u) => u.id).filter((id) => id !== exceptId)
}

async function ring(admin: SupabaseClient, orgId: string, to: string[], actor: Actor | null, type: string, title: string, body: string, proposalId: string) {
  if (to.length === 0) return
  const link = `/proposals/${proposalId}`
  const { error } = await orgDb(admin, orgId).from('notifications').insert(to.map((id) => ({ recipient_user_id: id, actor_user_id: actor?.id ?? null, type, title, body: body.slice(0, 200), link_url: link, data: { proposal_id: proposalId } })))
  if (error) console.error('[quote-pricing] bell failed', error.message)
  // Loaded when needed: the push module pulls in a JWT library the rest of this file must not drag into every importer.
  const { sendPushToUserBackground } = await import('@/lib/push-apns')
  for (const id of to) sendPushToUserBackground(id, title, body.slice(0, 120), { type, url: link })
}

const who = (a: Actor) => a.full_name || a.name || 'A rep'

export type PriceStatus = {
  lockOn: boolean
  state: 'none' | 'needed' | 'approved' | 'voided'
  requestedAt: string | null
  settings: QuotePricingSettings
  assessment: QuoteAssessment
  approvedAt: string | null
  log: Array<{ id: string; kind: string; lineName: string | null; listCents: number | null; newCents: number | null; belowPercent: number | null; reason: string | null; at: string; byName: string | null }>
}

/** What the approve sheet and the builder banner show. `free` only decides how the assessment treats the viewer's own reasons. */
export async function loadPriceStatus(admin: SupabaseClient, orgId: string, proposalId: string): Promise<PriceStatus | null> {
  const settings = await loadQuotePricing(admin, orgId)
  const r = await readProposal(admin, orgId, proposalId)
  if (r === null) return null
  const empty: QuoteAssessment = { listTotalCents: 0, quotedNetCents: 0, belowPercent: 0, changes: [], typedCount: 0, beyondBand: false, exceedsRepLimit: false, needsApproval: false, refusal: null }
  if (r === 'not_ready' || !settings.lockPrices) return { lockOn: false, state: 'none', requestedAt: null, settings, assessment: empty, approvedAt: null, log: [] }
  const assessment = assessQuote({ lines: r.lines, discountAmount: r.proposal.discount_amount, discountPercent: r.proposal.discount_percent, settings, free: false })
  const stored = (r.proposal.price_approval as PriceApprovalState) ?? null
  const state: PriceStatus['state'] = stored === 'needed' ? 'needed' : stored === 'approved' ? (r.proposal.price_approved_fingerprint === fingerprintOfRows(r) ? 'approved' : 'voided') : 'none'
  const { data: log } = await orgDb(admin, orgId).from('proposal_price_changes').select('id, kind, line_name, list_cents, new_cents, below_percent, reason, created_at, by_user_id').eq('proposal_id', proposalId).order('created_at', { ascending: false }).limit(50)
  const rows = (log ?? []) as Array<{ id: string; kind: string; line_name: string | null; list_cents: number | null; new_cents: number | null; below_percent: number | null; reason: string | null; created_at: string; by_user_id: string | null }>
  const ids = Array.from(new Set(rows.map((x) => x.by_user_id).filter((x): x is string => !!x)))
  const names = new Map<string, string>()
  if (ids.length) {
    const { data: us } = await orgDb(admin, orgId).from('users').select('id, full_name').in('id', ids)
    for (const u of (us ?? []) as Array<{ id: string; full_name: string | null }>) names.set(u.id, u.full_name ?? '')
  }
  return {
    lockOn: true,
    state,
    requestedAt: r.proposal.price_approval_requested_at ?? null,
    settings,
    assessment,
    approvedAt: r.proposal.price_approved_at ?? null,
    log: rows.map((x) => ({ id: x.id, kind: x.kind, lineName: x.line_name, listCents: x.list_cents, newCents: x.new_cents, belowPercent: x.below_percent == null ? null : Number(x.below_percent), reason: x.reason, at: x.created_at, byName: x.by_user_id ? names.get(x.by_user_id) ?? null : null })),
  }
}

/** "Ask owner to approve": rings the owners once per ask (the conditional update is the claim, so a double tap rings once). */
export async function requestPriceApproval(admin: SupabaseClient, orgId: string, proposalId: string, actor: Actor): Promise<{ ok: true; rang: boolean } | Fail> {
  const r = await readProposal(admin, orgId, proposalId)
  if (r === null) return { ok: false, status: 404, error: 'Not found' }
  if (r === 'not_ready' || !(await loadQuotePricing(admin, orgId)).lockPrices) return { ok: false, status: 409, error: 'Price approval is not turned on' }
  const db = orgDb(admin, orgId)
  // An approval that no longer matches the quote is a fresh "needed".
  if (r.proposal.price_approval === 'approved' && r.proposal.price_approved_fingerprint !== fingerprintOfRows(r)) {
    await db.from('proposals').update({ price_approval: 'needed', price_approved_by: null, price_approved_at: null, price_approved_fingerprint: null, price_approval_requested_at: null }).eq('id', proposalId).eq('price_approval', 'approved')
  } else if (r.proposal.price_approval !== 'needed') {
    return { ok: false, status: 409, error: r.proposal.price_approval === 'approved' ? 'This quote is already approved' : 'This quote does not need approval' }
  }
  const { data: won } = await db.from('proposals').update({ price_approval_requested_at: new Date().toISOString(), price_approval_requested_by: actor.id }).eq('id', proposalId).eq('price_approval', 'needed').is('price_approval_requested_at', null).select('id')
  const rang = ((won ?? []) as unknown[]).length > 0
  if (rang) {
    const owners = await ownerIds(admin, orgId, actor.id)
    const label = r.proposal.proposal_number || 'A quote'
    const { data: me } = await db.from('users').select('full_name').eq('id', actor.id).maybeSingle()
    const actorNamed = { ...actor, full_name: (me as { full_name?: string | null } | null)?.full_name ?? actor.full_name ?? null }
    await ring(admin, orgId, owners, actor, 'quote_price_approval', `${who(actorNamed)} needs a price approved`, `${label} is priced below the limit. Open it to approve or send it back.`, proposalId)
  }
  return { ok: true, rang }
}

/** Approve: only for a person who may price freely. Double tap safe — the conditional update has exactly one winner. */
export async function approvePrice(admin: SupabaseClient, orgId: string, proposalId: string, actor: Actor): Promise<{ ok: true; already: boolean } | Fail> {
  if (!(await mayPriceFreely(admin, actor))) return { ok: false, status: 403, error: 'Only an owner can approve a price' }
  const r = await readProposal(admin, orgId, proposalId)
  if (r === null) return { ok: false, status: 404, error: 'Not found' }
  if (r === 'not_ready' || !(await loadQuotePricing(admin, orgId)).lockPrices) return { ok: false, status: 409, error: 'Price approval is not turned on' }
  const fp = fingerprintOfRows(r)
  const db = orgDb(admin, orgId)
  if (r.proposal.price_approval === 'approved' && r.proposal.price_approved_fingerprint === fp) return { ok: true, already: true }
  if (r.proposal.price_approval !== 'needed' && r.proposal.price_approval !== 'approved') return { ok: false, status: 409, error: 'This quote does not need approval' }
  // 'approved' for other content (voided) is approved again here for what is on screen now.
  const { data: won, error } = await db.from('proposals').update({ price_approval: 'approved', price_approved_by: actor.id, price_approved_at: new Date().toISOString(), price_approved_fingerprint: fp, price_fingerprint: fp }).eq('id', proposalId).eq('price_approval', r.proposal.price_approval as string).select('id')
  if (error) return { ok: false, status: 500, error: 'Could not approve' }
  if (((won ?? []) as unknown[]).length === 0) {
    const again = await readProposal(admin, orgId, proposalId)
    if (again && again !== 'not_ready' && again.proposal.price_approval === 'approved') return { ok: true, already: true }
    return { ok: false, status: 409, error: 'The quote just changed. Open it again.' }
  }
  const assessment = assessQuote({ lines: r.lines, discountAmount: r.proposal.discount_amount, discountPercent: r.proposal.discount_percent, settings: await loadQuotePricing(admin, orgId), free: false })
  await db.from('proposal_price_changes').insert({ proposal_id: proposalId, kind: 'approved', line_name: null, below_percent: assessment.belowPercent, list_cents: assessment.listTotalCents, new_cents: assessment.quotedNetCents, reason: null, changes: [{ field: 'price_approval', label: 'Price approval', old: r.proposal.price_approval, new: 'approved' }], by_user_id: actor.id })
  const requester = r.proposal.price_approval_requested_by ?? r.proposal.created_by ?? null
  if (requester && requester !== actor.id) await ring(admin, orgId, [requester], actor, 'quote_price_approved', 'Your price was approved', `${r.proposal.proposal_number || 'The quote'} can go out now.`, proposalId)
  return { ok: true, already: false }
}

/** Send back: a reason is required; the rep is told. The quote stays 'needed' and can be asked again after a change. */
export async function sendPriceBack(admin: SupabaseClient, orgId: string, proposalId: string, actor: Actor, note: string): Promise<{ ok: true } | Fail> {
  if (!(await mayPriceFreely(admin, actor))) return { ok: false, status: 403, error: 'Only an owner can send a price back' }
  const reason = note.trim().slice(0, 300)
  if (!reason) return { ok: false, status: 400, error: 'Say what to change' }
  const r = await readProposal(admin, orgId, proposalId)
  if (r === null) return { ok: false, status: 404, error: 'Not found' }
  if (r === 'not_ready') return { ok: false, status: 409, error: 'Price approval is not turned on' }
  if (r.proposal.price_approval !== 'needed') return { ok: false, status: 409, error: 'This quote is not waiting for approval' }
  const db = orgDb(admin, orgId)
  const { data: won } = await db.from('proposals').update({ price_approval_requested_at: null }).eq('id', proposalId).eq('price_approval', 'needed').select('id')
  if (((won ?? []) as unknown[]).length === 0) return { ok: false, status: 409, error: 'The quote just changed. Open it again.' }
  await db.from('proposal_price_changes').insert({ proposal_id: proposalId, kind: 'sent_back', line_name: null, reason, changes: [{ field: 'price_approval', label: 'Price approval', old: 'needed', new: 'sent back' }], by_user_id: actor.id })
  const requester = r.proposal.price_approval_requested_by ?? r.proposal.created_by ?? null
  if (requester && requester !== actor.id) await ring(admin, orgId, [requester], actor, 'quote_price_sent_back', 'A price was sent back', `${r.proposal.proposal_number || 'The quote'}: ${reason}`, proposalId)
  return { ok: true }
}
