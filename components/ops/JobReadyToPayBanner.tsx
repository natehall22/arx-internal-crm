'use client'

import { Button } from '@/components/ui/button'
import type { JobPaymentSummary } from '@/lib/types/job-payments'
import type { JobStatus } from '@/lib/job-status'
import { evaluateJobCollection } from '@/lib/job-collection'

interface JobReadyToPayBannerProps {
  status: JobStatus
  paymentSummary: JobPaymentSummary | null
  saleAmount: number | null
  canViewBilling: boolean
  onMarkJobComplete?: () => void
  /** The tap is being worked on. */
  busy?: boolean
  /** Opens the payments: they are on a tab that may not have been opened, so there is nothing to scroll to yet. */
  onOpenPayments?: () => void
}

/**
 * Shown when recorded payments cover the contract (fully collected on the job).
 * One line in the job header; the header's own button marks it collected.
 */
export default function JobReadyToPayBanner({
  status,
  paymentSummary,
  saleAmount,
  canViewBilling,
  onMarkJobComplete,
  onOpenPayments,
  busy,
}: JobReadyToPayBannerProps) {
  if (!canViewBilling || !paymentSummary) return null

  // One paid-in-full rule (lib/job-collection.ts): payments within $0.05 of the sale amount.
  // A super-admin "closed with balance" is not "paid in full" for this banner.
  const collection = evaluateJobCollection({
    saleAmount,
    invoiceTaxCents: paymentSummary.invoice_tax_cents,
    timeAndMaterialsInvoicedCents: paymentSummary.tm_invoiced_cents ?? null,
    timeAndMaterialsPending: paymentSummary.tm_pending ?? null,
    collectedCents: paymentSummary.collected_cents ?? 0,
  })
  if (collection.missingSaleAmount) return null
  const fullyPaid = collection.paidByPayments
  /** Once the job is completed the pill and the Next line say it. Hidden once collected too. A cancelled job is never collected. */
  if (!fullyPaid || status === 'complete' || status === 'collected' || status === 'cancelled') return null

  const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-box border border-green-700 bg-surface px-4 py-3" data-testid="job-paid-line">
      <p className="min-w-0 flex-1 basis-56 text-ui-base text-ink">
        <span className="font-semibold">Contract paid in full.</span>{' '}
        <span className="tabular-nums">Recorded {usd(paymentSummary.collected_dollars)} of {usd(paymentSummary.sale_amount_dollars)}.</span>
      </p>
      <Button type="button" variant="secondary" onClick={onOpenPayments}>Payments</Button>
      {/* "Mark as collected" is the header's one button. A job not yet in progress has no other way to be marked done. */}
      {status !== 'in_progress' && status !== 'on_hold' && (
        <Button type="button" variant="secondary" disabled={busy} aria-busy={busy} onClick={() => onMarkJobComplete?.()}>{busy ? 'Checking…' : 'Mark job complete'}</Button>
      )}
    </div>
  )
}
