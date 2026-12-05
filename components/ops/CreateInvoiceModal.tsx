'use client'

import { useState } from 'react'
import { formatCurrency } from '@/lib/job-payments'
import { DepositInfo } from '@/lib/types/invoices'

interface CreateInvoiceModalProps {
  jobId: string
  jobSource?: 'retail' | 'insurance' | null
  saleAmountCents: number
  /** Contract balance not yet on a non-void invoice (for custom / validation hints) */
  remainingContractCents: number
  depositInfo: DepositInfo
  onClose: () => void
  onCreated: () => void
}

export default function CreateInvoiceModal({
  jobId,
  jobSource,
  saleAmountCents,
  remainingContractCents,
  depositInfo,
  onClose,
  onCreated,
}: CreateInvoiceModalProps) {
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [customAmount, setCustomAmount] = useState('')
  const [customDescription, setCustomDescription] = useState('')
  const isInsuranceJob = jobSource === 'insurance'

  const handleCreate = async (invoiceKind: 'deposit' | 'final' | 'standard') => {
    setCreating(true)
    setError(null)
    try {
      const response = await fetch(`/api/ops/jobs/${jobId}/invoices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ invoice_kind: invoiceKind }),
      })

      if (response.ok) {
        onCreated()
        onClose()
      } else {
        const data = await response.json()
        setError(data.error || 'Failed to create invoice')
      }
    } catch (err) {
      setError('Failed to create invoice')
    } finally {
      setCreating(false)
    }
  }

  const handleCreateCustom = async () => {
    setCreating(true)
    setError(null)
    const parsed = parseFloat(customAmount.replace(/,/g, '').trim())
    if (Number.isNaN(parsed) || parsed <= 0) {
      setError('Enter a valid amount greater than zero')
      setCreating(false)
      return
    }
    const amountCents = Math.round(parsed * 100)
    const maxCustomAmountCents =
      saleAmountCents > 0
        ? (isInsuranceJob ? saleAmountCents : remainingContractCents)
        : 0

    if (saleAmountCents > 0 && amountCents > maxCustomAmountCents) {
      setError(
        isInsuranceJob
          ? `Amount cannot exceed the full contract amount (${formatCurrency(saleAmountCents)})`
          : `Amount cannot exceed remaining contract balance (${formatCurrency(remainingContractCents)} available)`
      )
      setCreating(false)
      return
    }
    try {
      const response = await fetch(`/api/ops/jobs/${jobId}/invoices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          invoice_kind: 'custom',
          amount_cents: amountCents,
          line_description: customDescription.trim() || undefined,
        }),
      })

      if (response.ok) {
        onCreated()
        onClose()
      } else {
        const data = await response.json()
        setError(data.error || 'Failed to create invoice')
      }
    } catch (err) {
      setError('Failed to create invoice')
    } finally {
      setCreating(false)
    }
  }

  const remainingBalance = saleAmountCents - depositInfo.appliedDepositCents
  const canCreateDeposit = depositInfo.hasDeposit && !depositInfo.hasActiveDepositInvoice
  const canCreateFinal = depositInfo.hasActiveDepositInvoice && remainingBalance > 0
  const showCustomAmount = saleAmountCents <= 0 || remainingContractCents > 0

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="fixed inset-0 bg-black/50" onClick={onClose} />
      <div className="relative bg-white rounded-lg shadow-xl w-full max-w-md p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-4">Create Invoice</h2>

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-md text-red-700 text-sm">
            {error}
          </div>
        )}

        {/* Deposit info banner */}
        {depositInfo.hasDeposit && (
          <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
            <div className="flex items-center gap-2 mb-1">
              <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              <span className="font-medium text-blue-900 text-sm">Deposit Recorded</span>
            </div>
            <p className="text-sm text-blue-800">
              {formatCurrency(depositInfo.totalDepositCents)} deposit payment{depositInfo.depositPayments.length > 1 ? 's' : ''} on file
            </p>
            {depositInfo.hasActiveDepositInvoice && (
              <p className="text-xs text-blue-700 mt-1">
                ✓ Deposit invoice already created
              </p>
            )}
          </div>
        )}

        <div className="space-y-3">
          {/* Deposit Invoice Option */}
          {canCreateDeposit && (
            <button
              onClick={() => handleCreate('deposit')}
              disabled={creating}
              className="w-full p-4 border-2 border-green-500 rounded-lg hover:bg-green-50 text-left transition disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300"
            >
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium text-gray-900">Deposit Invoice</div>
                  <div className="text-sm text-gray-900">
                    {formatCurrency(depositInfo.totalDepositCents)} - Auto-applies deposit payment
                  </div>
                </div>
                <span className="px-2 py-1 bg-green-100 text-green-700 text-xs font-medium rounded">
                  Recommended
                </span>
              </div>
            </button>
          )}

          {/* Final Invoice Option */}
          {canCreateFinal && (
            <button
              onClick={() => handleCreate('final')}
              disabled={creating}
              className="w-full p-4 border-2 border-blue-500 rounded-lg hover:bg-blue-50 text-left transition disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300"
            >
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium text-gray-900">Final Invoice</div>
                  <div className="text-sm text-gray-900">
                    {formatCurrency(remainingBalance)} - Remaining balance after deposit
                  </div>
                </div>
                <span className="px-2 py-1 bg-blue-100 text-blue-700 text-xs font-medium rounded">
                  Recommended
                </span>
              </div>
            </button>
          )}

          {/* Custom amount (progress / partial billing) */}
          {showCustomAmount && (
            <div className="p-4 border-2 border-brand-200 rounded-lg bg-brand-50/50 space-y-3">
              <div className="font-medium text-gray-900">Custom amount</div>
              <p className="text-xs text-gray-600">
                {saleAmountCents > 0
                  ? isInsuranceJob
                    ? `Insurance job: invoice any amount up to the full contract value of ${formatCurrency(saleAmountCents)}.`
                    : `Invoice up to ${formatCurrency(remainingContractCents)} remaining on this contract.`
                  : 'Enter any amount for this invoice.'}
              </p>
              <div>
                <label htmlFor="invoice-custom-amount" className="block text-xs font-medium text-gray-700 mb-1">
                  Amount (USD)
                </label>
                <input
                  id="invoice-custom-amount"
                  type="text"
                  inputMode="decimal"
                  value={customAmount}
                  onChange={(e) => setCustomAmount(e.target.value)}
                  placeholder="e.g. 5000.00"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-gray-900"
                  disabled={creating}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="invoice-custom-desc" className="block text-xs font-medium text-gray-700 mb-1">
                  Line description (optional)
                </label>
                <input
                  id="invoice-custom-desc"
                  type="text"
                  value={customDescription}
                  onChange={(e) => setCustomDescription(e.target.value)}
                  placeholder="e.g. Progress payment"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-gray-900"
                  disabled={creating}
                />
              </div>
              <button
                type="button"
                onClick={handleCreateCustom}
                disabled={creating}
                className="w-full min-h-[44px] px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 disabled:bg-gray-100 disabled:text-gray-600 disabled:ring-1 disabled:ring-inset disabled:ring-gray-300 font-medium text-sm"
              >
                Create invoice for this amount
              </button>
            </div>
          )}

          {/* Standard/Full Invoice Option */}
          <button
            onClick={() => handleCreate('standard')}
            disabled={creating}
            className={`w-full p-4 rounded-lg text-left transition disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300 ${
              isInsuranceJob
                ? 'border-2 border-violet-500 hover:bg-violet-50'
                : 'border border-gray-300 hover:bg-gray-50'
            }`}
          >
            <div className="font-medium text-gray-900">
              {isInsuranceJob ? 'Insurance Full Invoice' : 'Full Contract Invoice'}
            </div>
            <div className="text-sm text-gray-900">
              {formatCurrency(saleAmountCents)} - Full contract amount
            </div>
            {isInsuranceJob && (
              <div className="text-xs text-violet-700 mt-1">
                Bills the full approved job amount even if a deposit invoice already exists.
              </div>
            )}
            {depositInfo.hasDeposit && !depositInfo.hasActiveDepositInvoice && (
              <div className="text-xs text-amber-600 mt-1">
                ⚠ Deposit payment will not be auto-applied
              </div>
            )}
          </button>
        </div>

        <div className="mt-6 flex justify-end">
          <button
            onClick={onClose}
            disabled={creating}
            className="px-4 py-2 text-sm text-gray-900 hover:text-black"
          >
            Cancel
          </button>
        </div>

        {creating && (
          <div className="absolute inset-0 bg-white/80 flex items-center justify-center rounded-lg">
            <div className="text-gray-900">Creating invoice...</div>
          </div>
        )}
      </div>
    </div>
  )
}
