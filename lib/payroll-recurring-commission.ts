/**
 * Recurring commission — a pay-plan rule for the seller (and the setter) of a service plan / package (Nathan, 2026-12-03: "each company
 * edits its own numbers"). Stored on the SELLER's pay plan: `comp_plans.recurring_commission`
 *   { mode: 'percent' | 'flat_per_payment' | 'flat_per_sale', amount, months, setterAmount?, since? }
 *   - percent           : `amount` % of what the customer PAID on each plan invoice (before sales tax)
 *   - flat_per_payment  : `amount` dollars for each plan invoice that is paid in full
 *   - flat_per_sale     : `amount` dollars once per plan, when its FIRST invoice is paid in full
 *   - months            : only invoice lines for the first N calendar months of the plan (the plan's start month = month 1)
 *   - setterAmount      : the deal's setter earns this in the SAME mode (own amount); blank = no setter share. The setter's own plan is not read.
 *   - since             : stamped by the server the day the rule is first turned on (never from the browser) — no back pay for money
 *                         that came in before it.
 * Blank / missing = pays nothing (every company that never sets it: nothing here runs).
 *
 * How it pays — never an event log, always "what should this person have earned on this invoice vs what is already on pay":
 *   desired (cents, from the invoice's paid state) − already written for (invoice, plan, person) = one signed line on the pay week
 *   the money fell in (or the next OPEN week when that one is approved). So a refund / a payment that stops covering the invoice
 *   claws back by itself, re-running writes nothing, and a paid week never changes. The lines are ordinary `payroll_adjustments`
 *   (kind 'recurring_commission', counted by PAY_LINE_SOURCES 'Adjustment' — no second pay-line source, so the weekly total, the
 *   SQL validator and the export need no change). Writer: SQL payroll_add_recurring_commission (expected_prior check = no double
 *   pay under two runners). The rule in force when a person's first line on an invoice was written is kept on the line
 *   (`recurring_rule`) and used for every later change to that invoice: editing the numbers never restates old invoices.
 * Not a second commission engine: a seasonal / one-off quote is a normal job sale and pays through the normal job commission.
 */
import { createHash } from 'crypto'

import type { SupabaseClient } from '@supabase/supabase-js'
import { selectIn } from '@/lib/supabase-fetch-all-pages'

import { roundMoney } from '@/lib/money'
import { isPayWeekEnabled } from '@/lib/payroll-flag'
import { localInstant, weekCutoffContaining, ymdInZone } from '@/lib/payroll-week-schedule'
import { resolveSelfGenCredit } from '@/lib/job-self-gen-attribution'
import { isChangedMeanwhile } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { SOFT_WASH_SPLIT_BP, isSoftWashKey } from '@/lib/soft-wash'

export const MAX_RECURRING_MONTHS = 60
export const RECURRING_COMMISSION_KIND = 'recurring_commission'
export const RECURRING_MODES = ['percent', 'flat_per_payment', 'flat_per_sale'] as const
export type RecurringMode = (typeof RECURRING_MODES)[number]

export type RecurringCommissionRule = {
  mode: RecurringMode
  amount: number
  months: number
  setterAmount: number | null
  since: string | null
  /** percent only: earns nothing until the invoice is paid in full (then `amount`% of the plan's lines). Set only by `SOFT_WASH_REP_RULE`. */
  paidInFullOnly?: true
  /** Where the rule came from when it is not a pay plan: 'soft_wash' (the door soft wash split). Wording only. */
  source?: 'soft_wash'
}

/**
 * The door soft wash rep's share (Nathan 2026-12-19: sub 50 / rep 25 / company 25; the rep earns only once the customer has paid in
 * full; a refund takes it back as a commission adjustment). Used INSTEAD of the seller's pay-plan rule for a plan made from a soft wash
 * sale (its quote key `softwash:`), and only while the `softWash` switch is on. No setter share. Same engine, same lines, same clawback.
 */
export const SOFT_WASH_REP_RULE: Readonly<RecurringCommissionRule> = Object.freeze({
  mode: 'percent' as const,
  amount: SOFT_WASH_SPLIT_BP.rep / 100,
  months: MAX_RECURRING_MONTHS,
  setterAmount: null,
  since: null,
  paidInFullOnly: true as const,
  source: 'soft_wash' as const,
})

const YMD = /^\d{4}-\d{2}-\d{2}$/
const MAX_FLAT = 100_000

/** The stored rule, or null when blank / malformed (never pay on a guess). Pure. */
export function parseRecurringCommission(raw: unknown): RecurringCommissionRule | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const mode = r.mode as RecurringMode
  if (!RECURRING_MODES.includes(mode)) return null
  const limit = mode === 'percent' ? 100 : MAX_FLAT
  const amount = Number(r.amount)
  if (!Number.isFinite(amount) || amount <= 0 || amount > limit) return null
  const months = Number(r.months)
  if (!Number.isInteger(months) || months < 1 || months > MAX_RECURRING_MONTHS) return null
  const setterRaw = r.setterAmount == null || r.setterAmount === '' ? null : Number(r.setterAmount)
  const setterAmount = setterRaw != null && Number.isFinite(setterRaw) && setterRaw > 0 && setterRaw <= limit ? setterRaw : null
  const since = typeof r.since === 'string' && YMD.test(r.since) ? r.since : null
  // The soft wash markers ride along only when present (a pay-plan rule's JSON stays exactly as before).
  return { mode, amount, months, setterAmount, since, ...(mode === 'percent' && r.paidInFullOnly === true ? { paidInFullOnly: true as const } : {}), ...(r.source === 'soft_wash' ? { source: 'soft_wash' as const } : {}) }
}

