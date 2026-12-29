/**
 * Data health — the daily "Needs you" list.
 *
 * One function answers "which jobs have missing or conflicting inputs", and the
 * same answer feeds three places: the ops dashboard list, the morning-update
 * email, and {@link isJobPayable} (payroll's gate — Nathan, 2026-10-21: "payroll
 * will not pay a job until it's fixed"). Do not re-derive any of these rules
 * elsewhere; call this.
 *
 * Rules (owner decisions, BUILD-BRIEF 2026-10-21):
 * - Commission base = signed sale agreement total + signed commissionable change
 *   orders. Missing, or off by more than $0.05, is a problem.
 * - "Collected" must agree with THE paid-in-full rule (lib/job-collection.ts
 *   `evaluateJobCollection`: payments vs sale amount + issued invoice tax, or a time &
 *   materials job's issued invoices, within $0.05, or a super admin's force). No local copy.
 * - Sale credit: a closer, and a setter unless the deal is self-generated.
 * - A complete/collected job needs at least one cost line (job_cost_lines is the
 *   one cost ledger).
 * - Ops: materials not ordered within N days of install, a permit still pending
 *   at install, every crew done but the job not marked complete.
 * - A failed permit inspection with no re-inspection date, one with no result after its day, and a permit within 30 days of expiring (lib/job-permits.ts).
 * - Past appointments with no outcome.
 *
 * Read-only. Never writes.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { addDaysToDateOnly } from '@/lib/date-only'
import { ymdInBusinessTz } from '@/lib/calendar-business-tz'
import { salesTaxInSale } from '@/lib/job-commission-base'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { isOwnerProfile } from '@/lib/super-admin'
import { loadEndedPlanPeople, loadPayPlanGaps, type EndedPlanPerson, type PayPlanGap } from '@/lib/comp-plan-defaults-db'
import { appointmentOutcomeHref, outcomeSpot } from '@/lib/appointment-outcome'
import { calendarDaySpan, crewLastDay } from '@/lib/job-trades'
import { loadJobPhotoRule } from '@/lib/job-photos-db'
import { loadOrgTrades, tradeLabel, type OrgTrade } from '@/lib/org-trades'
import { REQUIRED_FINAL_PHOTO_TAGS, missingRequiredPhotoTags } from '@/lib/final-photo-tags'
import { fetchSupabaseAllPages, selectIn } from '@/lib/supabase-fetch-all-pages'
import { evaluateJobCollection, sumCollectedCents } from '@/lib/job-collection'
import { jobHasMaterialsStep, type MaterialsNeed } from '@/lib/job-materials-state'
import { collectionInvoiceFields, loadJobInvoiceFacts, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
import type { PermitNeed } from '@/lib/job-permits'
import { FIX_ISSUES } from '@/lib/needs-fix'
import { loadPermitNeeds } from '@/lib/job-permits-today'
import { loadOrgFeatures, type OrgFeatures } from '@/lib/org-features'

/** Base-vs-sale tolerance, same $0.05. */
export const MONEY_TOLERANCE = 0.05
/** Materials should be ordered at least this many days before the crew's first day. */
export const MATERIALS_LEAD_DAYS = 3
/** An appointment needs an outcome this long after it was due to end. */
export const APPOINTMENT_OUTCOME_GRACE_HOURS = 2

/** Past appointments older than this drop off Needs you (they are owner clean-up: "Close out old appointments"). */
export const APPOINTMENT_NEEDS_YOU_MAX_AGE_DAYS = 14

export type HealthArea = 'money' | 'credit' | 'ops' | 'sales'

export type HealthProblemCode =
  | 'no_signed_contract'
  | 'missing_commission_base'
  | 'commission_base_mismatch'
  | 'sale_amount_mismatch'
  | 'collected_but_short'
  | 'paid_not_marked_collected'
  | 'no_deal_linked'
  | 'no_closer'
  | 'no_setter'
  | 'self_gen_setter_conflict'
  | 'completed_no_costs'
  | 'not_installed'
  | 'materials_not_ordered'
  | 'permit_pending'
  | 'permit_reinspect'
  | 'permit_result'
  | 'permit_expiring'
  | 'crews_done_job_open'
  | 'crew_past_due'
  | 'trade_done_no_photos'
  | 'appointment_no_outcome'

export type HealthProblem = {
  /** The one record behind it, when there is one (a crew line). */
  itemId?: string
  code: HealthProblemCode
  area: HealthArea
  /** Plain English, one line, no jargon. */
  message: string
  fixLabel: string
  fixHref: string
  /** True when payroll must not pay the job until this is fixed. */
  blocksPay: boolean
}

export type JobHealth = {
  kind: 'job'
  jobId: string
  jobNumber: string
  status: string
  addressText: string | null
  problems: HealthProblem[]
}

export type AppointmentHealth = {
  kind: 'appointment'
  appointmentId: string
  scheduledFor: string
  appointmentType: string
  addressText: string | null
  problems: HealthProblem[]
}

export type DataHealthReport = {
  generatedAt: string
  jobs: JobHealth[]
  appointments: AppointmentHealth[]
  /**
   * People who would be paid nothing for lack of a pay plan, one row per role (money). Not tied to a job.
   * Optional so older report builders stay valid.
   */
  payPlans?: PayPlanGap[]
  /** Past appointments with no outcome that are older than the Needs-you window (hidden; owners can close them out). */
  hiddenOldAppointments?: number
  /** Active people whose pay plan was ended and not replaced (paid nothing until someone assigns one). */
  endedPlans?: EndedPlanPerson[]
  /** Total problem rows (jobs with ≥1 problem + appointments + pay-plan gaps). */
  count: number
}

/* ------------------------------------------------------------------------ *
 * Pure rules
 * ------------------------------------------------------------------------ */

