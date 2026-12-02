/**
 * Price lock + approval — the database side (rules are pure, lib/quote-pricing.ts). Everything here is company-scoped (`orgDb`), runs with
 * the service client and is called only from routes that already checked who the person is.
 *
 * With the lock OFF (nothing stored, the default) none of this runs for a save, and the gate answers "clear" without reading a column.
 * The lock is ON only with migration 202612030020 applied (the owner switch refuses otherwise, `priceLockReady`); a lock that is on while
 * its columns cannot be read, or settings that cannot be read, make every gate REFUSE (503) rather than assume "off".
 *
 * The send gate is STATELESS: `quotePriceBlock` recomputes the whole-quote check from the STORED lines and discount every time. The stored
 * `price_approval` column is only the banner's cache; what lets a quote out is "inside the limit, or an owner approved exactly this content".
 */
import { createHash } from 'crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { effectiveHasPermission, resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { readFrozenSmallOrderRules } from '@/lib/price-list'
import { fillMissingListPrices } from '@/lib/price-list-server'
import { assessQuote, readQuotePricing, type PriceApprovalState, type PricedLine, type QuoteAssessment, type QuotePricingSettings } from '@/lib/quote-pricing'
import { revokeQuoteLinks } from '@/lib/quotes/links'
import { fillRecurringListPrices } from '@/lib/quotes/recurring-lines'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { isSuperAdmin } from '@/lib/super-admin'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

type Actor = { id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null; full_name?: string | null; name?: string | null }
type Fail = { ok: false; status: number; error: string }

/** The company's price lock settings could not be read: the answer is unknown, so every gate refuses (fail closed) instead of assuming "off". */
export class QuotePricingReadError extends Error {
  constructor(message: string) {
    super(message)
    Object.setPrototypeOf(this, QuotePricingReadError.prototype)
  }
}
export const PRICE_CHECK_UNKNOWN = 'Could not check this quote’s price rules just now. Try again in a moment.'

/** The settings. A company with nothing stored = lock off. A read ERROR throws (it is not "off"). */
export async function loadQuotePricing(admin: SupabaseClient, orgId: string): Promise<QuotePricingSettings> {
  const { data, error } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  if (error) throw new QuotePricingReadError(`quote pricing: read settings: ${error.message}`)
  return readQuotePricing((data as { settings?: unknown } | null)?.settings)
}

/** An owner, or anyone with `pricebook:edit`: may price any line (with a reason) and approve a rep's quote. */
export async function mayPriceFreely(admin: SupabaseClient, actor: Actor): Promise<boolean> {
  if (isSuperAdmin(actor)) return true
  return effectiveHasPermission(await resolveEffectivePermissionNames(admin, actor.id, actor), 'pricebook:edit')
}

/** Has migration 202612030020 been applied? Reads no rows; any error reads as "not ready". */
export async function priceLockReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  const a = await admin.from('proposals').select('price_approval, price_fingerprint').eq('org_id', orgId).limit(0)
  const b = await admin.from('proposal_price_changes').select('id').eq('org_id', orgId).limit(0)
  const c = await admin.from('quote_pricing_settings_log').select('id').eq('org_id', orgId).limit(0)
  if (a.error || b.error || c.error) {
    if (!(a.error && isMissingColumn(a.error, 'price_approval')) && !(b.error ?? c.error)?.code?.startsWith('42') && !(b.error ?? c.error)?.code?.startsWith('PGRST')) console.error('[quote-pricing] readiness check failed', a.error?.message ?? b.error?.message ?? c.error?.message)
    return false
  }
  return true
}

