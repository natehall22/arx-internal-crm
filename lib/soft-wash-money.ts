/**
 * Door soft wash — the money side (2026-12-19, Nathan). Server only. Nothing here is a second billing, email or payroll path:
 *
 *   Done (crew-day link or office) → `onSoftWashVisitDone`, called from applyVisitAction's done path:
 *     1. claim  — ONE conditional write of the sub's 50% (`service_visit_charges.sub_cost_cents`, only while NULL). The request that
 *                 wins the claim does steps 2–3; a double tap / retry / reopen-and-done-again finds it set and does nothing.
 *     2. invoice — the visit's live invoice, else the existing "draft invoice when a visit is done" writer (`autoDraftInvoiceForVisit`,
 *                 `evenIfOff`: a soft wash always bills, whatever the owner setting).
 *     3. email  — the existing service invoice sender (`sendCustomerInvoiceOnline`: issues the draft, email with the pay link; a card
 *                 on file is charged first when autopay is on). No customer email → nothing sent + an office note on the customer.
 *   Rep 25%   → lib/payroll-recurring-commission.ts (`SOFT_WASH_REP_RULE`, paid only once the invoice is paid in full).
 *   Sub 50%   → ONE share writer `writeSoftWashShare` (claim, re-Done, an owner's "Needs a share decision" pick via `setSoftWashShare`);
 *               the owner-only "Soft wash sub owed" list (`loadSoftWashSubOwed`) and its ONE paid writer `markSoftWashSubPaid`.
 *
 * Switch `softWash` off → nothing here runs. Migration 202612190020 (NOT applied) adds the three columns; before it, step 1 cannot
 * claim, so nothing is sent automatically (logged) and the list answers "not ready".
 * Money numbers are code (`softWashShareCents`), never typed. Field roles never reach any of this (owner-only route; the office note
 * carries no amount).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { writeAudit } from '@/lib/ai-connector/audit'
import { isMissingColumnError } from '@/lib/missing-column'
import { loadOrgFeatures } from '@/lib/org-features'
import { isSoftWashKey, softWashShareCents } from '@/lib/soft-wash'
import type { DoorSaleState } from '@/lib/online-payments/door-card'
import { orgDb } from '@/lib/supabase/org-db'
import type { JobInvoice } from '@/lib/types/invoices'

const isMissing = (e: unknown) => {
  const x = e as { code?: string; message?: string } | null
  return !!x && (x.code === '42703' || x.code === '42P01' || x.code === 'PGRST204' || /does not exist|schema cache|could not find/i.test(String(x.message ?? '')))
}

/**
 * THE writer of a soft wash share: `sub_cost_cents` + who it is owed to (`sub_owed_to_id`, migration 202612210050; before it the write
 * retries without that column). Conditional on the value read (`expect`: null = not claimed yet) and never once marked paid, so two
 * writers cannot both win. Returns how many rows it wrote (0 = someone else got there first). Throws on a write error.
 */
async function writeSoftWashShare(admin: SupabaseClient, orgId: string, visitId: string, cents: number, owedTo: string | null, expect: number | null): Promise<number> {
  const db = orgDb(admin, orgId)
  const run = (withOwedTo: boolean) => {
    let q = db
      .from('service_visit_charges')
      .update(withOwedTo ? { sub_cost_cents: cents, sub_owed_to_id: owedTo } : { sub_cost_cents: cents })
      .eq('work_order_id', visitId)
      .is('sub_paid_at', null)
    q = expect === null ? q.is('sub_cost_cents', null) : q.eq('sub_cost_cents', expect)
    return q.select('work_order_id')
  }
  let r = await run(true)
  if (r.error && isMissingColumnError(r.error, 'sub_owed_to_id')) r = await run(false)
  if (r.error) throw new Error(`soft wash: write sub cost: ${r.error.message}`)
  return ((r.data ?? []) as unknown[]).length
}