export type HealthJobRow = {
  id: string
  job_number: string
  status: string
  address_text?: string | null
  sale_amount?: number | string | null
  commission_comp_base?: number | string | null
  salesperson_id?: string | null
  scheduled_date?: string | null
  materials_status?: string | null
  permit_required?: boolean | null
  permit_status?: string | null
  allow_close_with_balance?: boolean | null
  close_balance_reason?: string | null
  close_balance_by?: string | null
  /** Any other column (the loader selects `*`). */
  [key: string]: unknown
}

export type HealthDealRow = {
  owner_user_id?: string | null
  setter_user_id?: string | null
  is_self_generated?: boolean | null
}

/** One crew (trade) of a job, with the facts the ops checks need. `photoTags` is only needed for crews marked done. */
export type HealthTradeRow = {
  id?: string
  status: string
  trade?: string | null
  scheduled_date?: string | null
  install_days?: number | string | null
  photoTags?: Array<string | null>
}

/** Last calendar day a crew works: 1 or ½ day = its date, 1½ or 2 days = the next day too. */
// crewLastDay lives in lib/job-trades.ts (client-safe: client screens import it without pulling this server module in).
export { crewLastDay }

export type JobHealthInput = {
  job: HealthJobRow
  /** Sum of the job's completed sale agreements (installation/repair), or null when none. */
  contractTotal: number | null
  /** Σ (updated_total − original_amount) over the job's completed change orders. */
  changeOrderDelta: number
  /** Same, commissionable change orders only. */
  commissionableChangeOrderDelta: number
  /** Sales tax inside the signed total (the job's proposal `tax_amount`): excluded from the commission base. 0 when unknown. */
  salesTax?: number
  /** Cleared payments, cents (refunds negative). */
  paidCents: number
  /** The job's invoice facts (`loadJobInvoiceFacts`): invoice tax and time & materials billing. Omitted = none. */
  invoiceFacts?: JobInvoiceFacts | null
  costLineCount: number
  deal: HealthDealRow | null
  trades: HealthTradeRow[]
  /** The company's trades, for crew labels (`loadOrgTrades`); the default list when omitted. */
  orgTrades?: readonly Pick<OrgTrade, 'slug' | 'label'>[]
  /** false = this job has no materials step (switch off, or a non-roofing job that sold nothing needing an order): no "materials aren't marked ordered" row. Left out = true. */
  materialsStep?: boolean
  /** What the job's permits need (`loadPermitNeeds`). Omitted = nothing. */
  permitNeeds?: readonly PermitNeed[]
  todayYmd: string
}

/** A date-only day as "Wed, Dec 2" (no time zone shift: the day is already the company's). */
export function formatYmdWeekday(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) return ymd
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(d)
}

