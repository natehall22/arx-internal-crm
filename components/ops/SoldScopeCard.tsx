'use client'

import { Ellipsis, Sparkles } from 'lucide-react'
import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import GenerateJobPacketButton from './GenerateJobPacketButton'
import AIJobPacketModal from '@/components/jobs/AIJobPacketModal'
import type { JobSoldScope } from '@/lib/job-sold-scope'
import { toast } from '@/components/ui/toast'

/** Display shape for the proposal line items taken from `scope`. */
type DisplayLineItem = {
  id: string
  name: string
  description: string | null
  category: string
  quantity: number
  unit: string
  unit_price: number
  line_total: number
}

interface AdditionalScopeItem {
  id: string
  description: string
  quantity: number
  unit: string
  unit_price: number
  line_total: number
}

/**
 * Cosmetic proposal metadata `lib/job-sold-scope.ts` doesn't carry ($ total, free-text scope, accepted date), read on the
 * server by the job page (JobView) for `scope.proposal_id`. `total` is null for anyone without jobs:financials:view.
 */
export interface SoldProposalMeta {
  total: number | null
  scope_of_work: string | null
  accepted_at: string | null
}

interface SoldScopeCardProps {
  /**
   * The single source of truth for "what was sold on this job" — see `lib/job-sold-scope.ts`.
   * `null` means nothing sold and nothing measured resolved for this job.
   */
  scope: JobSoldScope | null
  jobId?: string
  orgId?: string
  showJobPacketButton?: boolean
  /** jobs:financials:view — without it the price box and per-item prices are hidden (the server omits them too). */
  canSeePrices?: boolean
  /**
   * Opens the Financials "Edit source" picker, the ONE writer of `production_jobs.linked_proposal_id`
   * (PATCH /api/ops/jobs/[id]/financial-source: permission check, dealer fee, commission base re-sync).
   * Omitted = this person cannot change it, so no link is offered. This card never writes the job itself.
   */
  onPickProposal?: () => void
  /** Read on the server with the job (the browser holds no database session). */
  proposalMeta?: SoldProposalMeta | null
}