/** Crew unreadable at Done: `sub_share_unknown_at` (migration 202612210050) puts the wash on "Needs a share decision". Before the migration: logged only. */
async function markShareUnknown(admin: SupabaseClient, orgId: string, visitId: string, now: Date): Promise<void> {
  const { error } = await orgDb(admin, orgId).from('service_visit_charges').update({ sub_share_unknown_at: now.toISOString() }).eq('work_order_id', visitId).is('sub_cost_cents', null)
  if (error) console.error('[soft wash] could not flag the share for a decision', { orgId, visitId, error })
}

/** The door soft wash sale (its signed quote) that made this plan (plan → its quote approval → the proposal's key), or null. Read errors throw. */
async function softWashSaleOfPlan(admin: SupabaseClient, orgId: string, planId: string): Promise<string | null> {
  const db = orgDb(admin, orgId)
  const { data: plan, error } = await db.from('service_plans').select('quote_approval_id').eq('id', planId).maybeSingle()
  if (error) throw new Error(`soft wash: read plan: ${error.message}`)
  const approvalId = (plan as { quote_approval_id?: string | null } | null)?.quote_approval_id
  if (!approvalId) return null
  const { data: a, error: aErr } = await db.from('quote_approvals').select('proposal_id').eq('id', approvalId).maybeSingle()
  if (aErr) throw new Error(`soft wash: read approval: ${aErr.message}`)
  const proposalId = (a as { proposal_id?: string | null } | null)?.proposal_id
  if (!proposalId) return null
  const { data: p, error: pErr } = await db.from('proposals').select('estimate_source_key').eq('id', proposalId).maybeSingle()
  if (pErr) {
    if (isMissing(pErr)) return null
    throw new Error(`soft wash: read quote: ${pErr.message}`)
  }
  return isSoftWashKey((p as { estimate_source_key?: unknown } | null)?.estimate_source_key) ? proposalId : null
}

export async function isSoftWashPlan(admin: SupabaseClient, orgId: string, planId: string): Promise<boolean> {
  return (await softWashSaleOfPlan(admin, orgId, planId)) !== null
}

export type SoftWashDoneResult =
  | { done: true; invoiceId: string; emailed: boolean }
  | { done: false; reason: 'off' | 'not_soft_wash' | 'not_done' | 'no_price' | 'not_ready' | 'already' | 'no_invoice' | 'no_email' | 'send_failed' | 'cancelled' | 'unclear' }

/** A note for the office on the customer's file. No amount and nothing internal: the office reads it, it never leaves the building. */
async function officeNote(admin: SupabaseClient, orgId: string, customerId: string | null, body: string): Promise<void> {
  if (!customerId) return
  const { error } = await orgDb(admin, orgId).from('activities').insert({ org_id: orgId, customer_id: customerId, user_id: null, type: 'status_change', body })
  if (error) console.error('[soft wash] office note not saved', { orgId, customerId, error })
}

/**
 * The visit was just marked done. Never throws for an ordinary "no" (off, not a soft wash, already done once); the caller still
 * catches anything thrown — the completion always stands.
 */