function num(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

function money(n: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** What the customer owes: signed agreement + signed change orders, else the job's sale amount. */
export function expectedSaleAmount(input: Pick<JobHealthInput, 'contractTotal' | 'changeOrderDelta' | 'job'>): number | null {
  if (input.contractTotal != null) return round2(input.contractTotal + input.changeOrderDelta)
  return num(input.job.sale_amount)
}

/** Owner decision: base = signed agreement + signed commissionable change orders − sales tax. */
export function expectedCommissionBase(
  input: Pick<JobHealthInput, 'contractTotal' | 'commissionableChangeOrderDelta' | 'salesTax'>
): number | null {
  if (input.contractTotal == null) return null
  // Same rule as lib/job-commission-base.ts (Nathan, 2026-10-22): signed contract + commissionable change orders, minus sales
  // tax ONLY. Dealer fees are never deducted. (Before this the check ignored tax and flagged nearly every job.)
  return Math.max(0, round2(input.contractTotal + input.commissionableChangeOrderDelta - (input.salesTax ?? 0)))
}

const INSTALLED_STATUSES = new Set(['complete', 'collected'])
const PRE_INSTALL_STATUSES = new Set(['sold', 'materials', 'scheduled'])

/** Paid outside the CRM before the payroll cutover (production_jobs.payroll_settled_externally_at). */
export function isSettledExternally(job: object): boolean {
  const at = (job as { payroll_settled_externally_at?: unknown }).payroll_settled_externally_at
  return typeof at === 'string' && at.length > 0
}

export function jobHref(jobId: string, hash?: string): string {
  return `/ops/jobs/${jobId}${hash ? `#${hash}` : ''}`
}

export function evaluateJobHealth(input: JobHealthInput): HealthProblem[] {
  const { job } = input
  if (job.status === 'cancelled') return []
  const problems: HealthProblem[] = []
  const href = jobHref(job.id)
  const installed = INSTALLED_STATUSES.has(job.status)

  // ── Money ──────────────────────────────────────────────────────────────
  if (input.contractTotal == null) {
    problems.push({
      code: 'no_signed_contract',
      area: 'money',
      message: 'No signed sale agreement is linked to this job.',
      fixLabel: 'Open job',
      fixHref: href,
      blocksPay: true,
    })
  }

  const base = num(job.commission_comp_base)
  const expectedBase = expectedCommissionBase(input)
  if (base == null || base <= 0) {
    problems.push({
      code: 'missing_commission_base',
      area: 'money',
      message:
        expectedBase != null
          ? `Commission base is blank. It should be ${money(expectedBase)} (agreement + change orders).`
          : 'Commission base is blank.',
      fixLabel: 'Open job',
      fixHref: href,
      blocksPay: true,
    })
  } else if (expectedBase != null && Math.abs(base - expectedBase) > MONEY_TOLERANCE) {
    problems.push({
      code: 'commission_base_mismatch',
      area: 'money',
      message: `Commission base is ${money(base)} but the agreement + change orders come to ${money(expectedBase)}.`,
      fixLabel: 'Open job',
      fixHref: href,
      blocksPay: true,
    })
  }

  const sale = num(job.sale_amount)
  const owed = expectedSaleAmount(input)
  if (input.contractTotal != null && owed != null && (sale == null || Math.abs(sale - owed) > MONEY_TOLERANCE)) {
    problems.push({
      code: 'sale_amount_mismatch',
      area: 'money',
      message: `Sale amount is ${sale == null ? 'blank' : money(sale)} but the agreement + change orders come to ${money(owed)}.`,
      fixLabel: 'Open job',
      fixHref: href,
      blocksPay: true,
    })
  }

  // Paid in full = THE rule (lib/job-collection.ts), never a local owed − paid.
  const collection = evaluateJobCollection({
    saleAmount: job.sale_amount,
    ...collectionInvoiceFields(input.invoiceFacts),
    collectedCents: input.paidCents,
    allowCloseWithBalance: job.allow_close_with_balance,
    closeBalanceBy: job.close_balance_by,
  })
  if (!collection.missingSaleAmount) {
    if (job.status === 'collected' && !collection.paidInFull) {
      problems.push({
        code: 'collected_but_short',
        area: 'money',
        message: collection.waitingOnBilling
          ? 'Marked collected, but the job is still being billed (a draft invoice or unbilled hours).'
          : `Marked collected, but payments are ${money(collection.remainingCents / 100)} short.`,
        fixLabel: 'Record payment',
        fixHref: jobHref(job.id, 'payments-section'),
        blocksPay: true,
      })
    } else if (job.status === 'complete' && collection.paidInFull) {
      problems.push({
        code: 'paid_not_marked_collected',
        area: 'money',
        message: 'Paid in full but not marked collected.',
        fixLabel: 'Mark collected',
        fixHref: href,
        blocksPay: false,
      })
    }
  }

  if (installed && input.costLineCount === 0) {
    problems.push({
      code: 'completed_no_costs',
      area: 'money',
      message: 'Job is done but has no costs entered (labor, materials).',
      fixLabel: 'Add costs',
      fixHref: jobHref(job.id, 'job-files-workspace-section'),
      blocksPay: true,
    })
  }

  // ── Sale credit ────────────────────────────────────────────────────────
  const deal = input.deal
  if (!deal) {
    problems.push({
      code: 'no_deal_linked',
      area: 'credit',
      message: "No deal is linked, so sale credit (setter / closer) can't be confirmed.",
      fixLabel: 'Open job',
      fixHref: href,
      blocksPay: true,
    })
  } else {
    if (!job.salesperson_id && !deal.owner_user_id) {
      problems.push({
        code: 'no_closer',
        area: 'credit',
        message: 'No closer is credited on this sale.',
        fixLabel: 'Fix sale credit',
        fixHref: jobHref(job.id, 'payroll-attribution-section'),
        blocksPay: true,
      })
    }
    if (deal.is_self_generated === true) {
      if (deal.setter_user_id && deal.setter_user_id !== deal.owner_user_id) {
        problems.push({
          code: 'self_gen_setter_conflict',
          area: 'credit',
          message: 'Marked self-generated but also has a different setter.',
          fixLabel: 'Fix sale credit',
          fixHref: jobHref(job.id, 'payroll-attribution-section'),
          blocksPay: true,
        })
      }
    } else if (!deal.setter_user_id) {
      problems.push({
        code: 'no_setter',
        area: 'credit',
        message: 'No setter is credited (and the deal is not marked self-generated).',
        fixLabel: 'Fix sale credit',
        fixHref: jobHref(job.id, 'payroll-attribution-section'),
        blocksPay: true,
      })
    }
  }

  // ── Ops ────────────────────────────────────────────────────────────────
  const scheduled = typeof job.scheduled_date === 'string' ? job.scheduled_date : null
  const soonCutoff = addDaysToDateOnly(input.todayYmd, MATERIALS_LEAD_DAYS)
  if (
    input.materialsStep !== false &&
    PRE_INSTALL_STATUSES.has(job.status) &&
    scheduled &&
    scheduled <= soonCutoff &&
    (job.materials_status || 'not_ordered') === 'not_ordered'
  ) {
    problems.push({
      code: 'materials_not_ordered',
      area: 'ops',
      message: `Crew starts ${formatYmdWeekday(scheduled)} and materials aren't marked ordered.`,
      fixLabel: 'Mark materials ordered',
      fixHref: href,
      blocksPay: false,
    })
  }
  if (
    PRE_INSTALL_STATUSES.has(job.status) &&
    scheduled &&
    scheduled <= soonCutoff &&
    job.permit_required &&
    job.permit_status !== 'approved'
  ) {
    problems.push({
      code: 'permit_pending',
      area: 'ops',
      message: `Crew starts ${scheduled} and the permit isn't approved yet.`,
      fixLabel: 'Update permit',
      fixHref: href,
      blocksPay: false,
    })
  }
  for (const need of input.permitNeeds ?? []) {
    problems.push({ code: need.code, area: 'ops', message: need.message, fixLabel: FIX_ISSUES[need.code].action, fixHref: jobHref(job.id, 'job-permit'), blocksPay: false })
  }
  const activeTrades = input.trades.filter((t) => t.status !== 'cancelled')
  // A crew whose last day has passed and is not marked done (jobs on hold / finished / cancelled are not chased).
  if (job.status === 'sold' || job.status === 'materials' || job.status === 'scheduled' || job.status === 'in_progress') {
    for (const t of activeTrades) {
      const last = crewLastDay(t)
      if (t.status !== 'completed' && last && last < input.todayYmd) {
        problems.push({
          code: 'crew_past_due',
          itemId: t.id,
          area: 'ops',
          message: `${tradeLabel(t.trade, input.orgTrades)} crew was due ${last} and isn't marked done.`,
          fixLabel: 'Open crews',
          fixHref: jobHref(job.id, 'job-trades'),
          blocksPay: false,
        })
      }
    }
  }
  // A crew marked done without its required photos (the override on the Done button lets this happen; it should not go unseen).
  // Collected jobs are history (their crews were closed out before photos were required), so they are not chased.
  if (job.status !== 'cancelled' && job.status !== 'collected') {
    for (const t of activeTrades) {
      if (t.status !== 'completed' || !t.photoTags) continue
      const missing = missingRequiredPhotoTags(t.photoTags)
      if (missing.length > 0) {
        problems.push({
          code: 'trade_done_no_photos',
          itemId: t.id,
          area: 'ops',
          message: `${tradeLabel(t.trade, input.orgTrades)} crew is marked done with ${4 - Math.min(4, missing.length)} of 4 required photos.`,
          fixLabel: 'Add photos',
          fixHref: jobHref(job.id, 'job-trades'),
          blocksPay: false,
        })
      }
    }
  }
  if (
    (job.status === 'in_progress' || job.status === 'scheduled') &&
    activeTrades.length > 0 &&
    activeTrades.every((t) => t.status === 'completed')
  ) {
    problems.push({
      code: 'crews_done_job_open',
      area: 'ops',
      message: 'Every crew is done (photos in) but the job is not marked complete.',
      fixLabel: 'Mark job complete',
      fixHref: href,
      blocksPay: false,
    })
  }

  return problems
}

export { appointmentOutcomeHref, outcomeSpot }

export type HealthAppointmentRow = {
  id: string
  status: string
  scheduled_for: string
  duration_minutes?: number | null
  appointment_type?: string | null
  lead_id?: string | null
  opportunity_id?: string | null
  address_text?: string | null
}

/** Pure: is this appointment past due for an outcome? */
export function appointmentNeedsOutcome(appt: HealthAppointmentRow, now: Date): boolean {
  if (appt.status !== 'scheduled') return false
  const start = Date.parse(appt.scheduled_for)
  if (!Number.isFinite(start)) return false
  const durationMs = Math.max(0, Number(appt.duration_minutes) || 60) * 60_000
  return start + durationMs + APPOINTMENT_OUTCOME_GRACE_HOURS * 3_600_000 < now.getTime()
}

/**
 * A close appointment's outcome is written to `close_appointments` (app/api/close-appointments/submit), which leaves the calendar
 * row `scheduled`. These are the appointments whose outcome is already in: nothing may ask for it again. A failed read throws.
 */
export async function loggedCloseAppointmentIds(admin: SupabaseClient, orgId: string, appts: ReadonlyArray<{ id: string; scheduled_for: string }>): Promise<Set<string>> {
  const out = new Set<string>()
  const setFor = new Map(appts.map((a) => [a.id, Date.parse(a.scheduled_for)]))
  const rows = await selectIn<{ scheduled_appointment_id: string; scheduled_for: string; outcome_submitted_at: string }>(appts.map((a) => a.id), (chunk, from, to) =>
    admin.from('close_appointments').select('scheduled_appointment_id, scheduled_for, outcome_submitted_at').eq('org_id', orgId).in('scheduled_appointment_id', chunk).not('outcome_submitted_at', 'is', null).order('id').range(from, to)
  )
  for (const r of rows) {
    const now = setFor.get(r.scheduled_appointment_id)
    if (now === undefined) continue
    // The outcome is for the time the calendar shows now: logged for that same time (however early the rep arrived), or after it.
    // Logged for an earlier time and the appointment then moved (not home, rescheduled): ask again.
    if (Date.parse(r.scheduled_for) === now || Date.parse(r.outcome_submitted_at) >= now) out.add(r.scheduled_appointment_id)
  }
  return out
}

const APPOINTMENT_TYPE_LABELS: Record<string, string> = {
  inspection: 'Inspection',
  close: 'Close',
  insurance_call: 'Insurance call',
  insurance_follow_up: 'Insurance follow-up',
}

export function appointmentTypeLabel(type: string | null | undefined): string {
  const t = type || 'inspection'
  return APPOINTMENT_TYPE_LABELS[t] ?? t.replace(/_/g, ' ')
}

export function evaluateAppointmentHealth(appt: HealthAppointmentRow, now: Date): HealthProblem[] {
  if (!appointmentNeedsOutcome(appt, now)) return []
  return [
    {
      code: 'appointment_no_outcome',
      area: 'sales',
      message: `${appointmentTypeLabel(appt.appointment_type)} on ${ymdInBusinessTz(new Date(appt.scheduled_for))} has no outcome.`,
      fixLabel: 'Log outcome',
      fixHref: appointmentOutcomeHref(appt),
      blocksPay: false,
    },
  ]
}

/** Problems that stop payroll, plus "not installed" — payroll's own floor. */
export function payabilityFromProblems(
  job: Pick<HealthJobRow, 'status'>,
  problems: HealthProblem[]
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = []
  if (job.status === 'cancelled') reasons.push('Job is cancelled.')
  else if (!INSTALLED_STATUSES.has(job.status)) reasons.push("Job isn't marked complete yet.")
  for (const p of problems) if (p.blocksPay) reasons.push(p.message)
  return { ok: reasons.length === 0, reasons }
}

/* ------------------------------------------------------------------------ *
 * Loader
 * ------------------------------------------------------------------------ */

type ContractRow = { opportunity_id: string | null; proposal_id: string | null; project_cost: number | string | null; signing_steps?: unknown }

/**
 * Batch form of the job → signed-contract lookup in `findJobSignedContracts`
 * (lib/job-contract.ts): the job's proposal first, then its deal; `completed`
 * sale agreements only. Kept in step with that function's precedence.
 */
export function contractTotalForJob(...args: Parameters<typeof contractsForJob>): number | null {
  const rows = contractsForJob(...args)
  return rows.length === 0 ? null : round2(rows.reduce((sum, r) => sum + (num(r.project_cost) ?? 0), 0))
}

function contractsForJob(
  ids: { proposalId: string | null; opportunityId: string | null },
  byProposal: Map<string, ContractRow[]>,
  byOpportunity: Map<string, ContractRow[]>
): ContractRow[] {
  // ALL of the job's completed sale agreements count, whichever way they link: split cash/finance deals sign two agreements,
  // one possibly on the proposal and one on the opportunity. Union (each agreement once), never "proposal else opportunity".
  const seen = new Set<ContractRow>()
  for (const r of (ids.proposalId ? byProposal.get(ids.proposalId) : undefined) ?? []) seen.add(r)
  for (const r of (ids.opportunityId ? byOpportunity.get(ids.opportunityId) : undefined) ?? []) seen.add(r)
  return Array.from(seen)
}

function groupBy<T>(rows: T[], key: (row: T) => string | null | undefined): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const row of rows) {
    const k = key(row)
    if (!k) continue
    const list = map.get(k) ?? []
    list.push(row)
    map.set(k, list)
  }
  return map
}

