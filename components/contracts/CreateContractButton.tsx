'use client'

import { useState } from 'react'
import ContractModal from './ContractModal'
import type { OrgFeatures } from '@/lib/org-features'

interface CreateContractButtonProps {
  opportunityId: string
  proposalId?: string
  customerName: string
  customerEmail: string
  customerPhone: string
  projectAddress: string
  /** Contract / financed total (includes dealer-fee gross-up when financing program applies). */
  projectCost: number
  /** Prefills finance company when payment method is finance (from proposal lender). */
  defaultFinanceCompany?: string | null
  totalSquares?: number
  scopeOfWork?: string
  /** Company feature switches resolved on the server, when the page has them (no flash of switched-off options). */
  orgFeatures?: OrgFeatures | null
  /** The opening button's look, when the page has its own (one gold button per screen). */
  className?: string
  /** The page opens it (from its More menu): no button of its own. */
  open?: boolean
  onClose?: () => void
}

export default function CreateContractButton({
  opportunityId,
  proposalId,
  customerName,
  customerEmail,
  customerPhone,
  projectAddress,
  projectCost,
  defaultFinanceCompany,
  totalSquares,
  scopeOfWork,
  orgFeatures,
  className,
  open,
  onClose,
}: CreateContractButtonProps) {
  const [isModalOpen, setIsModalOpen] = useState(false)
  const controlled = open !== undefined

  return (
    <>
      {controlled ? null : <button
        onClick={() => setIsModalOpen(true)}
        className={className ?? 'inline-flex items-center gap-2 px-4 py-2 bg-green-600 text-white text-sm font-semibold rounded-lg hover:bg-green-700'}
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
        </svg>
        Create Contract
      </button>}

      <ContractModal
        isOpen={controlled ? open : isModalOpen}
        onClose={controlled ? () => onClose?.() : () => setIsModalOpen(false)}
        opportunityId={opportunityId}
        proposalId={proposalId}
        customerName={customerName}
        customerEmail={customerEmail}
        customerPhone={customerPhone}
        projectAddress={projectAddress}
        projectCost={projectCost}
        defaultFinanceCompany={defaultFinanceCompany}
        totalSquares={totalSquares}
        scopeOfWork={scopeOfWork}
        orgFeatures={orgFeatures}
      />
    </>
  )
}
