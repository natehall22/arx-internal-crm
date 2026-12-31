/**
 * "Pay this week": everything the screen shows, from the one payroll calculation.
 *  - draft  : `planPayrollPeriod` (lib/payroll-period-materialization.ts) — the same function Approve runs
 *  - approved: the stored payout lines of the locked period
 * Both are composed by `composeWeek`, so the people list, the by-job view, the totals and the CSV cannot disagree.
 */
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import type { SupabaseClient } from '@supabase/supabase-js'

import { computePeriodUnitEarningsForUser, loadStoredUnitEarnings, type PeriodUnitEarningsResult, type UnitEarnings } from '@/lib/comp-plan-period-unit-earnings'
import { compPlanRoleLabel } from '@/lib/comp-plan-roles'
import { loadEndedPlanPeople, loadPayPlanGaps } from '@/lib/comp-plan-defaults-db'
import { roundMoney } from '@/lib/money'
import { PAID_AS_SHORT, type PaidAs } from '@/lib/paid-as'
import { loadPeriodAdjustments, type PayrollAdjustment } from '@/lib/payroll-adjustments'
import { loadOpenDisputes } from '@/lib/payroll-disputes'
import { loadHourlyRoster, loadPlanForWeek, loadWeekPeople, PLAN_READ_CONCURRENCY, type HourlyRosterRow, type PlanDayCache } from '@/lib/payroll-hours'
import { mapLimit } from '@/lib/map-limit'
import { planPayrollPeriod, type PlannedPayoutRow, type PlanReads, type WaitingJob } from '@/lib/payroll-period-materialization'
import { advanceOutstanding, describeAdvanceRule, loadAdvances, planAdvanceRecoveries, type AdvanceRow, type RecoveryItem, type RecoveryPlan } from '@/lib/payroll-advances'
import { buildMultiStateWarnings, loadPayrollStates } from '@/lib/payroll-state-warnings'
import { adjustmentPayTypeLabel, streetOf, SYSTEM_ADJUSTMENTS } from '@/lib/payroll-pay-sheet'
import { personRawTotal, payableTotal, type PayLineKind } from '@/lib/payroll-week-total'
import { loadMinimumDecisions, minimumBasisTotal, parseWeeklyMinimum, weekMinimumFor, weeklyMinimumMath, weeklyMinimumOutcome, type WeekMinimum } from '@/lib/payroll-weekly-minimum'
import { addWeeks, clockWords, nextWeekCutoff, sameWeekEnding, cutoffYmd, daysBetweenYmd, describePayWeek, WEEKDAY_NAMES, lastCutoffAtOrBefore, lateFundingUntil, payDateFor, weekDays, weekLabel, type PayWeekSchedule } from '@/lib/payroll-week-schedule'
import { loadPayWeekSchedule, loadPrevCutoff } from '@/lib/payroll-week-schedule-server'
import { findOrCreateWeek, findWeekNear, PERIOD_COLS, type PeriodRow } from '@/lib/payroll-periods'
import type { WeekClock } from '@/lib/payroll-hours'

/** A single line over this amount is flagged above the Approve button. */
export const BIG_LINE_THRESHOLD = 3000

export type PayWeekPeriod = {
  id: string
  label: string
  cutoffAt: string
  payDate: string
  status: string
  /** Per-unit pay was stored when this week was approved: read it, never recalculate. */
  unitsFrozen: boolean
  /** First day of the week this run pays (company time zone, YYYY-MM-DD). */
  weekStart: string
  weekEnding: string
  /** The company's time zone and the previous week's cutoff: where this week sits on the calendar. */
  clock: Required<WeekClock>
  /** Start of the week as an instant (per-unit pay window): the previous week's cutoff when it is this week's neighbour. */
  windowStartIso: string
  /** Money that clears by then still pays this week (null = the company has no late-money window). */
  lateFundingUntil: string | null
}

export type PayWeekLine = {
  kind: PayLineKind
  what: string
  math: string
  amount: number
  jobId?: string
  jobNumber?: string
  /** For the pay sheet: the customer and street address of the job, and the key its pay-type label is looked up by. */
  customer?: string
  address?: string
  roleKey?: string
  /** Payout role of a commission line (for "Change"): setter, sales_rep, inspector… */
  participantRole?: string
  /** Set on 'Adjustment' lines so a fix on an open week can be removed. */
  adjustmentId?: string
  /** 'fix' | 'balance' on 'Adjustment' lines (a job fix counts toward a weekly minimum; a carried balance does not). */
  adjustmentKind?: string
  /** 'recurring_commission' lines: the seller's or the setter's share. */
  recurringRole?: 'seller' | 'setter'
}

export type PayWeekPerson = {
  userId: string
  name: string
  roleLabel: string
  /** What they are paid (never below $0). */
  total: number
  /** Sum of their lines before the $0 floor. */
  raw: number
  hoursMissing: boolean
  /** Hours behind the Hourly line (for the provider export). */
  hours?: { regular: number; overtime: number }
  lines: PayWeekLine[]
}

export type PayWeekJobView = {
  jobId: string
  jobNumber: string
  address: string
  /** The job's customer (for the card header). */
  customer?: string
  commissionBase: number
  total: number
  paid: Array<{ userId: string; name: string; roleLabel: string; amount: number; math: string }>
}

export type PayWeekWaiting = {
  jobId: string
  jobNumber: string
  address: string
  reason: string
  /** WaitingJob.reasonCode: what a screen groups and marks by. */
  code: string
  /** What each credited person will get once it clears (estimates from the same engine). */
  who: Array<{ name: string; roleLabel: string; estimate: number }>
}

export type PayWeekNeed =
  | { kind: 'hours'; userId: string; name: string; rate: number }
  | { kind: 'bonus'; id: string; userId: string; name: string; amount: number; what: string; /** Set when the bonus is stuck on an earlier, already-approved week. */ fromWeek?: string }
  | { kind: 'plans'; text: string; names: string[]; href: string }
  | { kind: 'conflict'; text: string; jobNumbers: string[] }
  | { kind: 'dispute'; id: string; userId: string; name: string; label: string; message: string }
  /** Weekly minimum: did this person meet the week's requirements? Yes pays the top-up on this check. */
  | { kind: 'minimum'; userId: string; name: string; minimum: number; commission: number; topUp: number }

export type PayWeekAdvance = {
  id: string
  userId: string
  name: string
  amount: number
  givenOn: string
  note: string | null
  outstanding: number
  rule: string
  /** Taken back on this week's check (planned for a draft week, stored for an approved one). */
  thisWeek: number
  belowMinimumOk: boolean
  /** The recovery could not be taken in full this week (the check is too small or the weekly minimum protects it). */
  limited: boolean
}

/** `href`: where to fix it (shown as a link). */
export type PayWeekWarning = { code: string; text: string; href?: string; /** The link's words (default "Set the pay rate"). */ linkText?: string }