/** A crew (work_orders trade row) as data health reads it — also handed to job catch-up so it isn't read twice. */
export type HealthTradeDbRow = {
  id: string
  job_id: string
  status: string
  trade: string | null
  scheduled_date: string | null
  install_days: number | string | null
  created_at: string | null
  updated_at: string | null
  completed_at: string | null
  install_sync_failed_at?: string | null
  assigned_sub?: { company_name: string | null } | { company_name: string | null }[] | null
}
/** A signed change order as data health reads it (also handed to job catch-up for "change order signed"). */
export type HealthChangeOrderRow = {
  job_id: string
  original_amount: number | string
  updated_total: number | string
  is_commissionable: boolean | null
  co_number?: string | number | null
  customer_signed_at?: string | null
  signed_at?: string | null
}
/** A job payment row as data health reads it (also handed to job catch-up). */
export type HealthPaymentRow = { job_id: string; amount_cents: number; funding_status: string | null; created_at: string | null }

export async function loadDataHealth(
  admin: SupabaseClient,
  orgId: string,
  opts: { now?: Date; jobIds?: string[]; includeAppointments?: boolean; /** false = permits are not read (payroll's gate, the board's catch-up line). */ permits?: boolean } = {}
): Promise<DataHealthReport> {
  return (await loadDataHealthWithRows(admin, orgId, opts)).report
}

