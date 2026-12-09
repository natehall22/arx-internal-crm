'use client'

import { useRoofingWord } from '@/hooks/useOrgFeatures'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { buildMaterialsOrderList } from '@/lib/materials-order-list'
import { addOnKeptBothNotes, applyAddOnReplacements, buildAddOnOrderItems, isAddOnLineKey } from '@/lib/materials-order-addons'
import { fetchSupplierOrders } from '@/lib/supplier-orders-client'
import { MATERIAL_SOURCE_LABELS, type MaterialSource } from '@/lib/material-sourcing'
import type { MaterialsCoverageOverrides } from '@/lib/materials-coverage-overrides'
import {
  applyMaterialOrderOverrides,
  dispatchMaterialOrderUpdated,
  MATERIAL_ORDER_UPDATED_EVENT,
  materialQtyDiffers,
  materialQtyForEdit,
  type DisplayMaterialsOrderItem,
  type JobMaterialOrderOverrideRow,
} from '@/lib/materials-order-overrides'
import type { JobSoldScope } from '@/components/ops/JobSoldScopeSummary'
import { toast } from '@/components/ui/toast'

/** Where each line is ordered from, as the supplier orders flow resolves it (GET /api/ops/jobs/[id]/supplier-orders). */
type SupplierPlan = {
  canSend: boolean
  suppliers: { id: string; name: string }[]
  /** Line key → the supplier a still-sent PO carrying it went to. */
  sentLines: Record<string, string>
  lines: Map<string, { source: MaterialSource; vendorId: string | null; sourceOverride: MaterialSource | null; vendorOverrideId: string | null }>
}

type LineSupplierPick = {
  plan: SupplierPlan
  saving: boolean
  onPick: (itemKey: string, value: string) => Promise<void>
}

