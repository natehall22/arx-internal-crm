/**
 * Price book item "Usually ordered from" (pricebook_items.default_vendor_id, migration 202612090010): the supplier a sold add-on line
 * from this item is ordered from unless the job picks another (precedence in lib/material-sourcing.ts). Server-only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

/**
 * "Usually ordered from" (pricebook_items.default_vendor_id, migration 202612090010): saved separately and tolerantly, only when the
 * editor sent it. The vendor must be this company's own, not deleted and not a subcontractor-only vendor; null clears it.
 */
export async function saveDefaultVendor(adminClient: SupabaseClient, orgId: string, id: string, data: Record<string, unknown>): Promise<string | null> {
  if (!('default_vendor_id' in data)) return null
  const raw = data.default_vendor_id
  const vendorId = typeof raw === 'string' && raw.trim() ? raw.trim() : null
  if (vendorId) {
    const { data: vendor } = await orgDb(adminClient, orgId).from('vendors').select('id, vendor_type').eq('id', vendorId).is('deleted_at', null).maybeSingle()
    if (!vendor || (vendor as { vendor_type?: string | null }).vendor_type === 'sub') return 'The item was saved, but that supplier was not found, so "Usually ordered from" was not changed.'
  }
  const { error } = await orgDb(adminClient, orgId).from('pricebook_items').update({ default_vendor_id: vendorId }).eq('id', id)
  if (!error) return null
  if (isMissingColumn(error, 'default_vendor_id')) return vendorId ? 'The item was saved, but "Usually ordered from" could not be saved yet (a database update is pending).' : null
  console.error('Error saving default_vendor_id:', error)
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
