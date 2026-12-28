/**
 * THE rule for "is this job paid in full / collected".
 *
 * Owner decision (Nathan, 2026-10-21): collected is CALCULATED, not chosen —
 *   recorded payments (sum of `job_payments.amount_cents`, refunds negative) vs the
 *   sale amount (signed contract + signed change orders, written only by
 *   lib/job-commission-base.ts). Within $0.05 counts as paid in full. Beyond that only a
 *   SUPER ADMIN can force it, with a required reason; who/when/why is stored on the job
 *   (`allow_close_with_balance` + `close_balance_reason` + `close_balance_by` +
 *   `close_balance_at`) and in `payroll_override_audit` ('force_paid_in_full').
 *
 * A legacy `allow_close_with_balance = true` with no `close_balance_by` was set by
 * whoever clicked "close with balance" before this rule existed — it does NOT count as
 * forced. A super admin re-confirms it (with a reason) if it should stand.
 *
 * Pending payments (`funding_status = 'pending'`) are not money in hand and don't count.
 *
 * Sales tax (lib/sales-tax.ts): `sale_amount` already includes any tax on the quote, and NEVER includes sales tax an
 * invoice adds on taxable lines. That invoice tax is owed on top: pass it as `invoiceTaxCents` and it is added to what
 * must be collected, so paying the contract alone does not read as paid in full, and paying contract + tax does not
 * read as overpaid. Omitted = 0 (every company without invoice tax: unchanged).
 *
 * Time & materials jobs (`production_jobs.billing_mode = 'time_materials'`, lib/hourly-billing.ts; coordinator decision
 * 2026-11-12): the contract / estimate is not what is owed — the hours billed are. Pass `timeAndMaterialsInvoicedCents`
 * (ISSUED job invoices' `total_cents` — not drafts, not void — tax included, lib/job-invoice-tax.ts `loadJobInvoiceFacts`)
 * and it replaces sale amount + invoice tax as what must be collected; nothing invoiced yet = nothing to collect against
 * (not paid). `timeAndMaterialsPending` (a draft invoice, or clocked days not billed yet) = still being billed: never
 * paid in full, whatever has come in (payroll waits; a super admin can still force it).
 * Fixed-price jobs pass null / leave it out: unchanged.
 * A priced builder's lot (lot work lines, lib/lot-jobs.ts): the contract is owed as always; the issued invoices that bill lot work are
 * extras owed ON TOP, folded into `invoiceTaxCents` by `loadJobInvoiceFacts` (it is "owed on top of the sale amount"); un-invoiced lot
 * work or a draft lot-work invoice sets `timeAndMaterialsPending` (= still being billed). An unpriced lot job is billed like T&M.
 *
 * Client-safe: used by the job page, the ops board, payroll eligibility and the API guard.
 */

/** $0.05 — rounding on lender/insurance checks shouldn't block a job from closing. */
export const PAID_IN_FULL_TOLERANCE_CENTS = 5

export type CollectionPayment = {
  amount_cents: number | null | undefined
  funding_status?: string | null
}

export type JobCollectionInput = {
  /** production_jobs.sale_amount, dollars. */
  saleAmount: number | string | null | undefined
  /** Sales tax added by the job's non-void invoices (sum of job_invoices.tax_cents). Default 0. */
  invoiceTaxCents?: number | null
  /** Time & materials job: its non-void invoices' total (tax included) — what is owed. null / omitted = a fixed-price job. */
  timeAndMaterialsInvoicedCents?: number | null
  /** Time & materials job still being billed (draft invoice / clocked days not approved). */
  timeAndMaterialsPending?: boolean | null
  /** Either the payment rows, or an already-summed cents figure. */
  payments?: CollectionPayment[]
  collectedCents?: number | null
  allowCloseWithBalance?: boolean | null
  closeBalanceBy?: string | null
}