export type PayWeek = {
  period: PayWeekPeriod
  state: 'draft' | 'approved'
  totals: { amount: number; people: number }
  /**
   * Calculated on the server: true when Approve has something to DO — jobs to snapshot or negative balances to carry — even if the
   * payable total is $0. The screen enables Approve from this, never from `total > 0`.
   */
  canApprove: boolean
  /** Why Approve is not possible yet, in plain words (an unanswered weekly-minimum question). */
  blockedBy: { code: 'minimum_unanswered'; text: string; count: number } | null
  needs: PayWeekNeed[]
  warnings: PayWeekWarning[]
  /** Jobs that finished before this week and are paid for the first time here (shown in the Approve confirmation). */
  backlog: { jobs: number; amount: number; since: string }
  people: PayWeekPerson[]
  jobs: PayWeekJobView[]
  waiting: PayWeekWaiting[]
  /** The company's pay week in plain words ("Monday–Sunday · closes Sunday 11:59 PM · paid Friday"). */
  schedule: { words: string }
  /** Other weeks, newest first, for the "Earlier weeks" picker. */
  earlier: Array<{ id: string; weekEnding: string; payDate: string; status: string }>
  /** Fixes already queued on the week after this one (shown when this week is approved). */
  /** Everyone active, for the "Fix a mistake" picker. */
  directory: Array<{ id: string; name: string }>
  /** Advances still being repaid (or repaid on this week), with what this week takes back. */
  advances: PayWeekAdvance[]
  nextWeek: { periodId: string; weekEnding: string; payDate: string; fixes: Array<{ id: string; name: string; amount: number; reason: string }> } | null
}

import { payoutRoleWord } from '@/lib/payroll-role-words'
import { isUuid } from '@/lib/uuid'
export { payoutRoleWord }

export { streetOf }

/** What a signed adjustment line is called on the screen. Advance lines are changed only through the advance, never removed one by one. */
const ADJUSTMENT_WORDS: Record<string, string> = { balance: 'Balance carried over', advance: 'Advance', advance_recovery: 'Advance repaid', recurring_commission: 'Recurring commission' }

/** A real UUID (8-4-4-4-12 hex), not just 36 hex-or-dash characters. */
export { isUuid }

const fmtMoney = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`

/** "$20,000 × 7% closer = $1,400", with the reason when the pool cap or an office override changed it. Pure. */
export function describeCommission(row: Pick<PlannedPayoutRow, 'participant_role' | 'gross_amount' | 'net_amount' | 'comp_plan_snapshot'>, base: number | null): string {
  const word = payoutRoleWord(row.participant_role)
  const snap = (row.comp_plan_snapshot ?? {}) as { source?: string; note?: string; basis?: string; override_amount?: number | null }
  const net = Number(row.net_amount) || 0
  const gross = Number(row.gross_amount) || 0
  if (snap.source === 'deal_commission_roles_producer_override') return `Set by the office on this job (${word}) = ${fmtMoney(net)}`
  if (!base || base <= 0) return `${word} = ${fmtMoney(net)}`
  const rate = Math.round((gross / base) * 10000) / 100
  const capped = Math.abs(net - gross) >= 0.01
  const flat = snap.basis === 'flat'
  const head = flat ? `${fmtMoney(gross)} flat ${word}` : `${fmtMoney(base)} × ${rate}% ${word}`
  return capped ? `${head} = ${fmtMoney(gross)}, reduced to ${fmtMoney(net)} to stay inside the 18% pool` : `${head} = ${fmtMoney(net)}`
}

type JobInfo = { id: string; job_number: string; address_text: string | null; commission_comp_base: number | null; customer_name?: string | null }

export type WeekInputs = {
  rows: Array<Pick<PlannedPayoutRow, 'job_id' | 'user_id' | 'participant_role' | 'gross_amount' | 'net_amount' | 'comp_plan_snapshot'>>
  jobs: Map<string, JobInfo>
  names: Map<string, { name: string; role: string }>
  hours: HourlyRosterRow[]
  units: Map<string, number>
  bonuses: Array<{ id: string; userId: string; amount: number; description: string | null; bonusType: string }>
  adjustments?: PayrollAdjustment[]
  /** Weekly-minimum top-ups (lib/payroll-weekly-minimum.ts). */
  minimums?: WeekMinimum[]
}

/** Turns rows + hours + units + bonuses into the people list and the by-job view. Pure. */
export function composeWeek(inp: WeekInputs): { people: PayWeekPerson[]; jobs: PayWeekJobView[] } {
  const person = (id: string): PayWeekPerson => {
    let p = byUser.get(id)
    if (!p) {
      const n = inp.names.get(id)
      p = { userId: id, name: n?.name ?? 'Unknown', roleLabel: n?.role ? compPlanRoleLabel(n.role) : '', total: 0, raw: 0, hoursMissing: false, lines: [] }
      byUser.set(id, p)
    }
    return p
  }
  const byUser = new Map<string, PayWeekPerson>()
  const byJob = new Map<string, PayWeekJobView>()

  for (const r of inp.rows) {
    const job = inp.jobs.get(r.job_id)
    const base = job?.commission_comp_base != null ? Number(job.commission_comp_base) : null
    const amount = roundMoney(Number(r.net_amount) || 0)
    const math = describeCommission(r, base)
    const p = person(r.user_id)
    p.lines.push({ kind: 'Commission', what: `${job?.job_number ?? ''}${job?.address_text ? ` · ${job.address_text}` : ''}`.trim(), math, amount, jobId: r.job_id, jobNumber: job?.job_number, participantRole: r.participant_role, customer: job?.customer_name ?? undefined, address: streetOf(job?.address_text), roleKey: r.participant_role })
    let jv = byJob.get(r.job_id)
    if (!jv) {
      jv = { jobId: r.job_id, jobNumber: job?.job_number ?? '', address: job?.address_text ?? '', customer: job?.customer_name ?? undefined, commissionBase: base ?? 0, total: 0, paid: [] }
      byJob.set(r.job_id, jv)
    }
    jv.paid.push({ userId: r.user_id, name: p.name, roleLabel: payoutRoleWord(r.participant_role), amount, math })
    jv.total = roundMoney(jv.total + amount)
  }
  for (const h of inp.hours) {
    const p = person(h.user_id)
    if (!h.has_entry) {
      p.hoursMissing = true
      continue
    }
    if (h.hourly_earnings > 0) {
      const ot = h.overtime_hours > 0 ? ` + ${h.overtime_hours} overtime hrs` : ''
      p.hours = { regular: h.regular_hours, overtime: h.overtime_hours }
      p.lines.push({ kind: 'Hourly', what: 'Hourly', math: `${h.regular_hours} hrs × ${fmtMoney(h.hourly_rate ?? 0)}${ot}`, amount: roundMoney(h.hourly_earnings) })
    }
  }
  for (const [userId, total] of Array.from(inp.units.entries())) {
    if (total > 0) person(userId).lines.push({ kind: 'Units', what: 'Per-unit pay', math: 'Per-unit pay from the comp plan', amount: roundMoney(total) })
  }
  for (const b of inp.bonuses) {
    person(b.userId).lines.push({ kind: 'Bonus', what: b.description || (b.bonusType === 'manual' ? 'Bonus' : b.bonusType.replace(/_/g, ' ')), math: 'Approved bonus', amount: roundMoney(b.amount) })
  }
  for (const a of inp.adjustments ?? []) {
    // An adjustment tied to a job names that job's customer and street (same job map as the commission rows), so it never reads as the line above it.
    const job = a.jobId ? inp.jobs.get(a.jobId) : undefined
    // The same line also sits under its job in By job, with the same pay-type word (Commission / Withholding), so a job's total is every line on it.
    if (a.jobId && job && !SYSTEM_ADJUSTMENTS.has(a.kind)) {
      let jv = byJob.get(a.jobId)
      if (!jv) {
        const base = job.commission_comp_base != null ? Number(job.commission_comp_base) : null
        jv = { jobId: a.jobId, jobNumber: job.job_number ?? '', address: job.address_text ?? '', customer: job.customer_name ?? undefined, commissionBase: base ?? 0, total: 0, paid: [] }
        byJob.set(a.jobId, jv)
      }
      jv.paid.push({ userId: a.userId, name: person(a.userId).name, roleLabel: adjustmentPayTypeLabel({ kind: a.kind, jobId: a.jobId, amount: a.amount }, {}), amount: a.amount, math: a.reason })
      jv.total = roundMoney(jv.total + a.amount)
    }
    person(a.userId).lines.push({ kind: 'Adjustment', what: a.kind === 'recurring_commission' && a.amount < 0 ? 'Commission adjustment' : a.kind === 'recurring_commission' && a.role === 'setter' ? 'Recurring setter commission' : (ADJUSTMENT_WORDS[a.kind] ?? 'Fix'), math: a.reason, amount: a.amount, adjustmentId: a.kind === 'advance' || a.kind === 'advance_recovery' || a.kind === 'recurring_commission' ? undefined : a.id, adjustmentKind: a.kind, ...(a.role ? { recurringRole: a.role } : {}), jobId: a.jobId ?? undefined, jobNumber: job?.job_number, customer: job?.customer_name ?? a.customer, address: streetOf(job?.address_text) ?? a.address }) // roofing-ok: setter is a sales role in every industry
  }
  for (const m of inp.minimums ?? []) {
    if (m.amount > 0) person(m.userId).lines.push({ kind: 'Minimum', what: 'Weekly minimum', math: weeklyMinimumMath(m.detail.minimum, m.detail.commission, m.amount, m.detail.weekDays ?? 7, m.detail.basis ?? 'gross'), amount: roundMoney(m.amount) })
  }
  // ONE total rule (lib/payroll-week-total.ts) — the same one the database checks at Approve.
  for (const p of Array.from(byUser.values())) {
    p.raw = personRawTotal(p.lines)
    p.total = payableTotal(p.raw)
  }
  const people = Array.from(byUser.values()).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
  const jobs = Array.from(byJob.values()).sort((a, b) => a.jobNumber.localeCompare(b.jobNumber))
  return { people, jobs }
}

/** Plain-English flags shown above Approve. Pure. */
export function buildWarnings(args: { people: PayWeekPerson[]; firstTimePayees: Set<string>; backlogJobs: number; weekStart: string }): PayWeekWarning[] {
  const out: PayWeekWarning[] = []
  for (const p of args.people) {
    if (p.raw < 0) out.push({ code: 'negative', text: `${p.name}'s check would be below $0 (${fmtMoney(p.raw)}); it is paid as $0.` })
    const big = p.lines.filter((l) => l.amount > BIG_LINE_THRESHOLD)
    for (const l of big) out.push({ code: 'big_line', text: `${p.name} has a single line of ${fmtMoney(l.amount)} (${l.what || l.kind}).` })
    if (args.firstTimePayees.has(p.userId) && p.total > 0) out.push({ code: 'first_time', text: `${p.name} is being paid for the first time.` })
  }
  if (args.backlogJobs > 0) {
    out.push({ code: 'backlog', text: `${args.backlogJobs} job${args.backlogJobs === 1 ? '' : 's'} that finished before ${args.weekStart} ${args.backlogJobs === 1 ? 'is' : 'are'} included. Nothing has paid ${args.backlogJobs === 1 ? 'it' : 'them'} yet.` })
  }
  return out
}


