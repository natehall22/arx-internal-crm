'use client'

import { useState } from 'react'
import CompanyMark from '@/components/CompanyMark'
import { MissingHint, Need, useMissing } from '@/components/customer/missing'
import { CustomerContact, CustomerNotice, CUSTOMER_LINK, CUSTOMER_PRIMARY, given } from '@/components/customer/ui'
import SignaturePad from '@/components/contracts/SignaturePad'
import PhoneLink from '@/components/PhoneLink'
import ConsentBlock from '@/components/signing/ConsentBlock'
import DeclineBox from '@/components/signing/DeclineBox'
import { useSigningBeacon } from '@/components/signing/useSigningBeacon'
import type { ConsentDisclosure } from '@/lib/signing/consent'
import { customerPageVars } from '@/lib/company-look'
import type { DocumentBrand } from '@/lib/org-brand'
import {
  agreementTitle,
  CONTINGENCY_TERMS,
  INSTALLATION_SIGNING_STATEMENT,
  INSTALLATION_TERMS,
  installationAcknowledgements,
  NOTICE_OF_CANCELLATION_CANCEL_LINE,
  NOTICE_OF_CANCELLATION_TITLE,
  cleanRoofColor,
  contractShingleFieldLabel,
  contractShingleLabel,
  REPAIR_TERMS,
  type CancellationNotice,
} from '@/lib/contracts/terms'
import { formatDate } from '@/lib/format'

interface Contract {
  id: string
  agreement_type?: 'installation' | 'contingency' | 'repair'
  customer_name: string
  customer_email: string
  customer_phone: string
  project_address: string
  project_cost: number
  total_squares: number | null
  roofing_material: string | null
  roof_color?: string | null
  scope_roof_replacement: boolean
  scope_roof_repair: boolean
  scope_gutters: boolean
  scope_siding: boolean
  scope_other: string | null
  payment_method: string
  finance_company: string | null
  deposit_amount: number
  est_completion_date: string | null
  exclusions: string | null
  additional_products: string | null
  notes: string | null
  rep_name: string
  rep_title: string
  rep_signature_data: string
  rep_signed_at: string
}

interface CustomerSigningFormProps {
  contract: Contract
  token: string
  /** Company identity (letterhead spellings) — loaded server-side from the contract's org. */
  brand: DocumentBrand
  /** The installation agreement's Notice of Cancellation, computed server-side as if signed now (the same rule as the PDF). */
  cancellationNotice: CancellationNotice
  /** The e-sign notice, when the company's consent step is on (null/absent = the page is exactly as it always was). */
  consent?: ConsentDisclosure | null
  /** Show "I can't sign this" (the company's decline switch). */
  declineEnabled?: boolean
  /** The document's title (lib/signing/envelope.ts contractDocumentTitle: the company's agreement name, frozen once sent). */
  agreementLabel?: string
  /** The company's own logo, when it has one (the letterhead name prints either way). */
  logoHref?: string | null
  /** The company's customer button color ('' = near-black). */
  color?: string
}