export async function onSoftWashVisitDone(admin: SupabaseClient, orgId: string, visitId: string, userId: string | null, now: Date = new Date()): Promise<SoftWashDoneResult> {
  if (!(await loadOrgFeatures(admin, orgId)).softWash) return { done: false, reason: 'off' }
  const db = orgDb(admin, orgId)
  const { data: wo, error: woErr } = await db.from('work_orders').select('id, status, service_plan_id, assigned_sub_id').eq('id', visitId).maybeSingle()
  if (woErr) throw new Error(`soft wash: read visit: ${woErr.message}`)
  const visit = wo as { id: string; status: string; service_plan_id: string | null; assigned_sub_id?: string | null } | null
  if (!visit?.service_plan_id) return { done: false, reason: 'not_soft_wash' }
  if (visit.status !== 'completed') return { done: false, reason: 'not_done' }
  if (!(await isSoftWashPlan(admin, orgId, visit.service_plan_id))) return { done: false, reason: 'not_soft_wash' }
  const { data: plan } = await db.from('service_plans').select('customer_id').eq('id', visit.service_plan_id).maybeSingle()
  const customerId = (plan as { customer_id?: string | null } | null)?.customer_id ?? null

  // Pay follows the calendar (owner, 2026-12-20): the crew the visit is assigned to when it is Done is owed the 50% if it is an OUTSIDE sub
  // (`ownCrewState` false), with or without a sub picked in the setup (that sub is only the default assignee). Our own clocking crew or no
  // crew → 0. The crew cannot be read → the share is left NULL (logged) and the customer is still billed and emailed.
  let share: 'sub' | 'none' | 'unknown' = 'none'
  if (visit.assigned_sub_id) {
    try {
      const { ownCrewState } = await import('@/lib/crew-flow-db')
      const own = await ownCrewState(admin, orgId, visit.assigned_sub_id)
      share = own === null ? 'unknown' : own ? 'none' : 'sub'
    } catch (e) {
      console.error('[soft wash] crew read failed', { orgId, visitId, error: e })
      share = 'unknown'
    }
    if (share === 'unknown') console.error('[soft wash] crew unreadable: sub share left blank, set it by hand', { orgId, visitId })
  }

  // 1. Claim: the sub's share, written once. The request that writes it is the only one that bills and emails.
  const { data: ch, error: chErr } = await db.from('service_visit_charges').select('price, sub_cost_cents').eq('work_order_id', visitId).maybeSingle()
  if (chErr) {
    if (isMissing(chErr)) {
      console.error('[soft wash] migration 202612190020 not applied: no sub cost, no automatic pay link', { orgId, visitId })
      return { done: false, reason: 'not_ready' }
    }
    throw new Error(`soft wash: read charge: ${chErr.message}`)
  }
  const charge = ch as { price: number | string | null; sub_cost_cents: number | null } | null
  const priceCents = charge?.price == null ? 0 : Math.round(Number(charge.price) * 100)
  if (!(priceCents > 0)) return { done: false, reason: 'no_price' }
  const billing = await import('@/lib/service-billing-db')
  const shareCents = share === 'sub' ? softWashShareCents(priceCents, 'sub') : 0
  const owedTo = share === 'sub' ? visit.assigned_sub_id ?? null : null
  if (charge?.sub_cost_cents == null && share !== 'unknown') {
    if ((await writeSoftWashShare(admin, orgId, visitId, shareCents, owedTo, null)) !== 1) return { done: false, reason: 'already' }
  } else if (charge?.sub_cost_cents == null) {
    // Crew unreadable: no claim. Billing below is still once only: a visit whose invoice is past draft is never sent again.
    const prior = await billing.visitLiveInvoice(admin, orgId, visitId)
    if (prior && prior.status !== 'draft') return { done: false, reason: 'already' }
  } else {
    // Done again after a reopen (maybe on another crew): the share follows the crew it is done on now, while it is not yet paid
    // (conditional on the value read, so a Mark paid in between wins).
    if (share !== 'unknown') {
      await writeSoftWashShare(admin, orgId, visitId, shareCents, owedTo, charge.sub_cost_cents).catch((e) => console.error('[soft wash] sub share not updated after re-Done', { orgId, visitId, error: e }))
    }
    // Claimed before (a double tap, or done → reopened → done again). Bill again only when the visit has NO live invoice (its draft was
    // voided by the reopen, or the first try failed); a visit that still has one is never billed or emailed twice. A live invoice that is only a draft is still sent below. Two Done taps cannot both get here: applyVisitAction's done is a conditional update (one wins per reopen).
    // A live DRAFT is still sent (the owner's auto draft runs first after a reopen and makes one); past draft = sent or settled already.
    const prior = await billing.visitLiveInvoice(admin, orgId, visitId)
    if (prior && prior.status !== 'draft') return { done: false, reason: 'already' }
  }

  const billed = await billSoftWashVisit(admin, orgId, visitId, customerId, userId, now, 'done')
  // Crew unreadable: mark the share for an owner's decision only now, after billing ran, so a pick never races this Done's bill.
  if (share === 'unknown') await markShareUnknown(admin, orgId, visitId, now)
  return billed
}

