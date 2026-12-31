import type { SupabaseClient } from '@supabase/supabase-js'
import type { CompPlanForCalc } from '@/lib/calculate-commission-from-plan'
import { buildCommissionPayrollSnapshot } from '@/lib/commission-payroll'
import { collectionInvoiceFields, loadJobInvoiceFacts } from './job-invoice-tax'
import { evaluateJobCollection, sumCollectedCents } from '@/lib/job-collection'
import { formatDate } from '@/lib/format'
import { roundMoney } from '@/lib/money'
import { cutoffYmd } from '@/lib/payroll-week-schedule'
import { mapLimit } from '@/lib/map-limit'
import { fetchSupabaseAllPages, oneRowPerId, selectIn } from '@/lib/supabase-fetch-all-pages'
import { PLAN_READ_CONCURRENCY, planOnDay, type PlanDayCache } from '@/lib/payroll-hours'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { loadJobCostLedger } from '@/lib/job-cost-ledger'
import {
  buildAdditiveParticipantsForJob,
  loadDerivedCommissionContext,
  resolveDerivedCommissionRatesForSaleDate,
} from '@/lib/job-derived-commission-lines'
import {
  buildMonthlyTierMetricMaps,
  collectParticipants,
  isTestAccountUser,
  computeRawCommissionForParticipant,
  loadAdditiveParticipantsByJob,
  loadProducerCommissionOverrides,
  monthKeyFromSaleDate,
  periodSitsAndCloseRateForParticipant,
  poolKey,
  producerOverrideKey,
  producerStorageRoleForParticipant,
  resolveAdditiveParticipantAmount,
  resolveProducerOverrideAmount,
  scaleCommissionsToPool,
  type PayrollParticipant,
} from '@/lib/payroll-export'

type PeriodRow = {
  id: string
  cutoff_at: string
  scheduled_pay_date: string
  status: string
}

type JobRow = {
  /** Sales tax billed on the job's invoices (lib/job-invoice-tax.ts); owed on top of sale_amount. */
  invoice_tax_cents?: number | null
  /** A time & materials job's invoiced total (tax included) = what it owes (lib/job-invoice-tax.ts); null = fixed price. */
  tm_invoiced_cents?: number | null
  /** A time & materials job still being billed (draft invoice / clocked days not approved): not paid yet. */
  tm_pending?: boolean | null
  id: string
  job_number: string
  status: string
  sale_date: string | null
  sale_amount: number | null
  commission_comp_base: number | null
  commission_pre_tax_subtotal: number | null
  dealer_fee_amount: number | null
  salesperson_id: string | null
  project_id: string | null
  completed_at: string | null
  allow_close_with_balance: boolean | null
  close_balance_by?: string | null
  close_balance_at?: string | null
}

type JobStateRow = {
  job_id: string
  install_completed_at: string | null
  fully_funded_at: string | null
  costs_ready_at: string | null
}

type PaymentRow = {
  job_id: string
  amount_cents: number
  funding_status: string
  paid_at: string | null
  created_at: string
}

type CostRow = {
  job_id: string
  amount: number
  approved: boolean
  deduct_from_commission_base: boolean
  created_at: string
  updated_at: string
}

/** The order one read of the jobs gives; a list read in parts is put back in it. */
const bySaleDateThenId = (a: JobRow, b: JobRow) => (a.sale_date! < b.sale_date! ? -1 : a.sale_date! > b.sale_date! ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

function latestIso(values: Array<string | null | undefined>): string | null {
  const valid = values
    .filter((v): v is string => Boolean(v) && Number.isFinite(new Date(v as string).getTime()))
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())
  return valid[0] ?? null
}

function paidAtIso(payment: PaymentRow): string {
  // paid_at is a DATE in the current schema. created_at supplies the actual
  // recorded timestamp and avoids moving a cleared payment after a cutoff.
  return payment.created_at || `${payment.paid_at}T00:00:00.000Z`
}

export function derivePayrollEligibility(input: {
  job: JobRow
  state?: JobStateRow
  payments: PaymentRow[]
  costs: CostRow[]
}): { eligibleAt: string | null; reason: string | null; deductibleCosts: number; installAt?: string; fundedAt?: string; costsAt?: string } {
  const installAt = input.state?.install_completed_at || input.job.completed_at
  if (!installAt && input.job.status !== 'complete' && input.job.status !== 'collected') {
    return { eligibleAt: null, reason: 'not_installed', deductibleCosts: 0 }
  }

  const cleared = input.payments.filter((p) => p.funding_status === 'cleared')
  // One "paid in full" rule (lib/job-collection.ts): payments within $0.05, or a super
  // admin forced it with a reason. A job with no sale amount is not paid — it is broken.
  const collection = evaluateJobCollection({
    saleAmount: input.job.sale_amount,
    invoiceTaxCents: input.job.invoice_tax_cents,
    timeAndMaterialsInvoicedCents: input.job.tm_invoiced_cents ?? null,
    timeAndMaterialsPending: input.job.tm_pending ?? null,
    payments: input.payments,
    allowCloseWithBalance: input.job.allow_close_with_balance,
    closeBalanceBy: input.job.close_balance_by,
  })
  if (!collection.paidInFull) return { eligibleAt: null, reason: 'not_funded', deductibleCosts: 0 }

  const blockingCosts = input.costs.filter(
    (line) => line.deduct_from_commission_base && !line.approved
  )
  if (blockingCosts.length > 0) {
    return { eligibleAt: null, reason: 'missing_costs', deductibleCosts: 0 }
  }

  const fundedAt =
    input.state?.fully_funded_at ||
    latestIso(cleared.map(paidAtIso)) ||
    (collection.forcedPaidInFull ? input.job.close_balance_at || installAt : null)
  const costsAt =
    input.state?.costs_ready_at ||
    latestIso(input.costs.filter((c) => c.approved).map((c) => c.updated_at || c.created_at)) ||
    installAt

  if (!installAt || !fundedAt || !costsAt) {
    return { eligibleAt: null, reason: 'missing_eligibility_timestamp', deductibleCosts: 0 }
  }

  const eligibleAt = latestIso([installAt, fundedAt, costsAt])
  const deductibleCosts = roundMoney(
    input.costs
      .filter((line) => line.approved && line.deduct_from_commission_base)
      .reduce((sum, line) => sum + (Number(line.amount) || 0), 0)
  )
  return { eligibleAt, reason: null, deductibleCosts, installAt, fundedAt, costsAt }
}

