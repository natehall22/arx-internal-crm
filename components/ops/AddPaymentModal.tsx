'use client'

import { useState } from 'react'
import { 
  PaymentType, 
  PaymentMethod,
  PaymentPayer,
  PAYMENT_METHOD_LABELS,
} from '@/lib/types/job-payments'
import { Button } from '@/components/ui/button'
import { formatCents } from '@/lib/format'
import { toast } from '@/components/ui/toast'
import { paymentOptionsFor, paymentPayerLabel, paymentTypeLabel, type PaymentOptions } from '@/lib/payment-options'
import { todayYmd } from '@/lib/timezone'
import { useOrgTimeZone } from '@/hooks/useOrgFeatures'

interface AddPaymentModalProps {
  jobId: string
  onClose: () => void
  onSave: () => void
  /** The company's choices from the payments API. Left out = the original (roofing) lists. */
  options?: PaymentOptions
  /** What the job still owes, offered by the "Use full balance" button when no invoice is waiting. */
  owedCents?: number
  /** The invoice waiting to be paid: the amount and type start as it, and can be changed. */
  invoiceDue?: { cents: number; kind: string | null } | null
}

const PAYMENT_METHODS: PaymentMethod[] = [
  'check',
  'cash',
  'ach',
  'card',
  'financing',
  'insurance',
  'other',
]

/** The type that pays this kind of invoice. Only a deposit invoice is ever a Deposit. */
function invoicePaymentType(kind: string | null, types: PaymentType[], fallback: PaymentType): PaymentType {
  if (kind === 'deposit') return 'deposit'
  if (kind === 'final') return 'final'
  return fallback !== 'deposit' ? fallback : types.includes('payment') ? 'payment' : 'other'
}

export default function AddPaymentModal({ jobId, onClose, onSave, options, owedCents = 0, invoiceDue = null }: AddPaymentModalProps) {
  const timeZone = useOrgTimeZone()
  // The choices come from ONE place per company (lib/payment-options.ts, resolved by the payments API); roofing keeps the old lists and default.
  const opts = options ?? paymentOptionsFor({ profileId: 'roofing', insuranceOn: true })
  const profileId = opts.profileId
  const typeChoices = opts.types
  const payerChoices = opts.payers
  const [saving, setSaving] = useState(false)
  // One key per opening of this form: a double tap or a retried request records the payment once (record_job_payment dedupes on it).
  const [idempotencyKey] = useState(() => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`))
  const [formData, setFormData] = useState({
    paid_at: todayYmd(timeZone),
    amount: invoiceDue ? (invoiceDue.cents / 100).toFixed(2) : '',
    payment_type: invoiceDue ? invoicePaymentType(invoiceDue.kind, typeChoices, opts.defaultType) : (opts.defaultType as PaymentType),
    method: 'check' as PaymentMethod,
    payer: 'homeowner' as PaymentPayer,
    note: '',
  })

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    
    const amountDollars = parseFloat(formData.amount)
    if (isNaN(amountDollars) || amountDollars <= 0) {
      toast.error('Please enter a valid amount')
      return
    }

    setSaving(true)

    try {
      const response = await fetch(`/api/ops/jobs/${jobId}/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paid_at: formData.paid_at,
          amount_cents: Math.round(amountDollars * 100),
          payment_type: formData.payment_type,
          method: formData.method,
          payer: formData.payer,
          note: formData.note || null,
          idempotency_key: idempotencyKey,
        }),
      })

      if (response.ok) {
        onSave()
      } else {
        const error = await response.json()
        toast.error(error.error || 'Failed to add payment')
      }
    } catch (error) {
      console.error('Error adding payment:', error)
      toast.error('Failed to add payment')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-6">
        <div className="flex items-center justify-between mb-6">
          <h3 className="text-lg font-bold text-gray-900">Add Payment</h3>
          <button
            onClick={onClose}
            aria-label="Close"
            className="flex h-11 w-11 items-center justify-center text-ink"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Date
            </label>
            <input
              type="date"
              value={formData.paid_at}
              onChange={(e) => setFormData({ ...formData, paid_at: e.target.value })}
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Amount ($)
            </label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              value={formData.amount}
              onChange={(e) => setFormData({ ...formData, amount: e.target.value })}
              placeholder="0.00"
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
              required
            />
            {invoiceDue ? (
              <p className="mt-1 text-sm text-ink">What the {invoiceDue.kind === 'deposit' ? 'deposit invoice' : 'invoice'} still owes.</p>
            ) : owedCents > 0 ? (
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-ink">Full balance owed {formatCents(owedCents)}</p>
                <Button type="button" variant="secondary" size="sm" onClick={() => setFormData((f) => ({ ...f, amount: (owedCents / 100).toFixed(2), payment_type: 'final' }))}>
                  Use full balance
                </Button>
              </div>
            ) : null}
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Payment Type
            </label>
            <select
              value={formData.payment_type}
              onChange={(e) => setFormData({ ...formData, payment_type: e.target.value as PaymentType })}
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
            >
              {typeChoices.map((type) => (
                <option key={type} value={type}>
                  {paymentTypeLabel(profileId, type)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Method
            </label>
            <select
              value={formData.method}
              onChange={(e) => setFormData({ ...formData, method: e.target.value as PaymentMethod })}
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
            >
              {PAYMENT_METHODS.map((method) => (
                <option key={method} value={method}>
                  {PAYMENT_METHOD_LABELS[method]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Payer
            </label>
            <select
              value={formData.payer}
              onChange={(e) => setFormData({ ...formData, payer: e.target.value as PaymentPayer })}
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
            >
              {payerChoices.map((payer) => (
                <option key={payer} value={payer}>
                  {paymentPayerLabel(profileId, payer)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Note <span className="text-gray-600 font-normal">(optional)</span>
            </label>
            <input
              type="text"
              value={formData.note}
              onChange={(e) => setFormData({ ...formData, note: e.target.value })}
              placeholder="Check #1234, etc."
              className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-ink"
            />
          </div>

          <div className="flex gap-3 pt-4">
            <Button type="button" variant="secondary" onClick={onClose} disabled={saving} className="flex-1">
              Cancel
            </Button>
            <Button type="submit" disabled={saving} className="flex-1">
              {saving ? 'Saving...' : 'Add Payment'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