/**
 * {@link loadDataHealth} plus the crew, payment and signed change-order rows it already read (crews and payments for
 * every job it loaded, settled-externally included; change orders for the jobs it checks), so a caller that needs them too (job catch-up) does not query them again. Server only: the rows carry
 * amounts and must never be sent to a client as-is.
 */
export async function loadDataHealthWithRows(
  admin: SupabaseClient,
  orgId: string,
  opts: { now?: Date; jobIds?: string[]; includeAppointments?: boolean; /** false = permits are not read (payroll's gate, the board's catch-up line). */ permits?: boolean } = {}
): Promise<{ report: DataHealthReport; rows: { trades: HealthTradeDbRow[]; payments: HealthPaymentRow[]; changeOrders: HealthChangeOrderRow[]; invoiceFacts: Map<string, JobInvoiceFacts>; materialsNeed: MaterialsNeed } }> {
  const now = opts.now ?? new Date()
  const todayYmd = ymdInBusinessTz(now)
  const includeAppointments = opts.includeAppointments ?? !opts.jobIds

  // The company-level checks need nothing from the jobs: they run beside them. Awaited below; settled here so a job read that throws
  // first leaves no unobserved rejection.
  // Org-level check, only on the full report (not the single-job payability gate).
  const planChecks = Promise.all([opts.jobIds ? [] : loadPayPlanGaps(admin, orgId, now), opts.jobIds ? [] : loadEndedPlanPeople(admin, orgId, now)])
  planChecks.catch(() => undefined)

  // `*` on purpose: force columns from the money-inputs work may or may not exist yet.
  const allJobs = opts.jobIds
    ? await selectIn<HealthJobRow>(opts.jobIds, (chunk) =>
        admin.from('production_jobs').select('*').eq('org_id', orgId).in('id', chunk)
      )
    : await fetchSupabaseAllPages<HealthJobRow>((from, to) =>
        admin
          .from('production_jobs')
          .select('*')
          .eq('org_id', orgId)
          .neq('status', 'cancelled')
          .order('job_number', { ascending: true })
          .order('id')
          .range(from, to)
      )

  // Jobs settled outside the CRM before cutover are not Needs-you material at all (and never payroll's).
  const jobs = allJobs.filter((j) => !isSettledExternally(j))
  const jobIds = jobs.map((j) => j.id)
  // Crews and payments for every loaded job (the problems below only look at `jobs`), so catch-up can reuse them.
  const loadedJobIds = allJobs.map((j) => j.id)
  const projectIds = Array.from(new Set(jobs.map((j) => j.project_id).filter((v): v is string => typeof v === 'string')))

  const proposalIds = Array.from(new Set(jobs.flatMap((j) => [j.linked_proposal_id, j.accepted_proposal_id]).filter((v): v is string => typeof v === 'string' && v.length > 0)))
  const [projects, contracts, changeOrders, payments, costLines, trades, proposals, orgTrades, invoiceFacts, permitNeeds] = await Promise.all([
    selectIn<{ id: string; opportunity_id: string | null }>(projectIds, (chunk) =>
      admin.from('projects').select('id, opportunity_id').eq('org_id', orgId).in('id', chunk)
    ),
    fetchSupabaseAllPages<ContractRow>((from, to) =>
      admin
        .from('order_form_contracts')
        .select('opportunity_id, proposal_id, project_cost, signing_steps')
        .eq('org_id', orgId)
        .eq('status', 'completed')
        .in('agreement_type', [...SALE_AGREEMENT_TYPES])
        .order('id')
        .range(from, to)
    ),
    selectIn<HealthChangeOrderRow>(
      jobIds,
      (chunk, from, to) =>
        admin
          .from('job_change_orders')
          .select('job_id, original_amount, updated_total, is_commissionable, co_number, customer_signed_at, signed_at')
          .eq('org_id', orgId)
          .eq('status', 'completed')
          .in('job_id', chunk)
          .order('created_at')
          .order('id')
          .range(from, to)
    ),
    selectIn<HealthPaymentRow>(loadedJobIds, (chunk, from, to) =>
      // org-scope-ok: job_payments gained org_id only for payments without a job (202611110060); loadedJobIds are this company's jobs (allJobs loaded org-scoped)
      admin.from('job_payments').select('job_id, amount_cents, funding_status, created_at').in('job_id', chunk).order('created_at').order('id').range(from, to)
    ),
    selectIn<{ job_id: string }>(jobIds, (chunk, from, to) =>
      admin.from('job_cost_lines').select('job_id').eq('org_id', orgId).is('deleted_at', null).in('job_id', chunk).order('id').range(from, to)
    ),
    selectIn<HealthTradeDbRow>(loadedJobIds, (chunk, from, to) =>
      admin
        .from('work_orders')
        .select('id, job_id, status, trade, scheduled_date, install_days, created_at, updated_at, completed_at, install_sync_failed_at, assigned_sub:sub_contractors!work_orders_assigned_sub_id_fkey(company_name)')
        .eq('org_id', orgId)
        .not('trade', 'is', null)
        .in('job_id', chunk)
        .order('created_at')
        .order('id')
        .range(from, to)
    ),
    selectIn<{ id: string; tax_amount: number | string | null }>(proposalIds, (chunk) =>
      admin.from('proposals').select('id, tax_amount').eq('org_id', orgId).in('id', chunk)
    ),
    loadOrgTrades(admin, orgId),
    // Every loaded job (like crews and payments), so job catch-up's paid chip reuses this read.
    loadJobInvoiceFacts(admin, loadedJobIds),
    opts.permits === false ? new Map<string, PermitNeed[]>() : loadPermitNeeds(admin, orgId, jobs, now, opts.jobIds?.length === 1 ? opts.jobIds[0] : undefined),
  ])
  // Only crews of jobs still in play: collected / cancelled jobs are history and never flagged, so their photos are not fetched.
  // A company that requires no job photos is never chased for them.
  const liveJobIds = new Set(jobs.filter((j) => j.status !== 'collected' && j.status !== 'cancelled').map((j) => j.id))
  const doneTradeIds = trades.filter((t) => t.status === 'completed' && liveJobIds.has(t.job_id)).map((t) => t.id)
  const oppByProject = new Map(projects.map((p) => [p.id, p.opportunity_id]))
  const opportunityIds = Array.from(
    new Set(projects.map((p) => p.opportunity_id).filter((v): v is string => Boolean(v)))
  )
  const [jobPhotos, donePhotos, deals] = await Promise.all([
    loadJobPhotoRule(admin, orgId, Array.from(liveJobIds)),
    selectIn<{ work_order_id: string; photo_tag: string | null }>(doneTradeIds, (chunk, from, to) =>
      admin.from('photos').select('work_order_id, photo_tag').eq('org_id', orgId).is('deleted_at', null).in('photo_tag', [...REQUIRED_FINAL_PHOTO_TAGS]).in('work_order_id', chunk).order('id').range(from, to)
    ),
    selectIn<HealthDealRow & { id: string }>(opportunityIds, (chunk) =>
      admin
        .from('opportunities')
        .select('id, owner_user_id, setter_user_id, is_self_generated')
        .eq('org_id', orgId)
        .in('id', chunk)
    ),
  ])
  const photoTagsByTrade = new Map<string, Array<string | null>>()
  for (const p of donePhotos) photoTagsByTrade.set(p.work_order_id, [...(photoTagsByTrade.get(p.work_order_id) ?? []), p.photo_tag])
  const taxByProposal = new Map(proposals.map((p) => [p.id, num(p.tax_amount) ?? 0]))
  const dealById = new Map(deals.map((d) => [d.id, d]))

  const contractsByProposal = groupBy(contracts, (c) => c.proposal_id)
  const contractsByOpportunity = groupBy(contracts, (c) => c.opportunity_id)
  const cosByJob = groupBy(changeOrders, (c) => c.job_id)
  const paymentsByJob = groupBy(payments, (p) => p.job_id)
  const costCountByJob = new Map<string, number>()
  for (const line of costLines) costCountByJob.set(line.job_id, (costCountByJob.get(line.job_id) ?? 0) + 1)
  const tradesByJob = groupBy(
    trades.map((t) => ({ ...t, photoTags: jobPhotos(t.trade, t.job_id) && t.status === 'completed' && liveJobIds.has(t.job_id) ? photoTagsByTrade.get(t.id) ?? [] : undefined })),
    (t) => t.job_id
  )

  // Which jobs have a materials step at all (lib/job-materials-need.ts): roofing = all, a lawn job only when what it sold needs ordering.
  const materialsNeed = await (await import('@/lib/job-materials-need')).loadMaterialsNeed(admin, orgId, allJobs)

  const jobHealth: JobHealth[] = []
  for (const job of jobs) {
    const opportunityId = typeof job.project_id === 'string' ? oppByProject.get(job.project_id) ?? null : null
    const proposalId =
      (typeof job.linked_proposal_id === 'string' && job.linked_proposal_id) ||
      (typeof job.accepted_proposal_id === 'string' && job.accepted_proposal_id) ||
      null
    const cos = cosByJob.get(job.id) ?? []
    const delta = (c: { original_amount: number | string; updated_total: number | string }) =>
      (num(c.updated_total) ?? 0) - (num(c.original_amount) ?? 0)
    const problems = evaluateJobHealth({
      job,
      contractTotal: contractTotalForJob({ proposalId, opportunityId }, contractsByProposal, contractsByOpportunity),
      salesTax: salesTaxInSale(contractsForJob({ proposalId, opportunityId }, contractsByProposal, contractsByOpportunity), proposalId ? taxByProposal.get(proposalId) ?? 0 : 0),
      changeOrderDelta: round2(cos.reduce((s, c) => s + delta(c), 0)),
      commissionableChangeOrderDelta: round2(cos.filter((c) => c.is_commissionable !== false).reduce((s, c) => s + delta(c), 0)),
      paidCents: sumCollectedCents(paymentsByJob.get(job.id) ?? []),
      invoiceFacts: invoiceFacts.get(job.id) ?? null,
      costLineCount: costCountByJob.get(job.id) ?? 0,
      deal: opportunityId ? dealById.get(opportunityId) ?? null : null,
      trades: tradesByJob.get(job.id) ?? [],
      orgTrades,
      materialsStep: jobHasMaterialsStep(materialsNeed, job.id),
      permitNeeds: permitNeeds.get(job.id),
      todayYmd,
    })
    jobHealth.push({
      kind: 'job',
      jobId: job.id,
      jobNumber: job.job_number,
      status: job.status,
      addressText: job.address_text ?? null,
      problems,
    })
  }

  let appointmentHealth: AppointmentHealth[] = []
  if (includeAppointments) {
    const cutoffIso = new Date(now.getTime() - APPOINTMENT_OUTCOME_GRACE_HOURS * 3_600_000).toISOString()
    const windowStartIso = new Date(now.getTime() - APPOINTMENT_NEEDS_YOU_MAX_AGE_DAYS * 86_400_000).toISOString()
    const appts = await fetchSupabaseAllPages<HealthAppointmentRow>((from, to) =>
      admin
        .from('scheduled_appointments')
        .select('id, status, scheduled_for, duration_minutes, appointment_type, lead_id, opportunity_id, address_text')
        .eq('org_id', orgId)
        .eq('status', 'scheduled')
        .lt('scheduled_for', cutoffIso)
        // Only the recent past is Needs-you material; older ones are counted below and closed out by an owner.
        .gte('scheduled_for', windowStartIso)
        .is('outcome_not_recorded_at', null)
        .order('scheduled_for', { ascending: false })
        .order('id')
        .range(from, to)
    )
    const logged = await loggedCloseAppointmentIds(admin, orgId, appts)
    appointmentHealth = appts
      .filter((a) => !logged.has(a.id))
      .map((a) => ({
        kind: 'appointment' as const,
        appointmentId: a.id,
        scheduledFor: a.scheduled_for,
        appointmentType: a.appointment_type || 'inspection',
        addressText: a.address_text ?? null,
        problems: evaluateAppointmentHealth(a, now),
      }))
      .filter((a) => a.problems.length > 0)
  }

  let hiddenOldAppointments = 0
  if (includeAppointments) {
    const { count } = await admin
      .from('scheduled_appointments')
      .select('id', { count: 'exact', head: true })
      .eq('org_id', orgId)
      .eq('status', 'scheduled')
      .lt('scheduled_for', new Date(now.getTime() - APPOINTMENT_NEEDS_YOU_MAX_AGE_DAYS * 86_400_000).toISOString())
      .is('outcome_not_recorded_at', null)
    hiddenOldAppointments = count ?? 0
  }

  const flaggedJobs = jobHealth.filter((j) => j.problems.length > 0)
  const [payPlans, endedPlans] = await planChecks
  return {
    report: {
      generatedAt: now.toISOString(),
      jobs: flaggedJobs,
      appointments: appointmentHealth,
      hiddenOldAppointments,
      payPlans,
      endedPlans,
      count: flaggedJobs.length + appointmentHealth.length + payPlans.length + (endedPlans.length > 0 ? 1 : 0),
    },
    rows: { trades, payments, changeOrders, invoiceFacts, materialsNeed },
  }
}

