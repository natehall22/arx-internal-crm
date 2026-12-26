'use client'

import { useState } from 'react'
import CompanyMark from '@/components/CompanyMark'
import { CustomerNotice, CUSTOMER_PRIMARY, SignProgress } from '@/components/customer/ui'
import SignaturePad from '@/components/contracts/SignaturePad'
import ConsentBlock from '@/components/signing/ConsentBlock'
import DeclineBox from '@/components/signing/DeclineBox'
import { useSigningBeacon } from '@/components/signing/useSigningBeacon'
import { customerPageVars } from '@/lib/company-look'
import { CHANGE_ORDER_AGREEMENT } from '@/lib/contracts/terms'
import type { ConsentDisclosure } from '@/lib/signing/consent'

interface ChangeOrder {
  co_number: string
  description: string
  customer_print_name: string
  updated_total: number
}

interface CustomerSigningFormProps {
  changeOrder: ChangeOrder
  token: string
  consent?: ConsentDisclosure | null
  declineEnabled?: boolean
  companyName?: string
  logoHref?: string | null
  color?: string
}

export default function CustomerSigningForm({ changeOrder, token, consent = null, declineEnabled = false, companyName: givenName, logoHref = null, color }: CustomerSigningFormProps) {
  const companyName = givenName || 'the company'
  const company = givenName ? { name: givenName, logoHref, color } : undefined
  useSigningBeacon('change-order', token)
  const [consentAccepted, setConsentAccepted] = useState(false)
  const [declined, setDeclined] = useState(false)
  const [printName, setPrintName] = useState(changeOrder.customer_print_name || '')
  const [signature, setSignature] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pdfUrl, setPdfUrl] = useState<string | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (!printName.trim()) {
      setError('Please enter your printed name.')
      return
    }
    if (!signature) {
      setError('Please add your signature.')
      return
    }

    if (consent && !consentAccepted) {
      setError('Please agree to sign electronically before you sign.')
      return
    }

    setSubmitting(true)
    try {
      const response = await fetch('/api/change-orders/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          printName: printName.trim(),
          signature,
          ...(consent ? { consent: { accepted: true, version: consent.version } } : {}),
        }),
      })

      const data = await response.json()
      if (!response.ok) {
        throw new Error(data.error || 'Failed to sign change order')
      }

      setPdfUrl(data.pdfUrl || null)
      setSuccess(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sign change order')
    } finally {
      setSubmitting(false)
    }
  }

  if (declined) {
    return (
      <CustomerNotice title="Thank you for letting us know" company={company}>
        <p className="text-base">We have told {companyName}. Nothing was signed.</p>
      </CustomerNotice>
    )
  }

  if (success) {
    return (
      <CustomerNotice title="Change Order Signed" company={company}>
        <p className="mb-5 text-base">Thank you. Your signed copy is now available.</p>
        {pdfUrl && (
          <a href={pdfUrl} target="_blank" rel="noopener noreferrer" className={`${CUSTOMER_PRIMARY} inline-flex items-center`}>
            Download Signed Change Order
          </a>
        )}
      </CustomerNotice>
    )
  }

  const needed = [!!printName.trim(), !!signature, ...(consent ? [consentAccepted] : [])]

  return (
    <div style={customerPageVars(color)} className="flex min-h-screen flex-col items-center justify-center bg-[#f7f6f2] px-3 py-4 text-ink sm:p-4">
      {company ? <div className="mb-4 flex justify-center"><CompanyMark name={company.name} logoHref={company.logoHref} /></div> : null}
      <form onSubmit={handleSubmit} className="max-w-2xl w-full bg-white rounded-2xl border border-surface-line shadow-sm p-4 sm:p-6 space-y-5 max-sm:[&_input:not([type=checkbox]):not([type=radio])]:min-h-[44px] max-sm:[&_input]:text-base max-sm:[&_select]:min-h-[44px] max-sm:[&_select]:text-base max-sm:[&_textarea]:text-base">
        <div>
          <h1 className="text-2xl font-semibold">Sign Change Order {changeOrder.co_number}</h1>
          <p className="mt-1 text-base">
            Please review the change summary below and sign electronically.
          </p>
        </div>

        <div className="rounded-lg bg-inset p-4 text-base space-y-2">
          <p><strong>Updated Total:</strong> ${Number(changeOrder.updated_total || 0).toLocaleString()}</p>
          <p><strong>Description:</strong> {changeOrder.description}</p>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-base text-red-800">{error}</div>
        )}

        <p data-testid="change-order-agreement" className="text-base leading-relaxed text-[#2c2c2a]">
          {CHANGE_ORDER_AGREEMENT}
        </p>

        <div>
          <label className="block text-base font-medium mb-1">Print Name</label>
          <input
            value={printName}
            onChange={(e) => setPrintName(e.target.value)}
            className="w-full min-h-[48px] px-3 py-2 border border-[#a8a69f] rounded-lg text-base text-black bg-white"
            placeholder="Your full name"
          />
        </div>

        <div>
          <label className="block text-base font-medium mb-1">Signature</label>
          <SignaturePad onChange={setSignature} value={signature} width={500} height={150} />
        </div>

        {consent && <ConsentBlock disclosure={consent} checked={consentAccepted} onChange={setConsentAccepted} />}

        <div>
          <SignProgress done={needed.filter(Boolean).length} total={needed.length} />
          <button type="submit" disabled={submitting} className={`${CUSTOMER_PRIMARY} w-full`}>
            {submitting ? 'Submitting...' : 'Sign Change Order'}
          </button>
        </div>
        {declineEnabled && <DeclineBox kind="change-order" token={token} companyName={companyName} onDeclined={() => setDeclined(true)} />}
      </form>
    </div>
  )
}
