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
 * Blank / missing = pays nothing (ARX and every company that never sets it: nothing here runs).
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
import type { SupabaseClient } from '@supabase/supabase-js'

import { roundMoney } from '@/lib/money'
import { isPayWeekEnabled } from '@/lib/payroll-flag'
import { localInstant, weekCutoffContaining, ymdInZone } from '@/lib/payroll-week-schedule'
import { resolveSelfGenCredit } from '@/lib/job-self-gen-attribution'
import { orgDb } from '@/lib/supabase/org-db'

export const RECURRING_COMMISSION_KIND = 'recurring_commission'
export const RECURRING_MODES = ['percent', 'flat_per_payment', 'flat_per_sale'] as const
export type RecurringMode = (typeof RECURRING_MODES)[number]

export type RecurringCommissionRule = { mode: RecurringMode; amount: number; months: number; setterAmount: number | null; since: string | null }

const YMD = /^\d{4}-\d{2}-\d{2}$/
const MAX_FLAT = 100_000
export const MAX_RECURRING_MONTHS = 60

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
  return { mode, amount, months, setterAmount, since }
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
  if (r.setterAmount != null && r.setterAmount !== '' && rule.setterAmount == null) return { ok: false, error: 'The setter share must be above 0 (or leave it blank).' }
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
    const base = Math.round((Math.max(0, i.netPaidSinceCents) * i.eligibleSubtotalCents) / i.totalCents)
    return Math.max(0, Math.round((base * amount) / 100))
  }
  if (!i.paidInFullOn || (i.rule.since && i.paidInFullOn < i.rule.since)) return 0
  if (i.rule.mode === 'flat_per_sale' && !i.isFirstInvoice) return 0
  return cents(amount)
}

