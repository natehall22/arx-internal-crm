'use client'

import { useState } from 'react'
import Link from 'next/link'
import LinkCreateCustomerModal from './LinkCreateCustomerModal'

interface Props {
  sourceType: 'opportunity' | 'project' | 'job'
  sourceId: string
  className?: string
  currentCustomerId?: string | null
  currentCustomerName?: string | null
}

export default function LinkCustomerButton({ 
  sourceType, 
  sourceId, 
  className = '',
  currentCustomerId,
  currentCustomerName,
}: Props) {
  const [isModalOpen, setIsModalOpen] = useState(false)

  // If customer is already linked, show the linked customer with change option
  if (currentCustomerId) {
    return (
      <div className={`flex items-center gap-2 ${className}`}>
        <Link
          href={`/customers/${currentCustomerId}`}
          className="text-sm font-semibold text-brand-700 hover:text-brand-900 max-sm:inline-flex max-sm:min-h-tap max-sm:min-w-0 max-sm:items-center"
        >
          {currentCustomerName || 'View customer'}
        </Link>
        <button
          onClick={() => setIsModalOpen(true)}
          className="text-xs text-gray-700 hover:text-gray-900 max-sm:min-h-tap max-sm:shrink-0 max-sm:px-2"
        >
          (change)
        </button>
        <LinkCreateCustomerModal
          isOpen={isModalOpen}
          onClose={() => setIsModalOpen(false)}
          preselectedSource={{ type: sourceType, id: sourceId }}
          forceShowAllOpportunities={!!currentCustomerId}
        />
      </div>
    )
  }

  return (
    <>
      <button
        onClick={() => setIsModalOpen(true)}
        className={`text-sm text-brand-700 hover:text-brand-900 font-medium max-sm:min-h-tap ${className}`}
      >
        Link Customer
      </button>

      <LinkCreateCustomerModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        preselectedSource={{ type: sourceType, id: sourceId }}
        forceShowAllOpportunities={false}
      />
    </>
  )
}
