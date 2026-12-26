/**
 * The file of a contract signed outside the CRM (server only). The browser sends it straight to storage (a phone scan is often over the
 * 4.5 MB a request may carry), then names its path; what arrived is checked from its bytes, like job documents. Never deleted once listed.
 */
import { randomUUID } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { findStorageObjectByRecordPrefix } from '@/lib/files/direct-upload-utils'
import { storageSafeFileName } from '@/lib/files/files-object'
import { signedUploadTokenForPath } from '@/lib/files/signed-upload'
import { FILES_BUCKET } from '@/lib/files/storage'
import { PHOTO_IMAGE_TYPES, type SniffedType } from '@/lib/file-sniff'
import { CONTRACT_FILE_TYPES, contractFileExtension } from '@/lib/contracts/contract-file-types'
import { checkStoredUpload } from '@/lib/storage-head'
import { orgDb } from '@/lib/supabase/org-db'

export type ContractFile = { path: string; name: string; mime: string }
type Refusal = { ok: false; status: number; error: string }

const folderOf = (orgId: string, opportunityId: string) => `org/${orgId}/opportunities/${opportunityId}/contracts`
const SLOT = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})_[A-Za-z0-9._-]+$/

/** A one-time upload link into this deal's own contracts folder. The stored type comes from the name, never from the browser. */
export async function createContractSlot(admin: SupabaseClient, orgId: string, opportunityId: string, filename: unknown): Promise<{ ok: true; bucket: string; path: string; token: string; contentType: string } | Refusal> {
  const ext = contractFileExtension(filename)
  if (!ext) return { ok: false, status: 400, error: 'Upload a PDF, Word file or photo of the signed contract' }
  const base = storageSafeFileName(String(filename).replace(/\.[^.]+$/, '')).slice(0, 120)
  const path = `${folderOf(orgId, opportunityId)}/${randomUUID()}_${base}.${ext}`
  const signed = await signedUploadTokenForPath(admin, FILES_BUCKET, path)
  if ('error' in signed) return { ok: false, status: 500, error: 'Could not start the upload. Please try again.' }
  return { ok: true, bucket: FILES_BUCKET, path, token: signed.token, contentType: CONTRACT_FILE_TYPES[ext] }
}

/** The named upload must be in this deal's folder, have arrived, and really be what its name says. */
export async function readContractUpload(admin: SupabaseClient, orgId: string, opportunityId: string, rawPath: unknown, rawName: unknown): Promise<{ ok: true; file: ContractFile } | Refusal> {
  const path = typeof rawPath === 'string' ? rawPath : ''
  const folder = folderOf(orgId, opportunityId)
  const slot = path.startsWith(`${folder}/`) ? SLOT.exec(path.slice(folder.length + 1)) : null
  const ext = contractFileExtension(path)
  if (!slot || !ext) return { ok: false, status: 400, error: 'Upload the signed contract again.' }
  const found = await findStorageObjectByRecordPrefix(admin, FILES_BUCKET, folder, slot[1])
  if (!found || found.storagePath !== path) return { ok: false, status: 400, error: 'The upload did not arrive. Please try again.' }
  const mime = CONTRACT_FILE_TYPES[ext]
  const picture = mime.startsWith('image/')
  const content = await checkStoredUpload(admin, FILES_BUCKET, path, 'document', mime)
  if (!content.ok && content.reason === 'unreadable') return { ok: false, status: 503, error: 'Couldn’t check the file. Try again.' }
  const real = content.ok && (content.mime === mime || (picture && PHOTO_IMAGE_TYPES.has(content.mime as SniffedType)))
  // The type it is stored under is what a browser opens it as: anything but the one the link gave is refused.
  if (!content.ok || !real || (found.mimeType && found.mimeType !== mime)) {
    await admin.storage.from(FILES_BUCKET).remove([path])
    return { ok: false, status: 400, error: 'That file is not a PDF, Word file or photo we can read. Save it as a PDF and try again.' }
  }
  const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim().slice(0, 200) : found.displayFilename
  return { ok: true, file: { path, name, mime } }
}

/** List the file on the deal (once), so it is kept whatever still has to be answered. Returns true when it was not listed before. */
export async function listContractFile(admin: SupabaseClient, orgId: string, opportunityId: string, userId: string, file: ContractFile): Promise<boolean> {
  const db = orgDb(admin, orgId)
  const { data: have } = await db.from('files').select('id').eq('storage_path', file.path).limit(1)
  if (have?.length) return false
  const { data: deal } = await db.from('opportunities').select('customer_id').eq('id', opportunityId).maybeSingle()
  const { error } = await db.from('files').insert({
    opportunity_id: opportunityId,
    customer_id: (deal as { customer_id?: string | null } | null)?.customer_id ?? null,
    user_id: userId,
    storage_path: file.path,
    file_name: file.name,
    mime_type: file.mime,
    tag: 'contract',
  })
  if (error) throw new Error(`contract file: ${error.message}`)
  return true
}

/** The newest file listed on a deal as its signed contract (none = null). */
export async function newestContractFile(admin: SupabaseClient, orgId: string, opportunityId: string): Promise<{ path: string; name: string } | null> {
  const { data, error } = await orgDb(admin, orgId)
    .from('files')
    .select('storage_path, file_name')
    .eq('opportunity_id', opportunityId)
    .eq('tag', 'contract')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) throw new Error(`uploaded contract: ${error.message}`)
  const row = data?.[0] as { storage_path?: string | null; file_name?: string | null } | undefined
  return row?.storage_path ? { path: row.storage_path, name: row.file_name || 'Signed contract' } : null
}