type StoredLine = PricedLine & { description?: string | null; plan_start_date?: string | null; plan_weekday?: number | null; price_option_key?: string | null }
type ProposalRow = { id: string; created_by?: string | null; discount_amount?: number | null; discount_percent?: number | null; tax_amount?: number | null; tax_rate?: number | null; tax_lines?: unknown; price_approval?: string | null; price_approved_fingerprint?: string | null; price_approved_by?: string | null; price_approved_at?: string | null; price_fingerprint?: string | null; price_approval_requested_at?: string | null; price_approval_requested_by?: string | null; proposal_number?: string | null; customer_name?: string | null; status?: string | null; sent_at?: string | null }
const PROPOSAL_COLS = 'id, created_by, discount_amount, discount_percent, tax_amount, tax_rate, price_approval, price_approved_fingerprint, price_approved_by, price_approved_at, price_fingerprint, price_approval_requested_at, price_approval_requested_by, proposal_number, customer_name, status, sent_at'

async function readProposal(admin: SupabaseClient, orgId: string, proposalId: string): Promise<{ proposal: ProposalRow; lines: StoredLine[] } | null | 'not_ready'> {
  const db = orgDb(admin, orgId)
  let res = await db.from('proposals').select(`${PROPOSAL_COLS}, tax_lines`).eq('id', proposalId).maybeSingle()
  if (res.error && isMissingColumn(res.error, 'tax_lines')) res = await db.from('proposals').select(PROPOSAL_COLS).eq('id', proposalId).maybeSingle()
  const { data: p, error } = res
  if (error) {
    if (isMissingColumn(error, 'price_approval') || isMissingColumn(error, 'price_fingerprint')) return 'not_ready'
    throw new Error(`quote price: read proposal: ${error.message}`)
  }
  if (!p) return null
  // Every line column (the size option, the recurring facts, the description): the fingerprint must see everything the customer reads.
  const { data: l, error: lErr } = await db.from('proposal_line_items').select('*').eq('proposal_id', proposalId).order('sort_order', { ascending: true })
  if (lErr) throw new Error(`quote price: read lines: ${lErr.message}`)
  return { proposal: p as ProposalRow, lines: ((l ?? []) as Array<Record<string, unknown>>).map((r) => ({ ...r, quantity: r.quantity == null ? null : Number(r.quantity), unit_price: Number(r.unit_price) || 0, line_total: Number(r.line_total) || 0, list_price: r.list_price == null ? null : Number(r.list_price) })) as StoredLine[] }
}

const cents = (n: unknown) => Math.round((Number(n) || 0) * 100)

/**
 * What an approval is tied to: SHA-256 over the quote's content as the customer would read it — every line (name, description, quantity,
 * unit, prices, tax flag, optional flags, recurring plan and start), the discount and the tax. NOT row ids, so a re-save with nothing
 * changed keeps its approval; any change to anything above voids it. Computed only here, on the server, from stored rows.
 */
export function priceFingerprint(proposal: Pick<ProposalRow, 'discount_amount' | 'discount_percent' | 'tax_amount' | 'tax_rate' | 'tax_lines'>, lines: readonly StoredLine[]): string {
  const body = JSON.stringify({
    l: lines.map((l) => [l.name ?? '', (l.description ?? '').trim(), l.quantity == null ? null : Number(l.quantity), l.unit ?? 'each', cents(l.unit_price), cents(l.line_total), l.pricebook_item_id ?? null, l.taxable ?? null, l.price_type ?? null, l.is_optional === true, l.optional_default_on === true, l.auto_kind ?? null, l.service_plan_template_id ?? null, l.plan_start_date ?? null, l.plan_weekday ?? null]),
    da: cents(proposal.discount_amount),
    dp: Number(proposal.discount_percent) || 0,
    ta: cents(proposal.tax_amount),
    tr: Number(proposal.tax_rate) || 0,
    tl: Array.isArray(proposal.tax_lines) ? (proposal.tax_lines as Array<Record<string, unknown>>).map((t) => [String(t.id ?? ''), Number(t.percent) || 0, Number(t.amount_cents) || 0]) : null,
  })
  return createHash('sha256').update(body).digest('hex')
}

/**
 * A small-order charge saved while the lock was off has no `list_price`; the price book's amount for it is on the quote's frozen rules
 * (matched by the charge's label, only when exactly one rule has that label). A read failure throws (the gate then answers 503).
 */