/** The state of the door sale this visit belongs to, or null (no sale found). Read errors throw: nothing is billed on a guess. */
async function saleStateOf(admin: SupabaseClient, orgId: string, visitId: string): Promise<DoorSaleState | null> {
  const { data, error } = await orgDb(admin, orgId).from('work_orders').select('service_plan_id').eq('id', visitId).maybeSingle()
  if (error) throw new Error(`soft wash: read visit: ${error.message}`)
  const planId = (data as { service_plan_id?: string | null } | null)?.service_plan_id
  const saleId = planId ? await softWashSaleOfPlan(admin, orgId, planId) : null
  if (!saleId) return null
  const { loadDoorSale } = await import('@/lib/online-payments/door-card')
  return (await loadDoorSale(admin, orgId, saleId))?.state ?? null
}

/**
 * Steps 2–3: the visit's invoice (the live one, else the auto draft) and the pay-link email. Run by whoever WON the share claim (the
 * Done that claimed it, or an owner's "Needs a share decision" pick that claimed it first), or by a Done whose crew was unreadable.
 */
async function billSoftWashVisit(admin: SupabaseClient, orgId: string, visitId: string, customerId: string | null, userId: string | null, now: Date, from: 'done' | 'pick'): Promise<SoftWashDoneResult> {
  const db = orgDb(admin, orgId)
  const billing = await import('@/lib/service-billing-db')
  // 2. The invoice: the one already on the visit (the owner's auto draft may have just made it), else make the draft now. Any failure
  // here leaves an office note (never silent); the completion and the sub's share stand.
  let invoice: JobInvoice | null = null
  try {
    // Cancelled (a person ended its plan, or the deal was lost): never billed or charged by itself.
    const state = await saleStateOf(admin, orgId, visitId)
    if (state === 'cancelled') {
      // The owner's auto draft may have just made one: a cancelled sale keeps no bill waiting to be sent. Only at Done: by the time an
      // owner picks a share, the office may have edited that draft (a cancellation fee), so it stays.
      if (from === 'done') await billing.voidDraftInvoiceForReopen(admin, orgId, visitId, 'Sale cancelled')
      await officeNote(admin, orgId, customerId, 'Soft wash marked done, but the sale was cancelled. Nothing was billed or charged. Check with the crew and the customer.')
      return { done: false, reason: 'cancelled' }
    }
    // Its plan reads ended and nothing says who ended it: not proof of a cancellation, so a person decides. Any draft stays.
    if (state === 'unclear') {
      await officeNote(admin, orgId, customerId, 'Soft wash done, but its plan was already ended and the history does not say why. Nothing was billed yet. Check this, then send the invoice if it is owed.')
      return { done: false, reason: 'unclear' }
    }
    let live = await billing.visitLiveInvoice(admin, orgId, visitId)
    if (!live) {
      const made = await billing.autoDraftInvoiceForVisit(admin, orgId, visitId, userId, now, { evenIfOff: true })
      live = made.made ? { id: made.invoiceId, number: null, status: 'draft' } : await billing.visitLiveInvoice(admin, orgId, visitId)
    }
    if (live) {
      // Somebody already sent or settled it by hand: never a second email.
      if (live.status !== 'draft') return { done: false, reason: 'already' }
      const { data: invRow, error: invErr } = await db.from('job_invoices').select('*').eq('id', live.id).maybeSingle()
      if (invErr) throw new Error(invErr.message)
      invoice = (invRow as JobInvoice | null) ?? null
    }
  } catch (e) {
    console.error('[soft wash] invoice could not be made', { orgId, visitId, error: e })
    invoice = null
  }
  if (!invoice) {
    await officeNote(admin, orgId, customerId, 'Soft wash done, but its invoice could not be made automatically. Make it from Ready to bill and send the pay link.')
    return { done: false, reason: 'no_invoice' }
  }

  // 3. Email it with the pay link (the existing sender issues the draft).
  const { data: cust } = customerId ? await db.from('customers').select('email').eq('id', customerId).maybeSingle() : { data: null }
  const { isUsableCustomerEmail } = await import('@/lib/invoice-document')
  const email = String((cust as { email?: string | null } | null)?.email ?? '').trim()
  if (!email || !isUsableCustomerEmail(email)) {
    // A card saved for this sale is still charged as agreed; only the receipt has nowhere to go.
    if (customerId) {
      const invoiceId = invoice.id
      const r = await import('@/lib/online-payments/autopay')
        .then((m) => m.chargeDoorCard(admin, orgId, invoiceId, customerId))
        .catch((e) => (console.error('[soft wash] door card charge failed', { orgId, visitId, error: e }), { charged: false as const, reason: 'error' }))
      if (r.charged && r.outcome !== 'failed') {
        await officeNote(admin, orgId, customerId, 'Soft wash done and the saved card was charged. No customer email on file, so no invoice was sent.')
        return { done: true, invoiceId: invoice.id, emailed: false }
      }
    }
    await officeNote(admin, orgId, customerId, 'Soft wash done. No customer email on file, so the pay link was not sent. Add an email and send the invoice.')
    return { done: false, reason: 'no_email' }
  }
  try {
    const { sendCustomerInvoiceOnline } = await import('@/lib/online-payments/autopay')
    const sent = await sendCustomerInvoiceOnline(admin, orgId, invoice, email, userId)
    if (!sent.ok) {
      await officeNote(admin, orgId, customerId, `Soft wash done, but the pay link email did not go out (${sent.error}). Send the invoice from the customer's file.`)
      return { done: false, reason: 'send_failed' }
    }
  } catch (e) {
    console.error('[soft wash] pay link email failed', { orgId, visitId, error: e })
    await officeNote(admin, orgId, customerId, 'Soft wash done, but the pay link email did not go out. Send the invoice from the customer\'s file.')
    return { done: false, reason: 'send_failed' }
  }
  return { done: true, invoiceId: invoice.id, emailed: true }
}

