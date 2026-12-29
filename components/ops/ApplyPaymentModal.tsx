'use client'

import { useState, useEffect } from 'react'
import { formatCurrency } from '@/lib/job-payments'
import { PAYMENT_TYPE_LABELS, PAYMENT_METHOD_LABELS, type PaymentPayer } from '@/lib/types/job-payments'
import { paymentPayerLabel, type PaymentOptions } from '@/lib/payment-options'
import { toast } from '@/components/ui/toast'
import { CUSTOMER_PAYMENT_METHODS, CUSTOMER_PAYMENT_METHOD_LABELS, type CustomerPaymentMethod } from '@/lib/invoice-lines'
import { todayYmd } from '@/lib/timezone'
import { useOrgTimeZone } from '@/hooks/useOrgFeatures'

interface AvailablePayment {
  id: string
  paid_at: string
  amount_cents: number
  payment_type: string
  method: string
  remaining_cents: number
}

interface ApplyPaymentModalProps {
  invoiceId: string
  onClose: () => void
  onApplied: () => void
}

export default function ApplyPaymentModal({
  invoiceId,
  onClose,
  onApplied,
}: ApplyPaymentModalProps) {
  const timeZone = useOrgTimeZone()
  const [loading, setLoading] = useState(true)
  const [applying, setApplying] = useState(false)
  const [availablePayments, setAvailablePayments] = useState<AvailablePayment[]>([])
  const [balance, setBalance] = useState({ total_cents: 0, applied_cents: 0, balance_cents: 0 })
  const [selectedPayment, setSelectedPayment] = useState<string>('')
  const [applyAmount, setApplyAmount] = useState('')
  // Record a payment received now: the job payment and its application to this invoice in one step (PATCH record_payment).
  const [recAmount, setRecAmount] = useState('')
  const [recDay, setRecDay] = useState(todayYmd(timeZone))
  const [recMethod, setRecMethod] = useState<CustomerPaymentMethod>('check')
  const [recNote, setRecNote] = useState('')
  // Who paid (job invoices): starts from what the invoice knows, blank when it doesn't, so nobody is assumed.
  const [options, setOptions] = useState<PaymentOptions | null>(null)
  const [recPayer, setRecPayer] = useState<PaymentPayer | ''>('')
  const [recKey] = useState(() => Math.random().toString(36).slice(2) + Date.now().toString(36))
  const [recording, setRecording] = useState(false)

  useEffect(() => {
    const loadData = async () => {
      try {
        const response = await fetch(`/api/invoices/${invoiceId}/payments`)
        if (response.ok) {
          const data = await response.json()
          setAvailablePayments(data.available_payments || [])
          setBalance(data.balance)
          setOptions(data.payment_options ?? null)
          setRecPayer(data.payer ?? '')
          setRecAmount(((data.balance?.balance_cents ?? 0) / 100).toFixed(2))
        }
      } catch (error) {
        console.error('Error loading payment data:', error)
      } finally {
        setLoading(false)
      }
    }
    loadData()
  }, [invoiceId])

  const selectedPaymentData = availablePayments.find(p => p.id === selectedPayment)

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!selectedPayment) {
      toast.error('Please select a payment')
      return
    }

    const amountDollars = parseFloat(applyAmount)
    if (isNaN(amountDollars) || amountDollars <= 0) {
      toast.error('Please enter a valid amount')
      return
    }

    const appliedCents = Math.round(amountDollars * 100)

    if (selectedPaymentData && appliedCents > selectedPaymentData.remaining_cents) {
      toast.error(`Cannot apply more than ${formatCurrency(selectedPaymentData.remaining_cents)} from this payment`)
      return
    }

    if (appliedCents > balance.balance_cents) {
      toast.error(`Cannot apply more than the invoice balance of ${formatCurrency(balance.balance_cents)}`)
      return
    }

    setApplying(true)
    try {
      const response = await fetch(`/api/invoices/${invoiceId}/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job_payment_id: selectedPayment,
          applied_cents: appliedCents,
        }),
      })

      if (response.ok) {
        onApplied()
      } else {
        const error = await response.json()
        toast.error(error.error || 'Failed to apply payment')
      }
    } catch (error) {
      console.error('Error applying payment:', error)
      toast.error('Failed to apply payment')
    } finally {
      setApplying(false)
    }
  }

  const handleRecord = async (e: React.FormEvent) => {
    e.preventDefault()
    const cents = Math.round(parseFloat(recAmount) * 100)
    if (!Number.isFinite(cents) || cents <= 0) return toast.error('Enter the amount paid')
    if (cents > balance.balance_cents) return toast.error(`That is more than the invoice balance of ${formatCurrency(balance.balance_cents)}`)
    if (options && !recPayer) return toast.error('Pick who paid')
    setRecording(true)
    try {
      const response = await fetch(`/api/invoices/${invoiceId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'record_payment', amount_cents: cents, paid_at: recDay, method: recMethod, ...(options ? { payer: recPayer } : {}), note: recNote || null, idempotency_key: recKey }),
      })
      const body = await response.json().catch(() => ({}))
      if (response.ok) {
        toast.success('Payment saved')
        onApplied()
      } else {
        toast.error(body.error || 'Could not save the payment')
      }
    } catch {
      // Same key on the next tap, so trying again never saves it twice.
      toast.error('No connection. Tap Save payment again.')
    } finally {
      setRecording(false)
    }
  }

  const handleSelectPayment = (paymentId: string) => {
    setSelectedPayment(paymentId)
    const payment = availablePayments.find(p => p.id === paymentId)
    if (payment) {
      const maxApply = Math.min(payment.remaining_cents, balance.balance_cents)
      setApplyAmount((maxApply / 100).toFixed(2))
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-xl max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-6">
          <h3 className="text-lg font-bold text-gray-900">Record Payment</h3>
          <button
            onClick={onClose}
            aria-label="Close"
            className="flex h-11 w-11 items-center justify-center text-gray-900"
          >
            ✕
          </button>
        </div>

        {loading ? (
          <div className="text-center py-8 text-gray-700">Loading...</div>
        ) : (
          <>
            <div className="bg-gray-50 rounded-lg p-4 mb-6">
              <div className="grid grid-cols-3 gap-4 text-sm">
                <div>
                  <div className="text-gray-900">Invoice Total</div>
                  <div className="font-semibold text-gray-900">{formatCurrency(balance.total_cents)}</div>
                </div>
                <div>
                  <div className="text-gray-900">Applied</div>
                  <div className="font-semibold text-gray-900">{formatCurrency(balance.applied_cents)}</div>
                </div>
                <div>
                  <div className="text-gray-900">Balance Due</div>
                  <div className="font-semibold text-gray-900">{formatCurrency(balance.balance_cents)}</div>
                </div>
              </div>
            </div>

            {balance.balance_cents > 0 ? (
              <form onSubmit={handleRecord} className="space-y-3 mb-6">
                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-sm font-medium text-gray-900">
                    Amount paid ($)
                    <input type="text" inputMode="decimal" value={recAmount} onChange={(e) => setRecAmount(e.target.value)} className="mt-1 w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-gray-900" required />
                  </label>
                  <label className="block text-sm font-medium text-gray-900">
                    Day paid
                    <input type="date" value={recDay} onChange={(e) => setRecDay(e.target.value)} className="mt-1 w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-gray-900" required />
                  </label>
                </div>
                {options ? (
                  <label className="block text-sm font-medium text-gray-900">
                    Who paid
                    <select value={recPayer} required onChange={(e) => setRecPayer(e.target.value as PaymentPayer)} className="mt-1 w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-ui text-base text-gray-900">
                      {recPayer ? null : <option value="">Pick who paid</option>}
                      {options.payers.map((p) => <option key={p} value={p}>{paymentPayerLabel(options.profileId, p)}</option>)}
                    </select>
                  </label>
                ) : null}
                <label className="block text-sm font-medium text-gray-900">
                  How paid
                  <select value={recMethod} onChange={(e) => setRecMethod(e.target.value as CustomerPaymentMethod)} className="mt-1 w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-gray-900">
                    {CUSTOMER_PAYMENT_METHODS.map((m) => <option key={m} value={m}>{CUSTOMER_PAYMENT_METHOD_LABELS[m]}</option>)}
                  </select>
                </label>
                <label className="block text-sm font-medium text-gray-900">
                  Note (check number…)
                  <input type="text" value={recNote} maxLength={500} onChange={(e) => setRecNote(e.target.value)} className="mt-1 w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-gray-900" />
                </label>
                <button type="submit" disabled={recording} className="w-full min-h-[44px] px-4 py-2 bg-green-600 text-white rounded-lg font-medium hover:bg-green-700 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400">
                  {recording ? 'Saving...' : 'Save payment'}
                </button>
              </form>
            ) : null}

            {availablePayments.length === 0 ? null : (
              <form onSubmit={handleApply} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Or use money already on the job
                  </label>
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {availablePayments.map((payment) => (
                      <label
                        key={payment.id}
                        className={`flex items-center p-3 border rounded-lg cursor-pointer hover:bg-gray-50 ${
                          selectedPayment === payment.id ? 'border-brand-600 bg-brand-50' : 'border-gray-200'
                        }`}
                      >
                        <input
                          type="radio"
                          name="payment"
                          value={payment.id}
                          checked={selectedPayment === payment.id}
                          onChange={() => handleSelectPayment(payment.id)}
                          className="mr-3"
                        />
                        <div className="flex-1">
                          <div className="flex justify-between">
                            <span className="font-medium">
                              {new Date(payment.paid_at + 'T12:00:00').toLocaleDateString()}
                            </span>
                            <span className="text-green-600 font-medium">
                              {formatCurrency(payment.remaining_cents)} available
                            </span>
                          </div>
                          <div className="text-sm text-gray-700">
                            {PAYMENT_TYPE_LABELS[payment.payment_type as keyof typeof PAYMENT_TYPE_LABELS] || payment.payment_type}
                            {' · '}
                            {PAYMENT_METHOD_LABELS[payment.method as keyof typeof PAYMENT_METHOD_LABELS] || payment.method}
                            {' · '}
                            Total: {formatCurrency(payment.amount_cents)}
                          </div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>

                {selectedPayment && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Amount to Apply ($)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      max={(selectedPaymentData?.remaining_cents || 0) / 100}
                      value={applyAmount}
                      onChange={(e) => setApplyAmount(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-lg text-base text-gray-900"
                      required
                    />
                    <p className="text-xs text-gray-700 mt-1">
                      Max: {formatCurrency(Math.min(selectedPaymentData?.remaining_cents || 0, balance.balance_cents))}
                    </p>
                  </div>
                )}

                <div className="flex gap-3 pt-4">
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={applying}
                    className="flex-1 min-h-[44px] px-4 py-2 border border-gray-300 rounded-lg font-medium text-gray-900 hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={applying || !selectedPayment}
                    className="flex-1 min-h-[44px] px-4 py-2 bg-green-600 text-white rounded-lg font-medium hover:bg-green-700 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                  >
                    {applying ? 'Applying...' : 'Apply Payment'}
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  )
}
