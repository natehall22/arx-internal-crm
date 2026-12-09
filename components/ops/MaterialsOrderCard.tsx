'use client'

import { useRoofingWord } from '@/hooks/useOrgFeatures'
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { buildMaterialsOrderList } from '@/lib/materials-order-list'
import type { MaterialsCoverageOverrides } from '@/lib/materials-coverage-overrides'
import {
  applyMaterialOrderOverrides,
  dispatchMaterialOrderUpdated,
  materialQtyDiffers,
  materialQtyForEdit,
  type DisplayMaterialsOrderItem,
  type JobMaterialOrderOverrideRow,
} from '@/lib/materials-order-overrides'
import type { JobSoldScope } from '@/components/ops/JobSoldScopeSummary'
import { toast } from '@/components/ui/toast'

type Props = {
  scope: JobSoldScope
  jobId: string
  coverageOverrides?: MaterialsCoverageOverrides | null
  /** Off on the job sheets page itself, where the link would point at the page you are on. */
  showSheetLink?: boolean
}

/**
 * Ops-facing "what to order" list for roofing jobs, computed from the sold
 * scope (squares incl. waste) + roof measure linear footages.
 */
export default function MaterialsOrderCard({
  scope,
  jobId,
  coverageOverrides,
  showSheetLink = true,
}: Props) {
  const rw = useRoofingWord()
  const [overrides, setOverrides] = useState<JobMaterialOrderOverrideRow[]>([])
  const [loadingOverrides, setLoadingOverrides] = useState(true)
  const [savingKey, setSavingKey] = useState<string | null>(null)
  // Open by default. Collapsed-by-default is what made this unfindable — ops could not tell the
  // list existed, let alone that it was the thing to send a supplier.
  const [expanded, setExpanded] = useState(false) // closed on load (Nathan); the summary line shows the count

  const computedItems = useMemo(
    () =>
      buildMaterialsOrderList({
        totalSquaresWithWaste: scope.total_squares,
        linear: scope.roof_measurement_linear,
        ridgeSegmentCount: scope.materials_extras?.ridge_segment_count ?? null,
        lowSlopeAreaSqft: scope.materials_extras?.low_slope_area_sqft ?? null,
        lowSlopeFacetCount: scope.materials_extras?.low_slope_facet_count ?? null,
        penetrationCount: scope.materials_extras?.penetration_count ?? null,
        coverageOverrides,
      }),
    [scope, coverageOverrides]
  )

  const items = useMemo(
    () => applyMaterialOrderOverrides(computedItems, overrides),
    [computedItems, overrides]
  )

  const loadOverrides = useCallback(async () => {
    setLoadingOverrides(true)
    try {
      const res = await fetch(`/api/jobs/${jobId}/material-order`)
      if (res.ok) {
        const data = await res.json()
        setOverrides(Array.isArray(data.overrides) ? data.overrides : [])
      }
    } catch {
      // Non-blocking — list still renders computed values.
    } finally {
      setLoadingOverrides(false)
    }
  }, [jobId])

  useEffect(() => {
    loadOverrides()
  }, [loadOverrides])

  const saveOverride = async (
    itemKey: string,
    patch: { qty_text?: string | null; excluded?: boolean; note?: string | null }
  ) => {
    setSavingKey(itemKey)
    try {
      const res = await fetch(`/api/jobs/${jobId}/material-order`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item_key: itemKey, ...patch }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to save')
      }
      const data = await res.json()
      const row = data.override as JobMaterialOrderOverrideRow
      setOverrides((prev) => {
        const next = prev.filter((o) => o.item_key !== itemKey)
        return [...next, row]
      })
      dispatchMaterialOrderUpdated(jobId)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to save override')
    } finally {
      setSavingKey(null)
    }
  }

  if (!scope.roof_measurement_linear && !(scope.total_squares != null && scope.total_squares > 0)) {
    return null
  }

  const ready = items.filter((i) => i.status === 'ready' && !i.isExcluded)
  const confirm = items.filter((i) => i.status === 'confirm' && !i.isExcluded)
  const manual = items.filter((i) => i.status === 'manual' && !i.isExcluded)
  const excluded = items.filter((i) => i.isExcluded)

  const sheetHref = `/ops/jobs/${jobId}/sheets`

  const summaryParts: string[] = []
  if (ready.length > 0) summaryParts.push(`${ready.length} order`)
  if (confirm.length > 0) summaryParts.push(`${confirm.length} confirm`)
  if (manual.length > 0) summaryParts.push(`${manual.length} manual`)
  if (excluded.length > 0) summaryParts.push(`${excluded.length} excluded`)
  const summaryText = summaryParts.join(' · ')

  return (
    <div id="materials-order" className="scroll-mt-4 bg-white rounded-xl shadow-sm border p-6 mb-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-start gap-2 rounded-lg text-left hover:bg-gray-50 -m-2 p-2"
        >
          <svg
            className={`mt-1 h-4 w-4 shrink-0 text-gray-500 transition-transform ${expanded ? 'rotate-90' : ''}`}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-[#2c2c2a]">Materials Order List</h2>
            <span className="text-[11px] font-medium uppercase tracking-wide text-gray-600">
              {rw('From sold scope + roof measure', 'From sold scope + measurement')}
            </span>
            {!expanded && summaryText ? (
              <p className="mt-1 text-xs text-gray-600">{summaryText}</p>
            ) : null}
          </div>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          {loadingOverrides ? (
            <span className="text-[11px] text-gray-700">Loading edits…</span>
          ) : null}
          {showSheetLink ? (
            <Link
              href={sheetHref}
              className="inline-flex items-center rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50"
            >
              Order sheet
            </Link>
          ) : null}
        </div>
      </div>

      {expanded ? (
        <>
          <p className="mt-3 text-xs text-gray-600 mb-4">
            Quantities are computed from the accepted proposal and measurement. Tap a row to adjust qty,
            exclude an item, or add a note — then record actual orders below in Materials.
          </p>

          {ready.length > 0 && (
            <OrderSection
              title="Order"
              items={ready}
              savingKey={savingKey}
              onSave={saveOverride}
            />
          )}
          {confirm.length > 0 && (
            <OrderSection
              title="Confirm before ordering"
              items={confirm}
              tone="amber"
              savingKey={savingKey}
              onSave={saveOverride}
            />
          )}
          {manual.length > 0 && (
            <OrderSection
              title="Manual — count in field"
              items={manual}
              tone="gray"
              savingKey={savingKey}
              onSave={saveOverride}
            />
          )}
          {excluded.length > 0 && (
            <OrderSection
              title="Excluded from order"
              items={excluded}
              tone="gray"
              savingKey={savingKey}
              onSave={saveOverride}
              showExcluded
            />
          )}
        </>
      ) : null}
    </div>
  )
}