export type JobCollection = {
  requiredCents: number
  collectedCents: number
  /** required − collected; negative when overpaid. */
  remainingCents: number
  /** Payments cover the sale amount within the tolerance. */
  paidByPayments: boolean
  /** A super admin forced it through with a reason. */
  forcedPaidInFull: boolean
  /** paidByPayments || forcedPaidInFull — the only answer anything should use. */
  paidInFull: boolean
  /** No sale amount on file (time & materials: nothing invoiced yet) — nothing to collect against; NOT treated as paid. */
  missingSaleAmount: boolean
  /** Owed = the hours invoiced (a time & materials job), not the contract. */
  timeAndMaterials: boolean
  /** A time & materials job still being billed: not paid in full yet. */
  waitingOnBilling: boolean
  /** An old "close with balance" flag with no super admin on record. */
  legacyCloseWithBalance: boolean
}

export function sumCollectedCents(payments: CollectionPayment[]): number {
  return payments.reduce((sum, payment) => {
    if (payment.funding_status === 'pending') return sum
    const cents = Number(payment.amount_cents)
    return sum + (Number.isFinite(cents) ? Math.round(cents) : 0)
  }, 0)
}

export function evaluateJobCollection(input: JobCollectionInput): JobCollection {
  const sale = Number(input.saleAmount)
  const saleCents = Number.isFinite(sale) ? Math.round(sale * 100) : 0
  const invoiceTax = Math.max(0, Math.round(Number(input.invoiceTaxCents) || 0))
  const tm = input.timeAndMaterialsInvoicedCents != null && Number.isFinite(Number(input.timeAndMaterialsInvoicedCents))
  const requiredCents = tm ? Math.max(0, Math.round(Number(input.timeAndMaterialsInvoicedCents))) : saleCents + (saleCents > 0 ? invoiceTax : 0)
  const collectedCents =
    input.payments != null
      ? sumCollectedCents(input.payments)
      : Math.round(Number(input.collectedCents) || 0)
  const remainingCents = requiredCents - collectedCents
  const missingSaleAmount = tm ? requiredCents <= 0 : saleCents <= 0
  // A priced builder's-lot job with un-invoiced lot work or a draft lot-work invoice passes the same flag: still being billed.
  const waitingOnBilling = input.timeAndMaterialsPending === true && (tm || saleCents > 0)
  const paidByPayments = !missingSaleAmount && !waitingOnBilling && remainingCents <= PAID_IN_FULL_TOLERANCE_CENTS
  const hasForceFlag = Boolean(input.allowCloseWithBalance)
  const forcedPaidInFull = hasForceFlag && Boolean(input.closeBalanceBy)
  return {
    requiredCents,
    collectedCents,
    remainingCents,
    paidByPayments,
    forcedPaidInFull,
    paidInFull: paidByPayments || (!missingSaleAmount && forcedPaidInFull),
    missingSaleAmount,
    timeAndMaterials: tm,
    waitingOnBilling,
    legacyCloseWithBalance: hasForceFlag && !input.closeBalanceBy,
  }
}

/** Still to collect, by the rule's own answer: nothing once paid in full (forced included), never negative. */
export const outstandingCents = (c: Pick<JobCollection, 'paidInFull' | 'remainingCents'>): number => (c.paidInFull ? 0 : Math.max(0, c.remainingCents))

/**
 * Money GIVEN UP on a job (cents): what had to be collected (signed amount plus invoice tax) less what came in, only on a Collected job an
 * owner closed short (`forcedPaidInFull`, 2026-12-28). It is a loss: every profit figure takes it off; the contract, sold totals,
 * commission, payroll and what is owed never do. Zero for an open or Complete job, a legacy flag with no owner on it, a job moved back out
 * of Collected, and a job whose payments cover it. Worked out from today's payments, so one that arrives later shrinks it by itself.
 * Many jobs at once: `loadNotCollectedCents` (lib/job-collection-db.ts).
 */
export const notCollectedCents = (status: string | null | undefined, c: Pick<JobCollection, 'forcedPaidInFull' | 'missingSaleAmount' | 'remainingCents'>): number =>
  status === 'collected' && c.forcedPaidInFull && !c.missingSaleAmount && c.remainingCents > PAID_IN_FULL_TOLERANCE_CENTS ? c.remainingCents : 0

/** Columns a caller must select from production_jobs to evaluate collection. */
export const JOB_COLLECTION_COLUMNS = 'sale_amount, allow_close_with_balance, close_balance_by'