/**
 * Payroll's gate. `ok` only when the job is installed and has no problem that
 * blocks pay. Not wired into payroll yet (deliberately — see the status-paths
 * README); payroll calls this when it is.
 */
export async function isJobPayable(
  admin: SupabaseClient,
  jobId: string,
  opts: { orgId?: string; now?: Date } = {}
): Promise<{ ok: boolean; reasons: string[] }> {
  let orgId = opts.orgId
  const { data: job } = await admin
    .from('production_jobs')
    .select('id, org_id, status')
    .eq('id', jobId)
    .maybeSingle()
  if (!job || (orgId && job.org_id !== orgId)) return { ok: false, reasons: ['Job not found.'] }
  orgId = job.org_id as string
  const report = await loadDataHealth(admin, orgId, { jobIds: [jobId], now: opts.now, includeAppointments: false, permits: false })
  const found = report.jobs.find((j) => j.jobId === jobId)
  return payabilityFromProblems({ status: job.status as string }, found?.problems ?? [])
}

/* ------------------------------------------------------------------------ *
 * Display helpers (shared by the dashboard list and the email)
 * ------------------------------------------------------------------------ */

/* ------------------------------------------------------------------------ *
 * Who sees "Needs you" — ONE rule, used by every surface
 * (ops dashboard, morning email, Today home, GET /api/needs-you).
 * ------------------------------------------------------------------------ */

