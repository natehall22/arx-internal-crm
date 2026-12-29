/**
 * Finalizing an upload is safe to repeat (a double tap, a retry after a dropped answer, two at once): the repeat answers the saved row,
 * and a stored file that a row points to is never removed. Every finalize route asks both, by the file's stored path:
 *   1. `savedUpload` before checking the file: already saved = answer it.
 *   2. `settleFailedSave` when the insert fails: the twin saved it = answer that row; nobody did = remove this upload.
 * Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { FILES_BUCKET } from '@/lib/files/storage'
import { orgDb } from '@/lib/supabase/org-db'

type UploadTable = 'documents' | 'photos' | 'inspection_report_photos'
export type SavedUpload = Record<string, unknown> & { id: string; category?: string | null; storage_path?: string | null }

/** The company's row that points to this stored file (removed rows too: they still hold it), or null. Throws when it cannot be read. */
export async function savedUpload(admin: SupabaseClient, orgId: string, table: UploadTable, storagePath: string): Promise<SavedUpload | null> {
  const { data, error } = await orgDb(admin, orgId).from(table).select('*').eq('storage_path', storagePath).limit(1)
  if (error) throw new Error(`Could not check the upload: ${error.message}`)
  return (data?.[0] as SavedUpload | undefined) ?? null
}

/** After a failed insert. `row` = it is saved after all. Otherwise the file is removed, unless it could not be checked (a stray beats a lost file). */
export async function settleFailedSave(
  admin: SupabaseClient,
  a: { orgId: string; table: UploadTable; storagePath: string; bucket?: string; alsoRemove?: string[] }
): Promise<{ row: SavedUpload | null; removed: boolean }> {
  let row: SavedUpload | null
  try {
    row = await savedUpload(admin, a.orgId, a.table, a.storagePath)
  } catch (e) {
    console.error('[finalize] upload kept: could not check who points to it', a.storagePath, e)
    return { row: null, removed: false }
  }
  if (row) return { row, removed: false }
  await admin.storage.from(a.bucket ?? FILES_BUCKET).remove([a.storagePath, ...(a.alsoRemove ?? [])])
  return { row: null, removed: true }
}
