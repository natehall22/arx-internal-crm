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

import { undoKey } from '@/lib/job-payment-undo-rules'

/** $0.05 — rounding on lender/insurance checks shouldn't block a job from closing. */
export const PAID_IN_FULL_TOLERANCE_CENTS = 5

export type CollectionPayment = {
  /** With `idempotency_key`: how an undone payment and its reversal are matched (`moneyWasRecorded`). */
  id?: string | null
  idempotency_key?: string | null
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
  /** A cleared payment or refund is on the job (undone ones aside, `moneyWasRecorded`); a net of $0 after a refund is still recorded money. */
  moneyRecorded: boolean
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

/**
 * Did any money really move on this job? A payment entered by mistake and undone (its row and the `undo:<id>` reversal) never did, nor did
 * one that has not cleared. A payment that was refunded did: the job took it and gave it back.
 */
export function moneyWasRecorded(payments: readonly CollectionPayment[]): boolean {
  const keys = new Set(payments.map((p) => p.idempotency_key).filter(Boolean))
  const undone = new Set(payments.filter((p) => p.id && keys.has(undoKey(p.id))).map((p) => undoKey(p.id!)))
  return payments.some((p) => p.funding_status !== 'pending' && Number(p.amount_cents) !== 0 && !(p.id && undone.has(undoKey(p.id))) && !(p.idempotency_key && undone.has(p.idempotency_key)))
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
    moneyRecorded: input.payments != null ? moneyWasRecorded(input.payments) : collectedCents !== 0,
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

type Shortfall = Pick<JobCollection, 'remainingCents' | 'moneyRecorded'>

/**
 * What closing a job short costs (cents): the shortfall beyond the job's lender fee. A lender pays the contract less its fee, and the fee
 * (`production_jobs.dealer_fee_amount`) is already a cost of the job, so that part is never counted twice; payments do not say whether they
 * are net or gross. With no money recorded at all (`moneyWasRecorded`) the loss is unknown, not the whole price: 0 (`closedWithNoPayments` says so on screen).
 */
export function shortfallLossCents(c: Shortfall, dealerFee: number | string | null | undefined): number {
  if (!c.moneyRecorded) return 0
  const over = c.remainingCents - Math.max(0, Math.round((Number(dealerFee) || 0) * 100))
  return over > PAID_IN_FULL_TOLERANCE_CENTS ? over : 0
}

type ClosedJob = Shortfall & Pick<JobCollection, 'forcedPaidInFull' | 'missingSaleAmount'>
/** A Collected job an owner closed with a balance. Not an open or Complete job, nor a legacy flag with no owner on it. */
const closedShort = (status: string | null | undefined, c: ClosedJob): boolean =>
  status === 'collected' && c.forcedPaidInFull && !c.missingSaleAmount && c.remainingCents > PAID_IN_FULL_TOLERANCE_CENTS

/**
 * Money GIVEN UP on a job (cents, 2026-12-28): what had to be collected (signed amount plus invoice tax) less what came in and less the
 * lender's fee, only on a Collected job an owner closed short. It is a loss: every profit figure takes it off; the contract, sold totals,
 * commission, payroll and what is owed never do. Worked out from today's payments, so one that arrives later shrinks it by itself.
 * Many jobs at once: `loadClosedShort` / `loadNotCollectedCents` (lib/job-collection-db.ts).
 */
export const notCollectedCents = (status: string | null | undefined, c: ClosedJob, dealerFee: number | string | null | undefined): number => (closedShort(status, c) ? shortfallLossCents(c, dealerFee) : 0)

/** Closed short with no money recorded at all: what came in is unknown, so nothing comes off profit and the screen says "No payments recorded". */
export const closedWithNoPayments = (status: string | null | undefined, c: ClosedJob): boolean => closedShort(status, c) && !c.moneyRecorded

/** Columns a caller must select from production_jobs to evaluate collection. */
export const JOB_COLLECTION_COLUMNS = 'sale_amount, allow_close_with_balance, close_balance_by'