async function fillChargeListPrices(admin: SupabaseClient, orgId: string, proposalId: string, lines: StoredLine[]): Promise<StoredLine[]> {
  if (!lines.some((l) => l.auto_kind === 'small_order' && l.list_price == null)) return lines
  const { data, error } = await orgDb(admin, orgId).from('proposals').select('small_order_rules').eq('id', proposalId).maybeSingle()
  if (error) {
    if (isMissingColumn(error, 'small_order_rules')) return lines
    throw new Error(`quote price: read small-order rules: ${error.message}`)
  }
  const rules = Object.values(readFrozenSmallOrderRules((data as { small_order_rules?: unknown } | null)?.small_order_rules))
  return lines.map((l) => {
    if (l.auto_kind !== 'small_order' || l.list_price != null) return l
    const same = rules.filter((x) => x.rule.label === l.name)
    return same.length === 1 ? { ...l, list_price: same[0].rule.price } : l
  })
}

type Evaluated = { proposal: ProposalRow; lines: StoredLine[]; settings: QuotePricingSettings; assessment: QuoteAssessment; fingerprint: string }

/** The one evaluation: stored rows (missing price book prices filled in from the price book / template), the whole-quote check as a REP, and the content fingerprint. */
async function evaluate(admin: SupabaseClient, orgId: string, proposalId: string, settings: QuotePricingSettings): Promise<Evaluated | null | 'not_ready'> {
  const r = await readProposal(admin, orgId, proposalId)
  if (r === null || r === 'not_ready') return r
  const filled = await fillChargeListPrices(admin, orgId, proposalId, await fillRecurringListPrices(admin, orgId, await fillMissingListPrices(admin, orgId, r.lines)))
  const assessment = assessQuote({ lines: filled, discountAmount: r.proposal.discount_amount, discountPercent: r.proposal.discount_percent, settings, free: false })
  return { proposal: r.proposal, lines: r.lines, settings, assessment, fingerprint: priceFingerprint(r.proposal, r.lines) }
}

const approvedForThis = (e: Evaluated) => e.proposal.price_approval === 'approved' && e.proposal.price_approved_fingerprint === e.fingerprint
const needsOwner = (e: Evaluated) => e.assessment.exceedsRepLimit && !approvedForThis(e)

export type PriceBlock = { status: 409 | 503; error: string }

/**
 * The send gate: null = this quote may go out. Used by the quote link, the contract send, the status PATCH, the builder's "sent" step and
 * the customer's approval. Lock off = clear. Lock on: the quote is recomputed from its stored lines; past the rep's limit it goes out only
 * with an owner's approval of EXACTLY this content. Anything unknown (settings or rows unreadable, migration missing) refuses with 503.
 */
export async function quotePriceBlock(admin: SupabaseClient, orgId: string, proposalId: string): Promise<PriceBlock | null> {
  try {
    const settings = await loadQuotePricing(admin, orgId)
    if (!settings.lockPrices) return null
    const e = await evaluate(admin, orgId, proposalId, settings)
    if (e === null) return null // no such quote: the caller answers 404 on its own
    if (e === 'not_ready') return { status: 503, error: PRICE_CHECK_UNKNOWN }
    if (!needsOwner(e)) return null
    return { status: 409, error: e.proposal.price_approval === 'approved' ? 'This quote changed after the owner approved it. Ask the owner to approve it again.' : 'This quote is priced below your limit and needs an owner’s OK before it goes out.' }
  } catch (err) {
    console.error('[quote-pricing] gate could not decide, refusing', err instanceof Error ? err.message : err)
    return { status: 503, error: PRICE_CHECK_UNKNOWN }
  }
}

export type SettleResult = { state: PriceApprovalState; blocked: boolean; assessment: QuoteAssessment | null; fingerprint: string | null; error?: string }

