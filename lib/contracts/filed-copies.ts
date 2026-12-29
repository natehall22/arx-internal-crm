import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'

/**
 * Which of a customer's own papers are the filed copy of this agreement: linked to it, or (filed without a link) the very same stored
 * file. Used so the job's Documents counts the agreement once. A read that fails finds nothing: the paper is counted twice, never hidden.
 */
export async function filedCopyIds(admin: SupabaseClient, orgId: string, contractId: string, pdfPath: string): Promise<string[]> {
  const filed = () => orgDb(admin, orgId).from('documents').select('id').is('job_id', null).is('deleted_at', null)
  const found = await Promise.all([filed().eq('linked_record_id', contractId), filed().eq('storage_path', pdfPath)])
  return Array.from(new Set(found.flatMap((r) => ((r.data ?? []) as Array<{ id: string }>).map((d) => d.id))))
}