export default function CustomerSigningForm({ contract, token, brand, cancellationNotice, consent = null, declineEnabled = false, agreementLabel: title, logoHref = null, color }: CustomerSigningFormProps) {
  useSigningBeacon('contract', token)
  const [consentAccepted, setConsentAccepted] = useState(false)
  const [declined, setDeclined] = useState(false)
  const isContingency = contract.agreement_type === 'contingency'
  const isRepair = contract.agreement_type === 'repair'
  const agreementLabel = title || agreementTitle(contract.agreement_type)
  const [preferredContact, setPreferredContact] = useState<'phone' | 'email'>('phone')
  const [printName, setPrintName] = useState('')
  const [signature, setSignature] = useState<string | null>(null)
  const [showTerms, setShowTerms] = useState(false)
  const [showCancellation, setShowCancellation] = useState(false)
  
  const [initialsChangeOrders, setInitialsChangeOrders] = useState('')
  const [initialsPropertyCondition, setInitialsPropertyCondition] = useState('')
  const [initialsColor, setInitialsColor] = useState('')
  const [initialsInsurance, setInitialsInsurance] = useState('')
  
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [pdfUrl, setPdfUrl] = useState<string | null>(null)
  const colorToConfirm = cleanRoofColor(contract.roof_color)
  const shingleLabel = contractShingleLabel(contract)
  // A pending contract never carries the legacy landscaping initials; the filter keeps the map below total.
  const acknowledgements = installationAcknowledgements(contract).filter((a) => a.key !== 'landscaping')
  const ackInitials: Record<string, [string, (v: string) => void]> = {
    changeOrders: [initialsChangeOrders, setInitialsChangeOrders],
    propertyCondition: [initialsPropertyCondition, setInitialsPropertyCondition],
    color: [initialsColor, setInitialsColor],
  }

  // What signing needs, in the order it is checked. Each is shown on its own box.
  const byInsurance = contract.payment_method === 'insurance'
  const need = (filled: boolean, key: string, label: string, message: string) => (filled ? [] : [{ key, label, message }])
  const allInitials = 'Please initial all acknowledgement sections'
  const fundsInitial = 'Please initial the insurance acknowledgement section'
  const todo = useMissing([
    ...need(!!printName.trim(), 'name', 'your name', 'Please enter your printed name'),
    ...need(!!signature, 'signature', 'your signature', 'Please sign the agreement'),
    ...(isContingency
      ? need(!!initialsInsurance, 'insurance', 'initials', 'Please initial the insurance contingency acknowledgement')
      : isRepair
        ? [...need(!!initialsChangeOrders, 'changeOrders', 'initials', 'Please add your initials'), ...need(!byInsurance || !!initialsInsurance, 'insurance', 'initials', fundsInitial)]
        : [
            ...need(!!initialsChangeOrders, 'changeOrders', 'initials', allInitials),
            ...need(!!initialsPropertyCondition, 'propertyCondition', 'initials', allInitials),
            ...need(!colorToConfirm || !!initialsColor, 'color', 'initials', allInitials),
            ...need(!byInsurance || !!initialsInsurance, 'insurance', 'initials', fundsInitial),
          ]),
    ...need(!consent || consentAccepted, 'consent', 'agree to sign electronically', 'Please agree to sign electronically before you sign.'),
  ])
  /** The total as the document below states it; a contingency has none. */
  const barTotal = !isContingency && Number.isFinite(contract.project_cost) ? `$${contract.project_cost.toLocaleString()}` : ''

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (todo.missing.length > 0) return todo.ask()

    setSubmitting(true)

    try {
      const response = await fetch('/api/contracts/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          preferredContact,
          printName,
          signature,
          initialsChangeOrders: isContingency ? null : initialsChangeOrders,
          initialsPropertyCondition: isContingency || isRepair ? null : initialsPropertyCondition,
          initialsColor: isContingency || isRepair || !colorToConfirm ? null : initialsColor,
          initialsInsurance: (isContingency || contract.payment_method === 'insurance') ? initialsInsurance : null,
          ...(consent ? { consent: { accepted: true, version: consent.version } } : {}),
        }),
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to sign contract')
      }

      setSuccess(true)
      if (data.pdfUrl) {
        setPdfUrl(data.pdfUrl)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sign contract')
    } finally {
      setSubmitting(false)
    }
  }

  const company = { name: brand.name, logoHref, color, phone: brand.phone, email: brand.email }

  if (declined) {
    return (
      <CustomerNotice title="Thank you for letting us know" company={company}>
        <p className="text-base">We have told {brand.name}. Nothing was signed.</p>
      </CustomerNotice>
    )
  }

  if (success) {
    return (
      <CustomerNotice title="Agreement Signed Successfully!" company={company}>
        <p className="mb-4 text-base">Thank you for signing. A copy of the signed agreement has been sent to your email.</p>
        {pdfUrl && (
          <a href={pdfUrl} target="_blank" rel="noopener noreferrer" className={`${CUSTOMER_PRIMARY} inline-flex items-center`}>
            Download Signed Agreement
          </a>
        )}
        <p className="mt-6 break-words text-base">
          {brand.legalName}<br />
          {[given(brand.phone), brand.email].filter(Boolean).join(' | ')}
        </p>
      </CustomerNotice>
    )
  }

  return (
    <div style={customerPageVars(color)} className="min-h-screen bg-[#f7f6f2] py-4 sm:py-8 px-3 sm:px-4">
      <div className="max-w-3xl mx-auto">
        <div className="bg-white rounded-xl shadow-lg overflow-clip">
          {/* Header */}
          <div className="border-b border-surface-line p-5 text-center text-ink sm:p-6">
            {logoHref ? <div className="mb-3 flex justify-center"><CompanyMark name={brand.name} logoHref={logoHref} /></div> : null}
            <h1 className="text-xl font-semibold">{brand.legalNameUpper}</h1>
            {brand.addressLine ? <p className="mt-1 text-base">{brand.addressLine}</p> : null}
            {given(brand.phone) || brand.email ? (
              <p className="break-words text-base">{[given(brand.phone) ? `Phone: ${brand.phone}` : '', brand.email ? `Email: ${brand.email}` : ''].filter(Boolean).join(' | ')}</p>
            ) : null}
            <p className="mt-3 inline-block rounded-lg bg-inset px-4 py-2 text-lg font-semibold">
              {agreementLabel}
            </p>
          </div>

          <form noValidate onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-8 max-sm:[&_input:not([type=checkbox]):not([type=radio])]:min-h-[44px] max-sm:[&_input]:text-base max-sm:[&_select]:min-h-[44px] max-sm:[&_select]:text-base max-sm:[&_textarea]:text-base">
            {/* Customer & Premise */}
            <section>
              <h2 className="text-lg font-semibold text-ink border-b border-surface-line pb-2 mb-4">Customer And Premise</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-base">
                <div>
                  <span className="text-ink">Customer Name(s):</span>
                  <span className="ml-2 font-medium text-black">{contract.customer_name}</span>
                </div>
                <div>
                  <span className="text-ink">Project Address:</span>
                  <span className="ml-2 font-medium text-black">{contract.project_address}</span>
                </div>
                <div>
                  <span className="text-ink">Phone Number:</span>
                  <span className="ml-2 font-medium text-black"><PhoneLink value={contract.customer_phone} empty="N/A" className={CUSTOMER_LINK} /></span>
                </div>
                <div>
                  <span className="text-ink">Email:</span>
                  <span className="ml-2 font-medium text-black">{contract.customer_email || 'N/A'}</span>
                </div>
              </div>
              
              <div className="mt-4">
                <label className="block text-base font-medium text-ink mb-2">
                  Preferred Method Of Contact *
                </label>
                <div className="flex gap-4">
                  <label className="flex items-center gap-2 cursor-pointer min-h-[44px]">
                    <input
                      type="radio"
                      name="preferredContact"
                      value="phone"
                      checked={preferredContact === 'phone'}
                      onChange={() => setPreferredContact('phone')}
                      className="w-5 h-5 border-gray-300 accent-[var(--cust-btn,#211f1d)] focus:ring-[#211F1D]"
                    />
                    <span className="text-base font-medium text-black">Phone</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer min-h-[44px]">
                    <input
                      type="radio"
                      name="preferredContact"
                      value="email"
                      checked={preferredContact === 'email'}
                      onChange={() => setPreferredContact('email')}
                      className="w-5 h-5 border-gray-300 accent-[var(--cust-btn,#211f1d)] focus:ring-[#211F1D]"
                    />
                    <span className="text-base font-medium text-black">Email</span>
                  </label>
                </div>
              </div>
            </section>

            {/* Project Details */}
            <section>
              <h2 className="text-lg font-semibold text-ink border-b border-surface-line pb-2 mb-4">{isContingency ? 'Claim Details' : isRepair ? 'Work & price' : 'Project Details'}</h2>
              <div className="space-y-3 text-base">
                <div>
                  <span className="text-ink">Scope Of Work:</span>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {contract.scope_roof_replacement && <span className="px-2 py-1 bg-inset text-ink font-medium rounded-md">Roof Replacement</span>}
                    {contract.scope_roof_repair && <span className="px-2 py-1 bg-inset text-ink font-medium rounded-md">Roof Repair</span>}
                    {contract.scope_gutters && <span className="px-2 py-1 bg-inset text-ink font-medium rounded-md">Gutters</span>}
                    {contract.scope_siding && <span className="px-2 py-1 bg-inset text-ink font-medium rounded-md">Siding</span>}
                    {contract.scope_other && <span className="px-2 py-1 bg-inset text-ink font-medium rounded-md">{contract.scope_other}</span>}
                  </div>
                </div>
                {!isContingency && !isRepair && shingleLabel && (
                  <div>
                    <span className="text-ink">{contractShingleFieldLabel(contract)}:</span>
                    <span className="ml-2 font-medium text-black">{shingleLabel}</span>
                  </div>
                )}
                {!isContingency && !isRepair && contract.total_squares && (
                  <div>
                    <span className="text-ink">Total Squares:</span>
                    <span className="ml-2 font-medium text-black">{contract.total_squares}</span>
                  </div>
                )}
                {!isContingency && (
                  <div>
                    <span className="text-ink">Project Cost:</span>
                    <span className="ml-2 font-medium text-lg text-black">${contract.project_cost.toLocaleString()}</span>
                  </div>
                )}
                {!isContingency && contract.est_completion_date && (
                  <div>
                    <span className="text-ink">Est. Completion Date:</span>
                    <span className="ml-2 font-medium text-black">{formatDate(contract.est_completion_date)}</span>
                  </div>
                )}
                {!isContingency && contract.exclusions && (
                  <div>
                    <span className="text-ink">Exclusions / Observations:</span>
                    <p className="mt-1 text-black whitespace-pre-wrap">{contract.exclusions}</p>
                  </div>
                )}
                {!isContingency && contract.additional_products && (
                  <div>
                    <span className="text-ink">Additional Products:</span>
                    <p className="mt-1 text-black whitespace-pre-wrap">{contract.additional_products}</p>
                  </div>
                )}
              </div>
            </section>

            {!isContingency ? (
              <section>
                <h2 className="text-lg font-semibold text-ink border-b border-surface-line pb-2 mb-4">Payment Details</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-base">
                  <div>
                    <span className="text-ink">Payment Method:</span>
                    <span className="ml-2 font-medium capitalize text-black">
                      {contract.payment_method}
                      {contract.payment_method === 'finance' && contract.finance_company && ` (${contract.finance_company})`}
                    </span>
                  </div>
                  <div>
                    <span className="text-ink">Deposit (Due At Signing):</span>
                    <span className="ml-2 font-medium text-black">${contract.deposit_amount.toLocaleString()}</span>
                  </div>
                </div>
                {contract.notes && (
                  <div className="mt-3 text-base">
                    <span className="text-ink">Notes:</span>
                    <p className="mt-1 text-black whitespace-pre-wrap">{contract.notes}</p>
                  </div>
                )}
              </section>
            ) : (
              <section>
                <h2 className="text-lg font-semibold text-ink border-b border-surface-line pb-2 mb-4">Contingency Summary</h2>
                <div className="p-4 bg-amber-50 rounded-lg text-base text-ink">
                  This agreement does not start construction, order materials, or set the final project price. A final Installation Agreement is required before work begins.
                </div>
                {contract.notes && (
                  <div className="mt-3 text-base">
                    <span className="text-ink">Notes:</span>
                    <p className="mt-1 text-black whitespace-pre-wrap">{contract.notes}</p>
                  </div>
                )}
              </section>
            )}

            {/* Terms and Conditions */}
            <section>
              <h2 className="text-lg font-semibold text-ink border-b border-surface-line pb-2 mb-4">Terms And Conditions</h2>
              <button
                type="button"
                onClick={() => setShowTerms(!showTerms)}
                aria-expanded={showTerms}
                aria-controls={showTerms ? 'agreement-terms' : undefined}
                className="flex min-h-[44px] items-center gap-2 text-[#211F1D] underline underline-offset-4 text-base font-semibold"
              >
                <svg className={`w-4 h-4 transition-transform ${showTerms ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
                {showTerms ? 'Hide' : 'View'} Full Terms and Conditions
              </button>
              {showTerms && (
                <div
                  id="agreement-terms"
                  data-testid="agreement-terms"
                  tabIndex={0}
                  className="mt-4 p-4 bg-gray-50 rounded-lg max-h-96 overflow-y-auto text-base leading-relaxed text-[#2c2c2a] space-y-3"
                >
                  {isContingency || isRepair ? (
                    (isContingency ? CONTINGENCY_TERMS : REPAIR_TERMS).map((term) => <p key={term}>{term}</p>)
                  ) : (
                    INSTALLATION_TERMS.map((section) => (
                      <div key={section.title} className="space-y-1">
                        <h3 className="font-semibold">{section.title}</h3>
                        {section.content.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
                      </div>
                    ))
                  )}
                </div>
              )}
              {!isContingency && !isRepair && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowCancellation(!showCancellation)}
                    aria-expanded={showCancellation}
                    aria-controls={showCancellation ? 'notice-of-cancellation' : undefined}
                    className="mt-2 flex min-h-[44px] items-center gap-2 text-[#211F1D] underline underline-offset-4 text-base font-semibold"
                  >
                    <svg className={`w-4 h-4 transition-transform ${showCancellation ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                    {NOTICE_OF_CANCELLATION_TITLE}
                  </button>
                  {showCancellation && (
                    <>
                    <p className="mt-2 text-base text-[#2c2c2a]">Dates below assume you sign today. Your copy shows the dates from when you actually sign.</p>
                    <div
                      id="notice-of-cancellation"
                      data-testid="notice-of-cancellation"
                      tabIndex={0}
                      className="mt-2 p-4 bg-gray-50 rounded-lg max-h-96 overflow-y-auto text-base leading-relaxed text-[#2c2c2a] space-y-3"
                    >
                      <h3 className="font-bold">{NOTICE_OF_CANCELLATION_TITLE}</h3>
                      <p>Date of Transaction: {cancellationNotice.transactionDate}</p>
                      <p className="font-bold">NOT LATER THAN MIDNIGHT OF: {cancellationNotice.deadline}</p>
                      <p className="whitespace-pre-wrap">{cancellationNotice.body}</p>
                      <p>{NOTICE_OF_CANCELLATION_CANCEL_LINE}</p>
                    </div>
                    </>
                  )}
                </>
              )}
            </section>

            {/* Customer Acknowledgements */}
            <section>
              <h2 className="text-lg font-semibold text-ink border-b border-surface-line pb-2 mb-4">Customer Acknowledgements</h2>
              <p className="text-base text-ink mb-4">
                {isRepair
                  ? 'Add your initials below. If paying with insurance, initial that line too.'
                  : 'Please initial each acknowledgement below:'}
              </p>
              
              <div className="space-y-4">
                {isRepair && (
                  <Need name="changeOrders" flag={todo.flag('changeOrders')}>
                  <div className="flex items-start gap-4 p-3 bg-slate-50 rounded-lg border border-slate-200">
                    <input
                      type="text"
                      placeholder="Initials"
                      value={initialsChangeOrders}
                      onChange={e => setInitialsChangeOrders(e.target.value.toUpperCase())}
                      className="cust-initials w-24 shrink-0 px-1 py-1 border border-[#a8a69f] rounded-md text-center font-medium text-black bg-white"
                      style={{ color: '#000000' }}
                      maxLength={4}
                    />
                    <p className="text-base text-ink">
                      <strong>Scope:</strong> Only the work listed above—not extra work unless it is written in a change order.
                    </p>
                  </div>
                  </Need>
                )}

                {!isContingency && !isRepair && (
                  <>
                {acknowledgements.map((ack) => {
                  const [value, setValue] = ackInitials[ack.key]
                  return (
                    <Need key={ack.key} name={ack.key} flag={todo.flag(ack.key)}>
                    <div className="flex items-start gap-4 p-3 bg-gray-50 rounded-lg">
                      <input
                        type="text"
                        placeholder="Initials"
                        aria-label={`Initials for ${ack.label}`}
                        value={value}
                        onChange={e => setValue(e.target.value.toUpperCase())}
                        className="cust-initials w-24 shrink-0 px-1 py-1 border border-[#a8a69f] rounded-md text-center font-medium text-black bg-white"
                        style={{ color: '#000000' }}
                        maxLength={4}
                      />
                      <p className="text-base text-ink">
                        <strong>{ack.label}:</strong> {ack.text}
                      </p>
                    </div>
                    </Need>
                  )
                })}

                  </>
                )}

                {(isContingency || contract.payment_method === 'insurance') && (
                  <Need name="insurance" flag={todo.flag('insurance')}>
                  <div className="flex items-start gap-4 p-3 bg-amber-50 rounded-lg">
                    <input
                      type="text"
                      placeholder="Initials"
                      value={initialsInsurance}
                      onChange={e => setInitialsInsurance(e.target.value.toUpperCase())}
                      className="cust-initials w-24 shrink-0 px-1 py-1 border border-[#a8a69f] rounded-md text-center font-medium text-black bg-white"
                      style={{ color: '#000000' }}
                      maxLength={4}
                    />
                    <p className="text-base text-ink">
                      <strong>{isContingency ? 'Insurance Contingency:' : 'Insurance Funds:'}</strong> I agree to the insurance terms for this agreement.
                    </p>
                  </div>
                  </Need>
                )}
              </div>
            </section>

            {/* Signature Block */}
            <section>
              <h2 className="text-lg font-semibold text-ink border-b border-surface-line pb-2 mb-4">Signatures</h2>
              
              {/* Same statement as the PDF (lib/contracts/terms.ts); the repair and contingency PDFs print none. */}
              {!isRepair && !isContingency && (
                <div className="p-4 bg-gray-50 rounded-lg mb-6 text-base text-[#2c2c2a]">
                  <p>{INSTALLATION_SIGNING_STATEMENT}</p>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                {/* Customer Signature */}
                <div>
                  <h3 className="font-medium text-black mb-3">Customer</h3>
                  <div className="space-y-3">
                    <Need name="name" flag={todo.flag('name')}>
                      <label className="block text-base text-ink mb-1">Print Name *</label>
                      <input
                        type="text"
                        value={printName}
                        onChange={e => setPrintName(e.target.value)}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-black bg-white focus:ring-2 focus:ring-[#211F1D] focus:border-[#211F1D]"
                        style={{ color: '#000000' }}
                        required
                      />
                    </Need>
                    <Need name="signature" flag={todo.flag('signature')}>
                      <label className="block text-base text-ink mb-1">Signature *</label>
                      <SignaturePad
                        value={signature}
                        onChange={setSignature}
                      />
                    </Need>
                    <div>
                      <label className="block text-base text-ink mb-1">Date</label>
                      <input
                        type="text"
                        value={new Date().toLocaleDateString()}
                        disabled
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg bg-gray-100 text-black"
                      />
                    </div>
                  </div>
                </div>

                {/* Rep Signature (read-only) */}
                <div>
                  <h3 className="font-medium text-black mb-3">{brand.name}</h3>
                  <div className="space-y-3">
                    <div>
                      <p className="text-base text-ink">Print Name</p>
                      <p className="text-base font-semibold text-black">{contract.rep_name}</p>
                    </div>
                    <div>
                      <p className="text-base text-ink mb-1">Signature</p>
                      {contract.rep_signature_data && (
                        <div className="border border-gray-200 rounded-lg p-2 bg-gray-50">
                          <img 
                            src={contract.rep_signature_data} 
                            alt="Representative signature" 
                            className="h-16 mx-auto"
                          />
                        </div>
                      )}
                    </div>
                    <div>
                      <p className="text-base text-ink">Title</p>
                      <p className="text-base font-semibold text-black">{contract.rep_title}</p>
                    </div>
                    <div>
                      <p className="text-base text-ink">Date</p>
                      <p className="text-base font-semibold text-black">{new Date(contract.rep_signed_at).toLocaleDateString()}</p>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {consent && <Need name="consent" flag={todo.flag('consent')}><ConsentBlock disclosure={consent} checked={consentAccepted} onChange={setConsentAccepted} /></Need>}

            {/* Submit Button */}
            <div className="sticky bottom-0 z-10 -mx-4 border-t border-surface-line bg-white px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:-mx-6 sm:px-6">
              {error ? <p role="alert" className="mb-2 text-base font-semibold text-[#9b1c1c]">{error}</p> : null}
              {barTotal || todo.missing.length > 0 ? (
                <div className="mb-2 flex items-center justify-between gap-3">
                  {barTotal ? <div data-testid="bar-total" className="shrink-0"><div className="text-sm">Project cost</div><div className="text-xl font-semibold tabular-nums">{barTotal}</div></div> : <span />}
                  <MissingHint missing={todo.missing} onGo={() => todo.ask()} />
                </div>
              ) : null}
              <button
                type="submit"
                disabled={submitting}
                className={`${CUSTOMER_PRIMARY} flex w-full items-center justify-center gap-2`}
              >
                {submitting ? (
                  <>
                    <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                    </svg>
                    Signing Agreement...
                  </>
                ) : (
                  <>
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    Sign Agreement
                  </>
                )}
              </button>
              <p className="mt-2 text-center text-sm text-ink">
                By clicking "Sign Agreement", you agree to the terms and conditions above.
              </p>
            </div>
          </form>
        </div>

        <CustomerContact phone={brand.phone} email={brand.email} className="mt-4" />

        {declineEnabled && <DeclineBox kind="contract" token={token} companyName={brand.name} onDeclined={() => setDeclined(true)} />}

        <p className="mt-6 text-center text-base text-ink">
          {[brand.legalName, brand.website].filter(Boolean).join(' | ')}
        </p>
      </div>
    </div>
  )
}
