'use client'

import { useOrgBrandNames, useOrgFeatures } from '@/hooks/useOrgFeatures'
import { useState, useEffect } from 'react'
import SignaturePad from '@/components/contracts/SignaturePad'
import ConsentBlock from '@/components/signing/ConsentBlock'
import type { ConsentDisclosure } from '@/lib/signing/consent'
import { ESIGN_CONSENT_VERSION } from '@/lib/signing/consent'
import { filesObjectHref } from '@/lib/files/files-object'
import { formatMoney } from '@/lib/format'
import { Field, Input, Select } from '@/components/ui/field'
import { parseDraftFloat, previewNumber } from '@/lib/numeric-input-draft'

interface ChangeOrderModalProps {
  isOpen: boolean
  onClose: () => void
  projectId: string
  projectAddress: string
  customerName: string
  customerEmail: string | null
  originalContractAmount: number
  originalContractDate: string | null
  originalContractId: string | null
  paymentMethod: string | null
  /** null = this person may not see what was paid; the server works out the remaining balance. */
  amountCollected: number | null
  jobId: string | null
  repName: string
  nextCoNumber: string
  onSuccess: () => void
}

export default function ChangeOrderModal({
  isOpen,
  onClose,
  projectId,
  projectAddress,
  customerName,
  customerEmail,
  originalContractAmount,
  originalContractDate,
  originalContractId,
  paymentMethod,
  amountCollected,
  jobId,
  repName,
  nextCoNumber,
  onSuccess,
}: ChangeOrderModalProps) {
  const brandNames = useOrgBrandNames()
  const [description, setDescription] = useState('')
  const [updatedTotal, setUpdatedTotal] = useState(String(originalContractAmount))
  const [updatedRemaining, setUpdatedRemaining] = useState('0')
  const updatedTotalNum = previewNumber(updatedTotal)
  const updatedRemainingNum = previewNumber(updatedRemaining)

  const [signingMode, setSigningMode] = useState<'in_person' | 'send_to_customer'>('send_to_customer')
  const [customerPrintName, setCustomerPrintName] = useState('')
  /** The drawing, and what was on the screen when it was made: it counts only while that still stands. */
  const [signedAs, setSignedAs] = useState<{ image: string; under: string } | null>(null)
  const [signatureCleared, setSignatureCleared] = useState(false)
  /** What was paid, for someone who may see it; the server's newer figure replaces the page's when a payment came in meanwhile. */
  const [collected, setCollected] = useState(amountCollected)
  /** Reading the payments again as signing here starts: no figure and no signature until it is back. */
  const [checkingPaid, setCheckingPaid] = useState(false)
  const [customerEmailInput, setCustomerEmailInput] = useState(customerEmail || '')
  const [repPrintName, setRepPrintName] = useState(repName)
  const [repSignature, setRepSignature] = useState<string | null>(null)
  
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [pdfUrl, setPdfUrl] = useState<string | null>(null)
  const [signingUrl, setSigningUrl] = useState<string | null>(null)
  const [linkCopied, setLinkCopied] = useState(false)
  // The e-sign notice for an in-person signature, when the company's consent step is on (null = nothing to show).
  const [consent, setConsent] = useState<ConsentDisclosure | null>(null)
  const [consentAccepted, setConsentAccepted] = useState(false)
  useEffect(() => {
    if (signingMode !== 'in_person') return
    let live = true
    fetch('/api/signing/consent', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live && d?.required && d.disclosure) setConsent(d.disclosure as ConsentDisclosure) })
      .catch(() => undefined)
    return () => { live = false }
  }, [signingMode])

  // Home builders: work days the change adds, and who pays (from the job's funding plan). Not asked anywhere else.
  const planOn = useOrgFeatures().fundingPlan
  const [choices, setChoices] = useState<{ addedDays: boolean; payers: Array<{ id: string; name: string }> } | null>(null)
  const [choicesFailed, setChoicesFailed] = useState(false)
  const [addedDays, setAddedDays] = useState('')
  const [fundingPayerId, setFundingPayerId] = useState('')
  useEffect(() => {
    if (!isOpen || !planOn) return
    let live = true
    setAddedDays('')
    setFundingPayerId('')
    setChoicesFailed(false)
    fetch(`/api/change-orders/choices${jobId ? `?jobId=${encodeURIComponent(jobId)}` : ''}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('not loaded'))))
      .then((d) => { if (live) setChoices(d) })
      .catch(() => { if (live) setChoicesFailed(true) })
    return () => { live = false }
  }, [isOpen, planOn, jobId])

  const today = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

  const isInsurance = paymentMethod === 'insurance'

  useEffect(() => {
    if (!isInsurance && collected !== null) {
      setUpdatedRemaining(String(Math.max(0, updatedTotalNum - collected)))
    }
  }, [updatedTotalNum, collected, isInsurance])

  useEffect(() => {
    if (isOpen) {
      setDescription('')
      setUpdatedTotal(String(originalContractAmount))
      setUpdatedRemaining(isInsurance ? '0' : String(Math.max(0, originalContractAmount - (amountCollected ?? 0))))
      setSigningMode('send_to_customer')
      setCustomerPrintName('')
      setSignedAs(null)
      setSignatureCleared(false)
      setCollected(amountCollected)
      setCustomerEmailInput(customerEmail || '')
      setRepPrintName(repName)
      setRepSignature(null)
      setError(null)
      setSuccess(false)
      setPdfUrl(null)
      setSigningUrl(null)
      setLinkCopied(false)
    }
  }, [isOpen, originalContractAmount, amountCollected, repName, isInsurance, customerEmail])

  // Signing here: the balance the document will print, from the server when this person may not see what was paid.
  const [remaining, setRemaining] = useState<{ forTotal: number; amount: number | null } | null>(null)
  const [remainingTry, setRemainingTry] = useState(0)
  const askServer = isOpen && !success && signingMode === 'in_person' && !isInsurance && collected === null && updatedTotalNum > 0
  useEffect(() => {
    if (!askServer) return
    let live = true
    setRemaining(null)
    // A moment after the last key, so typing a total asks once.
    const timer = setTimeout(async () => {
      const res = await fetch('/api/change-orders/remaining', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId, jobId, updatedTotal: updatedTotalNum }) }).catch(() => null)
      const data = res?.ok ? await res.json().catch(() => null) : null
      if (live) setRemaining({ forTotal: updatedTotalNum, amount: typeof data?.updatedRemaining === 'number' ? data.updatedRemaining : null })
    }, 400)
    return () => { live = false; clearTimeout(timer) }
  }, [askServer, projectId, jobId, updatedTotalNum, remainingTry])
  // Someone who sees payments starts from the page's figure, which may be minutes old: read it again when signing here starts,
  // so a payment just taken doesn't make the customer sign twice. A failed read keeps the page's figure (saving checks it again).
  const signHere = async () => {
    const wasHere = signingMode === 'in_person'
    setSigningMode('in_person')
    const total = updatedTotalNum > 0 ? updatedTotalNum : originalContractAmount
    if (wasHere || isInsurance || collected === null || !(total > 0)) return
    setCheckingPaid(true)
    const res = await fetch('/api/change-orders/remaining', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId, jobId, updatedTotal: total }) }).catch(() => null)
    const data = res?.ok ? await res.json().catch(() => null) : null
    if (typeof data?.updatedRemaining === 'number') setCollected(Math.round((total - data.updatedRemaining) * 100) / 100)
    setCheckingPaid(false)
  }
  /** null = not known (yet): the customer can't sign under a missing figure. */
  const printedRemaining = isInsurance ? parseDraftFloat(updatedRemaining) : checkingPaid ? null : collected !== null ? updatedTotalNum - collected : remaining?.forTotal === updatedTotalNum ? remaining.amount : null
  const remainingFailed = askServer && remaining?.forTotal === updatedTotalNum && remaining.amount === null

  // Everything the customer reads before signing. If any of it changes, the signature was given for something else.
  const terms = JSON.stringify([nextCoNumber, originalContractAmount, updatedTotalNum, printedRemaining, description, ...(addedDays ? [addedDays] : [])])
  const customerSignature = signedAs?.under === terms ? signedAs.image : null
  useEffect(() => {
    if (checkingPaid || !signedAs || signedAs.under === terms) return
    setSignedAs(null)
    setSignatureCleared(true)
  }, [signedAs, terms, checkingPaid])

  const handleSubmit = async (mode: 'in_person' | 'send_to_customer') => {
    setError(null)

    if (!description.trim()) {
      setError('Description of change is required')
      return
    }
    const updatedTotalValue = parseDraftFloat(updatedTotal, { required: true }) ?? 0
    if (updatedTotalValue <= 0) {
      setError('Updated total project cost is required')
      return
    }
    const updatedRemainingValue = isInsurance ? parseDraftFloat(updatedRemaining) : collected === null ? null : updatedTotalValue - collected
    if (isInsurance && updatedRemainingValue === null) {
      setError('Updated remaining balance is required for insurance jobs')
      return
    }
    if (addedDays.trim() && !(Number.isInteger(Number(addedDays)) && Number(addedDays) >= 0 && Number(addedDays) <= 365)) {
      setError('Added days is a whole number, up to 365')
      return
    }
    if (mode === 'in_person' && printedRemaining === null) {
      setError('The remaining balance has not loaded yet. The customer needs to see it before signing.')
      return
    }
    if (mode === 'in_person' && !customerPrintName.trim()) {
      setError('Customer print name is required')
      return
    }
    if (mode === 'in_person' && !customerSignature) {
      setError('Customer signature is required')
      return
    }
    if (!repPrintName.trim()) {
      setError('Rep print name is required')
      return
    }
    if (!repSignature) {
      setError('Rep signature is required')
      return
    }

    if (mode === 'in_person' && consent && !consentAccepted) {
      setError('The customer needs to agree to sign electronically first')
      return
    }

    const finalCustomerPrintName = mode === 'in_person' ? customerPrintName.trim() : customerName
    const finalCustomerSignature = mode === 'in_person' ? customerSignature : null
    const finalCustomerEmail = mode === 'send_to_customer' ? customerEmailInput.trim() || null : customerEmail

    setIsSubmitting(true)

    try {
      const response = await fetch('/api/change-orders/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId,
          jobId,
          coNumber: nextCoNumber,
          description: description.trim(),
          originalAmount: originalContractAmount,
          updatedTotal: updatedTotalValue,
          updatedRemaining: updatedRemainingValue,
          ...(mode === 'in_person' ? { shownRemaining: printedRemaining } : {}),
          customerPrintName: finalCustomerPrintName,
          customerSignature: finalCustomerSignature,
          repName: repPrintName.trim(),
          repSignature,
          originalContractId,
          originalContractDate,
          paymentMethod,
          customerName,
          customerEmail: finalCustomerEmail,
          projectAddress,
          ...(addedDays.trim() ? { addedDays: Number(addedDays) } : {}),
          ...(fundingPayerId ? { fundingPayerId } : {}),
          signingMode: mode,
          ...(mode === 'in_person' && consent ? { consent: { accepted: consentAccepted, version: consent.version ?? ESIGN_CONSENT_VERSION } } : {}),
        }),
      })

      const data = await response.json()

      if (!response.ok) {
        if (data.code === 'balance_changed') {
          // A payment came in while the form was open: the new figure is shown, which clears the signature given under the old one.
          if (collected === null) setRemaining({ forTotal: updatedTotalNum, amount: data.updatedRemaining })
          else setCollected(Math.round((updatedTotalNum - data.updatedRemaining) * 100) / 100)
        }
        throw new Error(data.error || 'Failed to create change order')
      }

      setSuccess(true)
      setPdfUrl(data.pdfUrl)
      setSigningUrl(data.signingUrl || null)
      onSuccess()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create change order')
    } finally {
      setIsSubmitting(false)
    }
  }

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex min-h-full items-start justify-center p-4 sm:p-6">
        <div 
          className="fixed inset-0 bg-black/50 transition-opacity" 
          onClick={onClose}
        />
        
        <div className="relative w-full max-w-lg bg-white rounded-xl shadow-2xl my-4 sm:my-8">
          {/* Header */}
          <div className="sticky top-0 z-10 bg-white border-b px-4 py-4 sm:px-6 rounded-t-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-lg sm:text-xl font-bold text-gray-900">
                New Change Order
              </h2>
              <button
                onClick={onClose}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-gray-600 hover:text-gray-900 hover:bg-gray-100"
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          {/* Content */}
          <div className="px-4 py-4 sm:px-6 sm:py-6 space-y-5">
            {success ? (
              <div className="text-center py-8">
                <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <svg className="w-8 h-8 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                  </svg>
                </div>
                <h3 className="text-xl font-bold text-gray-900 mb-2">Change Order Created!</h3>
                <p className="text-gray-600 mb-6">
                  {signingUrl
                    ? `${nextCoNumber} is ready for the customer's signature.`
                    : `${nextCoNumber} has been saved successfully.`}
                </p>
                {signingUrl && (
                  <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 text-left space-y-3">
                    <p>
                      {customerEmailInput.trim()
                        ? `Emailed to ${customerEmailInput.trim()}. You can also copy the link below to text it yourself.`
                        : `No email on file — copy the link below to text or share it with the customer.`}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(signingUrl)
                        setLinkCopied(true)
                      }}
                      className="w-full py-3 bg-amber-600 text-white font-medium rounded-lg hover:bg-amber-700 min-h-[44px]"
                    >
                      {linkCopied ? 'Link Copied!' : 'Copy Signing Link'}
                    </button>
                  </div>
                )}
                {filesObjectHref(pdfUrl) && (
                  <a
                    href={filesObjectHref(pdfUrl) ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-6 py-3 bg-green-600 text-white font-medium rounded-lg hover:bg-green-700 min-h-[48px]"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                    </svg>
                    View PDF
                  </a>
                )}
                <button
                  onClick={onClose}
                  className="block w-full mt-4 px-6 py-3 text-gray-600 font-medium hover:text-gray-800 min-h-[48px]"
                >
                  Close
                </button>
              </div>
            ) : (
              <>
                {error && (
                  <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-base">
                    {error}
                  </div>
                )}

                {/* Read-only fields */}
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Change Order #
                    </label>
                    <div className="px-3 py-3 bg-gray-100 rounded-lg text-base font-medium text-gray-900">
                      {nextCoNumber}
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Date
                    </label>
                    <div className="px-3 py-3 bg-gray-100 rounded-lg text-base text-gray-900">
                      {today}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Job Address
                  </label>
                  <div className="px-3 py-3 bg-gray-100 rounded-lg text-base text-gray-900">
                    {projectAddress}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Customer Name
                  </label>
                  <div className="px-3 py-3 bg-gray-100 rounded-lg text-base text-gray-900">
                    {customerName}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Original Contract Amount
                  </label>
                  <div className="px-3 py-3 bg-gray-100 rounded-lg text-base font-medium text-gray-900">
                    ${originalContractAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                  </div>
                </div>

                {/* Description */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Description of Change <span className="text-red-500">*</span>
                  </label>
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={4}
                    className="w-full px-3 py-3 border border-gray-300 rounded-lg text-base text-black bg-white focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                    placeholder="Describe the changes to the scope of work..."
                    style={{ color: '#000000', backgroundColor: '#ffffff' }}
                  />
                </div>

                {/* Updated Total */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Updated Total Project Cost <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-700 text-base">$</span>
                    <input
                      type="number"
                      value={updatedTotal}
                      onChange={(e) => setUpdatedTotal(e.target.value)}
                      className="w-full pl-8 pr-3 py-3 border border-gray-300 rounded-lg text-base text-black bg-white focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                      style={{ color: '#000000', backgroundColor: '#ffffff' }}
                      step="0.01"
                      min="0"
                    />
                  </div>
                </div>

                {/* Updated Remaining Balance */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Updated Remaining Balance
                    {isInsurance && <span className="text-red-500"> *</span>}
                  </label>
                  {isInsurance ? (
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-700 text-base">$</span>
                      <input
                        type="number"
                        value={updatedRemaining}
                        onChange={(e) => setUpdatedRemaining(e.target.value)}
                        className="w-full pl-8 pr-3 py-3 border border-gray-300 rounded-lg text-base text-black bg-white focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                        style={{ color: '#000000', backgroundColor: '#ffffff' }}
                        step="0.01"
                        min="0"
                      />
                    </div>
                  ) : collected === null ? (
                    <p className="rounded-ui bg-inset px-3 py-3 text-base text-ink">{signingMode === 'in_person' ? 'Shown below, where the customer signs' : 'Worked out from the payments when you send it'}</p>
                  ) : (
                    <div className="px-3 py-3 bg-gray-100 rounded-lg">
                      <span className="text-base font-medium text-gray-900">
                        ${(updatedTotalNum - collected).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      </span>
                      <span className="text-sm text-gray-600 ml-2">
                        (${updatedTotalNum.toLocaleString()} - ${collected.toLocaleString()} collected)
                      </span>
                    </div>
                  )}
                </div>

                {choicesFailed ? <p role="alert" className="text-base text-ink">Added days and who pays could not be loaded. Close this and open it again to fill them in.</p> : null}
                {choices?.addedDays ? (
                  <div data-testid="change-order-plan" className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field label="Work days added" hint="Printed on the change order. Once it is signed, you confirm the new finish date on the schedule.">
                      {(f) => <Input {...f} type="number" inputMode="numeric" min={0} max={365} step={1} value={addedDays} onChange={(e) => setAddedDays(e.target.value)} placeholder="0" />}
                    </Field>
                    {choices.payers.length > 0 && updatedTotalNum > originalContractAmount ? (
                      <Field label="Who pays" hint="For the office. Goes on the funding plan once it is signed.">
                        {(f) => (
                          <Select {...f} value={fundingPayerId} onChange={(e) => setFundingPayerId(e.target.value)}>
                            <option value="">Decide later</option>
                            {choices.payers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                          </Select>
                        )}
                      </Field>
                    ) : null}
                  </div>
                ) : null}

                {/* Divider */}
                <div className="border-t border-gray-200 pt-5">
                  <h3 className="text-base font-semibold text-gray-900 mb-4">How will this be signed?</h3>
                </div>

                {/* Signing mode toggle */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setSigningMode('send_to_customer')}
                    className={`text-left rounded-lg border-2 p-4 transition-colors ${
                      signingMode === 'send_to_customer'
                        ? 'border-brand-700 bg-brand-50'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <p className="font-semibold text-gray-900">Send to customer</p>
                    <p className="text-sm text-gray-600 mt-1">
                      Email a link, or copy it to text yourself. The customer signs on their own device.
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => void signHere()}
                    className={`text-left rounded-lg border-2 p-4 transition-colors ${
                      signingMode === 'in_person'
                        ? 'border-brand-700 bg-brand-50'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <p className="font-semibold text-gray-900">Sign in person now</p>
                    <p className="text-sm text-gray-600 mt-1">
                      Use this device to collect the customer's signature right now.
                    </p>
                  </button>
                </div>

                {signingMode === 'send_to_customer' ? (
                  <div className="bg-gray-50 rounded-lg p-4">
                    <h4 className="text-sm font-semibold text-gray-700 mb-3">Customer</h4>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Email (optional)
                    </label>
                    <input
                      type="email"
                      value={customerEmailInput}
                      onChange={(e) => setCustomerEmailInput(e.target.value)}
                      className="w-full px-3 py-3 border border-gray-300 rounded-lg text-base text-black bg-white focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                      style={{ color: '#000000', backgroundColor: '#ffffff' }}
                      placeholder="customer@email.com"
                    />
                    <p className="text-sm text-gray-700 mt-2">
                      {customerEmailInput.trim()
                        ? "We'll email this link, and you'll also get a copyable link to text if you'd like."
                        : "No email? Leave this blank — you'll still get a link to copy and text after saving."}
                    </p>
                  </div>
                ) : (
                  <div className="bg-gray-50 rounded-lg p-4">
                    <h4 className="text-sm font-semibold text-gray-700 mb-3">Customer</h4>
                    <div className="space-y-3">
                      <div data-testid="signing-figures" className="text-base text-ink">
                        <p className="font-semibold tabular-nums">New total {formatMoney(updatedTotalNum)}</p>
                        {printedRemaining !== null ? <p className="font-semibold tabular-nums">Remaining balance {formatMoney(printedRemaining)}</p>
                          : remainingFailed ? <p role="alert">The remaining balance could not be loaded. <button type="button" onClick={() => setRemainingTry((n) => n + 1)} className="min-h-tap font-semibold underline">Try again</button></p>
                          : <p>Remaining balance: {updatedTotalNum > 0 ? 'loading…' : 'enter the new total first'}</p>}
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Print Name <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="text"
                          value={customerPrintName}
                          onChange={(e) => setCustomerPrintName(e.target.value)}
                          className="w-full px-3 py-3 border border-gray-300 rounded-lg text-base text-black bg-white focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                          style={{ color: '#000000', backgroundColor: '#ffffff' }}
                          placeholder="Customer's full name"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Signature <span className="text-red-500">*</span>
                        </label>
                        {signatureCleared && !customerSignature ? <p role="status" data-testid="signature-cleared" className="mb-2 text-base font-semibold text-ink">The change order was edited after the customer signed, so their signature was cleared. Have them read it again and sign.</p> : null}
                        {printedRemaining === null || updatedTotalNum <= 0 ? <p className="text-base text-ink">The customer can sign once the remaining balance is showing above.</p> : (
                          <SignaturePad
                            onChange={(image) => { setSignedAs(image ? { image, under: terms } : null); if (image) setSignatureCleared(false) }}
                            value={customerSignature}
                            width={350}
                            height={120}
                          />
                        )}
                      </div>
                      {consent && <ConsentBlock disclosure={consent} checked={consentAccepted} onChange={setConsentAccepted} />}
                    </div>
                  </div>
                )}

                {/* Rep Signature */}
                <div className="bg-gray-50 rounded-lg p-4">
                  <h4 className="text-sm font-semibold text-gray-700 mb-3">{brandNames.shortName} Representative</h4>
                  <div className="space-y-3">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Print Name <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        value={repPrintName}
                        onChange={(e) => setRepPrintName(e.target.value)}
                        className="w-full px-3 py-3 border border-gray-300 rounded-lg text-base text-black bg-white focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                        style={{ color: '#000000', backgroundColor: '#ffffff' }}
                        placeholder="Rep's full name"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Signature <span className="text-red-500">*</span>
                      </label>
                      <SignaturePad
                        onChange={setRepSignature}
                        value={repSignature}
                        width={350}
                        height={120}
                      />
                    </div>
                  </div>
                </div>

                {/* Submit Button */}
                <div>
                  <button
                    onClick={() => handleSubmit(signingMode)}
                    disabled={isSubmitting}
                    className="w-full py-4 bg-brand-700 text-white font-semibold rounded-lg hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 disabled:cursor-not-allowed min-h-[52px] text-base"
                  >
                    {isSubmitting ? (
                      <span className="flex items-center justify-center gap-2">
                        <svg className="animate-spin h-5 w-5" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                        </svg>
                        {signingMode === 'in_person' ? 'Generating...' : 'Sending...'}
                      </span>
                    ) : signingMode === 'in_person' ? (
                      'Generate & Save Change Order'
                    ) : (
                      'Send to Customer for Signature'
                    )}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
