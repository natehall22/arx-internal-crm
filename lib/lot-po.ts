/** Set the builder's PO # on several lots of one development at once (server only). Only lots with NO PO yet are filled: a PO already typed is never overwritten. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { normalizeCustomerPo } from '@/lib/invoice-batch'
import { recordJobChanges } from '@/lib/job-changes'
import { developmentKey } from '@/lib/properties'
import { orgDb } from '@/lib/supabase/org-db'

const MAX_LOTS = 300
const asRows = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : [])

export async function setDevelopmentPo(admin: SupabaseClient, orgId: string, userId: string, a: { customerId: string; development: string; po: unknown; jobIds: string[] }): Promise<{ ok: true; updated: number; skipped: number } | { ok: false; status: number; error: string }> {
  const po = normalizeCustomerPo(a.po)
  if (!po.ok) return { ok: false, status: 400, error: po.error }
  if (!po.value) return { ok: false, status: 400, error: 'Type the PO number' }
  const ids = Array.from(new Set(a.jobIds))
  if (ids.length === 0 || ids.length > MAX_LOTS) return { ok: false, status: 400, error: `Pick between 1 and ${MAX_LOTS} lots` }
  const db = orgDb(admin, orgId)
  // The ids come from the browser: keep only live jobs of THIS builder whose lot is in THIS development.
  const { data: jobs } = await db.from('production_jobs').select('id, property_id, customer_po, cancelled_at').eq('customer_id', a.customerId).in('id', ids)
  const mine = asRows<{ id: string; property_id: string | null; customer_po?: string | null; cancelled_at: string | null }>(jobs).filter((j) => j.property_id && !j.cancelled_at)
  const { data: props } = mine.length ? await db.from('properties').select('id, community').in('id', mine.map((j) => j.property_id as string)) : { data: [] }
  const inDevelopment = new Set(asRows<{ id: string; community: string | null }>(props).filter((p) => developmentKey(p.community) === developmentKey(a.development)).map((p) => p.id))
  const eligible = mine.filter((j) => inDevelopment.has(j.property_id as string))
  const blank = eligible.filter((j) => !(j.customer_po ?? '').trim())
  if (blank.length === 0) return { ok: true, updated: 0, skipped: ids.length }
  const { data: done, error } = await db.from('production_jobs').update({ customer_po: po.value }).in('id', blank.map((j) => j.id)).or('customer_po.is.null,customer_po.eq.').select('id')
  if (error) return { ok: false, status: 500, error: 'Could not save the PO numbers' }
  const updated = asRows<{ id: string }>(done).map((r) => r.id)
  for (const id of updated) await recordJobChanges(admin, orgId, id, userId, 'job_edit', [{ field: 'customer_po', label: 'Customer PO', old: null, new: po.value }])
  // Drafts made before the PO existed follow it (only where the invoice still has none), like the job page does.
  if (updated.length) await db.from('job_invoices').update({ customer_po: po.value }).in('job_id', updated).eq('status', 'draft').is('customer_po', null)
  return { ok: true, updated: updated.length, skipped: ids.length - updated.length }
}