const sameOrNull = <Q extends { eq: (c: string, v: unknown) => Q; is: (c: string, v: null) => Q }>(q: Q, col: string, v: unknown): Q => (v == null ? q.is(col, null) : q.eq(col, v))

/** A fresh approver list: every owner plus anyone with `pricebook:edit` (the people who may approve a price). */
async function approverIds(admin: SupabaseClient, orgId: string, exceptId: string | null): Promise<string[]> {
  const { data } = await orgDb(admin, orgId).from('users').select('id, role, custom_role_id, is_super_admin, active').eq('active', true).limit(2000)
  const users = (data ?? []) as Actor[]
  const ids = new Set<string>()
  const candidates: Actor[] = []
  for (const u of users) {
    if (u.id === exceptId) continue
    if (isSuperAdmin(u)) ids.add(u.id)
    else candidates.push(u)
  }
  for (let i = 0; i < candidates.length; i += 20) {
    const part = candidates.slice(i, i + 20)
    const ok = await Promise.all(part.map((u) => mayPriceFreely(admin, u).catch(() => false)))
    part.forEach((u, k) => { if (ok[k]) ids.add(u.id) })
  }
  return Array.from(ids)
}

/**
 * After a builder save with the lock on: decide and store the approval state, and log what changed. Everything is computed from the
 * STORED rows (what the gate will compute later), never from what the browser sent.
 *  - past the rep's limit, a quote is 'needed' unless an owner approved THIS content, or the person saving may price freely AND created
 *    the quote (their own pricing is the approval); an admin editing someone else's quote must tap Approve;
 *  - anything inside the limit needs nothing;
 *  - the update only lands if the row is as it was read (two saves racing re-read and decide again).
 * `blocked` = the quote may NOT go out now.
 */
export async function settlePriceState(admin: SupabaseClient, orgId: string, proposalId: string, actor: Actor, free: boolean): Promise<SettleResult> {
  const fail = (error: string): SettleResult => ({ state: null, blocked: true, assessment: null, fingerprint: null, error })
  try {
    const settings = await loadQuotePricing(admin, orgId)
    const db = orgDb(admin, orgId)
    for (let attempt = 0; attempt < 3; attempt++) {
      const e = await evaluate(admin, orgId, proposalId, settings)
      if (e === null) return fail('not_found')
      if (e === 'not_ready') return fail('not_ready')
      const p = e.proposal
      const fp = e.fingerprint
      const exceeds = e.assessment.exceedsRepLimit
      const keeps = approvedForThis(e)
      const state: PriceApprovalState = !exceeds ? null : keeps ? 'approved' : free && p.created_by === actor.id ? 'approved' : 'needed'
      const changedContent = fp !== (p.price_fingerprint ?? null)
      const now = new Date().toISOString()
      const patch: Record<string, unknown> = { price_fingerprint: fp, price_approval: state }
      if (state === 'approved' && !keeps) Object.assign(patch, { price_approved_by: actor.id, price_approved_at: now, price_approved_fingerprint: fp })
      if (state !== 'approved') Object.assign(patch, { price_approved_by: null, price_approved_at: null, price_approved_fingerprint: null })
      // Asking again is allowed only after something changed: a quote back inside the limit, an approval that no longer fits, or edited content starts clean.
      if (state === null || (state === 'needed' && (changedContent || p.price_approval === 'approved'))) Object.assign(patch, { price_approval_requested_at: null, price_approval_requested_by: null })
      let q = db.from('proposals').update(patch).eq('id', proposalId)
      q = sameOrNull(q, 'price_fingerprint', p.price_fingerprint ?? null)
      q = sameOrNull(q, 'price_approval', p.price_approval ?? null)
      const { data: won, error } = await q.select('id')
      if (error) {
        console.error('[quote-pricing] could not store the price state', error.message)
        return fail(error.message)
      }
      if (((won ?? []) as unknown[]).length === 0) continue // the row changed under us: read it again and decide again
      if (state === 'needed') await revokeQuoteLinks(admin, orgId, proposalId) // a link already out can no longer be approved by the customer
      if (changedContent) await logPriceChanges(admin, orgId, proposalId, actor, e)
      return { state, blocked: exceeds && state !== 'approved', assessment: e.assessment, fingerprint: fp }
    }
    return fail('conflict')
  } catch (err) {
    console.error('[quote-pricing] settle failed', err instanceof Error ? err.message : err)
    return fail(err instanceof Error ? err.message : 'failed')
  }
}