/* ---------- Soft wash sub owed (owners) ---------- */

export type SubOwedRow = {
  visitId: string
  washDay: string | null
  /** The crew the share is owed to: the one stored when it was worked out (`sub_owed_to_id`), else (before migration 202612210050) the visit's crew. */
  subId: string | null
  subName: string | null
  customerName: string | null
  owedCents: number
  /** The customer's invoice for the wash is paid in full. */
  customerPaid: boolean
  paidAt: string | null
  /** Done, but its crew could not be read at Done: nothing worked out yet. An owner picks who did it (`setSoftWashShare`). */
  needsShare?: true
}

/** How far back "Needs a share decision" looks (by the date the wash was flagged at Done). */
const NEEDS_SHARE_LOOKBACK_DAYS = 365

/**
 * Done soft washes with the sub's share (above $0: a wash done by our own crew owes none): everything not yet paid, plus the last 30
 * paid, plus done washes whose share was never worked out (`needsShare`). 'not_ready' = migration missing.
 */
export async function loadSoftWashSubOwed(admin: SupabaseClient, orgId: string, now: Date = new Date()): Promise<{ rows: SubOwedRow[] } | 'not_ready'> {
  const db = orgDb(admin, orgId)
  const read = (cols: string) =>
    Promise.all([
      db.from('service_visit_charges').select(cols).gt('sub_cost_cents', 0).is('sub_paid_at', null).limit(500),
      db.from('service_visit_charges').select(cols).gt('sub_cost_cents', 0).not('sub_paid_at', 'is', null).order('sub_paid_at', { ascending: false }).limit(30),
    ])
  let [open, paid] = await read('work_order_id, sub_cost_cents, sub_paid_at, sub_owed_to_id')
  if ([open, paid].some((r) => isMissingColumnError(r.error, 'sub_owed_to_id'))) [open, paid] = await read('work_order_id, sub_cost_cents, sub_paid_at')
  for (const r of [open, paid]) {
    if (r.error) {
      if (isMissing(r.error)) return 'not_ready'
      throw new Error(`soft wash: read sub owed: ${r.error.message}`)
    }
  }
  type C = { work_order_id: string; sub_cost_cents: number | null; sub_paid_at: string | null; sub_owed_to_id?: string | null; needsShare?: true }
  const charges = [...((open.data ?? []) as unknown as C[]), ...((paid.data ?? []) as unknown as C[])]
  // Unreadable → the list still shows what is owed (logged); the decisions come back on the next load.
  const needs = await loadNeedsShareVisitIds(admin, orgId, now).catch((e) => (console.error('[soft wash] needs-share read failed', { orgId, error: e }), [] as string[]))
  for (const id of needs) charges.push({ work_order_id: id, sub_cost_cents: null, sub_paid_at: null, needsShare: true })
  if (charges.length === 0) return { rows: [] }
  const ids = charges.map((c) => c.work_order_id)
  const { data: wos, error: wErr } = await db.from('work_orders').select('id, status, scheduled_date, assigned_sub_id, service_plan_id').in('id', ids)
  if (wErr) throw new Error(`soft wash: read visits: ${wErr.message}`)
  type W = { id: string; status: string; scheduled_date: string | null; assigned_sub_id: string | null; service_plan_id: string | null }
  const woById = new Map(((wos ?? []) as W[]).map((w) => [w.id, w]))
  const owedTo = (c: C) => (c.sub_owed_to_id !== undefined && c.sub_owed_to_id !== null ? c.sub_owed_to_id : woById.get(c.work_order_id)?.assigned_sub_id ?? null)
  const planIds = Array.from(new Set(((wos ?? []) as W[]).map((w) => w.service_plan_id).filter(Boolean))) as string[]
  const subIds = Array.from(new Set(charges.map(owedTo).filter(Boolean))) as string[]
  const [{ data: plans }, { data: subs }] = await Promise.all([
    planIds.length ? db.from('service_plans').select('id, customer_id').in('id', planIds) : Promise.resolve({ data: [] }),
    subIds.length ? db.from('sub_contractors').select('id, company_name').in('id', subIds) : Promise.resolve({ data: [] }),
  ])
  const customerOfPlan = new Map(((plans ?? []) as Array<{ id: string; customer_id: string }>).map((p) => [p.id, p.customer_id]))
  const custIds = Array.from(new Set(Array.from(customerOfPlan.values())))
  const { data: custs } = custIds.length ? await db.from('customers').select('id, name').in('id', custIds) : { data: [] }
  const custName = new Map(((custs ?? []) as Array<{ id: string; name: string | null }>).map((c) => [c.id, c.name]))
  const subName = new Map(((subs ?? []) as Array<{ id: string; company_name: string | null }>).map((s) => [s.id, s.company_name]))
  const billing = await import('@/lib/service-billing-db')
  const rows: SubOwedRow[] = []
  for (const c of charges) {
    const w = woById.get(c.work_order_id)
    // A reopened visit (no longer done) is not owed until it is done again.
    if (!w || (w.status !== 'completed' && !c.sub_paid_at)) continue
    const live = await billing.visitLiveInvoice(admin, orgId, w.id)
    const custId = w.service_plan_id ? customerOfPlan.get(w.service_plan_id) : undefined
    const to = c.needsShare ? null : owedTo(c)
    rows.push({
      visitId: w.id,
      washDay: w.scheduled_date,
      subId: to,
      subName: to ? subName.get(to) ?? null : null,
      customerName: custId ? custName.get(custId) ?? null : null,
      owedCents: Number(c.sub_cost_cents) || 0,
      customerPaid: live?.status === 'paid',
      paidAt: c.sub_paid_at,
      ...(c.needsShare ? { needsShare: true as const } : {}),
    })
  }
  rows.sort((a, b) => (a.needsShare ? 0 : 1) - (b.needsShare ? 0 : 1) || (a.paidAt ? 1 : 0) - (b.paidAt ? 1 : 0) || String(a.washDay).localeCompare(String(b.washDay)))
  return { rows }
}

