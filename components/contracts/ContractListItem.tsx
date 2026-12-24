'use client'
import { statusPillClass } from '@/lib/status'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from '@/components/ui/toast'
import { filesDocHref } from '@/lib/files/files-object'
import SigningStatus from '@/components/signing/SigningStatus'
import { agreementTitle, APPROVED_QUOTE_NAME } from '@/lib/contracts/terms'

interface ContractListItemProps {
  contract: {
    id: string
    status: string
    customer_signed_at: string | null
    pdf_url: string | null
    created_at: string
    agreement_type?: 'installation' | 'contingency' | 'repair' | null
    /** The name it went out under (lib/contracts/agreement-names.ts). */
    agreement_name?: string
  }
}

export default function ContractListItem({ contract }: ContractListItemProps) {
  const router = useRouter()
  const [pdfBusy, setPdfBusy] = useState(false)

  // A signed contract whose PDF was never stored: make it now from the signature already on file.
  const handleGeneratePdf = async () => {
    setPdfBusy(true)
    try {
      const res = await fetch(`/api/contracts/${contract.id}/regenerate-pdf`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Failed to generate PDF')
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to generate PDF')
    } finally {
      setPdfBusy(false)
    }
  }

  const isCompleted = contract.status === 'completed'
  // An online approval's row: approved, never "signed", and there is nothing to resend, void or certify.
  const isQuote = contract.agreement_name === APPROVED_QUOTE_NAME
  const pdfHref = filesDocHref(null, contract.pdf_url) ?? undefined
  const label =
    contract.agreement_type === 'contingency'
      ? 'Insurance Contingency'
      : agreementTitle(contract.agreement_type, contract.agreement_name)

  return (
    <div className={`p-4 border rounded-lg ${isCompleted ? 'bg-green-50 border-green-200' : 'bg-gray-50'}`}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className={`px-2 py-1 rounded-full text-xs font-medium ${
            statusPillClass('contract', contract.status)
          }`}>
            {contract.status === 'completed' ? (isQuote ? 'Approved' : 'Signed') :
             contract.status === 'pending_customer' ? 'Awaiting Customer' :
             contract.status === 'voided' ? 'Voided' : contract.status}
          </span>
          <span className="text-sm text-gray-700">
            {label} created {new Date(contract.created_at).toLocaleDateString()}
          </span>
          {contract.customer_signed_at && (
            <span className="text-sm text-green-600">
              {isQuote ? 'Approved' : 'Signed'} {new Date(contract.customer_signed_at).toLocaleDateString()}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          {isCompleted && contract.pdf_url ? (
            <a
              href={pdfHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-3 py-1.5 bg-green-600 text-white text-sm font-medium rounded-lg hover:bg-green-700"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              View {label}
            </a>
          ) : contract.status === 'voided' && contract.customer_signed_at && contract.pdf_url ? (
            // Superseded by a later signature — kept (never deleted) so the executed copy stays retrievable.
            <a
              href={pdfHref}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-[#2c2c2a] underline hover:no-underline"
            >
              {isQuote ? 'View approved copy (superseded)' : 'View signed copy (superseded)'}
            </a>
          ) : isCompleted && !contract.pdf_url ? (
            <button
              type="button"
              onClick={handleGeneratePdf}
              disabled={pdfBusy}
              className="inline-flex min-h-[44px] items-center gap-2 px-3 py-1.5 bg-brand-700 text-white text-sm font-medium rounded-lg hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
            >
              {pdfBusy ? 'Generating…' : 'Generate PDF'}
            </button>
          ) : null}
        </div>
      </div>
      {contract.status !== 'draft' && !isQuote && <SigningStatus kind="contract" id={contract.id} />}
    </div>
  )
}
