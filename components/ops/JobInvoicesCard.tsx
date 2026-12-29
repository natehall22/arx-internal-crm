'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { 
  JobInvoice, 
  InvoiceWithItems,
  invoiceStatusColor,
  invoiceStatusLabel,
  INVOICE_KIND_LABELS,
  DepositInfo,
} from '@/lib/types/invoices'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { formatCurrency } from '@/lib/job-payments'
import SendInvoiceModal from './SendInvoiceModal'
import ApplyPaymentModal from './ApplyPaymentModal'
import InvoiceDetailModal from './InvoiceDetailModal'
import CreateInvoiceModal from './CreateInvoiceModal'
import { toast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useInvoicesChanged } from '@/lib/customer-file/quick-events'

interface JobInvoicesCardProps {
  jobId: string
  saleAmount: number | null
  jobSource?: 'retail' | 'insurance' | null
  customerEmail?: string | null
  onInvoiceChange?: () => void
}

const defaultDepositInfo: DepositInfo = {
  hasDeposit: false,
  depositPayments: [],
  totalDepositCents: 0,
  saleAmountCents: 0,
  requiredDepositCents: 0,
  hasActiveDepositInvoice: false,
  appliedDepositCents: 0,
}

export default function JobInvoicesCard({ 
  jobId, 
  saleAmount, 
  jobSource,
  customerEmail,
  onInvoiceChange 
}: JobInvoicesCardProps) {
  const router = useRouter()
  const features = useOrgFeatures()
  // The customer PO is a builder / master-invoice field: roofing screens stay exactly as they were.
  const showPo = features.masterInvoices || features.projectTools
  const [invoices, setInvoices] = useState<JobInvoice[]>([])
  const [depositInfo, setDepositInfo] = useState<DepositInfo>(defaultDepositInfo)
  const [loading, setLoading] = useState(true)
  const [showSendModal, setShowSendModal] = useState<string | null>(null)
  const [showApplyModal, setShowApplyModal] = useState<string | null>(null)
  const [showDetailModal, setShowDetailModal] = useState<string | null>(null)
  // A fully paid invoice can be voided on a fixed-price job (the money stays on the job); the API says.
  const [canVoidPaid, setCanVoidPaid] = useState(false)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [customerPo, setCustomerPo] = useState('')
  const [savedPo, setSavedPo] = useState('')
  const [batchNumbers, setBatchNumbers] = useState<Record<string, string>>({})
  // What each invoice owes by THE balance rule (the API's `owed`), so a paid job's invoice never reads "Sent".
  const [fundingPlan, setFundingPlan] = useState(false)
  const [billedTo, setBilledTo] = useState<Record<string, { name: string; email: string | null }>>({})
  const [owedById, setOwedById] = useState<Record<string, number>>({})

  const loadData = async () => {
    try {
      const response = await fetch(`/api/ops/jobs/${jobId}/invoices`, {
        cache: 'no-store',
      })
      if (response.ok) {
        const data = await response.json()
        setInvoices(data.invoices || [])
        setCustomerPo(data.customerPo || '')
        setSavedPo(data.customerPo || '')
        setBatchNumbers(data.batchNumbers || {})
        setOwedById(data.owed || {})
        setBilledTo(data.billedTo || {})
        setFundingPlan(data.fundingPlan === true)
        setCanVoidPaid(data.canVoidPaid === true)
        if (data.depositInfo) {
          setDepositInfo(data.depositInfo)
        }
      }
    } catch (error) {
      console.error('Error loading invoices:', error)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [jobId])
  // Paid from the file header's invoice window.
  useInvoicesChanged(() => void loadData())

  const handleCreateInvoice = () => {
    // Always show modal to give user choice
    setShowCreateModal(true)
  }

  const handleInvoiceCreated = async () => {
    await loadData()
    router.refresh()
    onInvoiceChange?.()
  }

  const handleSendComplete = () => {
    setShowSendModal(null)
    loadData()
    router.refresh()
    onInvoiceChange?.()
  }

  const handleApplyComplete = () => {
    setShowApplyModal(null)
    loadData()
    router.refresh()
    onInvoiceChange?.()
  }

  const handleDetailClose = () => {
    setShowDetailModal(null)
    loadData()
  }

  const handleVoidInvoice = async (invoiceId: string) => {
    const reason = prompt('Enter reason for voiding this invoice:')
    if (!reason) return

    const send = (extra: { release_cents?: number } = {}) =>
      fetch(`/api/invoices/${invoiceId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'void', reason, ...extra }),
      })
    try {
      let response = await send()
      if (response.status === 409) {
        // Money is on it: say how much and where it goes, then void only on a yes (for exactly that amount).
        const ask = await response.clone().json().catch(() => ({}))
        if (ask.confirm_release_cents) {
          if (!(await confirmDialog({ title: 'Void this invoice?', description: ask.error, confirmLabel: 'Void it, keep the money', destructive: true }))) return
          response = await send({ release_cents: ask.confirm_release_cents })
        }
      }

      if (response.ok) {
        loadData()
        router.refresh()
        onInvoiceChange?.()
      } else {
        const error = await response.json()
        toast.error(error.error || 'Failed to void invoice')
      }
    } catch (error) {
      console.error('Error voiding invoice:', error)
      toast.error('Failed to void invoice')
    }
  }

  const handleViewPdf = async (invoiceId: string) => {
    try {
      const response = await fetch(`/api/invoices/${invoiceId}/pdf`)
      const data = await response.json()
      
      if (response.ok && data.pdf_url) {
        window.open(data.pdf_url, '_blank')
      } else {
        toast.error(data.error || 'Failed to get PDF')
      }
    } catch (error) {
      console.error('Error getting PDF:', error)
      toast.error('Failed to get PDF')
    }
  }

  const savePo = async () => {
    const res = await fetch(`/api/ops/jobs/${jobId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customer_po: customerPo }) })
    if (!res.ok) {
      toast.error((await res.json().catch(() => ({}))).error || 'Could not save the PO number')
      return
    }
    toast.success('PO number saved')
    await loadData()
  }

  // Filter out void invoices for display purposes
  const activeInvoices = invoices.filter(i => i.status !== 'void')
  const voidedInvoices = invoices.filter(i => i.status === 'void')

  const saleAmountCents = depositInfo.saleAmountCents || Math.round((saleAmount || 0) * 100)
  const totalInvoicedCents = activeInvoices.reduce((sum, i) => sum + (i.total_cents || 0), 0)
  const remainingContractCents = Math.max(0, saleAmountCents - totalInvoicedCents)

  return (
    <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-5">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-lg font-semibold text-gray-900">Invoices</h2>
        <button
          onClick={handleCreateInvoice}
          className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-[#2c2c2a] hover:bg-gray-50"
        >
          + Create Invoice
        </button>
      </div>

      {showPo ? (
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-900">
          Customer PO #
          <input
            value={customerPo}
            maxLength={60}
            onChange={(e) => setCustomerPo(e.target.value)}
            placeholder="Printed on this job's invoices"
            className="min-h-[44px] w-64 max-w-full rounded border border-gray-300 px-3 text-base text-gray-900"
          />
        </label>
        {customerPo.trim() !== savedPo.trim() ? (
          <button onClick={savePo} className="min-h-[44px] rounded bg-brand-700 px-4 text-sm font-medium text-white hover:bg-brand-800">Save PO</button>
        ) : null}
      </div>
      ) : null}

      {loading ? (
        <div className="text-center py-4 text-gray-900 text-sm">Loading...</div>
      ) : activeInvoices.length > 0 ? (
        <div className="space-y-3">
          {activeInvoices.map((invoice) => (
            <div
              key={invoice.id}
              data-fix-item={invoice.id}
              className="border rounded-lg p-4 hover:bg-gray-50"
            >
              <div className="flex items-start justify-between mb-2">
                <div>
                  <div className="font-medium text-gray-900 flex items-center gap-2">
                    {invoice.invoice_number}
                    {invoice.invoice_kind && invoice.invoice_kind !== 'standard' && (
                      <span className="text-sm px-1.5 py-0.5 bg-gray-100 text-gray-900 rounded">
                        {INVOICE_KIND_LABELS[invoice.invoice_kind]}
                      </span>
                    )}
                  </div>
                  {billedTo[invoice.id] ? <div className="text-sm font-semibold text-gray-900">Billed to {billedTo[invoice.id].name}</div> : null}
                  {invoice.customer_po ? <div className="text-sm text-gray-900">PO # {invoice.customer_po}</div> : null}
                  {invoice.batch_id && batchNumbers[invoice.batch_id] ? (
                    <div className="text-sm font-semibold text-gray-900">Billed on master invoice #{batchNumbers[invoice.batch_id]}</div>
                  ) : null}
                  <div className="text-sm text-gray-900">
                    {invoice.sent_at ? (
                      <>{invoice.sent_to_email ? 'Sent' : 'Issued'} {new Date(invoice.sent_at).toLocaleDateString()}</>
                    ) : (
                      <>Created {new Date(invoice.created_at).toLocaleDateString()}</>
                    )}
                  </div>
                </div>
                <span className={`px-2 py-1 text-sm font-medium rounded-full ${invoiceStatusColor(invoice.status, owedById[invoice.id])}`}>
                  {invoiceStatusLabel(invoice.status, owedById[invoice.id], invoice.sent_to_email)}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-sm mb-3">
                <div>
                  <span className="text-gray-900">Total:</span>{' '}
                  <span className="font-medium text-gray-900">{formatCurrency(invoice.total_cents)}</span>
                </div>
                {invoice.sent_to_email && (
                  <div className="text-gray-900 truncate" title={invoice.sent_to_email}>
                    To: {invoice.sent_to_email}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => setShowDetailModal(invoice.id)}
                  className="min-h-[44px] inline-flex items-center text-sm px-3 py-1 border border-gray-300 rounded hover:bg-gray-100 text-gray-900"
                >
                  View Details
                </button>

                {invoice.status !== 'draft' && invoice.status !== 'void' && (
                  <button
                    onClick={() => handleViewPdf(invoice.id)}
                    className="min-h-[44px] inline-flex items-center text-sm px-3 py-1 border border-gray-300 rounded hover:bg-gray-100 text-gray-900"
                  >
                    View PDF
                  </button>
                )}

                {invoice.status === 'draft' && !invoice.batch_id && (
                  <button
                    onClick={() => setShowSendModal(invoice.id)}
                    className="min-h-[44px] inline-flex items-center text-sm px-3 py-1 bg-brand-700 text-white rounded hover:bg-brand-800"
                  >
                    Email invoice
                  </button>
                )}

                {['sent', 'partially_paid'].includes(invoice.status) && (
                  <button
                    onClick={() => setShowApplyModal(invoice.id)}
                    className="min-h-[44px] inline-flex items-center text-sm px-3 py-1 bg-green-600 text-white rounded hover:bg-green-700"
                  >
                    Record payment
                  </button>
                )}

                {invoice.status !== 'void' && (invoice.status !== 'paid' || canVoidPaid) && (
                  <button
                    onClick={() => handleVoidInvoice(invoice.id)}
                    className="min-h-[44px] inline-flex items-center text-sm px-3 py-1 text-red-600 border border-red-300 rounded hover:bg-red-50"
                  >
                    Void
                  </button>
                )}
              </div>
            </div>
          ))}

          {/* Show voided invoices collapsed */}
          {voidedInvoices.length > 0 && (
            <details className="mt-4">
              <summary className="text-sm text-gray-700 cursor-pointer hover:text-gray-900">
                {voidedInvoices.length} voided invoice{voidedInvoices.length !== 1 ? 's' : ''}
              </summary>
              <div className="mt-2 space-y-2">
                {voidedInvoices.map((invoice) => (
                  <div
                    key={invoice.id}
                    className="border border-dashed border-gray-300 rounded-lg p-3 bg-gray-50 opacity-60"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-gray-900">{invoice.invoice_number}</span>
                      <span className="text-sm text-red-600">Voided</span>
                    </div>
                    {invoice.void_reason && (
                      <p className="text-sm text-gray-700 mt-1">Reason: {invoice.void_reason}</p>
                    )}
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      ) : (
        <p className="text-sm text-gray-900">No invoices yet</p>
      )}

      {showSendModal && (
        <SendInvoiceModal
          invoiceId={showSendModal}
          defaultEmail={(billedTo[showSendModal] ? billedTo[showSendModal].email : customerEmail) || ''}
          billedTo={billedTo[showSendModal]?.name}
          onClose={() => setShowSendModal(null)}
          onSent={handleSendComplete}
        />
      )}

      {showApplyModal && (
        <ApplyPaymentModal
          invoiceId={showApplyModal}
          onClose={() => setShowApplyModal(null)}
          onApplied={handleApplyComplete}
        />
      )}

      {showDetailModal && (
        <InvoiceDetailModal
          invoiceId={showDetailModal}
          onClose={handleDetailClose}
        />
      )}

      {showCreateModal && (
        <CreateInvoiceModal
          jobId={jobId}
          jobSource={jobSource ?? null}
          saleAmountCents={saleAmountCents}
          remainingContractCents={remainingContractCents}
          depositInfo={depositInfo}
          fundingPlan={fundingPlan}
          onClose={() => setShowCreateModal(false)}
          onCreated={handleInvoiceCreated}
        />
      )}
    </div>
  )
}