/** A stored week as the screen sees it, placed on the company's calendar. Pure. */
export function toPeriod(row: PeriodRow, s: PayWeekSchedule, prevCutoffAt: string | null): PayWeekPeriod {
  const cutoff = new Date(row.cutoff_at)
  const days = weekDays(cutoff, s, prevCutoffAt)
  const neighbour = prevCutoffAt != null && daysBetweenYmd(cutoffYmd(prevCutoffAt, s), days.end) >= 1 && daysBetweenYmd(cutoffYmd(prevCutoffAt, s), days.end) <= 13
  const late = lateFundingUntil(cutoff, s)
  return {
    id: row.id,
    label: row.period_label ?? days.end,
    cutoffAt: row.cutoff_at,
    payDate: row.scheduled_pay_date,
    status: row.status,
    unitsFrozen: Boolean(row.units_frozen_at),
    weekStart: days.start,
    weekEnding: days.end,
    clock: { timeZone: s.timeZone, prevCutoffAt },
    windowStartIso: neighbour ? new Date(prevCutoffAt as string).toISOString() : addWeeks(cutoff, -1, s).toISOString(),
    lateFundingUntil: late ? late.toISOString() : null,
  }
}


/** A stored week placed on the company's calendar (its neighbour read from the database). */
export async function placePeriod(admin: SupabaseClient, orgId: string, row: PeriodRow, s: PayWeekSchedule): Promise<PayWeekPeriod> {
  return toPeriod(row, s, await loadPrevCutoff(admin, orgId, row.id, row.cutoff_at))
}

/**
 * The period "Pay this week" works on. Explicit id wins; otherwise the week that just ended (last Wednesday cutoff),
 * created on first use — there is nothing to set up. An existing period whose cutoff is within 36 hours counts as that
 * week (legacy periods have hand-typed cutoffs).
 */
export async function resolvePayWeekPeriod(admin: SupabaseClient, orgId: string, now: Date, periodId?: string | null, schedule?: PayWeekSchedule): Promise<PayWeekPeriod> {
  const s = schedule ?? (await loadPayWeekSchedule(admin, orgId))
  if (periodId) {
    const { data, error } = await admin.from('payroll_periods').select(PERIOD_COLS).eq('id', periodId).eq('org_id', orgId).maybeSingle()
    if (error) throw error
    if (!data || (data as { status?: string }).status === 'cancelled') throw new Error('Pay period not found')
    return placePeriod(admin, orgId, data as PeriodRow, s)
  }
  const target = lastCutoffAtOrBefore(now, s)
  const row = (await findOrCreateWeek(admin, orgId, target, s)) as PeriodRow
  return placePeriod(admin, orgId, row, s)
}

/** The current pay week if it already exists — never creates one. */
export async function findCurrentPayWeekPeriod(admin: SupabaseClient, orgId: string, now: Date): Promise<PayWeekPeriod | null> {
  const s = await loadPayWeekSchedule(admin, orgId)
  const row = await findWeekNear(admin, orgId, lastCutoffAtOrBefore(now, s), s)
  return row ? placePeriod(admin, orgId, row, s) : null
}

/** The id a week has here while the office has not opened it: matches no stored row. */
export const UNSAVED_WEEK_ID = '00000000-0000-0000-0000-000000000000'

/** The week closing at `target`: the stored one, else the same week worked out from the schedule. Reads only; never creates one. */
export async function payWeekAt(admin: SupabaseClient, orgId: string, target: Date, s: PayWeekSchedule): Promise<PayWeekPeriod> {
  const row = await findWeekNear(admin, orgId, target, s)
  if (row) return placePeriod(admin, orgId, row, s)
  const cutoffAt = target.toISOString()
  return toPeriod({ id: UNSAVED_WEEK_ID, period_label: null, cutoff_at: cutoffAt, scheduled_pay_date: payDateFor(target, s), status: 'open' }, s, await loadPrevCutoff(admin, orgId, null, cutoffAt))
}

async function loadNames(admin: SupabaseClient, orgId: string, ids: string[]) {
  const names = new Map<string, { name: string; role: string }>()
  if (ids.length === 0) return names
  const { data, error } = await admin.from('users').select('id, full_name, role').eq('org_id', orgId).in('id', ids)
  if (error) throw error
  for (const u of data ?? []) names.set(u.id as string, { name: (u.full_name as string) || 'Unnamed', role: (u.role as string) || '' })
  return names
}