/**
 * Done washes flagged at Done because their crew could not be read (`sub_share_unknown_at`, set only while the softWash switch was on
 * — a wash done with the switch off never ran the money step and is never listed), in the last 365 days, share still NULL, with a price.
 * One query on the flag's date (partial index in 202612210050). Before that migration: none (the flag does not exist yet).
 */
async function loadNeedsShareVisitIds(admin: SupabaseClient, orgId: string, now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - NEEDS_SHARE_LOOKBACK_DAYS * 86_400_000).toISOString()
  const { data, error } = await orgDb(admin, orgId)
    .from('service_visit_charges')
    .select('work_order_id, price')
    .gte('sub_share_unknown_at', since)
    .is('sub_cost_cents', null)
    .limit(200)
  if (error) {
    if (isMissingColumnError(error, 'sub_share_unknown_at')) return []
    throw new Error(`soft wash: read unset shares: ${error.message}`)
  }
  return ((data ?? []) as Array<{ work_order_id: string; price: number | string | null }>).filter((r) => Number(r.price) > 0).map((r) => r.work_order_id)
}

/**
 * "Needs a share decision": an owner says who did a done soft wash whose share was never worked out (owners only; the route checks).
 * `crewId` = one of the company's crews (an outside sub is owed 50%, our own crew 0) or null = nobody is owed. Through the ONE share
 * writer (only while still NULL), with an audit row. The claim winner bills: when no invoice was sent yet (a re-Done that lost the claim to
 * this pick), the pick runs the same invoice + pay-link step; once one is sent, never again.
 */
