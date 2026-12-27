import { alertClass, HUE_CLASS, statusClass, type StatusKey } from './color-code'
import { evaluateJobCollection } from './job-collection'

/**
 * Production job lifecycle status — the one definition.
 *
 * Mirrors the `production_jobs_status_check` CHECK constraint. Before this there
 * were five copies of the union (three of them missing `on_hold`) and four
 * copies of the job → project status mapping, each of which would have shown a
 * cancelled job as "In progress".
 */
export const JOB_STATUSES = [
  'sold',
  'materials',
  'scheduled',
  'in_progress',
  'complete',
  'collected',
  'on_hold',
  'cancelled',
] as const

export type JobStatus = (typeof JOB_STATUSES)[number]

/**
 * A sold job that will never be installed. Written only by
 * `POST /api/ops/jobs/[id]/cancel` (the `cancel_production_job` function), which
 * also voids the sale agreement so it stops counting as a sale everywhere.
 *
 * Any query over `production_jobs` that means "sales" or "work ops has to do"
 * and does not already allowlist statuses must exclude this.
 */
export const CANCELLED_JOB_STATUS = 'cancelled' satisfies JobStatus

/** Statuses that mean the job's work is finished. */
export const FINISHED_JOB_STATUSES: readonly string[] = ['complete', 'collected']

/**
 * Every status of a job that was sold and still stands: all of them except `cancelled` (on hold and collected included).
 * The allowlist for "sales / signed jobs" readers such as the forecast; a new status is counted unless it is the cancelled one.
 */
export const SOLD_JOB_STATUSES: readonly JobStatus[] = JOB_STATUSES.filter((s) => s !== CANCELLED_JOB_STATUS)

/**
 * Why a job was cancelled. Required to cancel, so cancels can be tracked — and
 * credit fails worked again later. Keep in sync with
 * `production_jobs_cancellation_reason_check`.
 */
export const JOB_CANCELLATION_REASONS = {
  credit_fail: 'Credit / financing declined',
  customer_backed_out: 'Customer backed out',
  insurance_denied: 'Insurance claim denied',
  other: 'Other',
} as const

export type JobCancellationReason = keyof typeof JOB_CANCELLATION_REASONS

export function isJobCancellationReason(value: unknown): value is JobCancellationReason {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(JOB_CANCELLATION_REASONS, value)
}

export function jobCancellationReasonLabel(value: string | null | undefined): string {
  return isJobCancellationReason(value) ? JOB_CANCELLATION_REASONS[value] : 'No reason recorded'
}

export type ProjectStatusFromJob = 'in_progress' | 'on_hold' | 'complete' | 'collected' | 'cancelled'

/** The `projects.status` value a job's status implies (the job is the source of truth). */
export function projectStatusForJobStatus(jobStatus: string): ProjectStatusFromJob {
  if (jobStatus === 'collected') return 'collected'
  if (jobStatus === 'complete') return 'complete'
  if (jobStatus === 'on_hold') return 'on_hold'
  if (jobStatus === 'cancelled') return 'cancelled'
  return 'in_progress'
}

/** Lower-case display form of {@link projectStatusForJobStatus} ("on hold"); callers capitalize via CSS. */
export function projectStatusLabelForJobStatus(jobStatus: string): string {
  return projectStatusForJobStatus(jobStatus).replace(/_/g, ' ')
}

/* ------------------------------------------------------------------------ *
 * Display + board helpers
 * ------------------------------------------------------------------------ */

/** Which color-coding status each job status is (lib/color-code.ts owns the colors). */
export const JOB_STATUS_KEY: Record<JobStatus, StatusKey> = {
  sold: 'sold',
  materials: 'materials',
  scheduled: 'scheduled',
  in_progress: 'in_progress',
  complete: 'done',
  collected: 'paid',
  on_hold: 'on_hold',
  cancelled: 'cancelled',
}

const JOB_LABELS: Record<JobStatus, string> = {
  sold: 'Sold',
  materials: 'Ordering materials',
  scheduled: 'Scheduled',
  in_progress: 'In Progress',
  complete: 'Completed',
  collected: 'Collected',
  on_hold: 'On Hold',
  cancelled: 'Cancelled',
}

type JobStatusStyle = { label: string; color: string; pillClass: string; panelClass: string }

const styleFor = (label: string, key: StatusKey): JobStatusStyle => {
  const c = statusClass(key)
  return { label, color: c.ink, pillClass: c.fill, panelClass: `${c.fill} ${c.line}` }
}

/**
 * The one place a production job status gets its label; the colors come from lib/color-code.ts.
 * `pillClass` is for small badges; `panelClass` is for tinted board columns/strips.
 */
export const JOB_STATUS_CONFIG = Object.fromEntries(
  JOB_STATUSES.map((s) => [s, styleFor(JOB_LABELS[s], JOB_STATUS_KEY[s])])
) as Record<JobStatus, JobStatusStyle>

