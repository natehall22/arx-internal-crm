'use client'

import { useEffect, useState } from 'react'
import { 
  PaymentType, 
  PaymentMethod,
  PaymentPayer,
  PAYMENT_METHOD_LABELS,
} from '@/lib/types/job-payments'
import { toast } from '@/components/ui/toast'
import { useOrgFeatures, useOrgProfile } from '@/hooks/useOrgFeatures'
import { defaultPaymentType, paymentPayerChoices, paymentPayerLabel, paymentTypeChoices, paymentTypeLabel } from '@/lib/payment-options'

interface AddPaymentModalProps {
  jobId: string
  onClose: () => void
  onSave: () => void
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

export default function AddPaymentModal({ jobId, onClose, onSave }: AddPaymentModalProps) {
  // The choices come from ONE place per company (lib/payment-options.ts); roofing keeps the old lists and default.
  const profileId = useOrgProfile().id
  const choiceInput = { profileId, insuranceOn: useOrgFeatures().insurance }
  const typeChoices = paymentTypeChoices(choiceInput)
  const payerChoices = paymentPayerChoices(choiceInput)
  const [saving, setSaving] = useState(false)
  // One key per opening of this form: a double tap or a retried request records the payment once (record_job_payment dedupes on it).
  const [idempotencyKey] = useState(() => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`))
  const [formData, setFormData] = useState({
    paid_at: new Date().toISOString().split('T')[0],
    amount: '',
    payment_type: defaultPaymentType(choiceInput) as PaymentType,
    method: 'check' as PaymentMethod,
    payer: 'homeowner' as PaymentPayer,
    note: '',
  })

  // The company's profile can arrive after the first paint: keep the picked values inside the company's lists.
  useEffect(() => {
    setFormData((f) => ({
      ...f,
      payment_type: typeChoices.includes(f.payment_type) ? f.payment_type : defaultPaymentType(choiceInput),
      payer: payerChoices.includes(f.payer) ? f.payer : 'homeowner',
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileId, choiceInput.insuranceOn])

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
            className="text-gray-600 hover:text-gray-900"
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
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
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
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Payment Type
            </label>
            <select
              value={formData.payment_type}
              onChange={(e) => setFormData({ ...formData, payment_type: e.target.value as PaymentType })}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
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
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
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
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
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
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
            />
          </div>

          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="flex-1 px-4 py-2 border border-gray-300 rounded-lg font-medium hover:bg-gray-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 px-4 py-2 bg-indigo-600 text-white rounded-lg font-medium hover:bg-indigo-700 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Add Payment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