/** owner = money, sale credit, pay plans and ops rows; ops = operational rows only (no dollars); none = nothing at all. */
export type NeedsYouAudience = 'owner' | 'ops' | 'none'

/** Field roles never get "Needs you", whatever else they have been granted. */
const NO_NEEDS_YOU_ROLES = new Set(['setter', 'canvasser', 'setter_manager', 'sales_rep', 'closer', 'rep', 'inside_sales', 'call_center', 'call_center_rep'])

/** Roles that may see the operational view when they also have job-board access. */
const OPS_ROLES = new Set(['operations', 'admin', 'manager', 'sales_manager', 'regional_manager', 'custom'])

/** Operational rows an ops person may see — none of them carries a dollar amount. */
const OPS_VISIBLE_CODES: ReadonlySet<HealthProblemCode> = new Set<HealthProblemCode>([
  'materials_not_ordered',
  'permit_pending',
  'permit_reinspect',
  'permit_result',
  'permit_expiring',
  'crews_done_job_open',
  'crew_past_due',
  'trade_done_no_photos',
  'completed_no_costs', // "missing cost lines" (the row says so without amounts)
  'appointment_no_outcome',
])

export function needsYouAudience(
  viewer: { role?: string | null; is_super_admin?: boolean | null; active?: boolean | null } | null | undefined,
  canJobBoard: boolean
): NeedsYouAudience {
  if (!viewer || viewer.active === false) return 'none'
  if (isOwnerProfile(viewer)) return 'owner'
  const role = String(viewer.role || '').toLowerCase().trim()
  if (NO_NEEDS_YOU_ROLES.has(role)) return 'none'
  // Allow-list, not just a block-list: only roles that run operations can ever get the ops view (a custom role is
  // `custom` and counts only because it was explicitly granted the job board). Any other role string is nothing.
  return canJobBoard && OPS_ROLES.has(role) ? 'ops' : 'none'
}