/** Log only what is NEW: an override or discount already in this quote's log is not written again. */
async function logPriceChanges(admin: SupabaseClient, orgId: string, proposalId: string, actor: Actor, e: Evaluated) {
  const db = orgDb(admin, orgId)
  const { data: prior, error } = await db.from('proposal_price_changes').select('kind, item_id, line_name, list_cents, new_cents, quantity, changes').eq('proposal_id', proposalId).in('kind', ['override', 'discount'])
  if (error) {
    console.error('[quote-pricing] price change log read failed', error.message)
    return
  }
  const had = new Set(((prior ?? []) as Array<Record<string, unknown>>).map((r) => (r.kind === 'discount' ? `discount|${String((r.changes as Array<{ new?: unknown }> | null)?.[0]?.new ?? '')}` : `o|${r.item_id ?? ''}|${r.line_name ?? ''}|${r.list_cents}|${r.new_cents}|${Number(r.quantity)}`)))
  const rows: Array<Record<string, unknown>> = []
  for (const c of e.assessment.changes) {
    if (had.has(`o|${c.itemId ?? ''}|${c.name.slice(0, 200)}|${c.listCents}|${c.priceCents}|${c.quantity}`)) continue
    rows.push({ proposal_id: proposalId, item_id: c.itemId, line_name: c.name.slice(0, 200), kind: 'override', list_cents: c.listCents, new_cents: c.priceCents, quantity: c.quantity, below_percent: c.belowPercent, reason: c.reason || null, changes: [{ field: 'unit_price', label: c.name || 'Price', old: c.listCents / 100, new: c.priceCents / 100 }], by_user_id: actor.id })
  }
  const discountCents = cents(e.proposal.discount_amount)
  const percent = Number(e.proposal.discount_percent) || 0
  if (discountCents > 0 || percent > 0) {
    const shown = discountCents ? discountCents / 100 : `${percent}%`
    if (!had.has(`discount|${String(shown)}`)) rows.push({ proposal_id: proposalId, line_name: 'Discount', kind: 'discount', new_cents: discountCents || null, below_percent: e.assessment.belowPercent, reason: null, changes: [{ field: 'discount', label: 'Discount', old: null, new: shown }], by_user_id: actor.id })
  }
  if (rows.length > 0) {
    const { error: logErr } = await db.from('proposal_price_changes').insert(rows)
    if (logErr) console.error('[quote-pricing] price change log failed', logErr.message)
  }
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
  /** What the approve tap carries back: the content the owner is looking at. A different one at approve time = "the quote just changed". */
  fingerprint: string | null
  /** The company's time zone: dates on the approve sheet are shown in it. */
  timeZone: string
  log: Array<{ id: string; kind: string; lineName: string | null; listCents: number | null; newCents: number | null; belowPercent: number | null; reason: string | null; at: string; byName: string | null }>
}

const EMPTY_ASSESSMENT: QuoteAssessment = { listTotalCents: 0, quotedNetCents: 0, belowPercent: 0, changes: [], typedCount: 0, beyondBand: false, exceedsRepLimit: false, needsApproval: false, refusal: null }

