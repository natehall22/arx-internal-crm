'use client'

import { useState, useEffect } from 'react'
import { formatCurrency, summaryOutstandingCents } from '@/lib/job-payments'
import { JobPaymentSummary } from '@/lib/types/job-payments'
import Link from 'next/link'

interface ProjectFinancialSnapshotProps {
  projectId: string
  jobId: string | null
  jobNumber: string | null
  contractTotal: number | null
  /** When false, hide the link to `/ops/jobs/:id` (e.g. user cannot access job board). */
  showJobDetailLink?: boolean
  /** Job billing access (`callerCanAccessJobBilling`): without it Collected and Remaining are left out, never shown as $0. */
  canViewPayments: boolean
}

export default function ProjectFinancialSnapshot({ 
  projectId, 
  jobId, 
  jobNumber,
  contractTotal,
  showJobDetailLink = false,
  canViewPayments,
}: ProjectFinancialSnapshotProps) {
  const [summary, setSummary] = useState<JobPaymentSummary | null>(null)
  const [loading, setLoading] = useState(!!jobId && canViewPayments)

  useEffect(() => {
    if (!jobId || !canViewPayments) return

    const loadPayments = async () => {
      try {
        const response = await fetch(`/api/ops/jobs/${jobId}/payments`)
        if (response.ok) {
          const data = await response.json()
          setSummary(data)
        }
      } catch (error) {
        console.error('Error loading payments:', error)
      } finally {
        setLoading(false)
      }
    }

    loadPayments()
  }, [jobId, canViewPayments])

  const contractCents = Math.round((contractTotal || 0) * 100)
  const collectedCents = summary?.collected_cents || 0
  // The job page's own answer (invoice tax, forced paid, hourly jobs).
  const remainingCents = summary ? summaryOutstandingCents(summary) : 0
  const percentCollected = contractCents > 0 
    ? Math.round((collectedCents / contractCents) * 100) 
    : 0

  return (
    <div className="bg-white shadow rounded-lg p-6 mb-6 max-sm:p-4 max-sm:mb-3">
      <div className="flex items-center justify-between mb-4 max-sm:mb-1 max-sm:flex-wrap max-sm:gap-x-3">
        <h2 className="text-lg font-semibold text-gray-900">Financial Snapshot</h2>
        {jobId && jobNumber && showJobDetailLink && (
          <Link 
            href={`/ops/jobs/${jobId}`}
            className="text-xs text-brand-700 hover:text-brand-900 max-sm:inline-flex max-sm:min-h-tap max-sm:items-center"
          >
            View Job {jobNumber} →
          </Link>
        )}
      </div>

      <div className="grid grid-cols-3 gap-4 max-sm:grid-cols-1 max-sm:gap-1">
        <div className="max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:gap-3">
          <div className="text-xs text-gray-700 mb-1">Contract Total</div>
          <div className="text-xl font-semibold text-gray-900">
            {contractCents > 0 ? formatCurrency(contractCents) : '-'}
          </div>
        </div>

        {jobId && !canViewPayments ? null : jobId ? (
          <>
            <div className="max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:gap-3">
              <div className="text-xs text-gray-700 mb-1">Collected</div>
              <div className="text-xl font-semibold text-green-600">
                {loading ? (
                  <span className="text-gray-600">...</span>
                ) : (
                  summary ? formatCurrency(collectedCents) : "Couldn't load"
                )}
              </div>
            </div>
            <div className="max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:gap-3">
              <div className="text-xs text-gray-700 mb-1">Remaining</div>
              <div className={`text-xl font-semibold ${remainingCents > 0 ? 'text-amber-600' : 'text-green-600'}`}>
                {loading ? (
                  <span className="text-gray-600">...</span>
                ) : (
                  summary ? formatCurrency(remainingCents) : "Couldn't load"
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="col-span-2 flex items-center max-sm:col-span-1">
            <span className="text-sm text-gray-600">
              Send to Ops to track payments
            </span>
          </div>
        )}
      </div>

      {jobId && summary && contractCents > 0 && (
        <div className="mt-4">
          <div className="flex items-center justify-between text-xs text-gray-700 mb-1">
            <span>Collection Progress</span>
            <span>{percentCollected}%</span>
          </div>
          <div className="h-2 bg-gray-200 rounded-full overflow-hidden">
            <div 
              className="h-full bg-green-500 transition-all duration-300"
              style={{ width: `${Math.min(percentCollected, 100)}%` }}
            />
          </div>
        </div>
      )}
    </div>
  )
}
