/**
 * Saving a new version of a job document: the old one is marked replaced, then the new row is written. THE one writer, for the direct
 * upload (finalize) and the multipart route. Server only.
 *
 * These are two writes, not one. What holds:
 *   - of several calls at once, one version ends up current (`tidyVersions`, asked after every save);
 *   - a lost answer or a process that dies between the two writes CAN leave the old version replaced with nothing after it. Until someone
 *     replaces it again crews, partners and the customer do not see the file. The office still lists it, with its Replace button, and
 *     `replaceDoor` puts it back first (`bringBackIfNoneCurrent`);
 *   - a new row that lands after everyone stopped looking leaves two current versions until that upload is sent again.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { mayAttachCostFiles, maySeeCostFiles, type CostFileProfile } from '@/lib/cost-file-access'
import { isCostFile } from '@/lib/files/cost-files'
import { loadReplaceSource, type DocumentRowForVersioning } from '@/lib/files/documents'
import { settleFailedSave, type SavedUpload } from '@/lib/files/finalize-once'
import { isRefusedWrite } from '@/lib/supabase/errors'
import { selectIn } from '@/lib/supabase-fetch-all-pages'
import { orgDb } from '@/lib/supabase/org-db'
import { noteWaiverReplaced } from '@/lib/trade-bills-waiver'

const NEWER = 'A newer version was just uploaded. Refresh to see it.'
const TRY_AGAIN = 'Could not save the new version. Try again.'
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The row with this id, or null. Throws when it cannot be read. */
async function rowById(admin: SupabaseClient, orgId: string, id: string): Promise<SavedUpload | null> {
  const { data, error } = await orgDb(admin, orgId).from('documents').select('*').eq('id', id).maybeSingle()
  if (error) throw new Error(`Could not check the upload: ${error.message}`)
  return (data as SavedUpload | null) ?? null
}

/** Look for up to 2 seconds: `look` answers undefined for "not yet". Throws when the last look failed. */
async function waitFor<T>(look: () => Promise<T | undefined>): Promise<T | undefined> {
  for (let i = 0; ; i++) {
    try {
      const found = await look()
      if (found !== undefined || i === 8) return found
    } catch (e) {
      if (i === 8) throw e
    }
    await wait(250)
  }
}

/** The same upload may be a moment from being saved by another call. */
const waitForVersion = async (admin: SupabaseClient, orgId: string, id: string) => (await waitFor(async () => (await rowById(admin, orgId, id)) ?? undefined)) ?? null

/** Is this row a version that came after `previousId`? (`tidyVersions` may have put another one in between.) */
export async function followsVersion(admin: SupabaseClient, orgId: string, row: SavedUpload, previousId: string): Promise<boolean> {
  let parent = row.parent_document_id as string | null | undefined
  for (let i = 0; parent && i < 5; i++) {
    if (parent === previousId) return true
    parent = (await rowById(admin, orgId, parent))?.parent_document_id as string | null | undefined
  }
  return false
}

/**
 * For each of these documents, the version that counts now: itself while it is current, else the current one that came after it. Left out =
 * none is current (the newest was taken off): never an older one in its place. Throws when it cannot be read.
 */
export async function currentVersions(admin: SupabaseClient, orgId: string, ids: readonly string[]): Promise<Map<string, string>> {
  type V = { id: string; parent_document_id: string | null; status: string; deleted_at: string | null; created_at: string | null }
  const read = (column: 'id' | 'parent_document_id', of: string[]) => selectIn<V>(of, (chunk, from, to) =>
    orgDb(admin, orgId).from('documents').select('id, parent_document_id, status, deleted_at, created_at').in(column, chunk).order('id').range(from, to))
  const newest = (versions: V[]) => versions.filter((v) => v.status === 'active' && !v.deleted_at).sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')) || b.id.localeCompare(a.id))[0]
  const now = new Map<string, string>()
  const asked = Array.from(new Set(ids))
  const self = new Map((await read('id', asked)).map((v) => [v.id, v]))
  // Each one still looked for, with the versions reached from it so far (a removed one too: the next may have replaced that).
  let open = new Map(asked.filter((id) => self.has(id)).map((id) => [id, [self.get(id)!]]))
  for (let i = 0; open.size > 0 && i < 20; i++) {
    const next = new Map<string, V[]>()
    for (const [id, versions] of Array.from(open)) {
      const current = newest(versions)
      if (current) now.set(id, current.id)
      else next.set(id, versions)
    }
    if (next.size === 0) break
    const children = await read('parent_document_id', Array.from(new Set(Array.from(next.values()).flat().map((v) => v.id))))
    open = new Map(Array.from(next).map(([id, versions]) => [id, children.filter((c) => versions.some((v) => v.id === c.parent_document_id))] as const).filter(([, c]) => c.length > 0))
  }
  return now
}

