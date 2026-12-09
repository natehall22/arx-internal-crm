import type { MaterialsOrderItem } from '@/lib/materials-order-list'
import { bumpSupplierOrdersVersion } from '@/lib/supplier-orders-client'

export type JobMaterialOrderOverrideRow = {
  id: string
  job_id: string
  item_key: string
  qty_text: string | null
  excluded: boolean
  note: string | null
  updated_by: string | null
  updated_at: string
  /** The line's own supplier / source pick (supplier orders). Optional: older selects do not read them. */
  vendor_id?: string | null
  material_source?: string | null
}

export type MaterialOrderOverrideInput = {
  qty_text?: string | null
  excluded?: boolean
  note?: string | null
}

export type DisplayMaterialsOrderItem = MaterialsOrderItem & {
  computedQty: string | null
  computedDetail: string | null
  computedNote: string | null
  isExcluded: boolean
  isEdited: boolean
  overrideNote: string | null
  /** Left off because this sold add-on replaces it (applyAddOnReplacements); null/absent = not replaced. */
  replacedBy?: string | null
}

/** Fired on window after a materials-order override save so header brief can refresh. */
export const MATERIAL_ORDER_UPDATED_EVENT = 'arx:material-order-updated'

export function dispatchMaterialOrderUpdated(jobId: string): void {
  if (typeof window === 'undefined') return
  bumpSupplierOrdersVersion(jobId) // a read that started before this change is not reused for the reloads below
  window.dispatchEvent(new CustomEvent(MATERIAL_ORDER_UPDATED_EVENT, { detail: { jobId } }))
}

/** Words that describe a quantity but are not part of the amount. Older rows carry them inside the qty text. */
function stripQtyWords(text: string): string {
  return text
    // Only the CRM's own words: a bracket the user typed ("4 rolls (2 extra)") is part of what they want ordered.
    .replace(/\(\s*(from (roof )?measure(ment)?|if needed)\s*\)/gi, ' ')
    .replace(/\b(from (roof )?measure|if needed)\b/gi, ' ')
    .replace(/^\s*~\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function leadingNumber(text: string): number | null {
  const m = text.match(/^\s*~?\s*(\d+(?:\.\d+)?)/)
  return m ? Number(m[1]) : null
}

/**
 * What the "How many" box starts with: the current amount only. Notes in brackets and words like
 * "from measure" / "if needed" are dropped; units that are part of the amount ("20 sq · 58 bundles")
 * stay, because the supplier order and the ABC line parser read them.
 */
export function materialQtyForEdit(qty: string | null | undefined): string {
  if (!qty) return ''
  const cleaned = stripQtyWords(qty)
  return cleaned === '' ? qty.trim() : cleaned
}

/**
 * True only when the saved quantity really is a different amount than the computed one.
 * "3 (from measure)" and "3" are the same amount. A bare number matches when it equals the leading
 * number of the other side; longer texts ("20 sq · 58 bundles") must match in full.
 */
export function materialQtyDiffers(
  saved: string | null | undefined,
  computed: string | null | undefined
): boolean {
  const a = stripQtyWords(saved ?? '').toLowerCase()
  const b = stripQtyWords(computed ?? '').toLowerCase()
  if (a === '') return false
  if (b === '') return true
  if (a === b) return false
  const bare = /^\d+(\.\d+)?$/
  if (bare.test(a) || bare.test(b)) {
    const na = leadingNumber(a)
    const nb = leadingNumber(b)
    return !(na != null && nb != null && na === nb)
  }
  return true
}

export function applyMaterialOrderOverrides(
  items: MaterialsOrderItem[],
  overrides: JobMaterialOrderOverrideRow[]
): DisplayMaterialsOrderItem[] {
  const byKey = new Map(overrides.map((o) => [o.item_key, o]))

  return items.map((item) => {
    const override = byKey.get(item.key)
    const isExcluded = override?.excluded === true
    const hasQtyOverride = override?.qty_text != null && override.qty_text.trim() !== ''
    const hasNoteOverride = override?.note != null && override.note.trim() !== ''
    const qtyChanged = hasQtyOverride && materialQtyDiffers(override!.qty_text, item.qty)
    const isEdited = isExcluded || qtyChanged || hasNoteOverride

    // A sold add-on waits under "Confirm before ordering" until someone decides where it comes from (lib/materials-order-addons.ts):
    // the line's own supplier / source pick on this job settles it.
    const settled = item.addOn && item.status === 'confirm' && !!(override?.vendor_id || override?.material_source)
    return {
      ...item,
      status: settled ? 'ready' : item.status,
      qty: isExcluded ? null : qtyChanged ? override!.qty_text!.trim() : item.qty,
      note: hasNoteOverride ? override!.note!.trim() : item.note,
      computedQty: item.qty,
      computedDetail: item.detail,
      computedNote: item.note,
      isExcluded,
      isEdited,
      overrideNote: hasNoteOverride ? override!.note!.trim() : null,
    }
  })
}