export async function setSoftWashShare(
  admin: SupabaseClient,
  orgId: string,
  visitId: string,
  crewId: string | null,
  userId: string
): Promise<{ ok: true; owedCents: number } | { ok: false; status: number; error: string }> {
  const db = orgDb(admin, orgId)
  const { data: wo, error: woErr } = await db.from('work_orders').select('id, status, service_plan_id').eq('id', visitId).maybeSingle()
  if (woErr) return { ok: false, status: 503, error: 'Could not read this wash. Try again.' }
  const visit = wo as { id: string; status: string; service_plan_id: string | null } | null
  if (!visit?.service_plan_id) return { ok: false, status: 404, error: 'Wash not found' }
  if (visit.status !== 'completed') return { ok: false, status: 409, error: 'This wash is not done.' }
  try {
    if (!(await isSoftWashPlan(admin, orgId, visit.service_plan_id))) return { ok: false, status: 404, error: 'Wash not found' }
  } catch {
    return { ok: false, status: 503, error: 'Could not read this wash. Try again.' }
  }
  const { data: ch, error: chErr } = await db.from('service_visit_charges').select('price, sub_cost_cents').eq('work_order_id', visitId).maybeSingle()
  if (chErr) return { ok: false, status: isMissing(chErr) ? 409 : 503, error: isMissing(chErr) ? 'Not ready yet (a database update is waiting to be applied).' : 'Could not read this wash. Try again.' }
  const charge = ch as { price: number | string | null; sub_cost_cents: number | null } | null
  const priceCents = charge?.price == null ? 0 : Math.round(Number(charge.price) * 100)
  if (!charge || !(priceCents > 0)) return { ok: false, status: 409, error: 'This wash has no price.' }
  if (charge.sub_cost_cents != null) return { ok: false, status: 409, error: 'The share for this wash is already worked out.' }
  let cents = 0
  if (crewId) {
    const { ownCrewState } = await import('@/lib/crew-flow-db')
    const own = await ownCrewState(admin, orgId, crewId)
    if (own === null) return { ok: false, status: 400, error: 'Pick one of your crews' }
    cents = own ? 0 : softWashShareCents(priceCents, 'sub')
  }
  const wrote = await writeSoftWashShare(admin, orgId, visitId, cents, cents > 0 ? crewId : null, null).catch((e) => {
    console.error('[soft wash] set share failed', { orgId, visitId, error: e })
    return -1
  })
  if (wrote < 0) return { ok: false, status: 500, error: 'Could not save' }
  if (wrote !== 1) return { ok: false, status: 409, error: 'The share for this wash is already worked out.' }
  await writeAudit(admin, { orgId, userId, clientId: null, tool: 'soft_wash.set_share', recordIds: [visitId], result: 'ok', detail: `Soft wash share set by an owner: ${(cents / 100).toFixed(2)}` }).catch((e) =>
    console.error('[soft wash] audit row not written for set share', { orgId, visitId, error: e })
  )
  // This pick won the claim, so it bills when the visit has no invoice sent yet (a re-Done after a reopen that lost the claim to this
  // pick returned without billing). A visit whose invoice is already sent or settled is never billed or emailed again.
  try {
    const { visitLiveInvoice } = await import('@/lib/service-billing-db')
    const prior = await visitLiveInvoice(admin, orgId, visitId)
    if (!prior || prior.status === 'draft') {
      const { data: plan } = await db.from('service_plans').select('customer_id').eq('id', visit.service_plan_id).maybeSingle()
      await billSoftWashVisit(admin, orgId, visitId, (plan as { customer_id?: string | null } | null)?.customer_id ?? null, userId, new Date(), 'pick')
    }
  } catch (e) {
    console.error('[soft wash] billing after an owner share pick failed', { orgId, visitId, error: e })
  }
  return { ok: true, owedCents: cents }
}