/**
 * One current version after `previousId`: it is not current itself any more, and of several saved at once the newest stays, the others become
 * its history. Every caller works out the same order, so two at once agree. Answers the current one's id. A failed read or write is
 * logged: the next save or retry does it again.
 */
export async function tidyVersions(admin: SupabaseClient, orgId: string, previousId: string): Promise<string | null> {
  const db = orgDb(admin, orgId)
  const { error } = await db.from('documents').update({ status: 'superseded' }).eq('id', previousId).eq('status', 'active')
  const { data, error: readError } = await db.from('documents').select('id, created_at').eq('parent_document_id', previousId).eq('status', 'active').is('deleted_at', null)
  if (error || readError) {
    console.error('[replace-version] could not tidy the versions', previousId, (error ?? readError)?.message)
    return null
  }
  const versions = ((data ?? []) as Array<{ id: string; created_at?: string | null }>).sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || a.id.localeCompare(b.id))
  for (let i = 0; i < versions.length - 1; i++) {
    const [older, newer] = [versions[i].id, versions[i + 1].id]
    const off = await db.from('documents').update({ status: 'superseded' }).eq('id', older).eq('status', 'active')
    const link = off.error ? off : await db.from('documents').update({ parent_document_id: older }).eq('id', newer).eq('parent_document_id', previousId)
    if (link.error) {
      console.error('[replace-version] could not tidy the versions', previousId, link.error.message)
      return null
    }
  }
  return versions[versions.length - 1]?.id ?? null
}

/**
 * A version marked replaced with nothing saved after it (see the top) becomes current again. Waits first: another call may be between its two
 * writes. Any later version that is still there, current or replaced in turn, means it was really replaced. False = it was (or it is
 * being replaced right now). Of two people at once, both may go on: the normal save lets one through.
 */
async function bringBackIfNoneCurrent(admin: SupabaseClient, orgId: string, id: string): Promise<boolean> {
  const db = orgDb(admin, orgId)
  const replaced = await waitFor(async () => {
    const { data, error } = await db.from('documents').select('id').eq('parent_document_id', id).in('status', ['active', 'superseded']).is('deleted_at', null).limit(1)
    if (error) throw new Error(`Could not check the versions: ${error.message}`)
    return data?.length ? true : undefined
  })
  if (replaced) return false
  const { error } = await db.from('documents').update({ status: 'active' }).eq('id', id).eq('status', 'superseded')
  if (error) throw new Error(`Could not check the versions: ${error.message}`)
  return (await rowById(admin, orgId, id))?.status === 'active'
}

const PROTECTED_REPLACE_ROLES = ['admin', 'owner', 'operations', 'regional_manager']
const NOT_FOUND = { ok: false, status: 404, error: 'Document not found' } as const

/** THE check before a document gets a new version (register, finalize, multipart). The caller has checked the job. */
export async function replaceDoor(
  admin: SupabaseClient,
  profile: CostFileProfile,
  a: { jobId: string; documentId: string }
): Promise<{ ok: true; document: DocumentRowForVersioning } | { ok: false; status: 403 | 404; error: string }> {
  const read = (status: 'active' | 'superseded') => loadReplaceSource(admin, { orgId: profile.org_id, jobId: a.jobId, documentId: a.documentId, status })
  const current = await read('active')
  const document = current ?? (await read('superseded'))
  if (!document) return NOT_FOUND
  // A supplier cost file: not there for people who may not see costs; a new version needs the permission to add one.
  if (isCostFile(document)) {
    if (!(await maySeeCostFiles(admin, profile))) return NOT_FOUND
    if (!(await mayAttachCostFiles(admin, profile))) return { ok: false, status: 403, error: 'Forbidden' }
  }
  if (document.is_protected && !PROTECTED_REPLACE_ROLES.includes(profile.role)) return { ok: false, status: 403, error: 'Protected document replacement is restricted' }
  if (current || (await bringBackIfNoneCurrent(admin, profile.org_id, a.documentId))) return { ok: true, document }
  return NOT_FOUND
}