function OrderSection({
  title,
  items,
  tone = 'green',
  savingKey,
  onSave,
  showExcluded = false,
}: {
  title: string
  items: DisplayMaterialsOrderItem[]
  tone?: 'green' | 'amber' | 'gray'
  savingKey: string | null
  onSave: (
    itemKey: string,
    patch: { qty_text?: string | null; excluded?: boolean; note?: string | null }
  ) => Promise<void>
  showExcluded?: boolean
}) {
  const badge =
    tone === 'green'
      ? 'bg-green-100 text-green-800'
      : tone === 'amber'
        ? 'bg-amber-100 text-amber-900'
        : 'bg-gray-100 text-gray-700'

  return (
    <div className="mb-4 last:mb-0">
      <div className="mb-1.5 flex items-center gap-2">
        <span className={`px-2 py-0.5 rounded text-[11px] font-medium ${badge}`}>{title}</span>
        <span className="text-[11px] text-gray-700">{items.length}</span>
      </div>
      <div className="divide-y divide-gray-100 rounded-lg border border-gray-200">
        {items.map((item) => (
          <OrderRow
            key={item.key}
            item={item}
            saving={savingKey === item.key}
            showExcluded={showExcluded}
            onSave={onSave}
          />
        ))}
      </div>
    </div>
  )
}

