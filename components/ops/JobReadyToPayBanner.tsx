'use client'

import type { JobPaymentSummary } from '@/lib/types/job-payments'
import type { JobStatus } from '@/lib/job-status'
import { evaluateJobCollection } from '@/lib/job-collection'

interface JobReadyToPayBannerProps {
  status: JobStatus
  paymentSummary: JobPaymentSummary | null
  saleAmount: number | null
  canViewBilling: boolean
  onMarkCollected: () => void
  onMarkJobComplete?: () => void
}

/**
 * Shown when recorded payments cover the contract (fully collected on the job).
 * CTA for payroll closeout + marking the job collected.
 */
export default function JobReadyToPayBanner({
  status,
  paymentSummary,
  saleAmount,
  canViewBilling,
  onMarkCollected,
  onMarkJobComplete,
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
  /** Hide once job is collected. A cancelled job is never collected. */
  if (!fullyPaid || status === 'collected' || status === 'cancelled') return null

  const scrollPayments = () => {
    document.getElementById('payments-section')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  return (
    <div data-fix-ring className="rounded-lg border border-emerald-200 bg-gradient-to-r from-emerald-50 to-teal-50 p-4 mb-6 shadow-sm">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <span className="text-2xl leading-none shrink-0" aria-hidden>
            💵
          </span>
          <div>
            <div className="font-semibold text-emerald-900">Contract paid in full</div>
            <p className="text-sm text-emerald-900/85 mt-0.5">
              Recorded {paymentSummary.collected_dollars.toLocaleString('en-US', {
                style: 'currency',
                currency: 'USD',
              })}{' '}
              of{' '}
              {paymentSummary.sale_amount_dollars.toLocaleString('en-US', {
                style: 'currency',
                currency: 'USD',
              })}
              .{' '}
              {status === 'complete' ? (
                <>
                  Mark Collected when ready. Use the <strong className="font-semibold">Payroll</strong> banner
                  below to send this job to payroll.
                </>
              ) : (
                <>
                  Mark the job complete when work is done, then mark collected. Use the{' '}
                  <strong className="font-semibold">Payroll</strong> banner below when you&apos;re ready to send this
                  job to payroll.
                </>
              )}
            </p>
          </div>
        </div>
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={scrollPayments}
            className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium bg-white border border-emerald-300 text-emerald-900 hover:bg-emerald-50"
          >
            Payments
          </button>
          {status === 'complete' && (
            <button
              type="button"
              data-fix-field="collected"
              data-fix-for="job-status-section"
              onClick={onMarkCollected}
              className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700"
            >
              Mark as collected
            </button>
          )}
          {status !== 'complete' && status !== 'on_hold' && (
            <button
              type="button"
              data-fix-field="complete"
              data-fix-for="job-status-section"
              onClick={() => onMarkJobComplete?.()}
              className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium bg-emerald-700 text-white hover:bg-emerald-800"
            >
              Mark job complete
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
