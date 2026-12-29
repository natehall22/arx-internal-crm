'use client'

import { useState, useEffect, useCallback } from 'react'
import { 
  JobPayment, 
  JobPaymentSummary, 
  PaymentType, 
  PaymentMethod,
  PaymentPayer,
  PAYMENT_TYPE_LABELS, 
  PAYMENT_METHOD_LABELS,
  PAYMENT_PAYER_LABELS,
} from '@/lib/types/job-payments'
import { formatCurrency, summaryOutstandingCents } from '@/lib/job-payments'
import AddPaymentModal from './AddPaymentModal'
import { toast } from '@/components/ui/toast'
import { paymentPayerLabel, paymentTypeLabel } from '@/lib/payment-options'
import { undoRefusal, undoKey } from '@/lib/job-payment-undo-rules'
import { useInvoicesChanged } from '@/lib/customer-file/quick-events'

interface JobPaymentsCardProps {
  jobId: string
  saleAmount: number | null
  onPaymentChange?: () => void
}

export default function JobPaymentsCard({ jobId, saleAmount, onPaymentChange }: JobPaymentsCardProps) {
  const [summary, setSummary] = useState<JobPaymentSummary | null>(null)
  const [loading, setLoading] = useState(true)
  // Words follow the company the payments API answered for (no flash of the roofing word while a profile loads).
  const profileId = summary?.payment_options?.profileId
  const [showModal, setShowModal] = useState(false)

  const loadPayments = useCallback(async () => {
    try {
      const response = await fetch(`/api/ops/jobs/${jobId}/payments`, {
        cache: 'no-store',
      })
      if (response.ok) {
        const data = await response.json()
        setSummary(data)
      }
    } catch (error) {
      console.error('Error loading payments:', error)
    } finally {
      setLoading(false)
    }
  }, [jobId])

  useEffect(() => {
    loadPayments()
  }, [loadPayments])
  // Paid from the file header's invoice window.
  useInvoicesChanged(() => void loadPayments())

  const handlePaymentAdded = () => {
    setShowModal(false)
    loadPayments()
    onPaymentChange?.()
  }

  const [undoing, setUndoing] = useState<JobPayment | null>(null)
  const [reason, setReason] = useState('')
  const [undoBusy, setUndoBusy] = useState(false)
  const undone = new Set((summary?.payments ?? []).map((p) => p.idempotency_key).filter((k): k is string => !!k && k.startsWith('undo:')))
  const canUndo = (p: JobPayment) => !undone.has(undoKey(p.id)) && !undoRefusal(p)

  const submitUndo = async () => {
    if (!undoing || !reason.trim()) return
    setUndoBusy(true)
    try {
      const response = await fetch(`/api/ops/jobs/${jobId}/payments/${undoing.id}/undo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim() }),
      })
      if (response.ok) {
        setUndoing(null)
        setReason('')
        loadPayments()
        onPaymentChange?.()
      } else {
        const data = await response.json().catch(() => ({}))
        toast.error(data.error || 'Could not undo this payment')
      }
    } catch (error) {
      console.error('Error undoing payment:', error)
      toast.error('Could not undo this payment')
    } finally {
      setUndoBusy(false)
    }
  }

  // Every figure is the summary's own (lib/job-collection.ts): tax, hourly billing and lot extras are already in it.
  const requiredCents = summary?.sale_amount_cents || 0
  const collectedCents = summary?.collected_cents || 0
  const owedCents = summary ? summaryOutstandingCents(summary) : 0
  const paidInFull = summary?.paid_in_full === true
  const stillBilling = !paidInFull && summary?.tm_pending === true
  const percentCollected = requiredCents > 0 ? Math.round((collectedCents / requiredCents) * 100) : 0

  return (
    <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base sm:text-lg font-semibold text-gray-900">Payments</h2>
        <button
          // Read again first: an invoice may have been made or paid since this card loaded.
          onClick={() => void loadPayments().then(() => setShowModal(true))}
          disabled={!summary?.payment_options}
          className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink"
        >
          + Add Payment
        </button>
      </div>

      {/* How much is in and how much is still owed, then the share of the sale. */}
      {!loading && summary ? (
        requiredCents <= 0 && collectedCents <= 0 && !stillBilling ? null : (
          <>
            <dl className="mt-3 flex gap-3">
              {(paidInFull
                ? [['Paid in full', collectedCents, 'bg-green-100']] as const
                : [
                    ...(collectedCents > 0 ? [['Collected', collectedCents, 'bg-green-100'] as const] : []),
                    ...(requiredCents > 0 || stillBilling ? [['Still owed', owedCents, 'bg-amber-100'] as const] : []),
                  ]
              ).map(([label, cents, tint]) => (
                <div key={label} className={`min-w-0 flex-1 rounded-[12px] px-3 py-2 ${tint}`}>
                  <dt className="text-sm text-gray-900">{label}</dt>
                  <dd className="text-lg font-semibold tabular-nums text-gray-900">{formatCurrency(cents)}</dd>
                </div>
              ))}
            </dl>
            {stillBilling ? <p className="mt-2 text-sm text-gray-900">Still being billed.</p> : null}
            {collectedCents > 0 && requiredCents > 0 ? (
              <>
                <p className="mt-2 text-sm tabular-nums text-gray-900">{percentCollected}% of {formatCurrency(requiredCents)}</p>
                <div className="mb-3 mt-1 h-2 overflow-hidden rounded-full bg-gray-200">
                  <div className="h-full rounded-full bg-green-500" style={{ width: `${Math.min(percentCollected, 100)}%` }} />
                </div>
              </>
            ) : null}
          </>
        )
      ) : null}

      {/* Payments List - Mobile card layout, desktop table */}
      {loading ? (
        <div className="text-center py-4 text-gray-700 text-sm">Loading...</div>
      ) : summary?.payments && summary.payments.length > 0 ? (
        <>
          {/* Mobile card layout */}
          <div className="sm:hidden space-y-3">
            {summary.payments.map((payment) => (
              <div key={payment.id} className="p-3 bg-gray-50 rounded-lg">
                <div className="flex justify-between items-start mb-2">
                  <div>
                    <div className="font-medium text-gray-900">
                      {formatCurrency(payment.amount_cents)}
                    </div>
                    <div className="text-sm text-gray-600">
                      {new Date(payment.paid_at + 'T12:00:00').toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                        timeZone: 'America/New_York',
                      })}
                    </div>
                  </div>
                  {canUndo(payment) && (
                    <button
                      onClick={() => setUndoing(payment)}
                      className="min-h-[44px] px-3 text-sm font-medium text-red-700"
                    >
                      Undo payment
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2 text-sm">
                  <span className="px-2 py-1 bg-white rounded text-gray-700">
                    {paymentTypeLabel(profileId, payment.payment_type)}
                  </span>
                  <span className="px-2 py-1 bg-white rounded text-gray-700">
                    {paymentPayerLabel(profileId, payment.payer)}
                  </span>
                  <span className="px-2 py-1 bg-white rounded text-gray-700">
                    {PAYMENT_METHOD_LABELS[payment.method as PaymentMethod]}
                  </span>
                </div>
                {payment.note && (
                  <p className="mt-2 text-sm text-gray-600 break-words">{payment.note}</p>
                )}
              </div>
            ))}
          </div>

          {/* Desktop table layout */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b">
                  <th className="text-left py-2 text-sm font-medium text-gray-700">Date</th>
                  <th className="text-left py-2 text-sm font-medium text-gray-700">Type</th>
                  <th className="text-left py-2 text-sm font-medium text-gray-700">Payer</th>
                  <th className="text-left py-2 text-sm font-medium text-gray-700">Method</th>
                  <th className="text-right py-2 text-sm font-medium text-gray-700">Amount</th>
                  <th className="text-left py-2 text-sm font-medium text-gray-700 pl-3">Note</th>
                  <th className="text-right py-2 text-sm font-medium text-gray-700"></th>
                </tr>
              </thead>
              <tbody>
                {summary.payments.map((payment) => (
                  <tr key={payment.id} className="border-b last:border-0">
                    <td className="py-2 text-gray-900">
                      {new Date(payment.paid_at + 'T12:00:00').toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                        timeZone: 'America/New_York',
                      })}
                    </td>
                    <td className="py-2 text-gray-700">
                      {paymentTypeLabel(profileId, payment.payment_type)}
                    </td>
                    <td className="py-2 text-gray-700">
                      {paymentPayerLabel(profileId, payment.payer)}
                    </td>
                    <td className="py-2 text-gray-700">
                      {PAYMENT_METHOD_LABELS[payment.method as PaymentMethod]}
                    </td>
                    <td className="py-2 text-right font-medium text-gray-900">
                      {formatCurrency(payment.amount_cents)}
                    </td>
                    <td className="py-2 text-gray-700 text-sm pl-3 max-w-[150px] truncate" title={payment.note || ''}>
                      {payment.note || '—'}
                    </td>
                    <td className="py-2 text-right">
                      {canUndo(payment) && (
                        <button
                          onClick={() => setUndoing(payment)}
                          className="min-h-[44px] px-2 text-sm font-medium text-red-700 hover:underline"
                        >
                          Undo payment
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : summary ? null : (
        <p className="mt-2 text-sm text-gray-900">No payments recorded</p>
      )}

      {undoing && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-t-2xl bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:rounded-2xl">
            <h3 className="text-lg font-semibold text-gray-900">Undo this {formatCurrency(undoing.amount_cents)} payment?</h3>
            <p className="mt-1 text-sm text-gray-900">
              The payment stays on the list with a matching minus line, so the history is kept. The balance comes back.
            </p>
            <label className="mt-3 block text-sm font-medium text-gray-900" htmlFor="undo-reason">Why?</label>
            <input
              id="undo-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={300}
              placeholder="Check bounced, entered on the wrong job…"
              className="mt-1 w-full min-h-[44px] rounded-lg border border-gray-400 px-3 text-base text-gray-900"
              autoFocus
            />
            <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button onClick={() => { setUndoing(null); setReason('') }} className="min-h-[44px] rounded-lg border border-gray-400 px-4 text-gray-900">
                Keep it
              </button>
              <button
                onClick={submitUndo}
                disabled={undoBusy || !reason.trim()}
                className="min-h-[44px] rounded-lg bg-red-700 px-4 font-medium text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
              >
                {undoBusy ? 'Undoing…' : 'Undo payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showModal && (
        <AddPaymentModal
          jobId={jobId}
          onClose={() => setShowModal(false)}
          onSave={handlePaymentAdded}
          options={summary?.payment_options}
          owedCents={owedCents}
          invoiceDue={summary?.invoice_due}
          openInvoices={summary?.open_invoices}
          defaultPayer={summary?.default_payer}
        />
      )}
    </div>
  )
}