export function OrderRow({
  item,
  saving,
  showExcluded,
  onSave,
}: {
  item: DisplayMaterialsOrderItem
  saving: boolean
  showExcluded: boolean
  onSave: (
    itemKey: string,
    patch: { qty_text?: string | null; excluded?: boolean; note?: string | null }
  ) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [qtyDraft, setQtyDraft] = useState(materialQtyForEdit(item.qty))
  const [noteDraft, setNoteDraft] = useState(item.overrideNote ?? '')

  useEffect(() => {
    if (!editing) {
      setQtyDraft(materialQtyForEdit(item.qty))
      setNoteDraft(item.overrideNote ?? '')
    }
  }, [item.qty, item.overrideNote, editing])

  const qtyChanged = item.isEdited && materialQtyDiffers(item.qty, item.computedQty)

  const commit = async () => {
    const draft = qtyDraft.trim()
    // Untouched box = keep what was saved only if it is a real change; otherwise save no quantity override.
    const untouched = draft === materialQtyForEdit(item.qty)
    await onSave(item.key, {
      qty_text: draft === '' ? null : untouched ? (qtyChanged ? item.qty : null) : draft,
      note: noteDraft.trim() === '' ? null : noteDraft.trim(),
      excluded: showExcluded ? false : item.isExcluded,
    })
    setEditing(false)
  }

  return (
    <div className="px-3 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-medium text-[#2c2c2a]">{item.label}</span>
          {item.isEdited && !showExcluded ? (
            <span className="shrink-0 rounded bg-brand-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand-900">
              edited
            </span>
          ) : null}
        </div>
        <div className="text-right shrink-0">
          {qtyChanged && item.computedQty ? (
            <div className="text-xs text-gray-700 line-through">{item.computedQty}</div>
          ) : null}
          {editing ? (
            <label className="block text-left">
              <span className="block text-sm font-medium text-[#2c2c2a]">How many</span>
              <input
                type="text"
                inputMode="text"
                value={qtyDraft}
                onChange={(e) => setQtyDraft(e.target.value)}
                className="mt-1 min-h-[44px] w-40 rounded border border-gray-400 bg-white px-3 py-2 text-base text-[#2c2c2a]"
              />
            </label>
          ) : item.qty ? (
            <span className="text-sm font-semibold tabular-nums text-[#2c2c2a]">{item.qty}</span>
          ) : null}
        </div>
      </div>
      {item.detail && <p className="mt-0.5 text-xs text-gray-600">{item.detail}</p>}
      {(item.note || item.computedNote) && !editing && (
        <p className="mt-0.5 text-xs font-medium text-amber-900">{item.note ?? item.computedNote}</p>
      )}
      {editing && (
        <label className="mt-2 block">
          <span className="block text-sm font-medium text-[#2c2c2a]">Note for the supplier (optional)</span>
          <textarea
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            rows={2}
            className="mt-1 w-full rounded border border-gray-400 bg-white px-3 py-2 text-base text-[#2c2c2a]"
          />
        </label>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {editing ? (
          <>
            <button
              type="button"
              disabled={saving}
              onClick={() => commit()}
              className="min-h-[44px] rounded bg-brand-700 px-4 py-2 text-sm font-medium text-white hover:bg-brand-800 disabled:bg-gray-100 disabled:text-gray-600 disabled:ring-1 disabled:ring-inset disabled:ring-gray-300"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="min-h-[44px] rounded border border-gray-300 px-4 py-2 text-sm font-medium text-[#2c2c2a]"
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="rounded border border-gray-300 min-h-[44px] px-4 py-2 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50"
            >
              Edit
            </button>
            {!showExcluded && (
              <button
                type="button"
                disabled={saving}
                onClick={() => onSave(item.key, { excluded: !item.isExcluded })}
                className="rounded border border-gray-300 min-h-[44px] px-4 py-2 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300"
              >
                {item.isExcluded ? 'Include' : 'Exclude'}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