/**
 * Does a finished job pay THIS week? Its install, money and costs all landed by the cutoff — or, when the company has a late-money
 * window (lib/payroll-week-schedule lateFunding, e.g. "financed money in by Wednesday 11:59 PM still pays Friday"), the install
 * and costs landed by the cutoff and the money landed by the end of that window (and has actually landed: never later than `now`). Pure.
 */
export function paysThisWeek(
  e: { eligibleAt: string; installAt?: string; fundedAt?: string; costsAt?: string },
  cutoffAt: string,
  lateFundingUntil: string | null | undefined,
  now: Date
): boolean {
  const cutoff = new Date(cutoffAt).getTime()
  if (new Date(e.eligibleAt).getTime() <= cutoff) return true
  if (!lateFundingUntil || !e.installAt || !e.fundedAt || !e.costsAt) return false
  const until = Math.min(new Date(lateFundingUntil).getTime(), now.getTime())
  return new Date(e.installAt).getTime() <= cutoff && new Date(e.costsAt).getTime() <= cutoff && new Date(e.fundedAt).getTime() <= until
}

function monthBounds(jobs: JobRow[], fallbackDate: string): { from: string; to: string } {
  const months = jobs
    .map((j) => j.sale_date?.slice(0, 7))
    .filter((v): v is string => Boolean(v))
    .sort()
  const first = months[0] || fallbackDate.slice(0, 7)
  const last = months[months.length - 1] || fallbackDate.slice(0, 7)
  const [year, month] = last.split('-').map(Number)
  const lastDay = new Date(year, month, 0).getDate()
  return { from: `${first}-01`, to: `${last}-${String(lastDay).padStart(2, '0')}` }
}

export type PlannedPayoutRow = {
  org_id: string
  payroll_period_id: string
  job_id: string
  user_id: string
  participant_role: string
  gross_amount: number
  net_amount: number
  chargeback_applied_amount: number
  comp_plan_snapshot: Record<string, unknown>
}

export type PlannedJob = {
  job: JobRow
  eligibleAt: string
  /** The three dates eligibility is the latest of (the late-money rule and the side-by-side need them). */
  eligibility?: { installAt?: string; fundedAt?: string; costsAt?: string }
  rows: PlannedPayoutRow[]
  commissionBase: number
  poolCap: number
  grossTotal: number
  netTotal: number
  /** Everything the job snapshot upsert needs except `payroll_period_snapshot_id` (known only when persisting). */
  snapshotRow: Record<string, unknown>
  /** The job_payroll_state upsert for this job (without period-specific pointers). */
  stateRow: Record<string, unknown>
}

/** A job that is not payable THIS period yet, with what it would pay (computed by the same engine) and why it waits. */
export type WaitingJob = {
  job: JobRow
  reason: string
  /** Plain-English reason shown to office and reps. */
  reasonText: string
  /** `reason`, with 'not_funded' split by what is missing (waitingReason): screens mark from this, never from the words. */
  reasonCode: string
  collectedCents: number
  /** Estimated lines, same math as an approved run; empty when the engine could not price the job. */
  rows: PlannedPayoutRow[]
}

export type PayrollPlan = {
  period: PeriodRow
  /** Jobs that WILL be paid if this period is approved now. */
  jobs: PlannedJob[]
  /** Jobs that wait (only filled with includeWaiting). */
  waiting: WaitingJob[]
  /** Count of jobs that passed eligibility (before any pricing skip) — what the legacy result called eligibleJobs. */
  eligibleJobs: number
  skippedJobs: Array<{ jobId: string; reason: string }>
  selfGenSetterConflictJobIds: string[]
}

/** Skip reason: someone credited on the job has no pay plan on its sale date, so the whole job waits. */
export const NO_PAY_PLAN_ON_SALE_DATE = 'no_pay_plan_on_sale_date'

/** "Nathan Hall has no pay plan on Sep 3, 2026" (names read company-scoped). */
async function noPayPlanText(supabase: SupabaseClient, orgId: string, userIds: string[], saleDate: string): Promise<string> {
  const { data } = await supabase.from('users').select('id, full_name').eq('org_id', orgId).in('id', userIds)
  const nameById = new Map((data || []).map((u) => [u.id as string, (u.full_name as string) || 'Someone']))
  const names = userIds.map((id) => nameById.get(id) ?? 'Someone')
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `${who} ${names.length === 1 ? 'has' : 'have'} no pay plan on ${formatDate(saleDate.slice(0, 10))}`
}

