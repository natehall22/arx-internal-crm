'use client'

import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Textarea } from '@/components/ui/field'
import { formatCurrency } from '@/lib/job-payments'
import { DepositInfo } from '@/lib/types/invoices'

interface CreateInvoiceModalProps {
  jobId: string
  jobSource?: 'retail' | 'insurance' | null
  saleAmountCents: number
  /** Contract balance not yet on a non-void invoice (for custom / validation hints) */
  remainingContractCents: number
  depositInfo: DepositInfo
  /** The job is billed from its funding plan: full, deposit and final step aside ("Final" would bill held money early). */
  fundingPlan?: boolean
  onClose: () => void
  onCreated: () => void
}

type CreateBody = { invoice_kind: 'deposit' | 'final' | 'standard' | 'custom'; amount_cents?: number; line_description?: string }

export default function CreateInvoiceModal({
  jobId,
  jobSource,
  saleAmountCents,
  remainingContractCents,
  depositInfo,
  fundingPlan = false,
  onClose,
  onCreated,
}: CreateInvoiceModalProps) {
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [customAmount, setCustomAmount] = useState('')
  const [customDescription, setCustomDescription] = useState('')
  // The job's invoices already cover its contract: the request that was refused, waiting for a reason to bill again.
  const [billAgain, setBillAgain] = useState<CreateBody | null>(null)
  const [billAgainReason, setBillAgainReason] = useState('')
  // One key per opening of this sheet: a double click (or a retry) makes ONE invoice. Armed at the tap, before any await.
  const requestKey = useRef(typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`)
  const busy = useRef(false)
  const isInsuranceJob = jobSource === 'insurance'

  const send = async (payload: CreateBody, reason?: string) => {
    if (busy.current) return
    busy.current = true
    setCreating(true)
    setError(null)
    try {
      const response = await fetch(`/api/ops/jobs/${jobId}/invoices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ ...payload, request_key: requestKey.current, ...(reason ? { bill_again_reason: reason } : {}) }),
      })
      if (response.ok) {
        onCreated()
        onClose()
        return
      }
      const data = await response.json().catch(() => ({}))
      setError(data.error || 'Failed to create invoice')
      if (response.status === 409 && (data.code === 'already_invoiced' || data.code === 'over_contract')) setBillAgain(payload)
    } catch {
      setError('Failed to create invoice')
    } finally {
      busy.current = false
      setCreating(false)
    }
  }

  const handleCreate = (invoiceKind: 'deposit' | 'final' | 'standard') => send({ invoice_kind: invoiceKind })

  const handleCreateCustom = async () => {
    setError(null)
    const parsed = parseFloat(customAmount.replace(/,/g, '').trim())
    if (Number.isNaN(parsed) || parsed <= 0) {
      setError('Enter a valid amount greater than zero')
      return
    }
    const amountCents = Math.round(parsed * 100)
    if (isInsuranceJob && saleAmountCents > 0 && amountCents > saleAmountCents) {
      setError(`Amount cannot exceed the full contract amount (${formatCurrency(saleAmountCents)})`)
      return
    }
    // Past what the contract has left: the server refuses and offers "Bill again anyway" with a reason.
    await send({ invoice_kind: 'custom', amount_cents: amountCents, line_description: customDescription.trim() || undefined })
  }

  const confirmBillAgain = async () => {
    if (!billAgain) return
    const reason = billAgainReason.trim()
    if (!reason) {
      setError('Say why this job is being billed again.')
      return
    }
    await send(billAgain, reason)
  }

  const remainingBalance = saleAmountCents - depositInfo.appliedDepositCents
  const canCreateDeposit = !fundingPlan && depositInfo.hasDeposit && !depositInfo.hasActiveDepositInvoice
  const canCreateFinal = !fundingPlan && depositInfo.hasActiveDepositInvoice && remainingBalance > 0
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

        {billAgain && (
          <div className="mb-4 space-y-3 rounded-ui border border-amber-300 bg-amber-50 p-3">
            <p className="text-sm text-gray-900">
              Only bill again if the customer really owes more (for example extra work not on the contract). Otherwise void the extra invoice instead.
            </p>
            <Field label="Why bill again?">
              {(f) => <Textarea {...f} value={billAgainReason} onChange={(e) => setBillAgainReason(e.target.value)} maxLength={500} disabled={creating} />}
            </Field>
            <div className="flex gap-2">
              <Button type="button" onClick={confirmBillAgain} disabled={creating || !billAgainReason.trim()}>
                Bill again anyway
              </Button>
              <Button type="button" variant="secondary" onClick={() => { setBillAgain(null); setBillAgainReason(''); setError(null) }} disabled={creating}>
                Don&apos;t bill
              </Button>
            </div>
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
              className="w-full p-4 border-2 border-green-500 rounded-lg hover:bg-green-50 text-left transition disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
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
              className="w-full p-4 border-2 border-blue-500 rounded-lg hover:bg-blue-50 text-left transition disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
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
                className="w-full min-h-[44px] px-4 py-2 bg-brand-700 text-white rounded-lg hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 font-medium text-sm"
              >
                Create invoice for this amount
              </button>
            </div>
          )}

          {/* Standard/Full Invoice Option */}
          {fundingPlan ? <p className="text-base text-ink">This job has a funding plan. Bill draws, the deposit and the final payment from Funding.</p> : <button
            onClick={() => handleCreate('standard')}
            disabled={creating}
            className={`w-full p-4 rounded-lg text-left transition disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300 ${
              isInsuranceJob
                ? 'border-2 border-violet-500 hover:bg-violet-50'
                : 'border border-gray-300 hover:bg-gray-50'
            }`}
          >
            <div className="font-medium text-gray-900">
              {isInsuranceJob ? 'Insurance Full Invoice' : 'Full Contract Invoice'}
            </div>
            <div className="text-sm text-gray-900">
              {remainingContractCents > 0 && remainingContractCents < saleAmountCents
                ? `${formatCurrency(remainingContractCents)} - What the contract has left after earlier invoices`
                : `${formatCurrency(saleAmountCents)} - Full contract amount`}
            </div>
            {depositInfo.hasDeposit && !depositInfo.hasActiveDepositInvoice && (
              <div className="text-xs text-amber-600 mt-1">
                ⚠ Deposit payment will not be auto-applied
              </div>
            )}
          </button>}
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