/** The board's stage columns, in order. `materials` is the "Ordering materials" stage (the company's `materialOrdering` switch). */
export const BOARD_COLUMN_STATUSES = ['sold', 'materials', 'scheduled', 'in_progress', 'complete'] as const

/** The board columns a company sees: without a materials-ordering step there is no "Ordering materials" column. */
export function boardColumnStatuses(materialsOn: boolean): Array<(typeof BOARD_COLUMN_STATUSES)[number]> {
  return BOARD_COLUMN_STATUSES.filter((s) => materialsOn || s !== 'materials')
}

/** The column a job sits in. A job already marked `materials` before the step was turned off waits in Sold (nothing is rewritten). */
export function boardColumnForStatus(status: string, materialsOn: boolean): (typeof BOARD_COLUMN_STATUSES)[number] | null {
  if (!(BOARD_COLUMN_STATUSES as readonly string[]).includes(status)) return null
  if (status === 'materials' && !materialsOn) return 'sold'
  return status as (typeof BOARD_COLUMN_STATUSES)[number]
}

/** Unknown/legacy status strings render as themselves in gray — never crash, never mislabel. */
export function jobStatusConfig(status: string | null | undefined) {
  return (
    JOB_STATUS_CONFIG[status as JobStatus] ?? styleFor(status ? status.replace(/_/g, ' ') : 'Unknown', 'cancelled')
  )
}

/** Install date has passed and the job is still open. A paused job is never "overdue". */
export function isJobPastDue(job: { scheduled_date: string | null; status: string }): boolean {
  return (
    !!job.scheduled_date &&
    new Date(job.scheduled_date + 'T23:59:59') < new Date() &&
    job.status !== 'complete' &&
    job.status !== 'collected' &&
    job.status !== 'on_hold' &&
    job.status !== 'cancelled'
  )
}

/**
 * Where a paused job goes when it's resumed. The status before the pause isn't stored,
 * so it's inferred from how far the job actually got: started → In Progress,
 * install date → Scheduled, materials ordered → Material Ordering, otherwise Sold.
 */
export function resumeStatusForJob(
  job: { started_at?: string | null; scheduled_date: string | null; materials_status: string | null }
): Exclude<JobStatus, 'on_hold' | 'complete' | 'collected' | 'cancelled'> {
  if (job.started_at) return 'in_progress'
  if (job.scheduled_date) return 'scheduled'
  if (job.materials_status && job.materials_status !== 'not_ordered') return 'materials'
  return 'sold'
}

/** Every input the ONE paid-in-full rule (lib/job-collection.ts) reads from a board job. All keys are required in the type so a missing one is a compile error (a value may still be null). */
export type BoardJobCollectionFields = {
  sale_amount: number | null
  collected_cents: number | null
  allow_close_with_balance: boolean | null
  close_balance_by: string | null
  /** Sales tax billed on the job's invoices (lib/job-invoice-tax.ts); owed on top of sale_amount. */
  invoice_tax_cents: number | null
  /** A time & materials job's invoiced total (tax included) = what it owes (lib/job-invoice-tax.ts); null = fixed price. */
  tm_invoiced_cents: number | null
  /** A time & materials job still being billed: not paid yet. */
  tm_pending: boolean | null
}

/** The collection answer for a board job — ONE builder of the rule's inputs (the payment chip and the Work board groups both call it). */
export function boardJobCollection(job: Partial<BoardJobCollectionFields> & Pick<BoardJobCollectionFields, 'sale_amount'>) {
  return evaluateJobCollection({
    saleAmount: job.sale_amount,
    invoiceTaxCents: job.invoice_tax_cents ?? null,
    timeAndMaterialsInvoicedCents: job.tm_invoiced_cents ?? null,
    timeAndMaterialsPending: job.tm_pending ?? null,
    collectedCents: job.collected_cents ?? 0,
    allowCloseWithBalance: job.allow_close_with_balance ?? null,
    closeBalanceBy: job.close_balance_by ?? null,
  })
}

export function paymentStatusChip(job: Partial<BoardJobCollectionFields> & Pick<BoardJobCollectionFields, 'sale_amount'>): { label: string; className: string } | null {
  // One paid-in-full rule: lib/job-collection.ts ($0.05 tolerance, super-admin override).
  const collection = boardJobCollection({
    collected_cents: null,
    allow_close_with_balance: null,
    close_balance_by: null,
    invoice_tax_cents: null,
    tm_invoiced_cents: null,
    tm_pending: null,
    ...job,
  })
  if (collection.missingSaleAmount) return null
  if (collection.paidByPayments) {
    return { label: 'Paid in full', className: `border ${statusClass('paid').pill}` }
  }
  if (collection.forcedPaidInFull) {
    return { label: 'Closed with balance', className: `border ${alertClass('warning').pill}` }
  }
  const collected = collection.collectedCents
  if (collected > 0) {
    return { label: 'Partially paid', className: `border ${alertClass('warning').pill}` }
  }
  return { label: 'Unpaid', className: `border ${HUE_CLASS.gray.pill}` }
}