/** What the approve sheet and the builder banner show. Throws when the settings or rows cannot be read (the route answers 503). */
export async function loadPriceStatus(admin: SupabaseClient, orgId: string, proposalId: string): Promise<PriceStatus | null> {
  const settings = await loadQuotePricing(admin, orgId)
  const off = (): PriceStatus => ({ lockOn: false, state: 'none', requestedAt: null, settings, assessment: EMPTY_ASSESSMENT, approvedAt: null, fingerprint: null, timeZone: DEFAULT_TIMEZONE, log: [] })
  if (!settings.lockPrices) return (await readProposal(admin, orgId, proposalId).then((r) => r !== null, () => true)) ? off() : null
  const e = await evaluate(admin, orgId, proposalId, settings)
  if (e === null) return null
  if (e === 'not_ready') throw new Error('quote price: columns missing while the lock is on')
  const stored = (e.proposal.price_approval as PriceApprovalState) ?? null
  const state: PriceStatus['state'] = !e.assessment.exceedsRepLimit ? 'none' : approvedForThis(e) ? 'approved' : stored === 'approved' ? 'voided' : 'needed'
  const { data: org } = await admin.from('orgs').select('timezone').eq('id', orgId).maybeSingle()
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
    requestedAt: e.proposal.price_approval_requested_at ?? null,
    settings,
    assessment: e.assessment,
    approvedAt: approvedForThis(e) ? e.proposal.price_approved_at ?? null : null,
    fingerprint: e.fingerprint,
    timeZone: (org as { timezone?: string | null } | null)?.timezone || DEFAULT_TIMEZONE,
    log: rows.map((x) => ({ id: x.id, kind: x.kind, lineName: x.line_name, listCents: x.list_cents, newCents: x.new_cents, belowPercent: x.below_percent == null ? null : Number(x.below_percent), reason: x.reason, at: x.created_at, byName: x.by_user_id ? names.get(x.by_user_id) ?? null : null })),
  }
}

/** Loads what the three owner actions need, or the answer to give instead. */
async function forAction(admin: SupabaseClient, orgId: string, proposalId: string): Promise<{ e: Evaluated } | Fail> {
  let settings: QuotePricingSettings
  try {
    settings = await loadQuotePricing(admin, orgId)
  } catch {
    return { ok: false, status: 503, error: PRICE_CHECK_UNKNOWN }
  }
  if (!settings.lockPrices) {
    // Another company's quote (or none) is "not found" whatever its lock says; only a quote of this company can be told "not turned on".
    const exists = await readProposal(admin, orgId, proposalId).then((r) => r !== null, () => true)
    return exists ? { ok: false, status: 409, error: 'Price approval is not turned on' } : { ok: false, status: 404, error: 'Not found' }
  }
  let e: Evaluated | null | 'not_ready'
  try {
    e = await evaluate(admin, orgId, proposalId, settings)
  } catch {
    return { ok: false, status: 503, error: PRICE_CHECK_UNKNOWN }
  }
  if (e === null) return { ok: false, status: 404, error: 'Not found' }
  if (e === 'not_ready') return { ok: false, status: 503, error: PRICE_CHECK_UNKNOWN }
  return { e }
}

/** "Ask owner to approve": rings the approvers once per ask (the conditional update is the claim, so a double tap rings once). */
export async function requestPriceApproval(admin: SupabaseClient, orgId: string, proposalId: string, actor: Actor): Promise<{ ok: true; rang: boolean } | Fail> {
  const f = await forAction(admin, orgId, proposalId)
  if ('ok' in f) return f
  const { e } = f
  if (!e.assessment.exceedsRepLimit) return { ok: false, status: 409, error: 'This quote does not need approval' }
  if (approvedForThis(e)) return { ok: false, status: 409, error: 'This quote is already approved' }
  const db = orgDb(admin, orgId)
  // The stored state is the banner's cache: bring it in line with what the stored lines say (a quote saved before the lock, or an approval that no longer fits).
  if (e.proposal.price_approval !== 'needed') {
    let q = db.from('proposals').update({ price_approval: 'needed', price_fingerprint: e.fingerprint, price_approved_by: null, price_approved_at: null, price_approved_fingerprint: null, price_approval_requested_at: null, price_approval_requested_by: null }).eq('id', proposalId)
    q = sameOrNull(q, 'price_approval', e.proposal.price_approval ?? null)
    await q
  }
  const { data: won } = await db.from('proposals').update({ price_approval_requested_at: new Date().toISOString(), price_approval_requested_by: actor.id }).eq('id', proposalId).eq('price_approval', 'needed').is('price_approval_requested_at', null).select('id')
  const rang = ((won ?? []) as unknown[]).length > 0
  if (rang) {
    const approvers = await approverIds(admin, orgId, actor.id)
    const label = e.proposal.proposal_number || 'A quote'
    const { data: me } = await db.from('users').select('full_name').eq('id', actor.id).maybeSingle()
    const actorNamed = { ...actor, full_name: (me as { full_name?: string | null } | null)?.full_name ?? actor.full_name ?? null }
    await ring(admin, orgId, approvers, actor, 'quote_price_approval', `${who(actorNamed)} needs a price approved`, `${label} is priced below the limit. An owner or admin can approve it or send it back.`, proposalId)
  }
  return { ok: true, rang }
}

