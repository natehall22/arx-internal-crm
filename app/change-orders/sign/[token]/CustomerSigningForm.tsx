'use client'

import { useState } from 'react'
import CompanyMark from '@/components/CompanyMark'
import { MissingHint, Need, useMissing } from '@/components/customer/missing'
import { CustomerContact, CustomerNotice, CUSTOMER_PRIMARY } from '@/components/customer/ui'
import SignaturePad from '@/components/contracts/SignaturePad'
import ConsentBlock from '@/components/signing/ConsentBlock'
import DeclineBox from '@/components/signing/DeclineBox'
import { useSigningBeacon } from '@/components/signing/useSigningBeacon'
import { customerPageVars } from '@/lib/company-look'
import { CHANGE_ORDER_AGREEMENT } from '@/lib/contracts/terms'
import { formatMoney } from '@/lib/format'
import type { ConsentDisclosure } from '@/lib/signing/consent'

interface ChangeOrder {
  co_number: string
  description: string
  customer_print_name: string
  updated_total: number
  /** What is left to pay after this change, as the signed document prints it. */
  updated_remaining: number | string | null
  /** Work days the change adds, when the company fills it in. */
  added_days?: number | null
  /** The total before this change, as stored on the change order. */
  original_amount?: number | string | null
  address?: string | null
}

interface CustomerSigningFormProps {
  changeOrder: ChangeOrder
  token: string
  consent?: ConsentDisclosure | null
  declineEnabled?: boolean
  companyName?: string
  logoHref?: string | null
  color?: string
  phone?: string
  email?: string
}

export default function CustomerSigningForm({ changeOrder, token, consent = null, declineEnabled = false, companyName: givenName, logoHref = null, color, phone, email }: CustomerSigningFormProps) {
  const companyName = givenName || 'the company'
  const company = givenName ? { name: givenName, logoHref, color, phone, email } : undefined
  useSigningBeacon('change-order', token)
  const [consentAccepted, setConsentAccepted] = useState(false)
  const [declined, setDeclined] = useState(false)
  const [printName, setPrintName] = useState(changeOrder.customer_print_name || '')
  const [signature, setSignature] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pdfUrl, setPdfUrl] = useState<string | null>(null)

  // What signing needs, in the order it is checked.
  const todo = useMissing([
    ...(printName.trim() ? [] : [{ key: 'name', label: 'your name', message: 'Please enter your printed name.' }]),
    ...(signature ? [] : [{ key: 'signature', label: 'your signature', message: 'Please add your signature.' }]),
    ...(consent && !consentAccepted ? [{ key: 'consent', label: 'agree to sign electronically', message: 'Please agree to sign electronically before you sign.' }] : []),
  ])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (todo.missing.length > 0) return todo.ask()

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

  // The same figures the signed document prints: the stored totals before and after. No earlier total on file = no change line.
  const total = Number(changeOrder.updated_total)
  const before = Number(changeOrder.original_amount)
  const change = Number.isFinite(total) && Number.isFinite(before) && before > 0 ? total - before : null

  return (
    <div style={customerPageVars(color)} className="flex min-h-screen flex-col items-center justify-center bg-[#f7f6f2] px-3 py-4 text-ink sm:p-4">
      {company ? <div className="mb-4 flex justify-center"><CompanyMark name={company.name} logoHref={company.logoHref} /></div> : null}
      <form noValidate onSubmit={handleSubmit} className="max-w-2xl w-full bg-white rounded-2xl border border-surface-line shadow-sm p-4 sm:p-6 space-y-5 max-sm:[&_input:not([type=checkbox]):not([type=radio])]:min-h-[44px] max-sm:[&_input]:text-base max-sm:[&_select]:min-h-[44px] max-sm:[&_select]:text-base max-sm:[&_textarea]:text-base">
        <div>
          <h1 className="text-2xl font-semibold">Sign Change Order {changeOrder.co_number}</h1>
          <p className="mt-1 text-base">
            Please review the change summary below and sign electronically.
          </p>
        </div>

        <div className="space-y-2 rounded-lg bg-inset p-4 text-base">
          {change === null ? null : <p data-testid="change-amount" className="text-xl font-semibold tabular-nums">This change {change >= 0 ? '+' : ''}{formatMoney(change)}</p>}
          <p className="text-2xl font-semibold tabular-nums">New total {formatMoney(total)}</p>
          <p data-testid="remaining-balance" className="text-xl font-semibold tabular-nums">Remaining balance {formatMoney(Number(changeOrder.updated_remaining || 0))}</p>
          {changeOrder.added_days ? <p data-testid="added-days" className="font-semibold">Adds {changeOrder.added_days} work {changeOrder.added_days === 1 ? 'day' : 'days'}</p> : null}
          {changeOrder.customer_print_name ? <p><strong>Customer:</strong> {changeOrder.customer_print_name}</p> : null}
          {changeOrder.address ? <p><strong>Job address:</strong> {changeOrder.address}</p> : null}
          <p><strong>Description:</strong> {changeOrder.description}</p>
        </div>

        <p data-testid="change-order-agreement" className="text-base leading-relaxed text-[#2c2c2a]">
          {CHANGE_ORDER_AGREEMENT}
        </p>

        <Need name="name" flag={todo.flag('name')}>
          <label className="block text-base font-medium mb-1">Print Name</label>
          <input
            value={printName}
            onChange={(e) => setPrintName(e.target.value)}
            className="w-full min-h-[48px] px-3 py-2 border border-[#a8a69f] rounded-lg text-base text-black bg-white"
            placeholder="Your full name"
          />
        </Need>

        <Need name="signature" flag={todo.flag('signature')}>
          <label className="block text-base font-medium mb-1">Signature</label>
          <SignaturePad onChange={setSignature} value={signature} width={500} height={150} />
        </Need>

        {consent && <Need name="consent" flag={todo.flag('consent')}><ConsentBlock disclosure={consent} checked={consentAccepted} onChange={setConsentAccepted} /></Need>}

        <div>
          <MissingHint missing={todo.missing} onGo={() => todo.ask()} className="mb-2" />
          {error ? <p role="alert" className="mb-2 text-base font-semibold text-[#9b1c1c]">{error}</p> : null}
          <button type="submit" disabled={submitting} className={`${CUSTOMER_PRIMARY} w-full`}>
            {submitting ? 'Submitting...' : 'Sign Change Order'}
          </button>
        </div>
        <CustomerContact phone={phone} email={email} />
        {declineEnabled && <DeclineBox kind="change-order" token={token} companyName={companyName} onDeclined={() => setDeclined(true)} />}
      </form>
    </div>
  )
}
