/** A file marked as the waiver on a vendor bill got a new version: the job's history says so. Called by THE version writer (lib/files/replace-version.ts). */
import type { SupabaseClient } from '@supabase/supabase-js'

import { recordJobChanges } from '@/lib/job-changes'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

/** Never throws and never fails the upload. Nothing to say (not a waiver, or migration 202612290310 has not run) = nothing written. */
export async function noteWaiverReplaced(admin: SupabaseClient, a: { orgId: string; userId: string | null; previousId: string; filename: string }): Promise<void> {
  try {
    const db = orgDb(admin, a.orgId)
    // The mark is on the version it was put on: this one, or one before it.
    const ids: string[] = []
    let was: string | null = null
    for (let id: string | null = a.previousId; id && ids.length < 20 && !ids.includes(id); ) {
      ids.push(id)
      const { data, error } = await db.from('documents').select('filename, parent_document_id').eq('id', id).maybeSingle()
      if (error) throw new Error(error.message)
      const row = data as { filename: string | null; parent_document_id: string | null } | null
      if (ids.length === 1) was = row?.filename ?? null
      id = row?.parent_document_id ?? null
    }
    const { data, error } = await db.from('purchase_order_bills').select('id, job_id, bill_number, vendor:vendors(name)').in('waiver_document_id', ids).eq('status', 'active')
    if (isMissingColumn(error, 'waiver_document_id') || isMissingTable(error)) return
    if (error) throw new Error(error.message)
    for (const b of (data ?? []) as Array<{ job_id: string | null; bill_number: string | null; vendor: { name: string } | Array<{ name: string }> | null }>) {
      if (!b.job_id) continue
      const label = `${one(b.vendor)?.name ?? 'Vendor'} bill${b.bill_number ? ` #${b.bill_number}` : ''}: waiver replaced`
      // The two files can carry one name, which would read as "no change" and be left out: say it as a new file then.
      await recordJobChanges(admin, a.orgId, b.job_id, a.userId, 'billing', [{ field: 'vendor_bill', label, old: was === a.filename ? null : was, new: a.filename }])
    }
  } catch (e) {
    console.error('[trade-bills] waiver replaced, not in the history', a.previousId, e instanceof Error ? e.message : e)
  }
}