/** Per-unit pay computed live from the comp plans (an open week). `leftOrSaved` = people who may have left mid-week. */
export async function computeUnitEarnings(admin: SupabaseClient, orgId: string, period: PayWeekPeriod, userIds: string[], leftOrSaved: Set<string> = new Set(), plansSeen?: Map<string, Record<string, unknown> | null>, planCache?: PlanDayCache): Promise<UnitEarnings> {
  const out: UnitEarnings = new Map()
  if (userIds.length === 0) return out
  const window = { startIso: period.windowStartIso, endIso: new Date(period.cutoffAt).toISOString() }
  // Read side by side (a few people at a time), then recorded in the userIds order, as the one-by-one loop did.
  const perUser = await mapLimit(userIds, PLAN_READ_CONCURRENCY, async (userId) => {
    const assignment = await loadPlanForWeek(admin, userId, orgId, period.cutoffAt, { leftOrSaved: leftOrSaved.has(userId), clock: period.clock, cache: planCache })
    const plan = assignment?.comp_plans as Record<string, unknown> | null
    if (!plan) return { plan: null, res: null }
    const res = await computePeriodUnitEarningsForUser(admin, {
      orgId,
      userId,
      plan: {
        plan_type: String(plan.plan_type || ''),
        unit_type: (plan.unit_type as string | null) ?? null,
        unit_rate: plan.unit_rate != null ? Number(plan.unit_rate) : null,
        hybrid_components: (plan.hybrid_components as never) ?? null,
      },
      startIso: window.startIso,
      endIso: window.endIso,
    })
    return { plan, res }
  })
  userIds.forEach((userId, i) => {
    const { plan, res } = perUser[i]
    plansSeen?.set(userId, plan ?? null)
    if (res && res.total > 0) out.set(userId, { total: res.total, detail: res })
  })
  return out
}

/**
 * Per-unit pay for a week. An OPEN week is computed live; an approved week reads what was stored at approval and is never
 * recalculated. A week locked before per-unit pay was frozen (no `unitsFrozen`) keeps the old live calculation.
 */
export async function loadWeekUnitEarnings(admin: SupabaseClient, orgId: string, period: PayWeekPeriod, userIds: string[], leftOrSaved: Set<string> = new Set(), plansSeen?: Map<string, Record<string, unknown> | null>, planCache?: PlanDayCache): Promise<UnitEarnings> {
  if (period.status !== 'open' && period.unitsFrozen) return loadStoredUnitEarnings(admin, orgId, period.id, userIds)
  return computeUnitEarnings(admin, orgId, period, userIds, leftOrSaved, plansSeen, planCache)
}

export type MinimumAsk = { userId: string; minimum: number; commission: number; topUp: number }

/** Calendar days in a week (normally 7; the in-between week after a pay-week change is 1–13). */
export const periodLength = (p: Pick<PayWeekPeriod, 'weekStart' | 'weekEnding'>) => (p.weekStart && p.weekEnding ? daysBetweenYmd(p.weekStart, p.weekEnding) + 1 : 7)

/**
 * Weekly-minimum top-ups for a week. An approved week reads what Approve stored. An open week computes them: each person's plan in
 * force that week, their commission lines, and the office's yes/no. People still waiting on an answer come back in `asks`
 * (the "Needs you" card) and get no line yet.
 */
export async function loadWeekMinimums(
  admin: SupabaseClient,
  orgId: string,
  period: PayWeekPeriod,
  people: Array<{ id: string; active: boolean }>,
  /** Each person's lines for the week WITHOUT a minimum line (composeWeek), from which the plan's basis is summed. */
  linesByUser: Map<string, PayWeekLine[]>,
  plans: Map<string, Record<string, unknown> | null> = new Map(),
  planCache?: PlanDayCache,
  /** The week's stored yes/no answers, when the caller already started that read (`loadMinimumDecisions`). */
  decisionsRead?: ReturnType<typeof loadMinimumDecisions>
): Promise<{ minimums: WeekMinimum[]; asks: MinimumAsk[]; notMet: Set<string> }> {
  const decisions = await (decisionsRead ?? loadMinimumDecisions(admin, orgId, period.id))
  if (period.status !== 'open') {
    const minimums = Array.from(decisions.entries())
      .filter(([, d]) => d.amount > 0)
      .map(([userId, d]) => ({ userId, amount: d.amount, detail: d.detail ?? { minimum: d.amount, commission: 0, planName: null } }))
    return { minimums, asks: [], notMet: new Set() }
  }
  const minimums: WeekMinimum[] = []
  const asks: MinimumAsk[] = []
  const notMet = new Set<string>()
  const days = periodLength(period)
  // Plans not already read this request, side by side; judged below in the people order.
  const unread = people.filter((p) => plans.get(p.id) === undefined)
  const read = await mapLimit(unread, PLAN_READ_CONCURRENCY, async (p) => ((await loadPlanForWeek(admin, p.id, orgId, period.cutoffAt, { leftOrSaved: !p.active, clock: period.clock, cache: planCache }))?.comp_plans as Record<string, unknown> | null) ?? null)
  const readPlans = new Map(unread.map((p, i) => [p, read[i]] as const))
  for (const p of people) {
    let plan = plans.get(p.id)
    if (plan === undefined) plan = readPlans.get(p) ?? null
    const rule = parseWeeklyMinimum(plan?.weekly_minimum)
    if (!rule) continue
    const commission = minimumBasisTotal(linesByUser.get(p.id) ?? [], rule.basis)
    const out = weeklyMinimumOutcome(rule, commission, decisions.get(p.id)?.met ?? null, p.active, days)
    const minimum = weekMinimumFor(rule, days)
    if (out.state === 'pays') minimums.push({ userId: p.id, amount: out.topUp, detail: { minimum, commission, planName: (plan?.name as string) ?? null, weekDays: days, basis: rule.basis } })
    else if (out.state === 'needs_answer') asks.push({ userId: p.id, minimum, commission, topUp: out.topUp })
    else if (out.state === 'not_met') notMet.add(p.id)
  }
  return { minimums, asks, notMet }
}

/**
 * What an open week takes back on each advance, planned from each person's check before recoveries (`pay`) and the weekly minimum that
 * protects it, with the adjustment lines it adds. The Pay screen (so Approve too) and My pay both call this one function.
 */
export async function planWeekAdvances(
  admin: SupabaseClient,
  orgId: string,
  period: PayWeekPeriod,
  advances: AdvanceRow[],
  pay: Map<string, number>,
  /** People the office said did not meet the minimum: no minimum is paid, so none is protected. */
  minimumNotMet: Set<string>,
  plansSeen: Map<string, Record<string, unknown> | null> = new Map(),
  planCache?: PlanDayCache
): Promise<RecoveryPlan & { adjustments: PayrollAdjustment[] }> {
  const floors = new Map<string, number>()
  const ids = Array.from(new Set(advances.map((a) => a.userId)))
  const plans = await mapLimit(ids, PLAN_READ_CONCURRENCY, async (id) => {
    const seen = plansSeen.get(id)
    return seen !== undefined ? seen : ((await loadPlanForWeek(admin, id, orgId, period.cutoffAt, { leftOrSaved: true, clock: period.clock, cache: planCache }))?.comp_plans as Record<string, unknown> | null) ?? null
  })
  ids.forEach((id, i) => {
    const rule = parseWeeklyMinimum(plans[i]?.weekly_minimum)
    if (rule && !minimumNotMet.has(id)) floors.set(id, weekMinimumFor(rule, periodLength(period)))
  })
  const plan = planAdvanceRecoveries({ weekEnding: period.weekEnding, advances, pay, floors })
  return { ...plan, adjustments: plan.items.map((r) => ({ id: `advance:${r.advanceId}`, userId: r.userId, jobId: null, amount: -r.amount, reason: r.reason, kind: 'advance_recovery', periodId: period.id })) }
}

