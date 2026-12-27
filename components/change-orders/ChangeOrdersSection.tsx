'use client'

import SigningStatus from '@/components/signing/SigningStatus'
import { clientLinkBase } from '@/lib/app-url'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import ChangeOrderModal from './ChangeOrderModal'
import { toast } from '@/components/ui/toast'
import { filesDocHref } from '@/lib/files/files-object'

interface ChangeOrder {
  id: string
  co_number: string
  signed_at: string
  customer_signed_at?: string | null
  updated_total: number
  pdf_url: string | null
  pdf_storage_path?: string | null
  status?: string
  signing_token?: string | null
}

interface ChangeOrdersSectionProps {
  projectId: string
  projectAddress: string
  customerName: string
  customerEmail: string | null
  originalContractAmount: number
  originalContractDate: string | null
  originalContractId: string | null
  paymentMethod: string | null
  /** What the customer has paid; null = this person may not see it (the server works out the remaining balance). */
  amountCollected: number | null
  jobId: string | null
  repName: string
  changeOrders: ChangeOrder[]
  /** Match ops job sidebar cards (rounded-xl, border) vs project page */
  variant?: 'default' | 'ops'
  /** Bumped by the job page to open the New Change Order form (Drawings: "Make a change order?"). 0 = never. */
  openSignal?: number
}

