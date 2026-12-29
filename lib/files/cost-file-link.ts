/**
 * Second step of attaching a cost file: its saved document is tied to the cost line. Safe to repeat. Used by both upload routes. Server only.
 *   - already tied (a double tap, a twin) = that link is the answer;
 *   - the database REFUSED the link (the cost line is gone) = a document this same request saved comes off the list; one that was there before stays;
 *   - anything unclear (timeout, lost answer) = both stay, and the retry finishes it.
 * The stored file always stays: a row points to it.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { buildSoftDeleteDocumentUpdate } from '@/lib/files/documents'
import { isRefusedWrite } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

type Link = Record<string, unknown> & { id: string }

export async function linkCostFile(
  admin: SupabaseClient,
  a: { orgId: string; userId: string; attachmentId: string; costLineId: string; documentId: string; /** This request wrote the document row. */ savedHere: boolean }
): Promise<{ ok: true; attachment: Link } | { ok: false; error: string }> {
  const db = orgDb(admin, a.orgId)
  const linked = async () => {
    const { data, error } = await db.from('cost_attachments').select('*').eq('id', a.attachmentId).maybeSingle()
    if (error) throw new Error('Could not finish the upload. Try again.')
    return data as Link | null
  }
  const already = await linked()
  if (already) return { ok: true, attachment: already }
  const { data, error } = await db.from('cost_attachments').insert({ id: a.attachmentId, job_cost_line_id: a.costLineId, document_id: a.documentId, created_by: a.userId }).select('*').single()
  if (!error) return { ok: true, attachment: data as Link }
  const twin = await linked()
  if (twin) return { ok: true, attachment: twin }
  console.error('[cost file] link not saved', a.attachmentId, error.code ?? 'no code', error.message)
  if (!isRefusedWrite(error)) return { ok: false, error: 'Could not finish the upload. Try again.' }
  if (a.savedHere) {
    const undo = await db.from('documents').update(buildSoftDeleteDocumentUpdate({ deletedBy: a.userId, reason: 'Upload did not finish' })).eq('id', a.documentId)
    if (undo.error) console.error('[cost file] document not taken off the list', a.documentId, undo.error.message)
  }
  return { ok: false, error: 'Could not add the file to that cost line. Refresh and try again.' }
}