const WAITING_TEXT: Record<string, string> = {
  not_installed: 'Install not marked complete',
  missing_costs: 'Office is reviewing a cost on this job',
  missing_commission_base: 'Price info missing — the office is fixing it',
  after_cutoff: "Finished after this week's cutoff — pays next week",
  missing_eligibility_timestamp: 'Waiting on a date the office has to fill in',
  missing_participants: 'Nobody is credited on this job yet',
  no_resolvable_participant_plans: 'The people on this job have no pay plan yet',
  [NO_PAY_PLAN_ON_SALE_DATE]: 'Someone on this job has no pay plan on its sale date',
}

/** Why a job waits, as a code and in words. */
export function waitingReason(reason: string, collectedCents: number, saleAmount: number | null, invoiceTaxCents?: number | null, tmInvoicedCents?: number | null, tmPending?: boolean | null): { code: string; text: string } {
  if (reason === 'not_funded') {
    // What the customer owes — the one rule's requiredCents (lib/job-collection.ts): sale + invoice tax, or for a time &
    // materials job what it was invoiced.
    const c = evaluateJobCollection({ saleAmount, invoiceTaxCents, timeAndMaterialsInvoicedCents: tmInvoicedCents ?? null, timeAndMaterialsPending: tmPending ?? null, collectedCents })
    if (c.waitingOnBilling) return { code: 'billing', text: 'Hours or lot work still being billed (a draft invoice, clocked days not billed yet, or lot work not invoiced)' }
    const sale = c.missingSaleAmount ? 0 : c.requiredCents
    if (tmInvoicedCents != null && sale === 0) return { code: 'nothing_invoiced', text: 'Nothing invoiced yet' }
    const owed = Math.max(0, sale - collectedCents) / 100
    const fmt = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
    return sale > 0 ? { code: 'owes', text: `Customer still owes ${fmt(owed)} of ${fmt(sale / 100)}` } : { code: 'no_sale_amount', text: 'No sale amount on file' }
  }
  return { code: reason, text: WAITING_TEXT[reason] ?? 'Not payable yet' }
}

export const waitingReasonText = (...args: Parameters<typeof waitingReason>): string => waitingReason(...args).text

function waitingWhy(reason: string, collectedCents: number, job: JobRow) {
  const why = waitingReason(reason, collectedCents, job.sale_amount, job.invoice_tax_cents, job.tm_invoiced_cents, job.tm_pending)
  return { reasonText: why.text, reasonCode: why.code }
}

/**
 * Reads two weeks planned side by side in ONE request have in common (My pay plans the ended and the running week). Make a fresh one
 * per request with `newPlanReads()` and never keep it: the next request must see today's data.
 */
export type PlanReads = { plans: PlanDayCache; shared: Map<string, Promise<unknown>> }
export const newPlanReads = (): PlanReads => ({ plans: new Map(), shared: new Map() })

function readOnce<T>(reads: PlanReads, key: string, load: () => Promise<T>): Promise<T> {
  const hit = reads.shared.get(key) as Promise<T> | undefined
  if (hit) return hit
  const read = load()
  reads.shared.set(key, read)
  return read
}

/**
 * THE payroll calculation, with no writes. Everything "what will this period pay" shows (the Pay-this-week preview) and
 * everything Approve writes comes from this one function: `payroll_commit_week` (via lockPayrollPeriod) persists exactly this plan, so a
 * preview cannot drift from what is paid. Eligible jobs → `jobs`; with `includeWaiting`, every other job sold on/before
 * the cutoff is priced by the same code and returned in `waiting` with its reason.
 */