/** What the office may save (blank clears it). `since` is never taken from the browser (the server stamps it). Pure. */
export function validateRecurringCommissionInput(raw: unknown): { ok: true; value: Omit<RecurringCommissionRule, 'since'> | null } | { ok: false; error: string } {
  if (raw == null || raw === '') return { ok: true, value: null }
  const r = (typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const rule = parseRecurringCommission({ ...r, since: null })
  if (!rule) {
    const pct = r.mode === 'percent'
    return { ok: false, error: `Recurring commission needs a way to pay, ${pct ? 'a percent between 0 and 100' : 'a dollar amount above $0'}, and a number of months (1 to ${MAX_RECURRING_MONTHS}).` }
  }
  if (r.setterAmount != null && r.setterAmount !== '' && rule.setterAmount == null) return { ok: false, error: 'The setter share must be above 0 (or leave it blank).' } // roofing-ok: setter is a sales role in every industry
  return { ok: true, value: { mode: rule.mode, amount: rule.amount, months: rule.months, setterAmount: rule.setterAmount } }
}

const sameRule = (a: RecurringCommissionRule | null, b: RecurringCommissionRule | null) => JSON.stringify(a && { ...a, since: null }) === JSON.stringify(b && { ...b, since: null })

/** The rule to store: `since` kept while the rule stays on, stamped `today` the first time it is turned on, cleared when turned off. Pure. */
export function stampRecurringSince(next: Omit<RecurringCommissionRule, 'since'> | null, previous: unknown, today: string): RecurringCommissionRule | null {
  if (!next) return null
  const prev = parseRecurringCommission(previous)
  return { ...next, since: prev?.since ?? today }
}
export { sameRule as sameRecurringRule }

/* ---------- pure money ---------- */

const cents = (dollars: number) => Math.round(dollars * 100)
const fmt = (c: number) => `${c < 0 ? '−' : ''}$${(Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const monthIndex = (ymd: string) => Number(ymd.slice(0, 4)) * 12 + Number(ymd.slice(5, 7)) - 1

/**
 * Does an invoice line (dated by its billing month, else its visit day, else the invoice day) earn commission? Inside the plan's
 * first `months` calendar months (the start month is month 1; earlier lines count as month 1) and — once the plan has ended — not after the day it ended. Pure.
 */
export function lineEligible(dateYmd: string, plan: { startDate: string; months: number; endedOn: string | null }): boolean {
  // A line dated before the plan's first month (a prepayment / deposit) counts as month 1; it only EARNS once the plan has started
  // (syncRecurringCommissionForInvoice holds new lines until today >= start_date).
  const idx = Math.max(0, monthIndex(dateYmd) - monthIndex(plan.startDate))
  if (idx >= plan.months) return false
  return !(plan.endedOn && dateYmd > plan.endedOn)
}

export type PayApplication = { appliedCents: number; paidOn: string; createdAt?: string }

/** Net paid on an invoice and the day it became paid in full (null = not paid in full now). Refunds are negative applications. Pure. */
export function invoicePaidState(apps: readonly PayApplication[], totalCents: number): { netCents: number; paidInFullOn: string | null } {
  const sorted = [...apps].sort((a, b) => a.paidOn.localeCompare(b.paidOn) || String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
  const netCents = sorted.reduce((s, a) => s + a.appliedCents, 0)
  if (!(totalCents > 0) || netCents < totalCents) return { netCents, paidInFullOn: null }
  let run = 0
  for (const a of sorted) {
    run += a.appliedCents
    if (run >= totalCents) return { netCents, paidInFullOn: a.paidOn }
  }
  return { netCents, paidInFullOn: null }
}

export type DesiredInput = {
  role: 'seller' | 'setter'
  rule: RecurringCommissionRule
  totalCents: number
  /** Sum of this plan's lines on the invoice that are inside the months window (before tax). */
  eligibleSubtotalCents: number
  /** Net paid counting only money that came in on/after the rule's `since`, never below 0. */
  netPaidSinceCents: number
  paidInFullOn: string | null
  /** The plan's first invoice (flat_per_sale only). */
  isFirstInvoice: boolean
}

/** What a person should have earned on one (invoice, plan) by now, in cents (never negative). Integer math, half-up. Pure. */
export function desiredRecurringCents(i: DesiredInput): number {
  const amount = i.role === 'seller' ? i.rule.amount : i.rule.setterAmount
  if (amount == null || !(amount > 0) || !(i.eligibleSubtotalCents > 0) || !(i.totalCents > 0)) return 0
  if (i.rule.mode === 'percent') {
    if (i.rule.paidInFullOnly && (!i.paidInFullOn || (i.rule.since && i.paidInFullOn < i.rule.since))) return 0
    const base = Math.round((Math.max(0, i.netPaidSinceCents) * i.eligibleSubtotalCents) / i.totalCents)
    return Math.max(0, Math.round((base * amount) / 100))
  }
  if (!i.paidInFullOn || (i.rule.since && i.paidInFullOn < i.rule.since)) return 0
  if (i.rule.mode === 'flat_per_sale' && !i.isFirstInvoice) return 0
  return cents(amount)
}

/** The sentence on the pay line (shown only with "show math"). Pure. */
export function recurringMath(i: DesiredInput, desired: number, prior: number, planName: string, invoiceNo: string): string {
  const delta = desired - prior
  const tail = delta > 0 ? `adds ${fmt(delta)}` : `takes back ${fmt(-delta)}`
  if (i.rule.source === 'soft_wash') {
    // Rep-facing words (legal, 2026-12-17): money taken back is a "Commission adjustment", never anything else.
    if (delta < 0) return `Commission adjustment: soft wash, ${planName}, ${invoiceNo}: no longer paid in full (refunded or reversed); ${tail}`
    return `Soft wash commission, ${planName}, ${invoiceNo}: ${fmt(i.eligibleSubtotalCents)} paid in full × ${i.rule.amount}% = ${fmt(desired)}; ${tail}`
  }
  const head = `Recurring ${i.role === 'setter' ? 'setter ' : ''}commission, ${planName}, ${invoiceNo}: `
  if (desired === 0) return `${head}not covered by money in (refunded or not paid) = $0.00; ${tail}`
  if (i.rule.mode === 'percent') {
    const pct = i.role === 'seller' ? i.rule.amount : i.rule.setterAmount
    return `${head}${fmt(Math.round((i.netPaidSinceCents * i.eligibleSubtotalCents) / i.totalCents))} paid × ${pct}% = ${fmt(desired)}; ${tail}`
  }
  return `${head}${fmt(desired)} ${i.rule.mode === 'flat_per_sale' ? 'one-time, first paid invoice' : 'flat, invoice paid in full'}; ${tail}`
}

export type RecurringLinePlan = { userId: string; role: 'seller' | 'setter'; desiredCents: number; priorCents: number; deltaCents: number; reason: string }

/** The lines to write for one (invoice, plan): desired minus already written, per person; nothing when equal. Pure. */
export function planRecurringLines(i: {
  /**
   * Each person carries the rule THEY are paid on (`base`, which holds their own months window and `since`). `current` = this person is still
   * the recipient for that role; anyone else (or someone with no rule) has a target of 0 and their lines come back.
   */
  people: Array<{ userId: string; role: 'seller' | 'setter'; priorCents: number; current: boolean; base: Omit<DesiredInput, 'role'> | null }>
  planName: string
  invoiceNo: string
}): RecurringLinePlan[] {
  const out: RecurringLinePlan[] = []
  for (const p of i.people) {
    const input: DesiredInput | null = p.base ? { ...p.base, role: p.role } : null
    const desired = p.current && input ? desiredRecurringCents(input) : 0
    const delta = desired - p.priorCents
    if (delta === 0) continue
    const reason = p.current && input
      ? recurringMath(input, desired, p.priorCents, i.planName, i.invoiceNo)
      : `Recurring ${p.role === 'setter' ? 'setter ' : ''}commission, ${i.planName}, ${i.invoiceNo}: not credited on this sale now = $0.00; takes back ${fmt(-delta)}`
    out.push({ userId: p.userId, role: p.role, desiredCents: desired, priorCents: p.priorCents, deltaCents: delta, reason: reason.slice(0, 300) })
  }
  return out.sort((a, b) => a.userId.localeCompare(b.userId) || a.role.localeCompare(b.role))
}

/* ---------- server ---------- */

type Row = Record<string, unknown>
const isMissing = (e: unknown) => {
  const x = e as { code?: string; message?: string } | null
  return !!x && (x.code === '42703' || x.code === '42P01' || x.code === '42883' || x.code === 'PGRST202' || x.code === 'PGRST204' || /does not exist|schema cache|could not find/i.test(String(x.message ?? '')))
}

export type RecurringSyncResult = {
  written: number
  /** Lines worked out but not written yet (the pay week is off, an approval is running, no open week): the count Pay this week shows. */
  pending?: number
  /** Invoice numbers whose deal is flagged self-generated AND has a different setter: no setter share is paid (like jobs; look at the deal). */
  conflicts?: string[]
  notReady?: boolean
  waiting?: 'pay_week_off' | 'approval_running' | 'no_open_week'
  /** Settled and unchanged since the last run (the sweep skipped it). */
  skipped?: boolean
  /** Sweep only: invoices (or the whole sweep) that errored, and the last message. The cron answers non-200 when this is above 0. */
  failed?: number
  error?: string
  /** Sweep only: stopped at its time budget; the next run resumes after the stored cursor. */
  stoppedEarly?: boolean
}
/** Read once per sweep instead of once per invoice: the company's pay week, and each seller's pay plan on a day. */
export type SweepCache = {
  schedule?: Promise<Awaited<ReturnType<typeof import('@/lib/payroll-week-schedule-server').loadPayWeekSchedule>>>
  planRules: Map<string, Promise<RecurringCommissionRule | null>>
  /** Every invoice line of a plan, and a plan's first invoice per months window: read once per sweep, not once per invoice. */
  planItems: Map<string, Promise<ItemRow[]>>
  firstInvoice: Map<string, Promise<string | undefined>>
  /** Invoice id → the fingerprint it was last found settled at (sweep only; absent = always recompute). */
  marks?: Map<string, string>
  /** The company's `softWash` switch, read once (only when a soft wash plan is met). */
  softWashOn?: Promise<boolean>
}
const newCache = (): SweepCache => ({ planRules: new Map(), planItems: new Map(), firstInvoice: new Map() })
const none = (extra: Partial<RecurringSyncResult> = {}): RecurringSyncResult => ({ written: 0, ...extra })

type PlanRow = { id: string; name: string; start_date: string; end_date: string | null; ended_at: string | null; status: string; sold_by_user_id: string | null; quote_approval_id: string | null }
type ItemRow = { id: string; invoice_id: string; service_plan_id: string | null; work_order_id: string | null; billing_month: string | null; service_date: string | null; line_total_cents: number }
const ITEM_COLS = 'id, invoice_id, service_plan_id, work_order_id, billing_month, service_date, line_total_cents'
const toItem = (r: Row): ItemRow => ({ id: r.id as string, invoice_id: r.invoice_id as string, service_plan_id: (r.service_plan_id as string) ?? null, work_order_id: (r.work_order_id as string) ?? null, billing_month: (r.billing_month as string) ?? null, service_date: (r.service_date as string) ?? null, line_total_cents: Number(r.line_total_cents) || 0 })

/**
 * Who earns on a plan's sale NOW: the deal's CURRENT closer (falling back to the plan's `sold_by_user_id` only when the plan has no deal),
 * and who gets the setter share — decided by the same self-gen rule as jobs (`resolveSelfGenCredit`: only a manually confirmed flag counts;
 * a confirmed self-gen deal with a DIFFERENT setter is a conflict: no setter share, flagged). Self-gen = the seller earns it too (a second line).
 */
async function loadRecipients(admin: SupabaseClient, orgId: string, plan: PlanRow): Promise<{ sellerId: string | null; setterTo: string | null; conflict: boolean; softWash?: true }> {
  const fallback = { sellerId: plan.sold_by_user_id, setterTo: null as string | null, conflict: false }
  if (!plan.quote_approval_id) return fallback
  // A failed read is never "no deal / no setter": it throws, the invoice is skipped and retried by the next run.
  const db = orgDb(admin, orgId)
  const { data: a, error: aErr } = await db.from('quote_approvals').select('proposal_id').eq('id', plan.quote_approval_id).maybeSingle()
  if (aErr) throw aErr
  const proposalId = (a as { proposal_id?: string } | null)?.proposal_id
  if (!proposalId) return fallback
  let { data: p, error: pErr } = await db.from('proposals').select('opportunity_id, estimate_source_key').eq('id', proposalId).maybeSingle()
  if (pErr && isMissing(pErr)) ({ data: p, error: pErr } = await db.from('proposals').select('opportunity_id').eq('id', proposalId).maybeSingle()) // before the key column: no soft wash
  if (pErr) throw pErr
  // A door soft wash sale: the seller is paid on the soft wash split (SOFT_WASH_REP_RULE), never on a pay-plan rule; no setter share.
  if (isSoftWashKey((p as { estimate_source_key?: unknown } | null)?.estimate_source_key)) {
    const oppSw = (p as { opportunity_id?: string } | null)?.opportunity_id
    const { loadPayableSaleCredit } = await import('@/lib/deal-sale-credit')
    const credit = oppSw ? await loadPayableSaleCredit(admin, orgId, oppSw) : null
    return { sellerId: credit?.closerUserId || plan.sold_by_user_id, setterTo: null, conflict: false, softWash: true }
  }
  const oppId = (p as { opportunity_id?: string } | null)?.opportunity_id
  if (!oppId) return fallback
  const { loadPayableSaleCredit } = await import('@/lib/deal-sale-credit') // throws on a read error
  const credit = await loadPayableSaleCredit(admin, orgId, oppId)
  if (!credit) return fallback
  const sellerId = credit.closerUserId || plan.sold_by_user_id
  const sg = resolveSelfGenCredit({ isSelfGenerated: credit.selfGenerated, ownerUserId: credit.closerUserId, setterUserId: credit.setterUserId, salespersonId: plan.sold_by_user_id })
  if (sg.creditUserId) return { sellerId, setterTo: sg.conflictWithSetter ? null : sg.creditUserId, conflict: sg.conflictWithSetter }
  return { sellerId, setterTo: credit.setterUserId, conflict: false }
}

/** The rule a seller is paid on for this plan: the soft wash split for a soft wash sale (switch on; off = none), else their pay-plan rule. */
async function sellerRuleFor(admin: SupabaseClient, orgId: string, who: { sellerId: string | null; softWash?: true }, onDate: string, cache: SweepCache): Promise<RecurringCommissionRule | null> {
  if (!who.sellerId) return null
  if (who.softWash) {
    cache.softWashOn ??= import('@/lib/org-features').then((m) => m.loadOrgFeatures(admin, orgId)).then((f) => f.softWash)
    return (await cache.softWashOn) ? { ...SOFT_WASH_REP_RULE } : null
  }
  return planRuleOf(admin, orgId, who.sellerId, onDate, cache)
}

/** The recurring rule on this person's own pay plan on that day (null = none). Cached for a sweep. */
function planRuleOf(admin: SupabaseClient, orgId: string, userId: string, onDate: string, cache: SweepCache): Promise<RecurringCommissionRule | null> {
  const key = `${userId}:${onDate}`
  let hit = cache.planRules.get(key)
  if (!hit) {
    hit = (async () => {
      const { loadActiveCompPlanForUser } = await import('@/lib/payroll-export')
      const assignment = await loadActiveCompPlanForUser(admin, userId, orgId, onDate)
      return parseRecurringCommission((assignment?.comp_plans as Row | null | undefined)?.recurring_commission)
    })()
    hit.catch(() => cache.planRules.delete(key)) // a failed read is retried, never cached
    cache.planRules.set(key, hit)
  }
  return hit
}

/** A plan's lines on one invoice: tied by `service_plan_id`, else (a per-hour plan) through the visit the line bills. */
async function planItemsOnInvoice(admin: SupabaseClient, orgId: string, invoiceId: string): Promise<ItemRow[]> {
  // org-scope-ok: job_invoice_items has no org_id; keyed on the invoice the caller loaded company-scoped
  const { data, error } = await admin.from('job_invoice_items').select(ITEM_COLS).eq('invoice_id', invoiceId)
  if (error) {
    if (isMissing(error)) return []
    throw error
  }
  const items = ((data ?? []) as Row[]).map(toItem)
  const woIds = Array.from(new Set(items.filter((i) => !i.service_plan_id && i.work_order_id).map((i) => i.work_order_id as string)))
  if (woIds.length) {
    const { data: wos } = await orgDb(admin, orgId).from('work_orders').select('id, service_plan_id').in('id', woIds)
    const planOf = new Map(((wos ?? []) as Row[]).map((w) => [w.id as string, (w.service_plan_id as string) ?? null]))
    for (const it of items) if (!it.service_plan_id && it.work_order_id) it.service_plan_id = planOf.get(it.work_order_id) ?? null
  }
  return items.filter((i) => i.service_plan_id)
}

/** Every invoice line of one plan (all its invoices), by plan id or through its visits. */
async function itemsOfPlan(admin: SupabaseClient, orgId: string, planId: string): Promise<ItemRow[]> {
  // org-scope-ok: job_invoice_items has no org_id; keyed on a plan the caller loaded company-scoped
  const { data, error } = await admin.from('job_invoice_items').select(ITEM_COLS).eq('service_plan_id', planId).limit(2000)
  if (error) throw error
  const out = new Map(((data ?? []) as Row[]).map((r) => [r.id as string, toItem(r)]))
  const { data: wos } = await orgDb(admin, orgId).from('work_orders').select('id').eq('service_plan_id', planId).limit(2000)
  const woIds = ((wos ?? []) as Row[]).map((w) => w.id as string)
  for (let i = 0; i < woIds.length; i += 200) {
    // org-scope-ok: job_invoice_items has no org_id; the visits above were loaded company-scoped
    const { data: more } = await admin.from('job_invoice_items').select(ITEM_COLS).in('work_order_id', woIds.slice(i, i + 200)).is('service_plan_id', null)
    for (const r of (more ?? []) as Row[]) out.set(r.id as string, { ...toItem(r), service_plan_id: planId })
  }
  return Array.from(out.values())
}


type Pending = { planId: string; line: RecurringLinePlan; sourceKey: string; rule: RecurringCommissionRule | null }
type Gathered = {
  toWrite: Pending[]; lastMoneyOn: string; startedOn: string; today: string; conflicts: string[]; schedule: Awaited<NonNullable<SweepCache['schedule']>>
  /** Everything the outcome depends on that can change after the invoice is paid (payments, plan, invoice). */
  fingerprint: string
  /** Paid in full, every plan started, nothing to write, nobody in conflict: nothing changes until the fingerprint does. */
  settled: boolean
}
type PriorLines = { cents: number; rule: RecurringCommissionRule | null }

/** One plan's invoice lines, read once per sweep. */
function planItemsCached(admin: SupabaseClient, orgId: string, planId: string, cache: SweepCache): Promise<ItemRow[]> {
  let hit = cache.planItems.get(planId)
  if (!hit) {
    hit = itemsOfPlan(admin, orgId, planId)
    hit.catch(() => cache.planItems.delete(planId))
    cache.planItems.set(planId, hit)
  }
  return hit
}

/**
 * Who is paid on one (invoice, plan), per role. Same rule as job payroll: once somebody has been paid on this invoice for a role, the
 * invoice is FROZEN to them — a later change of closer / setter (or a self-gen flag confirmed afterwards) affects the next invoice, never
 * this one, and a refund claws back from whoever was paid. Only money not yet paid out follows the deal as it is now. Every person is
 * paid on THEIR rule: their own first line's snapshot, else their own pay plan (a new seller with no rule earns nothing — never the
 * old seller's rule). The setter share is defined by the seller of record's rule.
 */
async function resolveRecipients(
  admin: SupabaseClient, orgId: string, who: { sellerId: string | null; setterTo: string | null; softWash?: true }, prior: Map<string, PriorLines>, onDate: string, cache: SweepCache,
): Promise<Array<{ userId: string; role: 'seller' | 'setter'; rule: RecurringCommissionRule | null; current: boolean }>> {
  const out: Array<{ userId: string; role: 'seller' | 'setter'; rule: RecurringCommissionRule | null; current: boolean }> = []
  const paidOut = (role: 'seller' | 'setter') => Array.from(prior.entries()).filter(([k, v]) => k.startsWith(`${role}:`) && v.cents > 0).map(([k, v]) => ({ userId: k.slice(role.length + 1), rule: v.rule }))
  const pick = async (role: 'seller' | 'setter', currentId: string | null, ruleOfCurrent: () => Promise<RecurringCommissionRule | null>) => {
    const paid = paidOut(role)
    if (paid.length) for (const p of paid) out.push({ userId: p.userId, role, rule: p.rule, current: true })
    else if (currentId) out.push({ userId: currentId, role, rule: prior.get(`${role}:${currentId}`)?.rule ?? (await ruleOfCurrent()), current: true })
  }
  await pick('seller', who.sellerId, () => sellerRuleFor(admin, orgId, who, onDate, cache))
  const sellerRule = out.find((r) => r.role === 'seller')?.rule ?? null
  await pick('setter', who.setterTo, async () => sellerRule)
  // Lines of anyone not paid out and not credited now (e.g. a refund took the money back) are brought to 0.
  for (const [k, v] of Array.from(prior.entries())) {
    const role = k.startsWith('setter:') ? 'setter' : 'seller'
    const userId = k.slice(role.length + 1)
    if (v.cents !== 0 && !out.some((r) => r.role === role && r.userId === userId)) out.push({ userId, role, rule: v.rule, current: false })
  }
  return out
}

/**
 * What is already on pay for one (invoice, plan), per role and person (`${role}:${userId}` → cents + the rule the first line was figured on).
 * One group per role: a self-generated sale pays the same person a seller line AND a setter line. A line on a CANCELLED pay week was never
 * paid, so it does not count (the SQL sum skips it the same way). 'notReady' = migration missing.
 */
async function loadPriorLines(admin: SupabaseClient, orgId: string, sourceKeyBase: string): Promise<Map<string, PriorLines> | 'notReady'> {
  const { data: ex, error: exErr } = await orgDb(admin, orgId).from('payroll_adjustments').select('user_id, amount, recurring_rule, source_key, status, payroll_period_id').in('source_key', [`${sourceKeyBase}:seller`, `${sourceKeyBase}:setter`]).eq('kind', RECURRING_COMMISSION_KIND).neq('status', 'void')
  if (exErr) {
    if (isMissing(exErr)) return 'notReady'
    throw exErr
  }
  const exRows = (ex ?? []) as Row[]
  const periodIds = Array.from(new Set(exRows.map((r) => r.payroll_period_id as string).filter(Boolean)))
  const cancelled = new Set<string>()
  if (periodIds.length) {
    const { data: pr, error: prErr } = await orgDb(admin, orgId).from('payroll_periods').select('id, status').in('id', periodIds)
    if (prErr) throw prErr
    for (const p of (pr ?? []) as Row[]) if (p.status === 'cancelled') cancelled.add(p.id as string)
  }
  const prior = new Map<string, PriorLines>()
  for (const r of exRows.filter((x) => !cancelled.has(x.payroll_period_id as string))) {
    const role = String(r.source_key).endsWith(':setter') ? 'setter' : 'seller'
    const k = `${role}:${r.user_id}`
    const cur = prior.get(k) ?? { cents: 0, rule: null }
    cur.cents += cents(Number(r.amount) || 0)
    cur.rule ??= parseRecurringCommission(r.recurring_rule)
    prior.set(k, cur)
  }
  return prior
}

/** Reads everything and works out the lines to write for one invoice. Writes nothing. null = nothing to do; 'skip' = settled and unchanged (sweep only); 'notReady' = migration missing. */
async function gather(admin: SupabaseClient, orgId: string, invoiceId: string, now: Date, cache: SweepCache): Promise<Gathered | null | 'skip' | 'notReady'> {
  // org-scope-ok: job_invoice_items / invoice_payments have no org_id; the invoice is loaded company-scoped just below and they hang off it
  const { data: inv } = await orgDb(admin, orgId).from('job_invoices').select('id, status, invoice_number, subtotal_cents, total_cents, created_at, job_id').eq('id', invoiceId).maybeSingle()
  const invoice = inv as { id: string; status: string; invoice_number: string | null; subtotal_cents: number | null; total_cents: number | null; created_at: string; job_id: string | null } | null
  if (!invoice || invoice.job_id) return null // an invoice on a job is job commission, never this
  const total = Number(invoice.total_cents) || 0

  const invoiceItems = await planItemsOnInvoice(admin, orgId, invoiceId)
  const planIds = Array.from(new Set(invoiceItems.map((i) => i.service_plan_id as string)))
  if (planIds.length === 0) return null

  cache.schedule ??= import('@/lib/payroll-week-schedule-server').then((m) => m.loadPayWeekSchedule(admin, orgId))
  const schedule = await cache.schedule
  const zone = schedule.timeZone
  const today = ymdInZone(now, zone)

  // Money on this invoice: applications of non-pending payments.
  // org-scope-ok: invoice_payments has no org_id; keyed on the checked invoice
  const { data: appRows, error: appErr } = await admin.from('invoice_payments').select('job_payment_id, applied_cents, created_at').eq('invoice_id', invoiceId)
  if (appErr) throw appErr
  const payIds = Array.from(new Set(((appRows ?? []) as Row[]).map((r) => r.job_payment_id as string)))
  const payRows = payIds.length ? (((await orgDb(admin, orgId).from('job_payments').select('id, paid_at, funding_status').in('id', payIds)).data ?? []) as Row[]) : []
  const payById = new Map(payRows.filter((p) => p.funding_status !== 'pending').map((p) => [p.id as string, String(p.paid_at).slice(0, 10)]))
  const apps: PayApplication[] = ((appRows ?? []) as Row[]).filter((r) => payById.has(r.job_payment_id as string)).map((r) => ({ appliedCents: Number(r.applied_cents) || 0, paidOn: payById.get(r.job_payment_id as string) as string, createdAt: r.created_at as string }))
  const paid = invoicePaidState(apps, total)
  const lastMoneyOn = apps.reduce((m, a) => (a.paidOn > m ? a.paidOn : m), '')

  const plans = new Map<string, PlanRow>()
  for (const planId of planIds) {
    const { data: pl, error: plErr } = await orgDb(admin, orgId).from('service_plans').select('id, name, start_date, end_date, ended_at, status, sold_by_user_id, quote_approval_id').eq('id', planId).maybeSingle()
    if (plErr) throw plErr
    if (pl) plans.set(planId, pl as PlanRow)
  }

  // Who is credited on each plan's deal now, and the seller's pay-plan rule on the money's day: they decide who earns what, so a setter added
  // after the payment, a closer change or an edited rule must change the fingerprint (read once here, reused below).
  const whoByPlan = new Map<string, Awaited<ReturnType<typeof loadRecipients>>>()
  const sellerRuleByPlan = new Map<string, RecurringCommissionRule | null>()
  for (const [planId, plan] of Array.from(plans.entries())) {
    const who = await loadRecipients(admin, orgId, plan)
    whoByPlan.set(planId, who)
    sellerRuleByPlan.set(planId, await sellerRuleFor(admin, orgId, who, lastMoneyOn || today, cache))
  }

  // What is already on pay (cancelled weeks excluded): a week cancelled after the invoice settled changes this and so the fingerprint.
  const priorByPlan = new Map<string, Map<string, PriorLines>>()
  for (const planId of Array.from(plans.keys())) {
    const prior = await loadPriorLines(admin, orgId, `rc:${invoiceId}:${planId}`)
    if (prior === 'notReady') return 'notReady'
    priorByPlan.set(planId, prior)
  }

  // What the result depends on once the invoice is paid: its money (each application and the payment's day and state), its total and
  // status, each plan's dates / status, the deal's credit + the seller's rule (above) and the lines already on pay. The same fingerprint as last time = nothing to recompute.
  const fingerprint = createHash('sha1').update(JSON.stringify([
    invoice.status, total,
    ((appRows ?? []) as Row[]).map((r) => [r.job_payment_id, r.applied_cents, r.created_at, payRows.find((p) => p.id === r.job_payment_id)?.paid_at ?? null, payRows.find((p) => p.id === r.job_payment_id)?.funding_status ?? null]).sort((x, y) => String(x[2]).localeCompare(String(y[2])) || String(x[0]).localeCompare(String(y[0]))),
    Array.from(plans.values()).map((p) => [p.id, p.status, p.start_date, p.end_date, p.ended_at, whoByPlan.get(p.id), sellerRuleByPlan.get(p.id) ?? null, Array.from(priorByPlan.get(p.id)?.entries() ?? []).map(([k, v]) => [k, v.cents]).sort((x, y) => String(x[0]).localeCompare(String(y[0])))]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
  ])).digest('hex')
  if (cache.marks?.get(invoiceId) === fingerprint) return 'skip'

  const toWrite: Pending[] = []
  const conflicts: string[] = []
  let startedOn = '' // the latest start date among the plans being paid: money earns no sooner than that day

  for (const planId of planIds) {
    const plan = plans.get(planId)
    if (!plan) continue
    const sourceKeyBase = `rc:${invoiceId}:${planId}`

    const prior = priorByPlan.get(planId) as Map<string, PriorLines>
    const who = whoByPlan.get(planId) as Awaited<ReturnType<typeof loadRecipients>>
    if (who.conflict) conflicts.push(invoice.invoice_number ?? invoiceId)
    const recips = await resolveRecipients(admin, orgId, who, prior, lastMoneyOn || today, cache)
    if (!recips.some((r) => r.rule)) continue

    // Lines of this plan on this invoice inside each rule's months window; and (flat_per_sale) whether this is the plan's first invoice.
    const planItems = await planItemsCached(admin, orgId, planId, cache)
    const invoiceYmd = ymdInZone(new Date(invoice.created_at), zone)
    const endedOn = plan.status === 'ended' ? (plan.end_date ?? (plan.ended_at ? ymdInZone(new Date(plan.ended_at), zone) : null)) : null
    const baseFor = async (rule: RecurringCommissionRule): Promise<Omit<DesiredInput, 'role'>> => {
      const win = { startDate: plan.start_date, months: rule.months, endedOn }
      const eligible = planItems.filter((it) => it.invoice_id === invoiceId && lineEligible((it.billing_month ?? it.service_date ?? invoiceYmd).slice(0, 10), win)).reduce((s, it) => s + it.line_total_cents, 0)
      let isFirst = true
      if (rule.mode === 'flat_per_sale') {
        const key = `${planId}:${rule.months}:${endedOn ?? ''}`
        let first = cache.firstInvoice.get(key)
        if (!first) {
          first = firstInvoiceIdOfPlan(admin, orgId, planItems, win, zone)
          first.catch(() => cache.firstInvoice.delete(key))
          cache.firstInvoice.set(key, first)
        }
        isFirst = (await first) === invoiceId
      }
      const netSince = apps.filter((a) => !rule.since || a.paidOn >= rule.since).reduce((s, a) => s + a.appliedCents, 0)
      return { rule, totalCents: total, eligibleSubtotalCents: eligible, netPaidSinceCents: netSince, paidInFullOn: paid.paidInFullOn, isFirstInvoice: isFirst }
    }
    const people = []
    for (const r of recips) people.push({ userId: r.userId, role: r.role, priorCents: prior.get(`${r.role}:${r.userId}`)?.cents ?? 0, current: r.current, base: r.current && r.rule ? await baseFor(r.rule) : null })
    const lines = planRecurringLines({ people, planName: plan.name, invoiceNo: invoice.invoice_number ?? 'invoice' })
    // Nothing is earned before the plan has started (money received early waits for the first run on/after start_date); a clawback is never held.
    const due = today >= plan.start_date ? lines : lines.filter((l) => l.deltaCents < 0)
    if (due.some((l) => l.deltaCents > 0) && plan.start_date > startedOn) startedOn = plan.start_date
    for (const line of due) toWrite.push({ planId, line, sourceKey: `${sourceKeyBase}:${line.role}`, rule: recips.find((r) => r.role === line.role && r.userId === line.userId)?.rule ?? null })
  }
  const settled = !!paid.paidInFullOn && toWrite.length === 0 && conflicts.length === 0 && Array.from(plans.values()).every((p) => today >= p.start_date)
  return { toWrite, lastMoneyOn, startedOn, today, conflicts, schedule, fingerprint, settled }
}

/** Remember that this invoice is settled at this fingerprint (never fails the run; a missing table = no skipping). */
async function saveSettledMark(admin: SupabaseClient, orgId: string, invoiceId: string, fingerprint: string): Promise<void> {
  const { error } = await orgDb(admin, orgId).from('recurring_commission_synced').upsert({ org_id: orgId, invoice_id: invoiceId, fingerprint, synced_at: new Date().toISOString() }, { onConflict: 'org_id,invoice_id' })
  if (error && !isMissing(error)) console.error('[recurring commission] could not store the settled mark', { orgId, invoiceId, error })
}

/** The fingerprints of already-settled invoices (a missing table = none). */
async function loadSettledMarks(admin: SupabaseClient, orgId: string, invoiceIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (let i = 0; i < invoiceIds.length; i += 200) {
    const { data, error } = await orgDb(admin, orgId).from('recurring_commission_synced').select('invoice_id, fingerprint').in('invoice_id', invoiceIds.slice(i, i + 200))
    if (error) break
    for (const r of (data ?? []) as Row[]) out.set(r.invoice_id as string, r.fingerprint as string)
  }
  return out
}

/**
 * Bring one invoice's recurring commission in line with its paid state. Safe to call any time, any number of times (after a payment,
 * after a refund, from the sweep). Never throws for "not ready" (migration not applied) or "waiting" (pay week off / approval running /
 * no open week): `pending` says how many lines are waiting. `skipped` = settled and unchanged since the last run (sweep only).
 */
export async function syncRecurringCommissionForInvoice(admin: SupabaseClient, orgId: string, invoiceId: string, now: Date = new Date(), cache: SweepCache = newCache()): Promise<RecurringSyncResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const g = await gather(admin, orgId, invoiceId, now, cache)
    if (g === 'notReady') return none({ notReady: true })
    if (g === 'skip') return none({ skipped: true })
    if (!g) return none()
    const conflicts = g.conflicts.length ? { conflicts: g.conflicts } : {}
    if (g.conflicts.length) console.warn('[recurring commission] self-generated deal with a different setter: no setter share', { orgId, invoiceId })
    if (!g.toWrite.length) {
      if (g.settled) await saveSettledMark(admin, orgId, invoiceId, g.fingerprint)
      return none(conflicts)
    }
    const waiting = (why: NonNullable<RecurringSyncResult['waiting']>) => none({ waiting: why, pending: g.toWrite.length, ...conflicts })

    // The legacy payroll never reads these lines: wait for the new pay week (the sweep retries).
    if (!isPayWeekEnabled()) return waiting('pay_week_off')

    // The pay week the money fell in (or the plan started in, whichever is later). An approved or being-approved week never changes and a
    // past week that was never opened is never revived: the next open week takes it. Nothing open near that old date (money from months
    // ago, a plan that started long after a prepayment) never strands the pay: the current / next open week takes it.
    const { pickOpenWeek, ensureNextOpenPeriod } = await import('@/lib/payroll-periods')
    const moneyOn = g.lastMoneyOn || g.today
    const earnedAt = localInstant(g.startedOn > moneyOn ? g.startedOn : moneyOn, '12:00', g.schedule.timeZone)
    let week: { id: string } | null = await pickOpenWeek(admin, orgId, earnedAt, g.schedule, now)
    week ??= await pickOpenWeek(admin, orgId, now, g.schedule, now)
    if (!week) week = await ensureNextOpenPeriod(admin, orgId, weekCutoffContaining(now, g.schedule).toISOString()).catch(() => null)
    if (!week) return waiting('no_open_week')

    const { data, error } = await admin.rpc('payroll_add_recurring_commission', {
      p_org: orgId,
      p_period: week.id,
      p_actor: null,
      p_lines: g.toWrite.map((w) => ({ user_id: w.line.userId, plan_id: w.planId, source_key: w.sourceKey, amount: roundMoney(w.line.deltaCents / 100), reason: w.line.reason, expected_prior: roundMoney(w.line.priorCents / 100), rule: w.rule })),
    })
    if (!error) return { written: Number(data) || g.toWrite.length, ...conflicts }
    if (isMissing(error)) return none({ notReady: true })
    if (error.code === '55006') return waiting('approval_running')
    if (isChangedMeanwhile(error) && attempt === 0) continue // someone else wrote meanwhile: recompute once
    throw new Error(`recurring commission: ${error.message}`)
  }
  return none()
}

/** The plan's first invoice = the earliest one with a line in the window, ignoring a void invoice that never had money on it. */
async function firstInvoiceIdOfPlan(admin: SupabaseClient, orgId: string, items: ItemRow[], win: { startDate: string; months: number; endedOn: string | null }, zone: string): Promise<string | undefined> {
  const ids = Array.from(new Set(items.map((i) => i.invoice_id)))
  // Every invoice the plan was ever on. A failed read throws: a missing one would make a later invoice "the first".
  const invs = await selectIn<{ id: string; status: string; created_at: string }>(ids, (part) => orgDb(admin, orgId).from('job_invoices').select('id, status, created_at').in('id', part))
  const byId = new Map(invs.map((i) => [i.id, i]))
  const voidIds = invs.filter((i) => i.status === 'void').map((i) => i.id)
  const everPaid = new Set((await selectIn<{ invoice_id: string }>(voidIds, (part, from, to) =>
    // org-scope-ok: invoice_payments has no org_id; keyed on invoices loaded company-scoped just above
    admin.from('invoice_payments').select('invoice_id').in('invoice_id', part).order('id').range(from, to))).map((r) => r.invoice_id))
  const candidates = ids
    .filter((id) => {
      const inv = byId.get(id)
      if (!inv || (inv.status === 'void' && !everPaid.has(id))) return false
      const day = ymdInZone(new Date(inv.created_at), zone)
      return items.some((it) => it.invoice_id === id && lineEligible((it.billing_month ?? it.service_date ?? day).slice(0, 10), win))
    })
    .sort((a, b) => String(byId.get(a)?.created_at).localeCompare(String(byId.get(b)?.created_at)) || a.localeCompare(b))
  return candidates[0]
}

const errMessage = (e: unknown) => (e instanceof Error ? e.message : String((e as { message?: unknown } | null)?.message ?? e))
const SWEEP_DAYS = 120
const PAGE = 500
const MAX_PAGES = 40
const STATUS_FRESH_MS = 3 * 86_400_000
const MARK_CHUNK = 100
/** One cron run's time budget (the route's limit is 300 s): the sweep stops cleanly at it and the next run resumes at its cursor. */
export const SWEEP_BUDGET_MS = 240_000

export type RecurringCommissionStatus = { pending: number; conflicts: string[]; waiting: string | null; ranAt: string }
type StatusRow = RecurringCommissionStatus & { cursor: string | null; completedAt: string | null; stoppedEarly: boolean; failed: number; lastError: string | null }

const toStatusRow = (r: Row): StatusRow => ({
  pending: Number(r.pending) || 0, conflicts: Array.isArray(r.conflicts) ? (r.conflicts as string[]) : [], waiting: (r.waiting as string | null) ?? null, ranAt: String(r.ran_at ?? ''),
  cursor: (r.cursor as string | null) ?? null, completedAt: (r.completed_at as string | null) ?? null, stoppedEarly: r.stopped_early === true, failed: Number(r.failed) || 0, lastError: (r.last_error as string | null) ?? null,
})

/**
 * Every job-less invoice with money moved on it in the last 120 days (a payment that cleared late, a refund, a week that was approved when
 * the money came, the pay week switched on) PLUS every invoice of a plan whose start date fell in that window (money paid before the plan
 * started waits for its start date, however long before). Nothing ages out unswept inside the window. Settled invoices (paid in full, plan
 * started, lines equal the target) are skipped until their fingerprint changes.
 *
 * Time budget: the invoices are worked in id order; at `deadlineMs` the run stops, stores its cursor (the last invoice finished) and the next
 * run resumes after it (a full pass clears the cursor). The status row is ALWAYS written for a company that has a rule (also on an early stop
 * or an error): lines waiting, self-gen conflicts, cursor, failures. Quick exit for a company with no rule and no recurring line (two empty
 * reads, no write). Pay this week only READS the stored row; the cron route reports `failed` as a non-200.
 */
export async function runRecurringCommissionSweep(
  admin: SupabaseClient, orgId: string, now: Date = new Date(), opts: { deadlineMs?: number; clock?: () => number } = {},
): Promise<RecurringSyncResult & { invoices: number }> {
  const out = { written: 0, invoices: 0 } as RecurringSyncResult & { invoices: number }
  const clock = opts.clock ?? Date.now
  const over = () => opts.deadlineMs != null && clock() >= opts.deadlineMs
  const db = orgDb(admin, orgId)
  let track = false
  let prev: StatusRow | null = null
  let cursor: string | null = null
  let finished = false
  let pending = 0
  const conflicts: string[] = []
  try {
    const rules = await db.from('comp_plans').select('id').not('recurring_commission', 'is', null).limit(1)
    if (rules.error) return { ...out, notReady: isMissing(rules.error) }
    let any = (rules.data ?? []).length > 0
    if (!any) {
      const lines = await db.from('payroll_adjustments').select('id').eq('kind', RECURRING_COMMISSION_KIND).limit(1)
      any = !lines.error && (lines.data ?? []).length > 0
    }
    // The door soft wash pays its rep through this engine with no pay-plan rule: a company with the switch on is swept too.
    if (!any) any = (await (await import('@/lib/org-features')).loadOrgFeatures(admin, orgId)).softWash
    if (!any) return out
    track = true

    // Resume where the last run stopped; a new pass starts the counts again.
    const prevRes = await db.from('recurring_commission_status').select('*').maybeSingle()
    prev = prevRes.error || !prevRes.data ? null : toStatusRow(prevRes.data as Row)
    cursor = prev?.cursor ?? null
    if (cursor && prev) {
      pending = prev.pending
      conflicts.push(...prev.conflicts)
    }

    const since = new Date(now.getTime() - SWEEP_DAYS * 86_400_000).toISOString().slice(0, 10)
    const invoiceIds = new Set<string>()
    let listed = true
    for (let page = 0; page < MAX_PAGES; page++) {
      if (over()) { listed = false; break }
      const pays = await db.from('job_payments').select('id, paid_at').is('job_id', null).gte('paid_at', since).order('paid_at', { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1)
      if (pays.error) break
      const payIds = ((pays.data ?? []) as Row[]).map((r) => r.id as string)
      for (let i = 0; i < payIds.length; i += 200) {
        // org-scope-ok: invoice_payments has no org_id; keyed on payments loaded company-scoped just above
        const apps = await admin.from('invoice_payments').select('invoice_id').in('job_payment_id', payIds.slice(i, i + 200))
        for (const r of (apps.data ?? []) as Row[]) invoiceIds.add(r.invoice_id as string)
      }
      if (payIds.length < PAGE) break
    }
    const cache = newCache()
    cache.schedule = import('@/lib/payroll-week-schedule-server').then((m) => m.loadPayWeekSchedule(admin, orgId))
    if (listed) {
      // Plans that started inside the window: the invoices they hold may have been paid long before the start (held until it).
      const todayYmd = ymdInZone(now, (await cache.schedule).timeZone)
      const started = await db.from('service_plans').select('id').gte('start_date', since).lte('start_date', todayYmd).limit(500)
      for (const pl of (started.error ? [] : (started.data ?? [])) as Row[]) {
        if (over()) { listed = false; break }
        for (const it of await planItemsCached(admin, orgId, pl.id as string, cache)) invoiceIds.add(it.invoice_id)
      }
    }
    if (!listed) { out.stoppedEarly = true; return out } // out of time before the list was complete: nothing worked, the cursor stays (status written below)

    const todo = Array.from(invoiceIds).sort().filter((id) => !cursor || id > cursor)
    cache.marks = new Map()
    let stopped = false
    for (let i = 0; i < todo.length && !stopped; i += MARK_CHUNK) {
      const chunk = todo.slice(i, i + MARK_CHUNK)
      for (const [id, f] of Array.from((await loadSettledMarks(admin, orgId, chunk)).entries())) cache.marks.set(id, f)
      for (const id of chunk) {
        if (over()) { stopped = true; break }
        try {
          const r = await syncRecurringCommissionForInvoice(admin, orgId, id, now, cache)
          out.invoices++
          out.written += r.written
          pending += r.pending ?? 0
          if (r.notReady) out.notReady = true
          out.waiting = r.waiting ?? out.waiting
          conflicts.push(...(r.conflicts ?? []))
        } catch (e) {
          out.failed = (out.failed ?? 0) + 1
          out.error = errMessage(e)
          console.error('[recurring commission] invoice failed', { orgId, invoiceId: id, error: e })
        }
        cursor = id
      }
    }
    finished = !stopped
    out.stoppedEarly = stopped
    if (finished) cursor = null
  } catch (e) {
    out.failed = (out.failed ?? 0) + 1
    out.error = errMessage(e)
    console.error('[recurring commission] sweep failed', { orgId, error: e })
  } finally {
    if (track) {
      const stoppedEarly = !finished
      const keepWaiting = out.waiting ?? (stoppedEarly ? prev?.waiting ?? null : null)
      await saveRecurringCommissionStatus(admin, orgId, {
        pending, conflicts: Array.from(new Set(conflicts)).slice(0, 20), waiting: keepWaiting, ranAt: now.toISOString(),
        cursor: finished ? null : cursor, completedAt: finished && !out.failed ? now.toISOString() : prev?.completedAt ?? null,
        stoppedEarly, failed: out.failed ?? 0, lastError: out.error ?? null,
      })
    }
  }
  if (!out.pending && pending) out.pending = pending
  return out
}

/** The sweep's last result for a company: ONE row (migration 202612040050). A missing table is ignored; the sweep retries every day. */
async function saveRecurringCommissionStatus(admin: SupabaseClient, orgId: string, s: StatusRow): Promise<void> {
  const { error } = await orgDb(admin, orgId).from('recurring_commission_status').upsert({
    org_id: orgId, pending: s.pending, conflicts: s.conflicts, waiting: s.waiting, ran_at: s.ranAt, cursor: s.cursor, completed_at: s.completedAt,
    stopped_early: s.stoppedEarly, failed: s.failed, last_error: s.lastError ? s.lastError.slice(0, 300) : null,
  }, { onConflict: 'org_id' })
  if (error && !isMissing(error)) console.error('[recurring commission] could not store the sweep result', { orgId, error })
}

/** What Pay this week shows: the stored result of the last sweep (read only). null = never ran, not ready, or older than 3 days. */
export async function loadRecurringCommissionStatus(admin: SupabaseClient, orgId: string, now: Date = new Date()): Promise<RecurringCommissionStatus | null> {
  const { data, error } = await orgDb(admin, orgId).from('recurring_commission_status').select('*').maybeSingle()
  if (error || !data) return null
  const r = toStatusRow(data as Row)
  if (!r.ranAt || now.getTime() - new Date(r.ranAt).getTime() > STATUS_FRESH_MS) return null
  return { pending: r.pending, conflicts: r.conflicts, waiting: r.waiting, ranAt: r.ranAt }
}

/** Companies in the order the cron should sweep them: the one that ran longest ago (or never) first, so a company that keeps running out of time cannot starve the others. */
export async function orderCompaniesForSweep(admin: SupabaseClient, orgIds: string[]): Promise<string[]> {
  if (orgIds.length < 2) return orgIds
  const { data, error } = await admin.from('recurring_commission_status').select('org_id, ran_at').in('org_id', orgIds)
  if (error) return orgIds
  const ran = new Map(((data ?? []) as Row[]).map((r) => [r.org_id as string, String(r.ran_at ?? '')]))
  return [...orgIds].sort((a, b) => (ran.get(a) ?? '').localeCompare(ran.get(b) ?? '') || a.localeCompare(b))
}

/** After a payment or refund is recorded: never lets a payroll problem fail the payment. */
export async function followInvoiceMoney(admin: SupabaseClient, orgId: string, invoiceId: string): Promise<void> {
  try {
    await syncRecurringCommissionForInvoice(admin, orgId, invoiceId)
  } catch (e) {
    console.error('[recurring commission] could not follow the payment; the next morning run retries', { orgId, invoiceId, error: e })
  }
}