/**
 * Approve: only for an owner or someone with `pricebook:edit`, and only the content they were looking at (`seenFingerprint` comes from the
 * status they loaded; a quote edited since answers "just changed"). Double tap safe — the conditional update has exactly one winner.
 */
export async function approvePrice(admin: SupabaseClient, orgId: string, proposalId: string, actor: Actor, seenFingerprint: string | null): Promise<{ ok: true; already: boolean } | Fail> {
  if (!(await mayPriceFreely(admin, actor))) return { ok: false, status: 403, error: 'Only an owner or admin can approve a price' }
  const f = await forAction(admin, orgId, proposalId)
  if ('ok' in f) return f
  const { e } = f
  if (!seenFingerprint) return { ok: false, status: 400, error: 'Open the quote again, then approve.' }
  if (e.fingerprint !== seenFingerprint) return { ok: false, status: 409, error: 'The quote just changed. Open it again.' }
  if (approvedForThis(e)) return { ok: true, already: true }
  if (!e.assessment.exceedsRepLimit) return { ok: false, status: 409, error: 'This quote does not need approval' }
  const db = orgDb(admin, orgId)
  let q = db.from('proposals').update({ price_approval: 'approved', price_approved_by: actor.id, price_approved_at: new Date().toISOString(), price_approved_fingerprint: e.fingerprint, price_fingerprint: e.fingerprint }).eq('id', proposalId)
  q = sameOrNull(q, 'price_approval', e.proposal.price_approval ?? null)
  q = sameOrNull(q, 'price_fingerprint', e.proposal.price_fingerprint ?? null)
  const { data: won, error } = await q.select('id')
  if (error) return { ok: false, status: 500, error: 'Could not approve' }
  if (((won ?? []) as unknown[]).length === 0) {
    const again = await forAction(admin, orgId, proposalId)
    if (!('ok' in again) && approvedForThis(again.e) && again.e.fingerprint === e.fingerprint) return { ok: true, already: true }
    return { ok: false, status: 409, error: 'The quote just changed. Open it again.' }
  }
  await db.from('proposal_price_changes').insert({ proposal_id: proposalId, kind: 'approved', line_name: null, below_percent: e.assessment.belowPercent, list_cents: e.assessment.listTotalCents, new_cents: e.assessment.quotedNetCents, reason: null, changes: [{ field: 'price_approval', label: 'Price approval', old: e.proposal.price_approval, new: 'approved' }], by_user_id: actor.id })
  const requester = e.proposal.price_approval_requested_by ?? e.proposal.created_by ?? null
  if (requester && requester !== actor.id) await ring(admin, orgId, [requester], actor, 'quote_price_approved', 'Your price was approved', `${e.proposal.proposal_number || 'The quote'} can go out now.`, proposalId)
  return { ok: true, already: false }
}