export default function ChangeOrdersSection({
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
  changeOrders: initialChangeOrders,
  variant = 'default',
  openSignal = 0,
}: ChangeOrdersSectionProps) {
  const router = useRouter()
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [changeOrders, setChangeOrders] = useState(initialChangeOrders)
  const [pdfBusyId, setPdfBusyId] = useState<string | null>(null)

  useEffect(() => {
    setChangeOrders(initialChangeOrders)
  }, [initialChangeOrders])

  useEffect(() => {
    if (openSignal > 0) setIsModalOpen(true)
  }, [openSignal])

  const regeneratePdf = async (coId: string) => {
    setPdfBusyId(coId)
    try {
      const res = await fetch(`/api/change-orders/${coId}/regenerate-pdf`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : 'Failed to generate PDF')
      }
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to generate PDF')
    } finally {
      setPdfBusyId(null)
    }
  }

  const getNextCoNumber = () => {
    if (changeOrders.length === 0) return 'CO-001'
    
    const maxNum = changeOrders.reduce((max, co) => {
      const num = parseInt(co.co_number.replace('CO-', ''), 10)
      return num > max ? num : max
    }, 0)
    
    return `CO-${String(maxNum + 1).padStart(3, '0')}`
  }

  const handleSuccess = () => {
    router.refresh()
  }

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
  }

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount)
  }

  const surfaceClass =
    variant === 'ops'
      ? 'bg-white rounded-xl shadow-sm border p-4 sm:p-6'
      : 'bg-white shadow rounded-lg p-6 mb-6 max-sm:p-4 max-sm:mb-3'
  const titleClass =
    variant === 'ops' ? 'text-base sm:text-lg font-semibold text-gray-900' : 'text-xl font-bold text-gray-900'

  return (
    <div className={surfaceClass}>
      <div className="flex items-center justify-between mb-4 max-sm:flex-wrap max-sm:gap-2">
        <h2 className={titleClass}>Change Orders</h2>
        <button
          onClick={() => setIsModalOpen(true)}
          className={variant === 'ops' ? 'min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50 inline-flex items-center gap-2' : 'inline-flex items-center gap-2 px-4 py-2 bg-brand-700 text-white text-sm font-medium rounded-lg hover:bg-brand-800 min-h-[44px]'}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          New Change Order
        </button>
      </div>

      {changeOrders.length === 0 ? (
        <p className="text-gray-700 text-sm">No change orders yet.</p>
      ) : (
        <div className="space-y-3">
          {changeOrders.map((co) => (
            <div key={co.id} className="border border-gray-200 rounded-lg">
            <div className="flex items-center justify-between p-4 hover:bg-gray-50 max-sm:flex-col max-sm:items-stretch max-sm:gap-2 max-sm:p-3 max-sm:[&>a]:justify-center max-sm:[&>button]:justify-center">
              <div className="flex items-center gap-4">
                <div className="max-sm:hidden w-10 h-10 bg-brand-100 rounded-lg flex items-center justify-center">
                  <svg className="w-5 h-5 text-brand-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                </div>
                <div>
                  <p className="font-semibold text-gray-900">{co.co_number}</p>
                  <p className="text-sm text-gray-600">
                    {formatDate(co.customer_signed_at || co.signed_at)} • Updated Total: {formatCurrency(co.updated_total)}
                  </p>
                  {co.status === 'pending_customer' && (
                    <p className="text-xs text-amber-700 mt-1">Awaiting customer signature</p>
                  )}
                </div>
              </div>
              {co.status === 'pending_customer' ? (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      // Old links keep their token on the row; links made since hashing are fetched (not stored in the clear).
                      let path = co.signing_token ? `/change-orders/sign/${co.signing_token}` : null
                      if (!path) {
                        const res = await fetch(`/api/signing-link/change-order/${co.id}`)
                        const data = await res.json().catch(() => ({}))
                        if (!res.ok || typeof data.path !== 'string') throw new Error('This link is no longer available')
                        path = data.path
                      }
                      await navigator.clipboard.writeText(`${clientLinkBase()}${path}`)
                      toast.success('Signing link copied to clipboard.')
                    } catch (e) {
                      toast.error(e instanceof Error ? e.message : 'Could not copy the link')
                    }
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-amber-600 text-white text-sm font-medium rounded-lg hover:bg-amber-700 min-h-[44px]"
                >
                  Copy Signing Link
                </button>
              ) : co.pdf_url ? (
                <a
                  href={filesDocHref(co.pdf_storage_path, co.pdf_url) ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2 bg-green-600 text-white text-sm font-medium rounded-lg hover:bg-green-700 min-h-[44px]"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                  </svg>
                  View PDF
                </a>
              ) : co.status === 'completed' ? (
                <div className="flex flex-col items-end gap-1 max-w-[220px] max-sm:max-w-none max-sm:items-stretch max-sm:[&>button]:justify-center">
                  <button
                    type="button"
                    onClick={() => regeneratePdf(co.id)}
                    disabled={pdfBusyId === co.id}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-brand-700 text-white text-sm font-medium rounded-lg hover:bg-brand-800 min-h-[44px] disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                  >
                    {pdfBusyId === co.id ? (
                      <>
                        <svg className="w-4 h-4 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                        </svg>
                        Generating…
                      </>
                    ) : (
                      'Generate PDF'
                    )}
                  </button>
                  <p className="text-xs text-gray-700 text-right max-sm:text-left">
                    No PDF was stored when this was signed. Generate it now, or ask an admin if this persists.
                  </p>
                </div>
              ) : (
                <span className="text-sm text-amber-800 text-right max-w-[200px] max-sm:max-w-none max-sm:text-left">
                  Awaiting customer signature — the PDF will be available after signing.
                </span>
              )}
            </div>
            {co.status === 'pending_customer' && <div className="px-4 pb-4"><SigningStatus kind="change-order" id={co.id} /></div>}
            </div>
          ))}
        </div>
      )}

      <ChangeOrderModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        projectId={projectId}
        projectAddress={projectAddress}
        customerName={customerName}
        customerEmail={customerEmail}
        originalContractAmount={originalContractAmount}
        originalContractDate={originalContractDate}
        originalContractId={originalContractId}
        paymentMethod={paymentMethod}
        amountCollected={amountCollected}
        jobId={jobId}
        repName={repName}
        nextCoNumber={getNextCoNumber()}
        onSuccess={handleSuccess}
      />
    </div>
  )
}