export async function planPayrollPeriod(
  supabase: SupabaseClient,
  input: {
    orgId: string
    periodId: string
    onlyJobIds?: string[]
    includeWaiting?: boolean
    /** The company's time zone (the cutoff's calendar date). Unset = the original Eastern date. */
    timeZone?: string
    /** The company's late-money window for this week (PayWeekPeriod.lateFundingUntil). */
    lateFundingUntil?: string | null
    now?: Date
    /** The week, when the caller has just read it in this same request (skips reading it again). */
    period?: PeriodRow
    /** Shared with another plan of the same request (`newPlanReads`). */
    reads?: PlanReads
    /**
     * Dry run of a week that does not exist (the side-by-side, lib/payroll-simulate-week.ts): plan against this period instead of
     * reading one, and include jobs settled outside the CRM. Never used by the Pay screen or Approve.
     */
    simulate?: { period: { id: string; cutoff_at: string; scheduled_pay_date: string }; includeSettledExternally: boolean }
  }
): Promise<PayrollPlan> {
  const { orgId, periodId } = input
  const zone = { timeZone: input.timeZone || DEFAULT_TIMEZONE }
  const now = input.now ?? new Date()
  const reads = input.reads ?? newPlanReads()
  const { data: periodData, error: periodError } = input.simulate
    ? { data: { ...input.simulate.period, status: 'open' }, error: null }
    : input.period
    ? { data: input.period, error: null }
    : await supabase
        .from('payroll_periods')
        .select('id, cutoff_at, scheduled_pay_date, status')
        .eq('id', periodId)
        .eq('org_id', orgId)
        .maybeSingle()
  if (periodError || !periodData) throw periodError || new Error('Payroll period not found')
  const period = periodData as PeriodRow
  if (period.status === 'paid' || period.status === 'cancelled') {
    throw new Error(`Cannot materialize a ${period.status} payroll period`)
  }

  const emptyPlan = (skippedJobs: PayrollPlan['skippedJobs'] = [], eligibleJobs = 0): PayrollPlan => ({
    period,
    jobs: [],
    waiting: [],
    eligibleJobs,
    skippedJobs,
    selfGenSetterConflictJobIds: [],
  })

  const statuses = input.includeWaiting
    ? ['sold', 'materials', 'scheduled', 'in_progress', 'complete', 'collected']
    : ['complete', 'collected']
  /** `ids` null = every job of the company. */
  const jobsPage = (ids: string[] | null, from: number, to: number) => {
    let q = supabase
      .from('production_jobs')
      .select(
        'id, job_number, status, sale_date, sale_amount, commission_comp_base, commission_pre_tax_subtotal, dealer_fee_amount, salesperson_id, project_id, completed_at, allow_close_with_balance, close_balance_by, close_balance_at'
      )
      .eq('org_id', orgId)
      .not('sale_date', 'is', null)
      .lte('sale_date', cutoffYmd(period.cutoff_at, zone))
      .in('status', statuses)
    // Settled outside the CRM before cutover: never planned, previewed, waiting or paid (and the double-pay checks never see them).
    // (The side-by-side dry run alone looks at them — they are exactly what was paid outside.)
    if (!input.simulate?.includeSettledExternally) q = q.is('payroll_settled_externally_at', null)
    if (ids) q = q.in('id', ids) // id-list-ok: read through selectIn below
    // Deterministic: the once-per-month flat bonus lands on the same job in the preview and in Approve.
    return q.order('sale_date', { ascending: true }).order('id', { ascending: true }).range(from, to)
  }
  // One row per job: a job edited between two pages must not be paid twice.
  const candidateJobs = oneRowPerId(input.onlyJobIds?.length
    ? (await selectIn<JobRow>(Array.from(new Set(input.onlyJobIds)), (ids, from, to) => jobsPage(ids, from, to))).sort(bySaleDateThenId)
    : await fetchSupabaseAllPages<JobRow>((from, to) => jobsPage(null, from, to)))
  const jobIds = candidateJobs.map((j) => j.id)
  if (jobIds.length === 0) return emptyPlan()

  const [
    invoiceTaxByJob,
    existingSnapshots,
    stateData,
    paymentData,
    costData,
    periodLineData,
  ] = await Promise.all([
    // Invoice sales tax is owed on top of sale_amount (lib/job-invoice-tax.ts); 0 for jobs without it.
    loadJobInvoiceFacts(supabase, jobIds),
    selectIn<{ id: string; job_id: string; payroll_period_id: string }>(jobIds, (ids, from, to) =>
      supabase.from('payroll_job_snapshots').select('id, job_id, payroll_period_id').eq('org_id', orgId).in('job_id', ids).order('id').range(from, to)),
    // One row per job (its key is the job).
    selectIn<JobStateRow>(jobIds, (ids) =>
      supabase
        .from('job_payroll_state')
        .select('job_id, install_completed_at, fully_funded_at, costs_ready_at')
        .eq('org_id', orgId)
        .in('job_id', ids)),
    selectIn<PaymentRow>(jobIds, (ids, from, to) =>
      // org-scope-ok: the job ids were read for this company just above; older payments have no org_id
      supabase.from('job_payments').select('job_id, amount_cents, funding_status, paid_at, created_at').in('job_id', ids).order('id').range(from, to)),
    // The one cost ledger reader (lib/job-cost-ledger.ts): live lines only, so an archived
    // duplicate (26-0013's two $918 lending-fee lines) no longer counts or blocks.
    loadJobCostLedger(supabase, orgId, jobIds).then((ledger) => Array.from(ledger.values()).flatMap((entry) => entry.lines)),
    selectIn<{ payroll_job_snapshot_id: string }>(jobIds, (ids, from, to) =>
      supabase.from('payroll_payout_lines').select('payroll_job_snapshot_id').eq('org_id', orgId).eq('payroll_period_id', periodId).in('job_id', ids).order('id').range(from, to)),
  ])
  for (const job of candidateJobs) {
    job.invoice_tax_cents = invoiceTaxByJob.get(job.id)?.taxCents ?? 0
    job.tm_invoiced_cents = collectionInvoiceFields(invoiceTaxByJob.get(job.id)).timeAndMaterialsInvoicedCents
    job.tm_pending = collectionInvoiceFields(invoiceTaxByJob.get(job.id)).timeAndMaterialsPending
  }

  // A job counts as paid if it has a snapshot in ANOTHER period, or one in THIS period
  // that has payout lines. A lineless snapshot in this period is debris from a failed
  // write (nothing was paid), so the job is retried; the same-period upsert below
  // reuses that snapshot row.
  const snapshotIdsWithLinesHere = new Set(
    periodLineData.map((r) => r.payroll_job_snapshot_id)
  )
  const alreadySnapshotted = new Set(
    existingSnapshots
      .filter((r) => r.payroll_period_id !== periodId || snapshotIdsWithLinesHere.has(r.id))
      .map((r) => r.job_id)
  )
  const stateByJob = new Map(stateData.map((r) => [r.job_id, r]))
  const paymentsByJob = new Map<string, PaymentRow[]>()
  for (const row of paymentData) {
    paymentsByJob.set(row.job_id, [...(paymentsByJob.get(row.job_id) || []), row])
  }
  const costsByJob = new Map<string, CostRow[]>()
  for (const row of costData as CostRow[]) {
    costsByJob.set(row.job_id, [...(costsByJob.get(row.job_id) || []), row])
  }

  const skippedJobs: PayrollPlan['skippedJobs'] = []
  const waitingItems: Array<{ job: JobRow; reason: string }> = []
  const eligible = candidateJobs.flatMap((job) => {
    // Only a finished job (complete / collected) can ever be paid. Open jobs are loaded for the preview's Waiting list
    // only; a reopened job that still has an install date must not count as payable here.
    if (job.status !== 'complete' && job.status !== 'collected') {
      waitingItems.push({ job, reason: 'not_installed' })
      return []
    }
    if (alreadySnapshotted.has(job.id)) {
      skippedJobs.push({ jobId: job.id, reason: 'already_snapshotted' })
      return []
    }
    const result = derivePayrollEligibility({
      job,
      state: stateByJob.get(job.id),
      payments: paymentsByJob.get(job.id) || [],
      costs: costsByJob.get(job.id) || [],
    })
    if (result.reason || !result.eligibleAt) {
      const reason = result.reason || 'not_eligible'
      skippedJobs.push({ jobId: job.id, reason })
      waitingItems.push({ job, reason })
      return []
    }
    if (!paysThisWeek(result as { eligibleAt: string }, period.cutoff_at, input.lateFundingUntil, now)) {
      skippedJobs.push({ jobId: job.id, reason: 'after_cutoff' })
      waitingItems.push({ job, reason: 'after_cutoff' })
      return []
    }
    return [{ job, eligibleAt: result.eligibleAt, deductibleCosts: result.deductibleCosts, eligibility: { installAt: result.installAt, fundedAt: result.fundedAt, costsAt: result.costsAt } }]
  })

  const waitingToPrice = input.includeWaiting ? waitingItems : []
  if (eligible.length === 0 && waitingToPrice.length === 0) return emptyPlan(skippedJobs)

  const pricedJobs = [...eligible.map((e) => e.job), ...waitingToPrice.map((w) => w.job)]
  /** Who sold and set each job, then the derived-line context for those deals. */
  const loadCredit = async () => {
    const projectIds = Array.from(
      new Set(pricedJobs.map((j) => j.project_id).filter((v): v is string => Boolean(v)))
    )
    const projects = await selectIn<{ id: string; opportunity_id: string | null }>(projectIds, (ids) =>
      supabase.from('projects').select('id, opportunity_id').eq('org_id', orgId).in('id', ids))
    const opportunityIds = Array.from(
      new Set(projects.map((p) => p.opportunity_id).filter((v): v is string => Boolean(v)))
    )
    const opportunities = await selectIn<{ id: string; owner_user_id: string | null; setter_user_id: string | null }>(opportunityIds, (ids) =>
      supabase.from('opportunities').select('id, owner_user_id, setter_user_id').eq('org_id', orgId).in('id', ids))
    // Everything the derived lines need (inspection, manager override, self-gen),
    // loaded once for the whole period rather than per job. Each rate defaults to 0 = off,
    // and a rate of 0 skips its lookup entirely.
    const derivedContext = await readOnce(reads, `derived:${[...opportunityIds].sort().join()}`, () => loadDerivedCommissionContext(supabase, { orgId, opportunityIds }))
    return { projects, opportunities, derivedContext }
  }

  const pricedJobIds = pricedJobs.map((j) => j.id)
  const bounds = monthBounds(pricedJobs, period.cutoff_at)
  // None of these needs another's answer, so they are read together. Pricing below stays one job at a time, in order.
  const [{ projects, opportunities, derivedContext }, producerOverrides, explicitAdditiveByJob, tierMetrics] = await Promise.all([
    loadCredit(),
    // Per-job overrides that REPLACE a producer's comp-plan commission (see
    // loadProducerCommissionOverrides). Batched for the whole period rather than
    // re-queried per participant.
    loadProducerCommissionOverrides(supabase, orgId, pricedJobIds),
    loadAdditiveParticipantsByJob(supabase, orgId, pricedJobIds),
    readOnce(reads, `tiers:${bounds.from}:${bounds.to}`, () => buildMonthlyTierMetricMaps(supabase, orgId, bounds.from, bounds.to)),
  ])
  const oppById = new Map(opportunities.map((o) => [o.id, o]))
  const oppByProjectId = new Map<string, { owner_user_id?: string | null; setter_user_id?: string | null } | null>()
  const oppIdByProjectId = new Map<string, string>()
  for (const project of projects) {
    oppByProjectId.set(
      project.id as string,
      project.opportunity_id ? oppById.get(project.opportunity_id as string) || null : null
    )
    if (project.opportunity_id) {
      oppIdByProjectId.set(project.id as string, project.opportunity_id as string)
    }
  }
  const selfGenSetterConflictJobIds: string[] = []

  const saleDateOf = (job: JobRow) => job.sale_date || cutoffYmd(period.cutoff_at, zone)
  const opportunityOf = (job: JobRow) => (job.project_id ? oppByProjectId.get(job.project_id) || null : null)
  const overrideFor = (job: JobRow, participant: PayrollParticipant, compBase: number) =>
    resolveProducerOverrideAmount(
      producerOverrides.get(producerOverrideKey(job.id, participant.userId, producerStorageRoleForParticipant(participant.role))),
      compBase
    )

  // Every plan the pricing below asks for, read side by side (each person and sale date once).
  const planAsks = new Map<string, { userId: string; saleDate: string }>()
  for (const job of pricedJobs) {
    const snapshot = buildCommissionPayrollSnapshot(job)
    if (!snapshot.compBase || snapshot.compBase <= 0 || snapshot.poolCap == null) continue
    for (const participant of collectParticipants(job, opportunityOf(job))) {
      if (overrideFor(job, participant, snapshot.compBase)) continue
      planAsks.set(`${participant.userId}|${saleDateOf(job)}`, { userId: participant.userId, saleDate: saleDateOf(job) })
    }
  }
  await mapLimit(Array.from(planAsks.values()), PLAN_READ_CONCURRENCY, (ask) => planOnDay(supabase, ask.userId, orgId, ask.saleDate, reads.plans))

  const flatBonusApplied = new Set<string>()

  /** Prices one job: its payout rows (or why it can't be priced). The ONLY place a job's lines are computed. */
  const priceJob = async (
    job: JobRow
  ): Promise<
    | { skip: string; selfGenSetterConflict?: boolean; detail?: string }
    | {
        rows: PlannedPayoutRow[]
        payrollSnapshot: ReturnType<typeof buildCommissionPayrollSnapshot>
        meta: Map<string, { role: string; plan: CompPlanForCalc; calc: ReturnType<typeof computeRawCommissionForParticipant>; flatBonus: number }>
        selfGenSetterConflict: boolean
      }
  > => {
    const payrollSnapshot = buildCommissionPayrollSnapshot(job)
    if (!payrollSnapshot.compBase || payrollSnapshot.compBase <= 0 || payrollSnapshot.poolCap == null) {
      return { skip: 'missing_commission_base' }
    }
    const opportunity = opportunityOf(job)
    const participants = collectParticipants(job, opportunity)
    if (participants.length === 0) return { skip: 'missing_participants' }

    const rawByUser = new Map<string, number>()
    const meta = new Map<
      string,
      { role: string; plan: CompPlanForCalc; calc: ReturnType<typeof computeRawCommissionForParticipant>; flatBonus: number }
    >()
    const saleDate = saleDateOf(job)
    const monthKey = monthKeyFromSaleDate(job.sale_date)

    // Producers whose pay on THIS job was overridden by an admin. Their comp plan is
    // not consulted at all — the override is the whole answer — so they are collected
    // here and written as their own rows below, keeping `meta` (which snapshots a
    // resolved plan) untouched.
    const missingPlanUserIds: string[] = []
    /** Monthly flat-bonus slots this job took; given back if the job is held, so the bonus can land on another job. */
    const bonusKeysThisJob: string[] = []
    const overriddenProducers: Array<{
      participant: PayrollParticipant
      resolved: { amount: number; basis: 'flat' | 'percent' }
    }> = []

    for (const participant of participants) {
      // A test account earns nothing: no plan line, and no per-job override can create one either.
      if (await isTestAccountUser(supabase, participant.userId, orgId)) continue
      const overrideResolved = overrideFor(job, participant, payrollSnapshot.compBase)
      if (overrideResolved) {
        overriddenProducers.push({ participant, resolved: overrideResolved })
        rawByUser.set(poolKey(participant.userId, participant.role), overrideResolved.amount)
        // Deliberately skips the comp plan AND the monthly flat-bonus bookkeeping:
        // an overridden line carries no plan-derived bonus, and the once-per-month
        // flat bonus slot stays unconsumed so it can still land on another job.
        continue
      }

      const assignment = await planOnDay(supabase, participant.userId, orgId, saleDate, reads.plans)
      const plan = assignment?.comp_plans as unknown as CompPlanForCalc | null
      // Credited on the sale but no pay plan on the SALE date: hold the whole job. Paying the others now would snapshot the job
      // and this person's line could never be added later (a snapshotted job is never re-planned).
      if (!plan) {
        missingPlanUserIds.push(participant.userId)
        continue
      }
      const metrics = periodSitsAndCloseRateForParticipant({
        userId: participant.userId,
        monthKey,
        participantRole: participant.role,
        sitsBySetterMonth: tierMetrics.sitsBySetterMonth,
        sitsByOwnerMonth: tierMetrics.sitsByOwnerMonth,
        salesByOwnerMonth: tierMetrics.salesByOwnerMonth,
      })
      const calc = computeRawCommissionForParticipant({
        plan,
        commissionableAmount: payrollSnapshot.compBase,
        periodSits: metrics.periodSits,
        periodClosingRatePct: metrics.periodClosingRatePct,
        overridePercentage: assignment?.override_percentage ?? null,
      })
      if (calc.unsupported) continue
      const bonusKey = `${participant.userId}|${monthKey || ''}`
      const flatBonus =
        calc.volumeBonusFlat > 0 && !flatBonusApplied.has(bonusKey) ? calc.volumeBonusFlat : 0
      if (flatBonus > 0) {
        flatBonusApplied.add(bonusKey)
        bonusKeysThisJob.push(bonusKey)
      }
      meta.set(participant.userId, { role: participant.role, plan, calc, flatBonus })
      // Per-COMPONENT pool-cap rule: a hybrid plan's per-sale percentage / $-per-job
      // amount counts inside the cap; its hourly and per-unit dollars never reach
      // calc.totalAmount at all. See lib/calculate-commission-from-plan.ts.
      rawByUser.set(
        poolKey(participant.userId, participant.role),
        calc.countsTowardPoolCap ? calc.totalAmount : 0
      )
    }

    if (missingPlanUserIds.length > 0) {
      for (const key of bonusKeysThisJob) flatBonusApplied.delete(key)
      return { skip: NO_PAY_PLAN_ON_SALE_DATE, detail: await noPayPlanText(supabase, orgId, missingPlanUserIds, saleDate) }
    }

    // Additive per-job participants (inspector, manager overrides). These count
    // INSIDE the commission pool: they enter rawByUser before scaling, so if a job's
    // total sales pay would exceed the pool cap, every line — inspection included —
    // scales down together. Keyed by user+role so one person who both closes and
    // inspects a job keeps two independently-scaled lines.
    const explicitAdditive = explicitAdditiveByJob.get(job.id) ?? []
    const jobOpportunityId = job.project_id ? oppIdByProjectId.get(job.project_id) ?? null : null
    const derived = buildAdditiveParticipantsForJob({
      explicit: explicitAdditive,
      context: derivedContext,
      opportunityId: jobOpportunityId,
      setterUserId: opportunity?.setter_user_id ?? null,
      salespersonId: job.salesperson_id ?? null,
      opportunityOwnerUserId: opportunity?.owner_user_id ?? null,
      saleDate: job.sale_date ?? null,
    })
    // Test accounts get no additive (inspection / self-gen / manager) credit either, explicit or derived.
    const additiveParticipants: typeof derived.participants = []
    for (const participant of derived.participants) {
      if (!(await isTestAccountUser(supabase, participant.userId, orgId))) additiveParticipants.push(participant)
    }
    // Captured as a local const: the guard above proves compBase is a positive
    // number, but TypeScript drops property narrowing inside the closures below.
    const additiveCommissionBase = payrollSnapshot.compBase
    const additivePayable = additiveParticipants.flatMap((participant) => {
      const resolved = resolveAdditiveParticipantAmount(participant, additiveCommissionBase)
      // A row with neither an override amount nor a percent pays nothing; skip it
      // rather than writing a $0 payout line.
      if (resolved.basis === 'none' || resolved.amount === 0) return []
      return [{ participant, resolved }]
    })
    for (const { participant, resolved } of additivePayable) {
      rawByUser.set(poolKey(participant.userId, participant.role), resolved.amount)
    }

    const scaled = scaleCommissionsToPool(rawByUser, payrollSnapshot.poolCap)
    const payoutRows: PlannedPayoutRow[] = Array.from(meta.entries()).map(([userId, value]) => {
      const key = poolKey(userId, value.role)
      const gross = roundMoney((rawByUser.get(key) || 0) + value.flatBonus)
      const net = roundMoney((scaled.scaled.get(key) || 0) + value.flatBonus)
      return {
        org_id: orgId,
        payroll_period_id: periodId,
        job_id: job.id,
        user_id: userId,
        participant_role: value.role,
        gross_amount: gross,
        net_amount: net,
        chargeback_applied_amount: 0,
        comp_plan_snapshot: {
          plan: value.plan,
          calculation: value.calc,
          pool_cap_enforced: scaled.enforced,
        },
      }
    })
    // Overridden producers keep their ORIGINAL participant role (sales_rep / setter /
    // owner) on the payout line, so statements, pool keys and the retry-dedupe key
    // read exactly as they would without an override — only the amount changes. A
    // deliberate $0 still writes a line: "paid nothing on this deal" is an auditable
    // fact, and silently dropping it would look identical to a bug.
    const producerOverrideRows: PlannedPayoutRow[] = overriddenProducers.map(({ participant, resolved }) => {
      const key = poolKey(participant.userId, participant.role)
      return {
        org_id: orgId,
        payroll_period_id: periodId,
        job_id: job.id,
        user_id: participant.userId,
        participant_role: participant.role,
        gross_amount: resolved.amount,
        net_amount: roundMoney(scaled.scaled.get(key) ?? resolved.amount),
        chargeback_applied_amount: 0,
        comp_plan_snapshot: {
          source: 'deal_commission_roles_producer_override',
          basis: resolved.basis,
          storage_role: producerStorageRoleForParticipant(participant.role),
          commission_base: payrollSnapshot.compBase,
          pool_cap_enforced: scaled.enforced,
          note: 'Comp plan bypassed: an explicit per-job override replaced this line.',
        },
      }
    })

    const additiveRows: PlannedPayoutRow[] = additivePayable.map(({ participant, resolved }) => {
      const key = poolKey(participant.userId, participant.role)
      return {
        org_id: orgId,
        payroll_period_id: periodId,
        job_id: job.id,
        user_id: participant.userId,
        participant_role: participant.role,
        gross_amount: resolved.amount,
        net_amount: roundMoney(scaled.scaled.get(key) ?? resolved.amount),
        chargeback_applied_amount: 0,
        comp_plan_snapshot: {
          source: participant.sourceSnapshot ? 'derived_commission' : 'deal_commission_roles',
          basis: resolved.basis,
          override_amount: participant.overrideAmount,
          override_percent: participant.overridePercent,
          commission_base: payrollSnapshot.compBase,
          pool_cap_enforced: scaled.enforced,
          ...(participant.sourceSnapshot || {}),
        },
      }
    })

    const rows = [...payoutRows, ...producerOverrideRows, ...additiveRows]
    if (rows.length === 0) return { skip: 'no_resolvable_participant_plans', selfGenSetterConflict: derived.selfGenSetterConflict }
    return { rows, payrollSnapshot, meta, selfGenSetterConflict: derived.selfGenSetterConflict }
  }

  const jobs: PlannedJob[] = []
  const waiting: WaitingJob[] = []
  for (const item of eligible) {
    const job = item.job
    const priced = await priceJob(job)
    if ('skip' in priced) {
      skippedJobs.push({ jobId: job.id, reason: priced.skip })
      if (priced.selfGenSetterConflict) selfGenSetterConflictJobIds.push(job.id)
      // An eligible job the engine cannot price still has to show up in the preview, with the reason.
      if (input.includeWaiting) {
        waiting.push({
          job,
          reason: priced.skip,
          ...(priced.detail ? { reasonText: priced.detail, reasonCode: priced.skip } : waitingWhy(priced.skip, sumCollectedCents(paymentsByJob.get(job.id) || []), job)),
          collectedCents: sumCollectedCents(paymentsByJob.get(job.id) || []),
          rows: [],
        })
      }
      continue
    }
    if (priced.selfGenSetterConflict) {
      selfGenSetterConflictJobIds.push(job.id)
      console.warn('planPayrollPeriod: self-gen job also has a setter; 6% line suppressed', {
        orgId,
        periodId,
        jobId: job.id,
        jobNumber: job.job_number,
      })
    }
    const { rows, payrollSnapshot, meta } = priced
    const grossTotal = roundMoney(rows.reduce((sum, row) => sum + row.gross_amount, 0))
    const netTotal = roundMoney(rows.reduce((sum, row) => sum + row.net_amount, 0))
    jobs.push({
      job,
      eligibleAt: item.eligibleAt,
      eligibility: item.eligibility,
      rows,
      commissionBase: payrollSnapshot.compBase as number,
      poolCap: payrollSnapshot.poolCap as number,
      grossTotal,
      netTotal,
      snapshotRow: {
        org_id: orgId,
        payroll_period_id: periodId,
        job_id: job.id,
        contract_total: job.sale_amount,
        signed_change_orders_total: 0,
        commissionable_change_orders_total: 0,
        dealer_fee: job.dealer_fee_amount || 0,
        deductible_costs_total: item.deductibleCosts,
        commission_base: payrollSnapshot.compBase,
        comp_plan_version: Object.fromEntries(
          Array.from(meta.entries()).map(([userId, value]) => [userId, value.plan])
        ),
        participants: rows.map((row) => ({ user_id: row.user_id, role: row.participant_role })),
        gross_payout_total: grossTotal,
        net_payout_total: netTotal,
        pay_date: period.scheduled_pay_date,
        payload: {
          eligible_at: item.eligibleAt,
          commission_source: payrollSnapshot.source,
          pool_cap: payrollSnapshot.poolCap,
          derived_commission_rates: resolveDerivedCommissionRatesForSaleDate(
            derivedContext.rateHistory,
            job.sale_date
          ),
          self_gen_setter_conflict: priced.selfGenSetterConflict,
        },
      },
      stateRow: {
        job_id: job.id,
        org_id: orgId,
        install_completed_at: stateByJob.get(job.id)?.install_completed_at || job.completed_at,
        fully_funded_at:
          stateByJob.get(job.id)?.fully_funded_at ||
          latestIso((paymentsByJob.get(job.id) || []).filter((p) => p.funding_status === 'cleared').map(paidAtIso)),
        costs_ready_at:
          stateByJob.get(job.id)?.costs_ready_at ||
          latestIso((costsByJob.get(job.id) || []).filter((c) => c.approved).map((c) => c.updated_at || c.created_at)) ||
          job.completed_at,
        payroll_eligible_at: item.eligibleAt,
        payroll_cutoff_at: period.cutoff_at,
        scheduled_pay_date: period.scheduled_pay_date,
        current_payroll_period_id: periodId,
      },
    })
  }

  for (const item of waitingToPrice) {
    const priced = await priceJob(item.job)
    const collectedCents = sumCollectedCents(paymentsByJob.get(item.job.id) || [])
    // A job that cannot be priced still waits — with the pricing reason if that is what blocks it. A missing pay plan is shown
    // even before install: it is the one thing the office has to fix ahead of time.
    const planGap = 'skip' in priced && priced.skip === NO_PAY_PLAN_ON_SALE_DATE ? priced.detail ?? null : null
    const reason = planGap ? NO_PAY_PLAN_ON_SALE_DATE : 'skip' in priced && item.reason === 'not_installed' ? item.reason : 'skip' in priced ? priced.skip : item.reason
    waiting.push({
      job: item.job,
      reason,
      ...(planGap ? { reasonText: planGap, reasonCode: reason } : waitingWhy(reason, collectedCents, item.job)),
      collectedCents,
      rows: 'skip' in priced ? [] : priced.rows,
    })
  }

  return {
    period,
    jobs,
    waiting,
    eligibleJobs: eligible.length,
    skippedJobs,
    selfGenSetterConflictJobIds,
  }
}