/** Problems only a person working on that part of the app can fix: not shown while the company does not have it. */
const COST_CODES: ReadonlySet<HealthProblemCode> = new Set<HealthProblemCode>(['completed_no_costs'])
const PAY_CODES: ReadonlySet<HealthProblemCode> = new Set<HealthProblemCode>(['missing_commission_base', 'commission_base_mismatch'])

/**
 * What a company sees of the check, by its features: no "enter the costs" without job costs, nothing about pay plans, commission
 * amounts or held pay without payroll. For SHOWING only: the check itself and payroll's gate (`isJobPayable`) never read it. Pure;
 * everything on = the same report object.
 */
export function healthForFeatures(report: DataHealthReport, features: Pick<OrgFeatures, 'payroll' | 'jobCosts'>): DataHealthReport {
  if (features.payroll && features.jobCosts) return report
  const jobs = report.jobs
    .map((j) => ({
      ...j,
      problems: j.problems
        .filter((p) => (features.jobCosts || !COST_CODES.has(p.code)) && (features.payroll || !PAY_CODES.has(p.code)))
        .map((p) => (features.payroll ? p : { ...p, blocksPay: false })),
    }))
    .filter((j) => j.problems.length > 0)
  const payPlans = features.payroll ? report.payPlans : []
  const endedPlans = features.payroll ? report.endedPlans : []
  return { ...report, jobs, payPlans, endedPlans, count: jobs.length + report.appointments.length + (payPlans?.length ?? 0) + (endedPlans?.length ? 1 : 0) }
}

/**
 * Shapes a full report for who is looking. Pure. 'none' yields null: the caller must not render the box or send the section.
 * 'ops' keeps only OPS_VISIBLE_CODES, drops "holds pay" (a money fact) and pay plans.
 */
export function shapeNeedsYou(report: DataHealthReport, audience: NeedsYouAudience): DataHealthReport | null {
  if (audience === 'none') return null
  if (audience === 'owner') return report
  const keep = (problems: HealthProblem[]) => problems.filter((p) => OPS_VISIBLE_CODES.has(p.code)).map((p) => ({ ...p, blocksPay: false }))
  const jobs = report.jobs.map((j) => ({ ...j, problems: keep(j.problems) })).filter((j) => j.problems.length > 0)
  const appointments = report.appointments.map((a) => ({ ...a, problems: keep(a.problems) })).filter((a) => a.problems.length > 0)
  return { generatedAt: report.generatedAt, jobs, appointments, count: jobs.length + appointments.length }
}

/**
 * "Needs you" for one morning-email recipient. An email has no permission context, so only the `operations` role counts
 * as job-board access here (custom roles fail closed); an address with no matching user gets nothing.
 */
export function needsYouForEmailRecipient(
  report: DataHealthReport,
  viewer: { role?: string | null; is_super_admin?: boolean | null; active?: boolean | null } | null | undefined
): DataHealthReport | null {
  return shapeNeedsYou(report, needsYouAudience(viewer, viewer?.role === 'operations'))
}

/** Seam so the role matrix can be tested through the real API route without a database. */
export const dataHealthDeps = {
  load: (admin: SupabaseClient, orgId: string): Promise<DataHealthReport> => loadDataHealth(admin, orgId),
  features: (admin: SupabaseClient, orgId: string): Promise<Pick<OrgFeatures, 'payroll' | 'jobCosts'>> => loadOrgFeatures(admin, orgId),
}

/**
 * The only way to LOAD "Needs you" for a person: decides the audience first and does not even run the check for 'none'
 * (so nothing is computed, logged or returned for a setter or closer).
 */
export async function loadNeedsYouForViewer(
  admin: SupabaseClient,
  orgId: string,
  viewer: { role?: string | null; is_super_admin?: boolean | null; active?: boolean | null } | null | undefined,
  canJobBoard: boolean
): Promise<{ audience: NeedsYouAudience; report: DataHealthReport | null }> {
  const audience = needsYouAudience(viewer, canJobBoard)
  if (audience === 'none') return { audience, report: null }
  const [report, features] = await Promise.all([dataHealthDeps.load(admin, orgId), dataHealthDeps.features(admin, orgId)])
  return { audience, report: shapeNeedsYou(healthForFeatures(report, features), audience) }
}