const NON_SUPPLIER_SOURCES: MaterialSource[] = ['installer', 'customer', 'stock']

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
      }).concat(buildAddOnOrderItems(Array.isArray(scope.line_items) ? scope.line_items : [])),
    [scope, coverageOverrides]
  )

  // Same list as the server's (buildCompanyMaterialOrder): ops edits, then a mapped sold add-on replaces its computed line.
  const items = useMemo(
    () => applyAddOnReplacements(applyMaterialOrderOverrides(computedItems, overrides), overrides, coverageOverrides?.addOnReplaces),
    [computedItems, overrides, coverageOverrides]
  )
  // A computed line still ordered while a sold add-on looks like the same thing: staff-only note, never on the supplier sheet.
  const overlap = useMemo(() => addOnKeptBothNotes(items, coverageOverrides?.addOnReplaces), [items, coverageOverrides])

  // Only the newest request's answer is applied: an older reply arriving late never overwrites a newer state.
  const overridesSeq = useRef(0)
  const loadOverrides = useCallback(async (opts: { quiet?: boolean } = {}) => {
    const seq = ++overridesSeq.current
    if (!opts.quiet) setLoadingOverrides(true)
    try {
      const res = await fetch(`/api/jobs/${jobId}/material-order`)
      if (res.ok) {
        const data = await res.json()
        if (seq === overridesSeq.current) setOverrides(Array.isArray(data.overrides) ? data.overrides : [])
      }
    } catch {
      // Non-blocking — list still renders computed values.
    } finally {
      if (seq === overridesSeq.current) setLoadingOverrides(false)
    }
  }, [jobId])

  useEffect(() => {
    loadOverrides()
  }, [loadOverrides])

  // Per-line supplier picks for sold add-ons: read once the card is opened (the same plan the Supplier orders card shows).
  const [plan, setPlan] = useState<SupplierPlan | null>(null)
  const [pickingKey, setPickingKey] = useState<string | null>(null)
  const hasAddOns = computedItems.some((i) => isAddOnLineKey(i.key))
  const loadPlan = useCallback(async () => {
    try {
      const res = await fetchSupplierOrders(jobId)
      const json = res.ok ? res.json : null
      if (!json || !Array.isArray(json.lines)) return setPlan(null)
      setPlan({
        canSend: json.canSend === true,
        suppliers: Array.isArray(json.suppliers) ? json.suppliers : [],
        sentLines: json.sentLines && typeof json.sentLines === 'object' ? (json.sentLines as Record<string, string>) : {},
        lines: new Map((json.lines as Array<{ key: string; source: MaterialSource; vendorId: string | null; sourceOverride: MaterialSource | null; vendorOverrideId: string | null }>).map((l) => [l.key, l])),
      })
    } catch {
      setPlan(null) // the list still works; only the supplier box is missing
    }
  }, [jobId])
  useEffect(() => {
    if (!expanded || !hasAddOns) return
    void loadPlan()
    // Any change on the list (a pick, Include / Exclude, a qty) reloads once, through the same shared request as the Supplier orders card.
    // The overrides reload too: a pick is saved on the line's override row and moves it out of "Confirm before ordering".
    const onUpdated = (e: Event) => {
      if ((e as CustomEvent<{ jobId?: string }>).detail?.jobId !== jobId) return
      void loadPlan()
      void loadOverrides({ quiet: true })
    }
    window.addEventListener(MATERIAL_ORDER_UPDATED_EVENT, onUpdated)
    return () => window.removeEventListener(MATERIAL_ORDER_UPDATED_EVENT, onUpdated)
  }, [expanded, hasAddOns, loadPlan, loadOverrides, jobId])

  /** value: '' = the line's default, 'v:<vendor id>' = that supplier, 's:<source>' = installer / customer / our stock. */
  const pickSupplier = async (itemKey: string, value: string) => {
    const body = value.startsWith('v:')
      ? { item_key: itemKey, material_source: 'supplier', vendor_id: value.slice(2) }
      : value.startsWith('s:')
        ? { item_key: itemKey, material_source: value.slice(2), vendor_id: null }
        : { item_key: itemKey, material_source: null, vendor_id: null }
    setPickingKey(itemKey)
    try {
      const res = await fetch(`/api/ops/jobs/${jobId}/supplier-orders`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not change the supplier. Try again.')
      // One reload: the update handler above (always mounted while a box can be picked) reloads this card's overrides — the line
      // leaves "Confirm" — and its plan, sharing the plan request with the Supplier orders card.
      dispatchMaterialOrderUpdated(jobId)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not change the supplier. Try again.')
    } finally {
      setPickingKey(null)
    }
  }
  const supplierPick = (key: string): LineSupplierPick | null =>
    plan && isAddOnLineKey(key) && plan.lines.has(key) ? { plan, saving: pickingKey === key, onPick: pickSupplier } : null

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
      overridesSeq.current += 1 // a reload already in flight read the rows before this save: drop its answer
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
              supplierPick={supplierPick}
              overlap={overlap}
            />
          )}
          {confirm.length > 0 && (
            <OrderSection
              title="Confirm before ordering"
              items={confirm}
              tone="amber"
              savingKey={savingKey}
              onSave={saveOverride}
              supplierPick={supplierPick}
              overlap={overlap}
            />
          )}
          {manual.length > 0 && (
            <OrderSection
              title="Manual — count in field"
              items={manual}
              tone="gray"
              savingKey={savingKey}
              onSave={saveOverride}
              supplierPick={supplierPick}
              overlap={overlap}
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
              sentLines={plan?.sentLines}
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
  supplierPick,
  overlap,
  sentLines,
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
  supplierPick?: (key: string) => LineSupplierPick | null
  overlap?: Map<string, string>
  sentLines?: Record<string, string>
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
            supplierPick={showExcluded ? null : supplierPick?.(item.key) ?? null}
            warning={overlap?.get(item.key) ?? null}
            sentTo={sentLines?.[item.key] ?? null}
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
  supplierPick = null,
  warning = null,
  sentTo = null,
}: {
  item: DisplayMaterialsOrderItem
  saving: boolean
  showExcluded: boolean
  onSave: (
    itemKey: string,
    patch: { qty_text?: string | null; excluded?: boolean; note?: string | null }
  ) => Promise<void>
  /** Sold add-on lines only: where this line is ordered from. */
  supplierPick?: LineSupplierPick | null
  /** Staff-only heads-up on this row (e.g. also sold as an add-on). */
  warning?: string | null
  /** The supplier a still-sent PO carrying this line went to (a replace changes that order). */
  sentTo?: string | null
}) {
  // One write per tap: a second tap before the first answer is ignored (no duplicate insert, no error toast).
  const tapBusy = useRef(false)
  const saveOnce = async (patch: { qty_text?: string | null; excluded?: boolean; note?: string | null }) => {
    if (tapBusy.current) return
    tapBusy.current = true
    try {
      await onSave(item.key, patch)
    } finally {
      tapBusy.current = false
    }
  }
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
      {item.replacedBy && <p className="mt-1 text-sm font-medium text-[#2c2c2a]" role="note">Replaced by add-on: {item.replacedBy}</p>}
      {item.replacedBy && sentTo && <p className="mt-1 text-sm font-medium text-[#2c2c2a]" role="note">This changes an order already sent to {sentTo}.</p>}
      {warning && <p className="mt-1 text-sm font-medium text-[#7a4b00]" role="note">{warning}</p>}
      {supplierPick && <LineSupplierSelect itemKey={item.key} label={item.label} pick={supplierPick} />}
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
            {showExcluded && item.replacedBy && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveOnce({ excluded: false })}
                className="rounded-ui border border-gray-300 min-h-[44px] px-4 py-2 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300"
              >
                Use this instead
              </button>
            )}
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