/** The sentence on the pay line (shown only with "show math"). Pure. */
export function recurringMath(i: DesiredInput, desired: number, prior: number, planName: string, invoiceNo: string): string {
  const head = `Recurring ${i.role === 'setter' ? 'setter ' : ''}commission, ${planName}, ${invoiceNo}: `
  const delta = desired - prior
  const tail = delta > 0 ? `adds ${fmt(delta)}` : `takes back ${fmt(-delta)}`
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
  /** `current` = still the person credited for that role on the deal now. Anyone else (a setter changed, self-gen confirmed later) has a target of 0: their lines come back. */
  people: Array<{ userId: string; role: 'seller' | 'setter'; priorCents: number; current: boolean }>
  base: Omit<DesiredInput, 'role'>
  planName: string
  invoiceNo: string
}): RecurringLinePlan[] {
  const out: RecurringLinePlan[] = []
  for (const p of i.people) {
    const input: DesiredInput = { ...i.base, role: p.role }
    const desired = p.current ? desiredRecurringCents(input) : 0
    const delta = desired - p.priorCents
    if (delta === 0) continue
    const reason = p.current
      ? recurringMath(input, desired, p.priorCents, i.planName, i.invoiceNo)
      : `Recurring ${p.role === 'setter' ? 'setter ' : ''}commission, ${i.planName}, ${i.invoiceNo}: no longer credited on this sale = $0.00; takes back ${fmt(-delta)}`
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
  /** Dry run only: lines that would be written (read-only "waiting" count on Pay this week). */
  pending?: number
  /** Invoice numbers whose deal is flagged self-generated AND has a different setter: no setter share is paid (like jobs; look at the deal). */
  conflicts?: string[]
  notReady?: boolean
  waiting?: 'pay_week_off' | 'approval_running' | 'no_open_week'
}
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
async function loadRecipients(admin: SupabaseClient, orgId: string, plan: PlanRow): Promise<{ sellerId: string | null; setterTo: string | null; conflict: boolean }> {
  const fallback = { sellerId: plan.sold_by_user_id, setterTo: null as string | null, conflict: false }
  if (!plan.quote_approval_id) return fallback
  const db = orgDb(admin, orgId)
  const { data: a } = await db.from('quote_approvals').select('proposal_id').eq('id', plan.quote_approval_id).maybeSingle()
  const proposalId = (a as { proposal_id?: string } | null)?.proposal_id
  if (!proposalId) return fallback
  const { data: p } = await db.from('proposals').select('opportunity_id').eq('id', proposalId).maybeSingle()
  const oppId = (p as { opportunity_id?: string } | null)?.opportunity_id
  if (!oppId) return fallback
  const { loadPayableSaleCredit } = await import('@/lib/deal-sale-credit')
  const credit = await loadPayableSaleCredit(admin, orgId, oppId)
  if (!credit) return fallback
  const sellerId = credit.closerUserId || plan.sold_by_user_id
  const sg = resolveSelfGenCredit({ isSelfGenerated: credit.selfGenerated, ownerUserId: credit.closerUserId, setterUserId: credit.setterUserId, salespersonId: plan.sold_by_user_id })
  if (sg.creditUserId) return { sellerId, setterTo: sg.conflictWithSetter ? null : sg.creditUserId, conflict: sg.conflictWithSetter }
  return { sellerId, setterTo: credit.setterUserId, conflict: false }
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

type Pending = { planId: string; line: RecurringLinePlan; sourceKey: string; rule: RecurringCommissionRule }
type Gathered = { toWrite: Pending[]; lastMoneyOn: string; startedOn: string; today: string; conflicts: string[]; schedule: Awaited<ReturnType<typeof import('@/lib/payroll-week-schedule-server').loadPayWeekSchedule>> }

/** Reads everything and works out the lines to write for one invoice. Writes nothing. null = nothing to do; 'notReady' = migration missing. */
async function gather(admin: SupabaseClient, orgId: string, invoiceId: string, now: Date): Promise<Gathered | null | 'notReady'> {
  // org-scope-ok: job_invoice_items / invoice_payments have no org_id; the invoice is loaded company-scoped just below and they hang off it
  const { data: inv } = await orgDb(admin, orgId).from('job_invoices').select('id, status, invoice_number, subtotal_cents, total_cents, created_at, job_id').eq('id', invoiceId).maybeSingle()
  const invoice = inv as { id: string; status: string; invoice_number: string | null; subtotal_cents: number | null; total_cents: number | null; created_at: string; job_id: string | null } | null
  if (!invoice || invoice.job_id) return null // an invoice on a job is job commission, never this
  const total = Number(invoice.total_cents) || 0

  const invoiceItems = await planItemsOnInvoice(admin, orgId, invoiceId)
  const planIds = Array.from(new Set(invoiceItems.map((i) => i.service_plan_id as string)))
  if (planIds.length === 0) return null

  const schedule = await (await import('@/lib/payroll-week-schedule-server')).loadPayWeekSchedule(admin, orgId)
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

  const toWrite: Pending[] = []
  const conflicts: string[] = []
  let startedOn = '' // the latest start date among the plans being paid: money earns no sooner than that day

  for (const planId of planIds) {
    const { data: pl, error: plErr } = await orgDb(admin, orgId).from('service_plans').select('id, name, start_date, end_date, ended_at, status, sold_by_user_id, quote_approval_id').eq('id', planId).maybeSingle()
    if (plErr) throw plErr
    const plan = pl as PlanRow | null
    if (!plan) continue
    const sourceKeyBase = `rc:${invoiceId}:${planId}`

    // What is already on pay for this (invoice, plan), per role and person, and the rule it was figured on. (One group per role: a
    // self-generated sale pays the same person a seller line AND a setter line.)
    const { data: ex, error: exErr } = await orgDb(admin, orgId).from('payroll_adjustments').select('user_id, amount, recurring_rule, source_key, status').in('source_key', [`${sourceKeyBase}:seller`, `${sourceKeyBase}:setter`]).eq('kind', RECURRING_COMMISSION_KIND).neq('status', 'void')
    if (exErr) {
      if (isMissing(exErr)) return 'notReady'
      throw exErr
    }
    const prior = new Map<string, number>() // `${role}:${userId}`
    let snapshot: RecurringCommissionRule | null = null
    for (const r of (ex ?? []) as Row[]) {
      const role = String(r.source_key).endsWith(':setter') ? 'setter' : 'seller'
      const k = `${role}:${r.user_id}`
      prior.set(k, (prior.get(k) ?? 0) + cents(Number(r.amount) || 0))
      snapshot ??= parseRecurringCommission(r.recurring_rule)
    }

    const who = await loadRecipients(admin, orgId, plan)
    if (who.conflict) conflicts.push(invoice.invoice_number ?? invoiceId)
    let rule = snapshot
    if (!rule && who.sellerId) {
      // The current seller's pay plan on the day the money came in.
      const { loadActiveCompPlanForUser } = await import('@/lib/payroll-export')
      const assignment = await loadActiveCompPlanForUser(admin, who.sellerId, orgId, lastMoneyOn || today)
      rule = parseRecurringCommission((assignment?.comp_plans as Row | null | undefined)?.recurring_commission)
    }
    if (!rule) continue

    // Lines of this plan on this invoice inside the months window; and (flat_per_sale) whether this is the plan's first invoice.
    const planItems = await itemsOfPlan(admin, orgId, planId)
    const invoiceYmd = ymdInZone(new Date(invoice.created_at), zone)
    const endedOn = plan.status === 'ended' ? (plan.end_date ?? (plan.ended_at ? ymdInZone(new Date(plan.ended_at), zone) : null)) : null
    const win = { startDate: plan.start_date, months: rule.months, endedOn }
    const eligibleSubtotal = planItems.filter((it) => it.invoice_id === invoiceId && lineEligible((it.billing_month ?? it.service_date ?? invoiceYmd).slice(0, 10), win)).reduce((s, it) => s + it.line_total_cents, 0)
    let isFirst = true
    if (rule.mode === 'flat_per_sale') isFirst = await isFirstInvoiceOfPlan(admin, orgId, invoiceId, planItems, win, zone)

    const people: Array<{ userId: string; role: 'seller' | 'setter'; priorCents: number; current: boolean }> = []
    if (who.sellerId) people.push({ userId: who.sellerId, role: 'seller', priorCents: prior.get(`seller:${who.sellerId}`) ?? 0, current: true })
    if (who.setterTo && rule.setterAmount) people.push({ userId: who.setterTo, role: 'setter', priorCents: prior.get(`setter:${who.setterTo}`) ?? 0, current: true })
    // Anyone with lines who is no longer the person credited for that role has a target of 0: their lines come back.
    for (const [k, c] of Array.from(prior.entries())) {
      const [role, uid] = k.split(':') as ['seller' | 'setter', string]
      if (!people.some((p) => p.role === role && p.userId === uid)) people.push({ userId: uid, role, priorCents: c, current: false })
    }

    const netSince = apps.filter((a) => !rule.since || a.paidOn >= rule.since).reduce((s, a) => s + a.appliedCents, 0)
    const lines = planRecurringLines({
      people,
      base: { rule, totalCents: total, eligibleSubtotalCents: eligibleSubtotal, netPaidSinceCents: netSince, paidInFullOn: paid.paidInFullOn, isFirstInvoice: isFirst },
      planName: plan.name,
      invoiceNo: invoice.invoice_number ?? 'invoice',
    })
    // Nothing is earned before the plan has started (money received early waits for the first run on/after start_date); a clawback is never held.
    const due = today >= plan.start_date ? lines : lines.filter((l) => l.deltaCents < 0)
    if (due.some((l) => l.deltaCents > 0) && plan.start_date > startedOn) startedOn = plan.start_date
    for (const line of due) toWrite.push({ planId, line, sourceKey: `${sourceKeyBase}:${line.role}`, rule })
  }
  return { toWrite, lastMoneyOn, startedOn, today, conflicts, schedule }
}

/**
 * Bring one invoice's recurring commission in line with its paid state. Safe to call any time, any number of times (after a payment,
 * after a refund, from the morning sweep). Never throws for "not ready" (migration not applied) or "waiting" (pay week off / approval
 * running). `dryRun` reads and counts (`pending`) but writes nothing.
 */
export async function syncRecurringCommissionForInvoice(admin: SupabaseClient, orgId: string, invoiceId: string, now: Date = new Date(), opts: { dryRun?: boolean } = {}): Promise<RecurringSyncResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const g = await gather(admin, orgId, invoiceId, now)
    if (g === 'notReady') return none({ notReady: true })
    if (!g) return none()
    const conflicts = g.conflicts.length ? { conflicts: g.conflicts } : {}
    if (g.conflicts.length) console.warn('[recurring commission] self-generated deal with a different setter: no setter share', { orgId, invoiceId })
    if (opts.dryRun) return none({ pending: g.toWrite.length, ...conflicts })
    if (!g.toWrite.length) return none(conflicts)

    // The legacy payroll never reads these lines: wait for the new pay week (the morning sweep retries).
    if (!isPayWeekEnabled()) return none({ waiting: 'pay_week_off', ...conflicts })

    // The pay week the money fell in (or the plan started in, whichever is later). An approved or being-approved week never changes and a
    // past week that was never opened is never revived: the next open week takes it.
    const { pickOpenWeek } = await import('@/lib/payroll-periods')
    const moneyOn = g.lastMoneyOn || g.today
    const earnedAt = localInstant(g.startedOn > moneyOn ? g.startedOn : moneyOn, '12:00', g.schedule.timeZone)
    const week = await pickOpenWeek(admin, orgId, earnedAt, g.schedule, now)
    if (!week) return none({ waiting: 'no_open_week', ...conflicts })

    const { data, error } = await admin.rpc('payroll_add_recurring_commission', {
      p_org: orgId,
      p_period: week.id,
      p_actor: null,
      p_lines: g.toWrite.map((w) => ({ user_id: w.line.userId, plan_id: w.planId, source_key: w.sourceKey, amount: roundMoney(w.line.deltaCents / 100), reason: w.line.reason, expected_prior: roundMoney(w.line.priorCents / 100), rule: w.rule })),
    })
    if (!error) return { written: Number(data) || g.toWrite.length, ...conflicts }
    if (isMissing(error)) return none({ notReady: true })
    if (error.code === '55006') return none({ waiting: 'approval_running', ...conflicts })
    if (error.code === '40001' && attempt === 0) continue // someone else wrote meanwhile: recompute once
    throw new Error(`recurring commission: ${error.message}`)
  }
  return none()
}