export async function loadUnits(admin: SupabaseClient, orgId: string, period: PayWeekPeriod, userIds: string[], planCache?: PlanDayCache): Promise<Map<string, number>> {
  const res = await loadWeekUnitEarnings(admin, orgId, period, userIds, undefined, undefined, planCache)
  return new Map(Array.from(res.entries()).map(([id, v]) => [id, v.total]))
}

export async function loadJobs(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, JobInfo>> {
  const out = new Map<string, JobInfo>()
  // Every waiting job is in `ids`: read in parts, and a failed read (the names too) fails the week, never a line with no name.
  const jobs = await selectIn<Omit<JobInfo, 'customer_name'> & { customer_id: string | null }>(Array.from(new Set(ids)), (part) =>
    admin.from('production_jobs').select('id, job_number, address_text, commission_comp_base, customer_id').eq('org_id', orgId).in('id', part))
  const cids = Array.from(new Set(jobs.map((j) => j.customer_id).filter((id): id is string => !!id)))
  const customers = await selectIn<{ id: string; name: string | null }>(cids, (part) => admin.from('customers').select('id, name').eq('org_id', orgId).in('id', part))
  const cname = new Map(customers.map((c) => [c.id, c.name || '']))
  for (const j of jobs) out.set(j.id, { ...j, customer_name: cname.get(j.customer_id ?? '') ?? null })
  return out
}

function waitingView(w: WaitingJob, jobs: Map<string, JobInfo>, names: Map<string, { name: string; role: string }>): PayWeekWaiting {
  const base = jobs.get(w.job.id)
  return {
    jobId: w.job.id,
    jobNumber: w.job.job_number,
    address: base?.address_text ?? '',
    reason: w.reasonText,
    code: w.reasonCode,
    who: w.rows.map((r) => ({
      name: names.get(r.user_id)?.name ?? 'Unknown',
      roleLabel: payoutRoleWord(r.participant_role),
      estimate: roundMoney(Number(r.net_amount) || 0),
    })),
  }
}

/** Hours exactly as saved for an approved week (whoever is active today), so an approved week never changes on re-read. */
async function loadStoredHours(admin: SupabaseClient, orgId: string, periodId: string): Promise<HourlyRosterRow[]> {
  const { data, error } = await admin.from('payroll_rep_hours').select('user_id, regular_hours, overtime_hours, hourly_rate_snapshot, hourly_earnings, notes').eq('org_id', orgId).eq('payroll_period_id', periodId)
  if (error) throw error
  return (data ?? []).map((r) => ({
    user_id: r.user_id as string,
    full_name: '',
    role: '',
    plan_name: null,
    plan_type: null,
    hourly_rate: Number(r.hourly_rate_snapshot) || 0,
    regular_hours: Number(r.regular_hours) || 0,
    overtime_hours: Number(r.overtime_hours) || 0,
    hourly_earnings: Number(r.hourly_earnings) || 0,
    notes: (r.notes as string) ?? null,
    has_entry: true,
  }))
}

export type PayWeekFull = {
  week: PayWeek
  /** The plan Approve would commit (draft weeks only). */
  plan: Awaited<ReturnType<typeof planPayrollPeriod>> | null
  /** Per-unit pay behind the totals (computed for a draft, stored for an approved week). */
  units: UnitEarnings
  /** Weekly-minimum top-ups behind the totals (what Approve stores). */
  minimums: WeekMinimum[]
  /** What Approve writes as advance-recovery lines (draft weeks only). */
  recoveries: RecoveryItem[]
}

type BonusRow = { id: string; user_id: string; bonus_type: string; amount: number; description: string | null; status: string }
type StuckBonus = BonusRow & { fromWeek?: string }

/** Bonuses the setter-ramp sync dropped into an already-approved week can never be paid there: an open week shows them instead. */
async function loadStuckBonuses(admin: SupabaseClient, orgId: string, period: PayWeekPeriod): Promise<StuckBonus[]> {
  const out: StuckBonus[] = []
  const { data: stuck } = await admin.from('payroll_bonus_lines').select('id, user_id, bonus_type, amount, description, status, payroll_period_id').eq('org_id', orgId).eq('status', 'pending_approval').neq('payroll_period_id', period.id).limit(200)
  const pids = Array.from(new Set((stuck ?? []).map((b) => b.payroll_period_id as string)))
  const pstat = new Map<string, { status: string; cutoff: string }>()
  if (pids.length) {
    const { data: ps } = await admin.from('payroll_periods').select('id, status, cutoff_at').eq('org_id', orgId).in('id', pids)
    for (const x of ps ?? []) pstat.set(x.id as string, { status: x.status as string, cutoff: x.cutoff_at as string })
  }
  for (const b of stuck ?? []) {
    const ps = pstat.get(b.payroll_period_id as string)
    if (ps && (ps.status === 'locked' || ps.status === 'paid')) out.push({ ...(b as unknown as BonusRow), fromWeek: cutoffYmd(ps.cutoff, period.clock) })
  }
  return out
}

/** The week's commission rows: a draft week is planned (the one calculation Approve runs); an approved week reads its stored lines. */
async function loadWeekRows(admin: SupabaseClient, orgId: string, period: PayWeekPeriod, draft: boolean, now: Date, reads?: PlanReads) {
  let rows: WeekInputs['rows'] = []
  let fullPlan: PayWeekFull['plan'] = null
  let waiting: WaitingJob[] = []
  let conflictJobIds: string[] = []
  let backlog = { jobs: 0, amount: 0, since: period.weekStart }
  if (draft) {
    const plan = await planPayrollPeriod(admin, { orgId, periodId: period.id, includeWaiting: true, timeZone: period.clock.timeZone, lateFundingUntil: period.lateFundingUntil, now, reads })
    fullPlan = plan
    rows = plan.jobs.flatMap((j) => j.rows)
    // Lines already written to this still-open week (debris of an interrupted approval, or a reopened week) are part of what Approve
    // commits — the database total counts every line on the period — so the preview must show them too, or Approve could never match it.
    const { data: existing, error: existingErr } = await admin
      .from('payroll_payout_lines')
      .select('job_id, user_id, participant_role, gross_amount, net_amount, comp_plan_snapshot')
      .eq('org_id', orgId)
      .eq('payroll_period_id', period.id)
    if (existingErr) throw existingErr
    const planned = new Set(rows.map((r) => `${r.job_id}|${r.user_id}|${r.participant_role}`))
    for (const l of (existing ?? []) as WeekInputs['rows']) if (!planned.has(`${l.job_id}|${l.user_id}|${l.participant_role}`)) rows.push(l)
    waiting = plan.waiting
    conflictJobIds = plan.selfGenSetterConflictJobIds
    const old = plan.jobs.filter((j) => cutoffYmd(j.eligibleAt, period.clock) < period.weekStart)
    backlog = { jobs: old.length, amount: roundMoney(old.reduce((sum, j) => sum + j.rows.reduce((a, r) => a + (Number(r.net_amount) || 0), 0), 0)), since: period.weekStart }
  } else {
    const { data, error } = await admin
      .from('payroll_payout_lines')
      .select('job_id, user_id, participant_role, gross_amount, net_amount, comp_plan_snapshot')
      .eq('org_id', orgId)
      .eq('payroll_period_id', period.id)
    if (error) throw error
    rows = (data ?? []) as WeekInputs['rows']
  }
  return { rows, fullPlan, waiting, conflictJobIds, backlog }
}

export async function loadPayWeek(admin: SupabaseClient, orgId: string, now: Date, periodId?: string | null): Promise<PayWeek> {
  return (await loadPayWeekFull(admin, orgId, now, periodId)).week
}

/** The week plus the plan and per-unit pay it was built from — what Approve commits, so preview and Approve share one read. */
export async function loadPayWeekFull(admin: SupabaseClient, orgId: string, now: Date, periodId?: string | null, opts: { /** Only look: commission changes waiting to be written stay waiting. For a caller that shows another page. */ readOnly?: boolean; /** Several weeks looked at in one request: what they have in common is read once (`newPlanReads`). Approve never passes it. */ reads?: PlanReads } = {}): Promise<PayWeekFull> {
  const schedule = await loadPayWeekSchedule(admin, orgId)
  // Commission changes waiting (an approval was running when hours were paid): put them on the open week before it is shown.
  const { retryDueCommissionChanges } = await import('@/lib/payroll-commission-change')
  if (!opts.readOnly) await retryDueCommissionChanges(admin, orgId).catch((error) => console.error('[pay week] commission change retry failed', { orgId, error }))
  const period = await resolvePayWeekPeriod(admin, orgId, now, periodId, schedule)
  const draft = period.status === 'open'

  // Speed (2026-12-16): every read below only READS, and none needs the plan, so they run beside it instead of after it.
  // Each person's plan is read once per request and shared by the hours roster, per-unit pay, the minimum and the advance floor.
  const planCache: PlanDayCache = opts.reads?.plans ?? new Map()
  const weekRef = { id: period.id, cutoff_at: period.cutoffAt, clock: period.clock }
  // Everyone active on any day of the week: read once, shared by the hours roster and per-unit pay.
  const weekPeopleP = loadWeekPeople(admin, orgId, weekRef)
  // Both halves are awaited together (Promise.all), so a failure in either is never left unhandled.
  const [{ rows, fullPlan, waiting, conflictJobIds, backlog }, [weekPeople, adjustmentsAll, hours, bonusRes, stuckBonuses, advances]] = await Promise.all([
    loadWeekRows(admin, orgId, period, draft, now, opts.reads),
    Promise.all([
      weekPeopleP,
      // Adjustments are read beside it so the one jobs read below also covers the jobs they are tied to (no second round trip).
      loadPeriodAdjustments(admin, orgId, period.id),
      draft ? weekPeopleP.then((wp) => loadHourlyRoster(admin, orgId, weekRef, wp, planCache)) : loadStoredHours(admin, orgId, period.id),
      admin.from('payroll_bonus_lines').select('id, user_id, bonus_type, amount, description, status').eq('org_id', orgId).eq('payroll_period_id', period.id),
      draft ? loadStuckBonuses(admin, orgId, period) : Promise.resolve([] as StuckBonus[]),
      loadAdvances(admin, orgId),
    ]),
  ])

  const warnings: PayWeekWarning[] = []
  if (bonusRes.error) throw bonusRes.error
  // A recovery on an open week is always (re)planned below; never read a stored pending one.
  const adjustments = draft ? adjustmentsAll.filter((a) => !(a.kind === 'advance_recovery' && a.periodId === period.id)) : adjustmentsAll
  const bonusAll = (bonusRes.data ?? []) as BonusRow[]
  const approvedBonuses = bonusAll.filter((b) => b.status === 'approved' || b.status === 'paid').map((b) => ({ id: b.id, userId: b.user_id, amount: Number(b.amount) || 0, description: b.description, bonusType: b.bonus_type }))
  const pendingBonuses: StuckBonus[] = [...bonusAll.filter((b) => b.status === 'pending_approval'), ...stuckBonuses]

  const jobIds = Array.from(new Set([...rows.map((r) => r.job_id), ...waiting.map((w) => w.job.id), ...adjustmentsAll.map((a) => a.jobId).filter((id): id is string => !!id)]))
  const peopleIds = Array.from(new Set([...rows.map((r) => r.user_id), ...hours.map((h) => h.user_id), ...approvedBonuses.map((b) => b.userId), ...pendingBonuses.map((b) => b.user_id), ...adjustments.map((a) => a.userId), ...waiting.flatMap((w) => w.rows.map((r) => r.user_id))]))
  // Per-unit pay: everyone who was active on any day of the week is checked (a unit-plan person with no commission rows and no
  // hours still earns it). An approved week reads what was stored at approval.
  const leftOrSaved = new Set(weekPeople.filter((p) => !p.active).map((p) => p.id))
  const unitIds = Array.from(new Set([...weekPeople.map((u) => u.id), ...rows.map((r) => r.user_id), ...hours.map((h) => h.user_id)]))
  const plansSeen = new Map<string, Record<string, unknown> | null>()
  const [jobs, names, unitEarnings] = await Promise.all([
    loadJobs(admin, orgId, jobIds),
    loadNames(admin, orgId, peopleIds),
    loadWeekUnitEarnings(admin, orgId, period, unitIds, new Set([...Array.from(leftOrSaved), ...hours.filter((h) => h.has_entry).map((h) => h.user_id)]), plansSeen, planCache),
  ])
  for (const h of hours) {
    if (!h.full_name) {
      // Every hours row's person is in peopleIds, so `names` already holds the same read a one-person loadNames would make.
      const n = names.get(h.user_id)
      h.full_name = n?.name ?? 'Unknown'
      h.role = n?.role ?? ''
    }
    if (!names.has(h.user_id)) names.set(h.user_id, { name: h.full_name, role: h.role })
  }
  const units = new Map(Array.from(unitEarnings.entries()).map(([id, v]) => [id, v.total]))

  // Weekly minimum ("greater of $X or the commission"): compared with each person's commission lines this week.
  // The basis is summed from the person's own lines (everything but the minimum), so the screen and the floor read the same numbers.
  const before = composeWeek({ rows, jobs, names, hours, units, bonuses: approvedBonuses, adjustments })
  const linesByUser = new Map(before.people.map((p) => [p.userId, p.lines]))
  const minimumPeople = new Map(weekPeople.map((p) => [p.id, { id: p.id, active: p.active }]))
  for (const id of Array.from(linesByUser.keys())) if (!minimumPeople.has(id)) minimumPeople.set(id, { id, active: true })
  const { minimums, asks: minimumAsks, notMet: minimumNotMet } = await loadWeekMinimums(admin, orgId, period, Array.from(minimumPeople.values()), linesByUser, plansSeen, planCache)
  for (const p of weekPeople) if (!names.has(p.id) && (minimums.some((m) => m.userId === p.id) || minimumAsks.some((m) => m.userId === p.id))) names.set(p.id, { name: p.full_name, role: p.role })

  const composeInputs = { rows, jobs, names, hours, units, bonuses: approvedBonuses, minimums }
  let { people, jobs: jobViews } = composeWeek({ ...composeInputs, adjustments })

  // Advances: what this week takes back, from each person's check before recoveries and the weekly minimum that protects it.
  // A draft week plans it (Approve writes exactly this); an approved week already has the stored lines in `adjustments`.
  let recoveries: RecoveryItem[] = []
  let limitedAdvances = new Set<string>()
  if (draft && advances.length > 0) {
    const plan = await planWeekAdvances(admin, orgId, period, advances, new Map(people.map((p) => [p.userId, p.raw])), minimumNotMet, plansSeen, planCache)
    recoveries = plan.items
    limitedAdvances = new Set(plan.limited.map((l) => l.advanceId))
    if (recoveries.length) ({ people, jobs: jobViews } = composeWeek({ ...composeInputs, adjustments: [...adjustments, ...plan.adjustments] }))
    for (const l of plan.limited) {
      const nm = names.get(l.userId)?.name ?? 'Someone'
      warnings.push({ code: 'advance_limited', text: `${nm}'s advance: ${fmtMoney(l.taken)} of ${fmtMoney(l.wanted)} comes out this week${l.because === 'minimum' ? ' so the check stays at their weekly minimum (you can allow it to go lower on the advance)' : ' because the check is not big enough'}. The rest stays owed.` })
    }
  }

  const needs: PayWeekNeed[] = []
  if (draft) {
    for (const h of hours) if (!h.has_entry) needs.push({ kind: 'hours', userId: h.user_id, name: h.full_name, rate: h.hourly_rate ?? 0 })
    for (const m of minimumAsks) needs.push({ kind: 'minimum', userId: m.userId, name: names.get(m.userId)?.name ?? 'Unknown', minimum: m.minimum, commission: m.commission, topUp: m.topUp })
    for (const b of pendingBonuses) {
      needs.push({ kind: 'bonus', id: b.id, userId: b.user_id, name: names.get(b.user_id)?.name ?? 'Unknown', amount: Number(b.amount) || 0, what: b.description || b.bonus_type.replace(/_/g, ' '), fromWeek: b.fromWeek })
    }
  }
  // Every read left is independent: run them together, then use them in the same order as before (needs and warnings keep their order).
  const userIdsOnWeek = people.map((p) => p.userId)
  const gone = draft ? advances.filter((a) => advanceOutstanding(a) > 0 && !weekPeople.some((p) => p.id === a.userId && p.active)) : []
  const goneUnnamed = Array.from(new Set(gone.map((a) => a.userId).filter((id) => !names.has(id))))
  const [draftReads, { data: others }, { data: dirRows }, nextWeek] = await Promise.all([
    draft
      ? Promise.all([
          Promise.all([loadPayPlanGaps(admin, orgId, now), loadEndedPlanPeople(admin, orgId, now)]),
          loadOpenDisputes(admin, orgId),
          // First-time payees: nobody has ever been paid a commission line outside this period.
          // In pages: years of lines are far more than 1,000, and a person left out reads as never paid before.
          fetchSupabaseAllPages<{ user_id: string }>((from, to) => admin.from('payroll_payout_lines').select('user_id').eq('org_id', orgId).neq('payroll_period_id', period.id).in('user_id', userIdsOnWeek).order('id').range(from, to))
            .then((data) => ({ data, error: null }), (error: Error) => ({ data: null, error })),
          loadPayrollStates(admin, orgId, userIdsOnWeek),
          // Recurring commission the daily run could not write yet (an approval was running, the pay week was off, no open week): the stored result of
          // that run, READ here — nothing is swept or written from a page load.
          import('@/lib/payroll-recurring-commission').then((m) => m.loadRecurringCommissionStatus(admin, orgId, now).catch(() => null)),
          // An advance still owed by someone who is no longer active: their name when it is not on the week already.
          loadNames(admin, orgId, goneUnnamed),
          // Time clock: people with clocked hours this week but no pay rate. Read-only; no pay math here.
          import('@/lib/time-tracking-db')
            .then((m) =>
              m.loadClockedWithoutRate(admin, orgId, { fromIso: period.windowStartIso, toIso: new Date(period.cutoffAt).toISOString(), cutoffAt: period.cutoffAt }).catch((e) => {
                console.error('pay-week: clocked-without-rate check failed', e)
                return []
              })
            ),
          // Time clock: entries flagged "check this time" this week (late taps, phone clock off, forgotten clocks). Read-only.
          // Late crew taps held for the office (not counted anywhere until applied).
          import('@/lib/time-tracking-db')
            .then((m) =>
              Promise.all([
                m.countClockNeedsLook(admin, orgId, { fromIso: period.windowStartIso, toIso: new Date(period.cutoffAt).toISOString() }).catch((e) => {
                  console.error('pay-week: clock needs-a-look count failed', e)
                  return 0
                }),
                m.countLateTaps(admin, orgId).catch((e) => {
                  console.error('pay-week: late crew taps count failed', e)
                  return 0
                }),
              ])
            ),
        ])
      : null,
    admin.from('payroll_periods').select('id, cutoff_at, scheduled_pay_date, status').eq('org_id', orgId).neq('id', period.id).neq('status', 'cancelled').lte('cutoff_at', now.toISOString()).order('cutoff_at', { ascending: false }).limit(12),
    admin.from('users').select('id, full_name').eq('org_id', orgId).eq('active', true).order('full_name'),
    draft ? Promise.resolve(null) : loadNextWeekFixes(admin, orgId, period, schedule),
  ])
  if (draft && draftReads) {
    const [[gaps, ended], disputes, { data: prior }, st, rc, goneNames, noRate, [clockLooks, lateTaps]] = draftReads
    const noPlan = gaps.filter((g) => g.kind !== 'sale_date').flatMap((g) => g.people.map((p) => p.name))
    const onSaleDate = gaps.filter((g) => g.kind === 'sale_date').flatMap((g) => g.people.map((p) => `${p.name} (${p.detail})`))
    if (onSaleDate.length) needs.push({ kind: 'plans', text: `${onSaleDate.length} ${onSaleDate.length === 1 ? 'person has' : 'people have'} no pay plan on a sale date, so those jobs wait`, names: onSaleDate, href: '/admin/comp-plans' })
    if (noPlan.length) needs.push({ kind: 'plans', text: `${noPlan.length} ${noPlan.length === 1 ? 'person has' : 'people have'} no pay plan, so they are paid nothing`, names: noPlan, href: '/admin/comp-plans' })
    if (ended.length) needs.push({ kind: 'plans', text: `${ended.length} ${ended.length === 1 ? 'person has' : 'people have'} no pay plan because theirs was ended`, names: ended.map((p) => p.name), href: '/admin/comp-plans' })
    for (const d of disputes) needs.push({ kind: 'dispute', id: d.id, userId: d.userId, name: d.name, label: d.label, message: d.message })
    if (conflictJobIds.length) {
      const nums = conflictJobIds.map((id) => jobs.get(id)?.job_number).filter(Boolean) as string[]
      needs.push({ kind: 'conflict', text: 'A self-generated job also has a setter, so the 6% self-generated line was left off', jobNumbers: nums })
    }

    const paidBefore = new Set((prior ?? []).map((r) => r.user_id as string))
    const firstTime = new Set(people.filter((p) => !paidBefore.has(p.userId)).map((p) => p.userId))
    warnings.push(...buildWarnings({ people, firstTimePayees: firstTime, backlogJobs: backlog.jobs, weekStart: period.weekStart }))
    // Paid for a job in another state than the one they are paid in: a heads-up for the payroll provider (no tax math here).
    const jobIdsByUser = new Map<string, string[]>()
    for (const p of people) jobIdsByUser.set(p.userId, p.lines.filter((l) => l.kind === 'Commission' && l.jobId).map((l) => l.jobId as string))
    warnings.push(...buildMultiStateWarnings({
      people: people.map((p) => ({ userId: p.userId, name: p.name, jobIds: jobIdsByUser.get(p.userId) ?? [] })),
      jobs: new Map(Array.from(jobs.entries()).map(([id, j]) => [id, { jobNumber: j.job_number, address: j.address_text }])),
      home: st.home,
      companyState: st.companyState,
    }))
    if (rc?.pending) warnings.push({ code: 'recurring_waiting', text: `${rc.pending} recurring commission line${rc.pending === 1 ? ' is' : 's are'} waiting to be added to a pay week (they are written each morning).` })
    if (rc?.conflicts.length) warnings.push({ code: 'recurring_conflict', text: `A self-generated plan sale also has a different setter (${rc.conflicts.slice(0, 5).join(', ')}), so no recurring setter share was paid on it.` }) // roofing-ok: setter is a sales role in every industry
    // An advance still owed by someone who is no longer active: nothing will come out of their check any more.
    for (const a of gone) warnings.push({ code: 'advance_left', text: `${names.get(a.userId)?.name ?? goneNames.get(a.userId)?.name ?? 'Someone'} is no longer active and still owes ${fmtMoney(advanceOutstanding(a))} of an advance. Stop it from the Advances list if it will not be repaid.` })
    // Time clock: their hours are not paid or costed; approval still goes through (Nathan, 2026-12-05), but nobody is missed.
    for (const p of noRate) warnings.push({ code: 'clock_no_rate', text: `${p.name} — ${p.hours} h clocked, no pay rate set. These hours aren't paid or costed.`, href: '/admin/comp-plans' })
    // Flagged clock times (a tap that came in late, a phone clock that was off, a forgotten clock): the owner sees them before paying.
    if (lateTaps > 0) warnings.push({ code: 'clock_needs_look', text: `${lateTaps} late crew ${lateTaps === 1 ? 'tap waits' : 'taps wait'} for the office and ${lateTaps === 1 ? 'is' : 'are'} not paid until applied.`, href: '/admin/time', linkText: 'Check them' })
    if (clockLooks > 0) warnings.push({ code: 'clock_needs_look', text: `${clockLooks} clock ${clockLooks === 1 ? 'time is' : 'times are'} flagged “check this time” this week (late taps, phone clock off, forgotten clocks).`, href: '/admin/time', linkText: 'Check them' })
    // Late money still counts until the window closes: approving earlier leaves those jobs for next week.
    if (period.lateFundingUntil && now.getTime() < new Date(period.lateFundingUntil).getTime() && schedule.lateFunding) {
      warnings.push({ code: 'late_money_open', text: `Money that clears by ${WEEKDAY_NAMES[schedule.lateFunding.weekday]} ${clockWords(schedule.lateFunding.time)} still pays on this check. Approving before then leaves those jobs for next week.` })
    }
  }

  const earlier = (others ?? []).map((o) => ({ id: o.id as string, weekEnding: cutoffYmd(o.cutoff_at as string, period.clock), payDate: o.scheduled_pay_date as string, status: o.status as string }))
  const directory = (dirRows ?? []).map((u) => ({ id: u.id as string, name: (u.full_name as string) || 'Unnamed' }))

  const payable = people.filter((p) => p.total > 0)
  const week: PayWeek = {
    period,
    state: draft ? 'draft' : 'approved',
    totals: { amount: roundMoney(payable.reduce((s, p) => s + p.total, 0)), people: payable.length },
    // An unanswered weekly-minimum question blocks Approve: approving would silently pay commission only.
    canApprove: draft && minimumAsks.length === 0 && (payable.length > 0 || (fullPlan?.jobs.length ?? 0) > 0 || people.some((p) => p.raw < 0)),
    blockedBy: draft && minimumAsks.length > 0 ? { code: 'minimum_unanswered', text: `Answer the weekly minimum for ${minimumAsks.length} ${minimumAsks.length === 1 ? 'person' : 'people'} first.`, count: minimumAsks.length } : null,
    needs,
    warnings,
    backlog,
    people,
    jobs: jobViews,
    waiting: waiting.map((w) => waitingView(w, jobs, names)),
    schedule: { words: describePayWeek(schedule) },
    earlier,
    nextWeek,
    directory,
    advances: await advanceViews(admin, orgId, advances, recoveries, limitedAdvances, period, draft, names),
  }
  return { week, plan: fullPlan, units: unitEarnings, minimums, recoveries }
}

/** An approved week shows the open week after it and the fixes already waiting there. */
async function loadNextWeekFixes(admin: SupabaseClient, orgId: string, period: PayWeekPeriod, schedule: PayWeekSchedule): Promise<PayWeek['nextWeek']> {
  const nrow = await findWeekNear(admin, orgId, nextWeekCutoff(period.cutoffAt, schedule), schedule, { openOnly: true })
  if (!nrow) return null
  const fixes = await loadPeriodAdjustments(admin, orgId, nrow.id as string)
  const fnames = await loadNames(admin, orgId, Array.from(new Set(fixes.map((f) => f.userId))))
  return { periodId: nrow.id as string, weekEnding: cutoffYmd(nrow.cutoff_at as string, period.clock), payDate: nrow.scheduled_pay_date as string, fixes: fixes.map((f) => ({ id: f.id, name: fnames.get(f.userId)?.name ?? 'Unknown', amount: f.amount, reason: f.reason })) }
}

/** Advances still owed or repaid on this week, for the screen. */
async function advanceViews(admin: SupabaseClient, orgId: string, advances: AdvanceRow[], recoveries: RecoveryItem[], limited: Set<string>, period: PayWeekPeriod, draft: boolean, names: Map<string, { name: string; role: string }>): Promise<PayWeekAdvance[]> {
  let thisWeekStored = new Map<string, number>()
  if (!draft && advances.length) {
    const { data } = await admin.from('payroll_adjustments').select('advance_id, amount').eq('org_id', orgId).eq('payroll_period_id', period.id).eq('kind', 'advance_recovery').neq('status', 'void')
    thisWeekStored = new Map((data ?? []).map((r) => [r.advance_id as string, roundMoney(-(Number(r.amount) || 0))]))
  }
  const missing = advances.map((a) => a.userId).filter((id) => !names.has(id))
  if (missing.length) for (const [id, v] of Array.from((await loadNames(admin, orgId, Array.from(new Set(missing)))).entries())) names.set(id, v)
  return advances
    .map((a) => ({
      id: a.id,
      userId: a.userId,
      name: names.get(a.userId)?.name ?? 'Unknown',
      amount: a.amount,
      givenOn: a.givenOn,
      note: a.note,
      outstanding: advanceOutstanding(a),
      rule: describeAdvanceRule(a),
      thisWeek: draft ? recoveries.find((r) => r.advanceId === a.id)?.amount ?? 0 : thisWeekStored.get(a.id) ?? 0,
      belowMinimumOk: a.belowMinimumOk,
      limited: limited.has(a.id),
    }))
    .filter((a) => a.outstanding > 0 || a.thisWeek > 0)
}

/** One total per person, for the payroll processor. "Paid as" is a last column, and only once somebody is set: until then the file is what it always was. */
export function payWeekCsv(week: PayWeek, paidAs: Readonly<Record<string, PaidAs>> = {}): string {
  const typed = Object.keys(paidAs).length > 0
  const esc = (v: string | number) => {
    // A name that starts with = + - @ would run as a formula when the file is opened in a spreadsheet.
    const s = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const header = ['Name', 'Role', 'Commission', 'Hourly', 'Per-unit', 'Bonus', 'Fixes', 'Total to pay', ...(typed ? ['Paid as'] : [])]
  const lines = week.people
    .filter((p) => p.total > 0)
    .map((p) => {
      const sum = (k: PayWeekLine['kind']) => roundMoney(p.lines.filter((l) => l.kind === k).reduce((s, l) => s + l.amount, 0))
      return [p.name, p.roleLabel, sum('Commission'), sum('Hourly'), sum('Units'), sum('Bonus'), sum('Adjustment'), p.total.toFixed(2), ...(typed ? [paidAs[p.userId] ? PAID_AS_SHORT[paidAs[p.userId]] : ''] : [])].map(esc).join(',')
    })
  return [header.join(','), ...lines, ['TOTAL', '', '', '', '', '', '', week.totals.amount.toFixed(2), ...(typed ? [''] : [])].join(',')].join('\n') + '\n'
}
