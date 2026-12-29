/**
 * Saving an upload is safe to repeat (a double tap, a retry after a dropped answer, two at once): the repeat answers the saved row, and a
 * stored file that a row points to, or may still come to point to, is never removed. By the file's stored path:
 *   1. `savedUpload` before checking the file: already saved = answer it (`UPLOAD_REMOVED`, 409, when it was taken off the list since).
 *   2. `settleFailedSave` when the insert fails: saved after all = answer that row; the database REFUSED it = remove this upload.
 *      A timeout, a lost connection or an error with no code says nothing about the row: it may still land, so the file is kept.
 * Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { FILES_BUCKET } from '@/lib/files/storage'
import { isRefusedWrite } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

type UploadTable = 'documents' | 'photos' | 'inspection_report_photos'
export type SavedUpload = Record<string, unknown> & { id: string; category?: string | null; storage_path?: string | null; deleted_at?: string | null }
type DbError = { code?: string; message?: string } | null | undefined

/** The answer for an upload whose row was taken off the list (409). */
export const UPLOAD_REMOVED = 'That file was taken off the list. Upload it again.'

/** The company's row that points to this stored file (removed rows too: they still hold it), or null. Throws when it cannot be read. */
export async function savedUpload(admin: SupabaseClient, orgId: string, table: UploadTable, storagePath: string): Promise<SavedUpload | null> {
  const { data, error } = await orgDb(admin, orgId).from(table).select('*').eq('storage_path', storagePath).limit(1)
  if (error) throw new Error(`Could not check the upload: ${error.message}`)
  return (data?.[0] as SavedUpload | undefined) ?? null
}

/** After a failed insert, with its error. `row` = it is saved after all. The file goes only when the insert was refused and nothing points to it. */
export async function settleFailedSave(
  admin: SupabaseClient,
  a: { orgId: string; table: UploadTable; storagePath: string; error: DbError; bucket?: string; alsoRemove?: string[] }
): Promise<{ row: SavedUpload | null; removed: boolean }> {
  let row: SavedUpload | null
  try {
    row = await savedUpload(admin, a.orgId, a.table, a.storagePath)
  } catch (e) {
    console.error('[finalize] upload kept: could not check who points to it', a.storagePath, e)
    return { row: null, removed: false }
  }
  if (row) return { row, removed: false }
  if (!isRefusedWrite(a.error)) {
    console.error('[finalize] upload kept: the save may still land', a.storagePath, a.error?.code ?? 'no code', a.error?.message)
    return { row: null, removed: false }
  }
  await admin.storage.from(a.bucket ?? FILES_BUCKET).remove([a.storagePath, ...(a.alsoRemove ?? [])])
  return { row: null, removed: true }
}
