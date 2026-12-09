/**
 * Price book item "Usually ordered from" (pricebook_items.default_vendor_id / default_material_source, migration 202612090010): where
 * a sold add-on line from this item comes from unless the job picks otherwise (precedence in lib/material-sourcing.ts). Server-only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { isItemDefaultSource } from '@/lib/materials-order-addons'
import { ADD_ON_REPLACES_PREFIX, isComputedOrderLineKey } from '@/lib/materials-order-lines'
import { MATERIALS_ORDER_SETTINGS_KEY } from '@/lib/materials-coverage-overrides'
import { mergeOrgSettings } from '@/lib/org-settings'

/**
 * "Usually ordered from" (migration 202612090010): saved separately and tolerantly, only when the editor sent it. Either a supplier
 * (`default_vendor_id`: this company's own, active, not deleted, not a subcontractor-only vendor) or a source that is not bought
 * (`default_material_source`: installer / customer / stock). The two are written together so at most one is set; both null clears.
 */
export async function saveDefaultVendor(adminClient: SupabaseClient, orgId: string, id: string, data: Record<string, unknown>): Promise<string | null> {
  if (!('default_vendor_id' in data) && !('default_material_source' in data)) return null
  const raw = data.default_vendor_id
  const vendorId = typeof raw === 'string' && raw.trim() ? raw.trim() : null
  const rawSource = data.default_material_source
  if (rawSource != null && rawSource !== '' && !isItemDefaultSource(rawSource)) return 'The item was saved, but "Usually ordered from" was not changed (unknown choice).'
  const source = vendorId ? null : isItemDefaultSource(rawSource) ? rawSource : null
  if (vendorId) {
    const { data: vendor } = await orgDb(adminClient, orgId).from('vendors').select('id, vendor_type, active').eq('id', vendorId).is('deleted_at', null).maybeSingle()
    const v = vendor as { vendor_type?: string | null; active?: boolean | null } | null
    if (!v || v.vendor_type === 'sub' || v.active === false) return 'The item was saved, but that supplier was not found, so "Usually ordered from" was not changed.'
  }
  const { error } = await orgDb(adminClient, orgId).from('pricebook_items').update({ default_vendor_id: vendorId, default_material_source: source }).eq('id', id)
  if (!error) return null
  if (isMissingColumn(error, 'default_vendor_id') || isMissingColumn(error, 'default_material_source')) {
    return vendorId || source ? 'The item was saved, but "Usually ordered from" could not be saved yet (a database update is pending).' : null
  }
  console.error('Error saving the item default supplier:', error)
  return 'The item was saved, but "Usually ordered from" could not be saved. Try again.'
}

/** The company's material suppliers for the "Usually ordered from" picker (active, not deleted, not subcontractor-only). */
export async function loadSupplierOptions(adminClient: SupabaseClient, orgId: string): Promise<{ id: string; name: string }[]> {
  const { data, error } = await orgDb(adminClient, orgId).from('vendors').select('id, name, vendor_type, active').is('deleted_at', null).order('name')
  if (error) return []
  return ((data ?? []) as Array<{ id: string; name: string | null; vendor_type: string | null; active: boolean | null }>)
    .filter((v) => v.vendor_type !== 'sub' && v.active !== false)
    .map((v) => ({ id: v.id, name: v.name || 'Supplier' }))
}

/**
 * "Replaces this order line" for a price book item: which computed roof line a sold line from this item replaces (Nathan, 2026-12-09:
 * the upgraded pipe boots add-on replaces Pipe boots). Saved only when the editor sent `replaces_order_line`. The value must be one of
 * COMPUTED_ORDER_LINES; '' / null clears it; a Labor item never replaces anything (cleared). Stored in orgs.settings.materialsOrder as
 * `replaces:<item id>` through mergeOrgSettings at path ['materialsOrder'] (the company's own settings row: org-scoped by construction;
 * the item id comes from this company's own insert / org-scoped update).
 */
export async function saveAddOnReplaces(
  adminClient: SupabaseClient,
  orgId: string,
  itemId: string,
  data: Record<string, unknown>
): Promise<{ ok: true; warning: string | null } | { ok: false; error: string }> {
  if (!('replaces_order_line' in data)) return { ok: true, warning: null }
  const raw = data.replaces_order_line
  const wanted = raw == null || raw === '' || data.is_labor === true ? null : raw
  if (wanted !== null && !isComputedOrderLineKey(wanted)) return { ok: false, error: 'That order line does not exist.' }
  const flat = `${ADD_ON_REPLACES_PREFIX}${itemId}`
  const { error } = wanted
    ? await mergeOrgSettings(adminClient, orgId, { [flat]: wanted }, { path: [MATERIALS_ORDER_SETTINGS_KEY] })
    : await mergeOrgSettings(adminClient, orgId, {}, { path: [MATERIALS_ORDER_SETTINGS_KEY], remove: [flat] })
  if (error) {
    console.error('Error saving replaces_order_line:', error)
    return { ok: true, warning: 'The item was saved, but "Replaces this order line" could not be saved. Try again.' }
  }
  return { ok: true, warning: null }
}