/** Send back: a reason is required; the rep is told. The quote stays blocked and can be asked again after a change. */
export async function sendPriceBack(admin: SupabaseClient, orgId: string, proposalId: string, actor: Actor, note: string): Promise<{ ok: true } | Fail> {
  if (!(await mayPriceFreely(admin, actor))) return { ok: false, status: 403, error: 'Only an owner or admin can send a price back' }
  const reason = note.trim().slice(0, 300)
  if (!reason) return { ok: false, status: 400, error: 'Say what to change' }
  const f = await forAction(admin, orgId, proposalId)
  if ('ok' in f) return f
  const { e } = f
  if (!needsOwner(e)) return { ok: false, status: 409, error: 'This quote is not waiting for approval' }
  const db = orgDb(admin, orgId)
  if (e.proposal.price_approval !== 'needed') {
    let q = db.from('proposals').update({ price_approval: 'needed', price_fingerprint: e.fingerprint, price_approved_by: null, price_approved_at: null, price_approved_fingerprint: null }).eq('id', proposalId)
    q = sameOrNull(q, 'price_approval', e.proposal.price_approval ?? null)
    await q
  }
  const { data: won } = await db.from('proposals').update({ price_approval_requested_at: null }).eq('id', proposalId).eq('price_approval', 'needed').select('id')
  if (((won ?? []) as unknown[]).length === 0) return { ok: false, status: 409, error: 'The quote just changed. Open it again.' }
  await db.from('proposal_price_changes').insert({ proposal_id: proposalId, kind: 'sent_back', line_name: null, reason, changes: [{ field: 'price_approval', label: 'Price approval', old: 'needed', new: 'sent back' }], by_user_id: actor.id })
  const requester = e.proposal.price_approval_requested_by ?? e.proposal.created_by ?? null
  if (requester && requester !== actor.id) await ring(admin, orgId, [requester], actor, 'quote_price_sent_back', 'A price was sent back', `${e.proposal.proposal_number || 'The quote'}: ${reason}`, proposalId)
  return { ok: true }
}

/**
 * The agreement amount check (lock on, a person who may NOT price freely): the contract must come from a quote, and its amount must be
 * that quote's own one-time total — otherwise the contract screen would be a way round the quote's price.
 * Returns the answer to refuse with, or null.
 */
export async function contractPriceMismatch(admin: SupabaseClient, orgId: string, actor: Actor, input: { proposalId: string | null; projectCost: number }, quoteTotalCents: (proposalId: string) => Promise<number | number[] | null>): Promise<PriceBlock | null> {
  try {
    const settings = await loadQuotePricing(admin, orgId)
    if (!settings.lockPrices) return null
    if (await mayPriceFreely(admin, actor)) return null
    if (!input.proposalId) return { status: 409, error: 'Start the agreement from the quote so its price can be checked.' }
    const total = await quoteTotalCents(input.proposalId)
    if (total == null) return { status: 409, error: 'The quote could not be found.' }
    // The quote's one-time total, or (financed deals) its stored financed contract total.
    const accepted = Array.isArray(total) ? total : [total]
    if (!accepted.some((t) => Math.abs(t - cents(input.projectCost)) <= 1)) return { status: 409, error: 'The agreement amount does not match the quote. Change the quote, not the agreement.' }
    return null
  } catch (err) {
    console.error('[quote-pricing] contract price check failed, refusing', err instanceof Error ? err.message : err)
    return { status: 503, error: PRICE_CHECK_UNKNOWN }
  }
}

/** Owner settings are audited: who changed what, when (`quote_pricing_settings_log`, service role only). */
export async function logQuotePricingChange(admin: SupabaseClient, orgId: string, actor: { id: string }, before: QuotePricingSettings, patch: Record<string, unknown>): Promise<void> {
  const changes = Object.entries(patch).filter(([k, v]) => (before as Record<string, unknown>)[k] !== v).map(([k, v]) => ({ field: k, old: (before as Record<string, unknown>)[k], new: v }))
  if (changes.length === 0) return
  const { error } = await orgDb(admin, orgId).from('quote_pricing_settings_log').insert({ by_user_id: actor.id, changes })
  if (error) console.error('[quote-pricing] settings log failed', error.message)
}