export type SaveVersionResult = { ok: true; document: SavedUpload } | { ok: false; status: 409 | 500 | 503; error: string; /** Someone else replaced it first; no row of ours exists. */ lost?: boolean }

export async function saveNewVersion(
  admin: SupabaseClient,
  /** `repeatable`: the id came from the caller, so another call may be saving the very same upload. */
  a: { orgId: string; previousId: string; newId: string; storagePath: string; insert: Record<string, unknown>; repeatable: boolean }
): Promise<SaveVersionResult> {
  const db = orgDb(admin, a.orgId)
  const isOurs = async (row: SavedUpload | null) => !!row && row.id === a.newId && (await followsVersion(admin, a.orgId, row, a.previousId))
  const saved = async (document: SavedUpload): Promise<SaveVersionResult> => {
    const current = await tidyVersions(admin, a.orgId, a.previousId)
    // A supplier file can be the waiver on a vendor bill: replacing it leaves a line in the job's history.
    if ((!current || current === a.newId) && isCostFile(document as never)) await noteWaiverReplaced(admin, { orgId: a.orgId, userId: (a.insert.uploaded_by as string | null | undefined) ?? null, previousId: a.previousId, filename: String(a.insert.filename ?? 'File') })
    return current && current !== a.newId ? { ok: false, status: 409, error: NEWER } : { ok: true, document }
  }

  // Conditional: of two calls at once, one marks the old version and goes on; the other finds it already marked.
  const { data: marked, error: markError } = await db.from('documents').update({ status: 'superseded' }).eq('id', a.previousId).eq('status', 'active').select('id')
  if (markError) return { ok: false, status: 500, error: markError.message }
  if (!marked?.length) {
    const twin = a.repeatable ? await waitForVersion(admin, a.orgId, a.newId) : null
    if (twin && (await isOurs(twin))) return { ok: true, document: twin }
    const { data: newer } = await db.from('documents').select('id').eq('parent_document_id', a.previousId).eq('status', 'active').neq('id', a.newId).limit(1)
    return { ok: false, status: 409, error: newer?.length ? NEWER : TRY_AGAIN, lost: true }
  }

  const { data: document, error } = await db.from('documents').insert({ id: a.newId, ...a.insert }).select('*').single()
  if (!error) return saved(document as SavedUpload)

  const { row } = await settleFailedSave(admin, { orgId: a.orgId, table: 'documents', storagePath: a.storagePath, error })
  if (row && (await isOurs(row))) return saved(row)
  // The old version comes back, unless someone else saved a newer one meanwhile.
  const bringBack = async () => {
    await db.from('documents').update({ status: 'active' }).eq('id', a.previousId).eq('status', 'superseded')
    const { data: newer } = await db.from('documents').select('id').eq('parent_document_id', a.previousId).eq('status', 'active').is('deleted_at', null).limit(1)
    if (newer?.length) await tidyVersions(admin, a.orgId, a.previousId)
  }
  if (isRefusedWrite(error)) {
    await bringBack()
    return { ok: false, status: 500, error: error.message }
  }
  // Not clear whether it was saved. Look again before the old version comes back, and once more after: the new row may land in between.
  try {
    const late = await waitForVersion(admin, a.orgId, a.newId)
    if (late && (await isOurs(late))) return saved(late)
    await bringBack()
    const later = await rowById(admin, a.orgId, a.newId)
    if (later && (await isOurs(later))) return saved(later)
  } catch (e) {
    console.error('[replace-version] could not check the new version', a.newId, e)
  }
  return { ok: false, status: 503, error: TRY_AGAIN }
}
