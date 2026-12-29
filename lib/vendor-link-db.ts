/**
 * Vendors (who we buy from and pay) and trade partners (who we schedule) stay two lists. This links an existing vendor to the trade
 * partner it is, so a bill can see that partner's papers. The caller (owner-only vendors route) is the gate. Logged like every vendor change.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'

type Res = { ok: true } | { ok: false; status: number; error: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function linkVendorToTradePartner(admin: SupabaseClient, orgId: string, actorId: string, vendorId: unknown, subId: unknown): Promise<Res> {
  if (typeof vendorId !== 'string' || !UUID.test(vendorId) || (subId !== null && (typeof subId !== 'string' || !UUID.test(subId)))) return { ok: false, status: 404, error: 'Not found' }
  const db = orgDb(admin, orgId)
  const { data: v, error } = await db.from('vendors').select('id, sub_contractor_id').eq('id', vendorId).is('deleted_at', null).maybeSingle()
  if (error) return { ok: false, status: 503, error: 'Could not read this vendor. Try again.' }
  if (!v) return { ok: false, status: 404, error: 'Not found' }
  const was = (v as { sub_contractor_id: string | null }).sub_contractor_id ?? null
  if (was === subId) return { ok: true }
  const ids = [was, subId].filter(Boolean) as string[]
  const { data: subs, error: subsError } = await db.from('sub_contractors').select('id, company_name').in('id', ids)
  if (subsError) return { ok: false, status: 503, error: 'Could not read your crews. Try again.' }
  const nameOf = new Map(((subs ?? []) as Array<{ id: string; company_name: string }>).map((s) => [s.id, s.company_name]))
  if (subId !== null && !nameOf.has(subId as string)) return { ok: false, status: 404, error: 'Not found' }
  // Only while the link is still what was read: two tabs never overwrite each other.
  let q = db.from('vendors').update({ sub_contractor_id: subId }).eq('id', vendorId)
  q = was === null ? q.is('sub_contractor_id', null) : q.eq('sub_contractor_id', was)
  const { data: done, error: saveError } = await q.select('id')
  if (saveError?.code === '23505') return { ok: false, status: 409, error: 'Another vendor is already linked to that crew. Unlink that one first.' }
  if (saveError) return { ok: false, status: 500, error: 'Could not save the link. Try again.' }
  if (!(done ?? []).length) return { ok: false, status: 409, error: 'Someone else just changed this vendor. Reload and try again.' }
  const log = await db.from('supplier_audit_log').insert({
    vendor_id: vendorId, action: 'updated', changed_by: actorId,
    changes: [{ field: 'sub_contractor_id', label: 'Same as crew', old: was ? nameOf.get(was) ?? 'A removed crew' : null, new: subId ? nameOf.get(subId as string) : null }],
  })
  if (log.error) console.error('[vendor-link] history not written', log.error.message)
  return { ok: true }
}