/** The plan's first invoice = the earliest one with a line in the window, ignoring a void invoice that never had money on it. */
async function isFirstInvoiceOfPlan(admin: SupabaseClient, orgId: string, invoiceId: string, items: ItemRow[], win: { startDate: string; months: number; endedOn: string | null }, zone: string): Promise<boolean> {
  const ids = Array.from(new Set(items.map((i) => i.invoice_id)))
  const { data } = await orgDb(admin, orgId).from('job_invoices').select('id, status, created_at').in('id', ids)
  const invs = (data ?? []) as Array<{ id: string; status: string; created_at: string }>
  const byId = new Map(invs.map((i) => [i.id, i]))
  const voidIds = invs.filter((i) => i.status === 'void').map((i) => i.id)
  // org-scope-ok: invoice_payments has no org_id; keyed on invoices loaded company-scoped just above
  const everPaid = new Set<string>(voidIds.length ? (((await admin.from('invoice_payments').select('invoice_id').in('invoice_id', voidIds)).data ?? []) as Row[]).map((r) => r.invoice_id as string) : [])
  const candidates = ids
    .filter((id) => {
      const inv = byId.get(id)
      if (!inv || (inv.status === 'void' && !everPaid.has(id))) return false
      const day = ymdInZone(new Date(inv.created_at), zone)
      return items.some((it) => it.invoice_id === id && lineEligible((it.billing_month ?? it.service_date ?? day).slice(0, 10), win))
    })
    .sort((a, b) => String(byId.get(a)?.created_at).localeCompare(String(byId.get(b)?.created_at)) || a.localeCompare(b))
  return candidates[0] === invoiceId
}