/** "Order from" box for one sold add-on line: the company's suppliers, or installer / customer / our stock. */
function LineSupplierSelect({ itemKey, label, pick }: { itemKey: string; label: string; pick: LineSupplierPick }) {
  const line = pick.plan.lines.get(itemKey)!
  const value = line.vendorOverrideId ? `v:${line.vendorOverrideId}` : line.sourceOverride && line.sourceOverride !== 'supplier' ? `s:${line.sourceOverride}` : ''
  const nameOf = (id: string | null) => pick.plan.suppliers.find((s) => s.id === id)?.name ?? null
  const current = line.source === 'supplier' ? nameOf(line.vendorId) ?? 'no supplier yet' : MATERIAL_SOURCE_LABELS[line.source].toLowerCase()
  if (!pick.plan.canSend) {
    return <p className="mt-1 text-sm text-[#2c2c2a]">Order from: {current}</p>
  }
  return (
    <label className="mt-2 block">
      <span className="block text-sm font-medium text-[#2c2c2a]">Order from</span>
      <select
        aria-label={`Order ${label} from`}
        value={value}
        disabled={pick.saving}
        onChange={(e) => void pick.onPick(itemKey, e.target.value)}
        className="mt-1 block w-full min-h-[44px] max-w-xs rounded-ui border border-gray-400 bg-white px-3 py-2 text-base text-[#2c2c2a] disabled:bg-gray-100 disabled:text-gray-600"
      >
        <option value="">{value ? 'Usual supplier' : `Usual (${current})`}</option>
        {pick.plan.suppliers.map((s) => (
          <option key={s.id} value={`v:${s.id}`}>{s.name}</option>
        ))}
        {line.vendorOverrideId && !nameOf(line.vendorOverrideId) && <option value={`v:${line.vendorOverrideId}`}>A supplier that is no longer active</option>}
        {NON_SUPPLIER_SOURCES.map((src) => (
          <option key={src} value={`s:${src}`}>{MATERIAL_SOURCE_LABELS[src]}</option>
        ))}
      </select>
    </label>
  )
}