/** THE writer of "sub paid": owners only (the route checks), once per visit (conditional), with an audit row. Only a done wash with its share worked out. */
export async function markSoftWashSubPaid(
  admin: SupabaseClient,
  orgId: string,
  visitId: string,
  userId: string,
  now: Date = new Date()
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const db = orgDb(admin, orgId)
  // Reopened (not done any more) → nothing is owed until it is done again.
  const { data: wo, error: woErr } = await db.from('work_orders').select('status').eq('id', visitId).maybeSingle()
  if (woErr) return { ok: false, status: 503, error: 'Could not read this wash. Try again.' }
  if (!wo) return { ok: false, status: 404, error: 'Wash not found' }
  if ((wo as { status: string }).status !== 'completed') return { ok: false, status: 409, error: 'This wash is not done (it was reopened). Mark it paid once it is done again.' }
  const { data, error } = await db
    .from('service_visit_charges')
    .update({ sub_paid_at: now.toISOString(), sub_paid_by: userId })
    .eq('work_order_id', visitId)
    .gt('sub_cost_cents', 0)
    .is('sub_paid_at', null)
    .select('work_order_id, sub_cost_cents')
  if (error) {
    if (isMissing(error)) return { ok: false, status: 409, error: 'Not ready yet (a database update is waiting to be applied).' }
    return { ok: false, status: 500, error: 'Could not save' }
  }
  const row = ((data ?? []) as Array<{ work_order_id: string; sub_cost_cents: number }>)[0]
  if (!row) return { ok: false, status: 409, error: 'Already marked paid, or nothing is owed on this wash.' }
  await writeAudit(admin, { orgId, userId, clientId: null, tool: 'soft_wash.mark_sub_paid', recordIds: [visitId], result: 'ok', detail: `Soft wash sub marked paid: ${(Number(row.sub_cost_cents) / 100).toFixed(2)}` }).catch((e) =>
    console.error('[soft wash] audit row not written for mark paid', { orgId, visitId, error: e })
  )
  return { ok: true }
}