export default function SoldScopeCard({
  scope,
  jobId,
  orgId,
  showJobPacketButton = false,
  canSeePrices = false,
  onPickProposal,
  proposalMeta: proposalMetaProp = null,
}: SoldScopeCardProps) {

  // Add scope item state
  const [showAddForm, setShowAddForm] = useState(false)
  const [newItem, setNewItem] = useState({ description: '', quantity: '1', unit: 'each', unit_price: '0' })
  const [savingItem, setSavingItem] = useState(false)
  const [packetModalOpen, setPacketModalOpen] = useState(false)
  const [packetMenu, setPacketMenu] = useState(false)
  const [additionalScope, setAdditionalScope] = useState<AdditionalScopeItem[]>([])

  const proposalId = scope?.proposal_id ?? null
  const hasProposal = proposalId != null

  // Squares, waste and line items all come from `scope`; the proposal extras come with the job. Nothing to fetch here.
  const proposalMeta = proposalId ? proposalMetaProp : null
  const scopeText = proposalMeta?.scope_of_work ?? null
  const lineItems: DisplayLineItem[] = proposalId ? scope?.line_items ?? [] : []

  const loadAdditionalScope = useCallback(async () => {
    if (!jobId) return

    try {
      const response = await fetch(`/api/jobs/${jobId}/additional-scope`)
      if (response.ok) {
        const data = await response.json()
        setAdditionalScope(data || [])
      }
    } catch (err) {
      console.log('Additional scope not available')
    }
  }, [jobId])

  useEffect(() => {
    if (jobId) {
      loadAdditionalScope()
    }
  }, [jobId, loadAdditionalScope])

  const handleAddScopeItem = async () => {
    if (!jobId || !newItem.description.trim()) {
      console.log('[AddScopeItem] Missing required fields:', { jobId, description: newItem.description })
      return
    }
    setSavingItem(true)

    try {
      const response = await fetch(`/api/jobs/${jobId}/additional-scope`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          description: newItem.description.trim(),
          quantity: newItem.quantity,
          unit: newItem.unit,
          unit_price: newItem.unit_price,
        }),
      })

      if (!response.ok) {
        const error = await response.json()
        throw new Error(error.error || 'Failed to add item')
      }

      const data = await response.json()
      console.log('[AddScopeItem] Success:', data)
      setAdditionalScope([...additionalScope, data])
      setNewItem({ description: '', quantity: '1', unit: 'each', unit_price: '0' })
      setShowAddForm(false)
    } catch (err: any) {
      console.error('[AddScopeItem] Error:', err)
      toast.error(`Failed to add item: ${err?.message || 'Unknown error'}`)
    } finally {
      setSavingItem(false)
    }
  }

  const handleDeleteScopeItem = async (itemId: string) => {
    if (!jobId) return

    try {
      const response = await fetch(`/api/jobs/${jobId}/additional-scope?itemId=${itemId}`, {
        method: 'DELETE',
      })

      if (response.ok) {
        setAdditionalScope(additionalScope.filter((item) => item.id !== itemId))
      }
    } catch (err) {
      console.error('Error deleting scope item:', err)
    }
  }

  // Group line items by category
  const groupedItems = lineItems.reduce((acc, item) => {
    const cat = item.category || 'Other'
    if (!acc[cat]) acc[cat] = []
    acc[cat].push(item)
    return acc
  }, {} as Record<string, DisplayLineItem[]>)

  const soldRoofSquares = scope?.total_squares ?? null
  const measuredSquares = scope?.measured_squares ?? null
  const soldWastePercentRaw = scope?.waste_percent ?? null
  const measureSuggestedWastePercent = scope?.measure_suggested_waste_percent ?? null
  const wasteIsEstimateOnly = soldWastePercentRaw == null && measureSuggestedWastePercent != null
  const effectiveWastePercent = soldWastePercentRaw ?? measureSuggestedWastePercent

  const hasSquareData =
    soldRoofSquares != null || measuredSquares != null || effectiveWastePercent != null

  const showEmptyState = !hasProposal

  return (
    <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-5">
      {/* Header with title and Job Packet button */}
      <div className={`flex flex-wrap items-center justify-between gap-2 ${showEmptyState ? 'mb-1' : 'mb-4'}`}>
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold text-gray-900">Sold Scope</h2>
          {hasProposal && (
            <Link
              href={`/proposals/${proposalId}`}
              className="text-sm text-brand-700 hover:text-brand-900"
            >
              View Proposal →
            </Link>
          )}
        </div>
        <div className="flex items-center gap-2">
          {jobId && orgId && (
            <button
              onClick={() => setShowAddForm(true)}
              className="whitespace-nowrap text-sm text-brand-700 hover:text-brand-900 flex items-center gap-1"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              Add Item
            </button>
          )}
          {/* A phone keeps Add Item on the row; the packet tools wait in "…". One copy of each, shown in place from `sm`. */}
          {showJobPacketButton && jobId && (
            <div className="relative sm:contents">
              <button type="button" aria-label="More" aria-expanded={packetMenu} onClick={() => setPacketMenu((o) => !o)} className="flex h-11 w-11 items-center justify-center rounded-lg border border-gray-300 text-gray-900 sm:hidden">
                <Ellipsis aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
              </button>
              <div className={`max-sm:absolute max-sm:right-0 max-sm:top-full max-sm:z-30 max-sm:mt-1 max-sm:w-60 max-sm:rounded-box max-sm:border max-sm:border-surface-line max-sm:bg-surface max-sm:p-2 max-sm:shadow-lg sm:contents ${packetMenu ? 'job-menu-sm' : 'max-sm:hidden'}`}>
                <GenerateJobPacketButton jobId={jobId} />
                <button
                  type="button"
                  onClick={() => { setPacketMenu(false); setPacketModalOpen(true) }}
                  className="min-h-[44px] px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 text-sm"
                >
                  <span className="inline-flex items-center gap-1.5"><Sparkles aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />AI Summary</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {hasSquareData && (
        <div className="mb-4 flex flex-wrap gap-2">
          {soldRoofSquares != null && (
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
              Sold {soldRoofSquares.toFixed(1)} sq
            </span>
          )}
          {measuredSquares != null && (
            <span className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700">
              Measured {measuredSquares.toFixed(1)} sq
            </span>
          )}
          {effectiveWastePercent != null && (
            <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800">
              Waste {wasteIsEstimateOnly ? '(est.) ' : ''}
              {effectiveWastePercent.toFixed(1)}%
            </span>
          )}
        </div>
      )}

      {!hasProposal && scope?.total_squares_source === 'project_legacy' && (
        <p className="mb-4 text-xs text-gray-600">
          Squares stored on the project record — no proposal is linked to this job.
        </p>
      )}

      {showEmptyState ? (
        <div className="flex flex-wrap items-center gap-x-4">
          <p className="text-sm text-gray-700">No accepted proposal linked to this job.</p>

          {/* Linking a proposal is the Financials "Edit source" picker (the one writer); this only opens it. */}
          {jobId && onPickProposal && (
            <div>
              <button type="button" onClick={onPickProposal} className="min-h-[40px] text-sm font-medium text-brand-700 hover:text-brand-900">
                Link a proposal →
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Accepted Proposal/Estimate Info */}
          {hasProposal && (
            <div className="mb-4 p-3 bg-green-50 rounded-lg border border-green-200">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-sm font-medium text-green-800">
                    {scope?.proposal_number || 'Proposal'}
                  </span>
                  {proposalMeta?.accepted_at && (
                    <span className="text-xs text-green-600 ml-2">
                      Accepted {new Date(proposalMeta.accepted_at).toLocaleDateString()}
                    </span>
                  )}
                </div>
                {canSeePrices && proposalMeta?.total != null && (
                  <span className="text-sm font-bold text-green-800">
                    ${proposalMeta.total.toLocaleString()}
                  </span>
                )}
              </div>
              {hasSquareData && (
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div className="rounded-md bg-white/70 px-3 py-2">
                    <div className="text-[11px] uppercase tracking-wide text-green-700">Sold</div>
                    <div className="text-sm font-semibold text-green-900">
                      {soldRoofSquares != null ? `${soldRoofSquares.toFixed(1)} sq` : 'Not available'}
                    </div>
                  </div>
                  <div className="rounded-md bg-white/70 px-3 py-2">
                    <div className="text-[11px] uppercase tracking-wide text-green-700">Measured</div>
                    <div className="text-sm font-semibold text-green-900">
                      {measuredSquares != null ? `${measuredSquares.toFixed(1)} sq` : 'Not available'}
                    </div>
                  </div>
                  <div className="rounded-md bg-white/70 px-3 py-2">
                    <div className="text-[11px] uppercase tracking-wide text-green-700">Waste</div>
                    <div className="text-sm font-semibold text-green-900">
                      {effectiveWastePercent != null
                        ? `${wasteIsEstimateOnly ? 'Est. ' : ''}${effectiveWastePercent.toFixed(1)}%`
                        : 'Not available'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Scope of Work */}
          {scopeText && (
            <div className="mb-4">
              <h3 className="text-sm font-medium text-gray-700 mb-2">Scope of Work</h3>
              <p className="text-sm text-gray-600 whitespace-pre-wrap bg-gray-50 p-3 rounded-lg max-h-32 overflow-y-auto">
                {scopeText}
              </p>
            </div>
          )}

          {/* Line Items */}
          {lineItems.length > 0 && (
            <div className="mb-4">
              <h3 className="text-sm font-medium text-gray-700 mb-2">
                Proposal Items ({lineItems.length})
              </h3>
              <div className="space-y-3 max-h-64 overflow-y-auto">
                {Object.entries(groupedItems).map(([category, items]) => (
                  <div key={category}>
                    <div className="text-xs font-medium text-gray-700 uppercase tracking-wide mb-1">
                      {category}
                    </div>
                    <div className="space-y-1">
                      {items.map(item => (
                        <div key={item.id} className="flex items-start justify-between py-1.5 border-b border-gray-100 last:border-0">
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-gray-900">{item.name}</p>
                            {item.description && (
                              <p className="text-xs text-gray-700 truncate">{item.description}</p>
                            )}
                          </div>
                          <div className="text-right ml-4 flex-shrink-0">
                            <p className="text-sm text-gray-600">
                              {item.quantity} {item.unit}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* Additional Scope Items */}
      {additionalScope.length > 0 && (
        <div className="mt-4 pt-4 border-t">
          <h3 className="text-sm font-medium text-gray-700 mb-2 flex items-center gap-2">
            <span className="px-2 py-0.5 bg-amber-100 text-amber-800 text-xs rounded">Additional</span>
            Added Scope ({additionalScope.length})
          </h3>
          <div className="space-y-1">
            {additionalScope.map(item => (
              <div key={item.id} className="flex items-start justify-between py-1.5 border-b border-gray-100 last:border-0 group">
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-gray-900">{item.description}</p>
                </div>
                <div className="text-right ml-4 flex-shrink-0 flex items-center gap-2">
                  <p className="text-sm text-gray-600">
                    {item.quantity} {item.unit}
                    {canSeePrices && item.unit_price > 0 && (
                      <span className="text-gray-600 ml-1">@ ${item.unit_price}</span>
                    )}
                  </p>
                  <button
                    onClick={() => handleDeleteScopeItem(item.id)}
                    className="opacity-0 group-hover:opacity-100 text-red-500 hover:text-red-700 p-1"
                    title="Delete"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Add Scope Item Form */}
      {showAddForm && (
        <div className="mt-4 pt-4 border-t">
          <h3 className="text-sm font-medium text-gray-700 mb-3">Add Scope Item</h3>
          <div className="space-y-3">
            <div>
              <input
                type="text"
                placeholder="Description (e.g., Additional decking replacement)"
                value={newItem.description}
                onChange={(e) => setNewItem({ ...newItem, description: e.target.value })}
                className="w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="text-xs text-gray-700">Quantity</label>
                <input
                  type="number"
                  step="0.01"
                  value={newItem.quantity}
                  onChange={(e) => setNewItem({ ...newItem, quantity: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                />
              </div>
              <div>
                <label className="text-xs text-gray-700">Unit</label>
                <select
                  value={newItem.unit}
                  onChange={(e) => setNewItem({ ...newItem, unit: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                >
                  <option value="each">each</option>
                  <option value="squares">squares</option>
                  <option value="lf">lf (linear ft)</option>
                  <option value="sf">sf (sq ft)</option>
                  <option value="sheets">sheets</option>
                  <option value="hours">hours</option>
                </select>
              </div>
              {canSeePrices && (
              <div>
                <label className="text-xs text-gray-700">Unit Price ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={newItem.unit_price}
                  onChange={(e) => setNewItem({ ...newItem, unit_price: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                />
              </div>
              )}
            </div>
            {canSeePrices && parseFloat(newItem.quantity) > 0 && parseFloat(newItem.unit_price) > 0 && (
              <p className="text-sm text-gray-700">
                Total: ${(parseFloat(newItem.quantity) * parseFloat(newItem.unit_price)).toFixed(2)}
              </p>
            )}
            <div className="flex gap-2">
              <button
                onClick={handleAddScopeItem}
                disabled={savingItem || !newItem.description.trim()}
                className="px-4 py-2 bg-brand-700 text-white text-sm rounded-lg hover:bg-brand-800 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
              >
                {savingItem ? 'Adding...' : 'Add Item'}
              </button>
              <button
                onClick={() => {
                  setShowAddForm(false)
                  setNewItem({ description: '', quantity: '1', unit: 'each', unit_price: '0' })
                }}
                className="px-4 py-2 text-gray-600 text-sm hover:text-gray-800"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {jobId && <AIJobPacketModal isOpen={packetModalOpen} onClose={() => setPacketModalOpen(false)} jobId={jobId} />}
    </div>
  )
}
