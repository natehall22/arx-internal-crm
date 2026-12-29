/**
 * Saving a new version of a job document: the old one is marked replaced, then the new row is written. THE one writer, for the direct
 * upload (finalize) and the multipart route. Never two current versions, never none, whatever is lost in between. Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { settleFailedSave, type SavedUpload } from '@/lib/files/finalize-once'
import { isRefusedWrite } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

const TRY_AGAIN = 'Could not save the new version. Try again.'
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The row with this id, or null. Throws when it cannot be read. */
async function rowById(admin: SupabaseClient, orgId: string, id: string): Promise<SavedUpload | null> {
  const { data, error } = await orgDb(admin, orgId).from('documents').select('*').eq('id', id).maybeSingle()
  if (error) throw new Error(`Could not check the upload: ${error.message}`)
  return (data as SavedUpload | null) ?? null
}

/** The same upload may be a moment from being saved by another call: look for up to 2 seconds. Throws when the last look failed. */
export async function waitForVersion(admin: SupabaseClient, orgId: string, id: string): Promise<SavedUpload | null> {
  for (let i = 0; ; i++) {
    try {
      const row = await rowById(admin, orgId, id)
      if (row || i === 8) return row
    } catch (e) {
      if (i === 8) throw e
    }
    await wait(250)
  }
}

/** The old version is not current once its new one is saved (it can be, when an answer was lost half-way). */
export async function markReplaced(admin: SupabaseClient, orgId: string, previousId: string): Promise<void> {
  const { error } = await orgDb(admin, orgId).from('documents').update({ status: 'superseded' }).eq('id', previousId).eq('status', 'active')
  if (error) console.error('[replace-version] old version not marked replaced', previousId, error.message)
}

export type SaveVersionResult = { ok: true; document: SavedUpload } | { ok: false; status: 409 | 500 | 503; error: string; /** Someone else replaced it first; no row of ours exists. */ lost?: boolean }

export async function saveNewVersion(
  admin: SupabaseClient,
  /** `repeatable`: the id came from the caller, so another call may be saving the very same upload. */
  a: { orgId: string; previousId: string; newId: string; storagePath: string; insert: Record<string, unknown>; repeatable: boolean }
): Promise<SaveVersionResult> {
  const db = orgDb(admin, a.orgId)
  const isOurs = (row: SavedUpload | null): row is SavedUpload => !!row && row.id === a.newId && row.parent_document_id === a.previousId
  const saved = async (document: SavedUpload): Promise<SaveVersionResult> => {
    await markReplaced(admin, a.orgId, a.previousId)
    return { ok: true, document }
  }

  // Conditional: of two calls at once, one marks the old version and goes on; the other finds it already marked.
  const { data: marked, error: markError } = await db.from('documents').update({ status: 'superseded' }).eq('id', a.previousId).eq('status', 'active').select('id')
  if (markError) return { ok: false, status: 500, error: markError.message }
  if (!marked?.length) {
    const twin = a.repeatable ? await waitForVersion(admin, a.orgId, a.newId) : null
    if (isOurs(twin)) return { ok: true, document: twin }
    const { data: newer } = await db.from('documents').select('id').eq('parent_document_id', a.previousId).eq('status', 'active').neq('id', a.newId).limit(1)
    return { ok: false, status: 409, error: newer?.length ? 'A newer version was just uploaded. Refresh to see it.' : TRY_AGAIN, lost: true }
  }

  const { data: document, error } = await db.from('documents').insert({ id: a.newId, ...a.insert }).select('*').single()
  if (!error) return { ok: true, document: document as SavedUpload }

  const { row } = await settleFailedSave(admin, { orgId: a.orgId, table: 'documents', storagePath: a.storagePath, error })
  if (isOurs(row)) return saved(row)
  const bringBack = () => db.from('documents').update({ status: 'active' }).eq('id', a.previousId).eq('status', 'superseded')
  if (isRefusedWrite(error)) {
    await bringBack()
    return { ok: false, status: 500, error: error.message }
  }
  // Not clear whether it was saved. Look again before the old version comes back, and once more after: the new row may land in between.
  try {
    const late = await waitForVersion(admin, a.orgId, a.newId)
    if (isOurs(late)) return saved(late)
    await bringBack()
    const later = await rowById(admin, a.orgId, a.newId)
    if (isOurs(later)) return saved(later)
  } catch (e) {
    console.error('[replace-version] could not check the new version', a.newId, e)
  }
  return { ok: false, status: 503, error: TRY_AGAIN }
}