const SWEEP_DAYS = 120
const PAGE = 500
const MAX_PAGES = 40

/**
 * Every job-less invoice with money moved on it in the last 120 days (a payment that cleared late, a refund, a week that was approved when
 * the money came, the pay week switched on). Pages through ALL of those payments, newest first — nothing ages out unswept inside the window.
 * Quick exit for a company with no rule and no recurring line (one empty read each): ARX never gets past it. Never throws.
 * `dryRun` only counts what is waiting (read-only; used by Pay this week).
 */
export async function runRecurringCommissionSweep(admin: SupabaseClient, orgId: string, now: Date = new Date(), opts: { dryRun?: boolean } = {}): Promise<RecurringSyncResult & { invoices: number }> {
  const out = { written: 0, invoices: 0 } as RecurringSyncResult & { invoices: number }
  try {
    const db = orgDb(admin, orgId)
    const rules = await db.from('comp_plans').select('id').not('recurring_commission', 'is', null).limit(1)
    if (rules.error) return { ...out, notReady: isMissing(rules.error) }
    let any = (rules.data ?? []).length > 0
    if (!any) {
      const lines = await db.from('payroll_adjustments').select('id').eq('kind', RECURRING_COMMISSION_KIND).limit(1)
      any = !lines.error && (lines.data ?? []).length > 0
    }
    if (!any) return out
    const since = new Date(now.getTime() - SWEEP_DAYS * 86_400_000).toISOString().slice(0, 10)
    const invoiceIds = new Set<string>()
    for (let page = 0; page < MAX_PAGES; page++) {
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
    const conflicts: string[] = []
    for (const id of Array.from(invoiceIds)) {
      try {
        const r = await syncRecurringCommissionForInvoice(admin, orgId, id, now, opts)
        out.invoices++
        out.written += r.written
        out.pending = (out.pending ?? 0) + (r.pending ?? 0)
        if (r.notReady) out.notReady = true
        out.waiting = r.waiting ?? out.waiting
        conflicts.push(...(r.conflicts ?? []))
      } catch (e) {
        console.error('[recurring commission] invoice failed', { orgId, invoiceId: id, error: e })
      }
    }
    if (conflicts.length) out.conflicts = conflicts
  } catch (e) {
    console.error('[recurring commission] sweep failed', { orgId, error: e })
  }
  return out
}

/** After a payment or refund is recorded: never lets a payroll problem fail the payment. */
export async function followInvoiceMoney(admin: SupabaseClient, orgId: string, invoiceId: string): Promise<void> {
  try {
    await syncRecurringCommissionForInvoice(admin, orgId, invoiceId)
  } catch (e) {
    console.error('[recurring commission] could not follow the payment; the morning sweep retries', { orgId, invoiceId, error: e })
  }
}
