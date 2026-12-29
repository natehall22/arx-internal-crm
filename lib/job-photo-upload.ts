/**
 * Direct-to-storage job photo upload, in two steps (avoids Vercel's ~4.5MB
 * request body limit — phone photos routinely exceed it):
 *
 *   1. {@link registerJobPhotoUpload} → a photo id + signed upload token; the
 *      browser uploads the file straight to Supabase Storage with it.
 *   2. {@link finalizeJobPhotoUpload} → confirms the object landed in THIS job's
 *      folder and writes the `photos` row.
 *
 * Shared by the ops routes (`/api/ops/jobs/[id]/photos/*`, staff session) and
 * the crew routes (`/api/crew/[token]/photos/*`, trade link) — the callers only
 * differ in how they authorize and which job/trade they resolve to. Service
 * visits (no job) use the same two steps through {@link registerVisitPhotoUpload}
 * / {@link finalizeVisitPhotoUpload}: their own folder, `job_id` NULL.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import { FILES_BUCKET, buildJobPhotoOriginalPath, buildJobPhotoStoragePath, buildVisitPhotoStoragePath, jobPhotoOriginalFolder, safeUploadFilename, visitPhotoFolder } from '@/lib/files/storage'
import { signedUploadTokenForPath } from '@/lib/files/signed-upload'
import { findStorageObjectByRecordPrefix } from '@/lib/files/direct-upload-utils'
import { savedUpload, settleFailedSave } from '@/lib/files/finalize-once'
import { photoPreviewSlot, removePhotoPreview, type PreviewSlot } from '@/lib/files/photo-preview-db'
import { uploadContentAllowed, type SniffedType } from '@/lib/file-sniff'
import { checkStoredUpload } from '@/lib/storage-head'

/** Largest file the server accepts for a photo (display copy or claim-evidence original). */
export const MAX_PHOTO_BYTES = 50 * 1024 * 1024

/**
 * What a stored photo / original may be, judged from the file's own first bytes (security audit L3; never the name or the
 * type the phone claimed): JPG, PNG, WebP, HEIC / HEIF; a PDF only from a signed-in staff upload. SVG, GIF and anything
 * unknown are refused. Returns the type to store, or null.
 */
export function photoContentAllowed(sniffed: SniffedType | null, opts: { staff: boolean }): SniffedType | null {
  const r = uploadContentAllowed(sniffed, opts.staff ? 'photo_or_pdf' : 'photo')
  return r.ok ? (r.mime as SniffedType) : null
}

const refusedTypeMessage = (staff: boolean) => (staff ? 'Only pictures and PDFs can be uploaded here.' : 'Only photos (JPG, PNG, HEIC or WebP) can be uploaded here.')

type Registered =
  | { photoId: string; storagePath: string; bucket: string; signedUploadToken: string; original?: { storagePath: string; signedUploadToken: string }; preview?: PreviewSlot }
  | { error: string; status: number }

async function registerPhoto(admin: SupabaseClient, filename: string, pathFor: (photoId: string, safeName: string) => string): Promise<Registered> {
  if (!filename.trim()) return { error: 'filename is required', status: 400 }
  const photoId = crypto.randomUUID()
  const storagePath = pathFor(photoId, safeUploadFilename(filename, 'photo'))
  const signed = await signedUploadTokenForPath(admin, FILES_BUCKET, storagePath)
  if ('error' in signed) return { error: signed.error, status: 500 }
  const preview = await photoPreviewSlot(admin, storagePath)
  return { photoId, storagePath, bucket: FILES_BUCKET, signedUploadToken: signed.token, ...(preview ? { preview } : {}) }
}

/**
 * `withOriginal` (an insurance job's photo = claim evidence): a SECOND upload slot for the original file, in its own folder. The
 * normal slot holds the display copy (the shrunk JPEG every screen, the portal and the claim package use); the original is
 * kept only as evidence and is never what a thumbnail or an email loads.
 */
export async function registerJobPhotoUpload(admin: SupabaseClient, args: { orgId: string; jobId: string; filename: string; withOriginal?: boolean; originalFilename?: string | null }): Promise<Registered> {
  const main = await registerPhoto(admin, args.filename, (photoId, filename) => buildJobPhotoStoragePath({ orgId: args.orgId, jobId: args.jobId, photoId, filename }))
  if ('error' in main || !args.withOriginal) return main
  const originalPath = buildJobPhotoOriginalPath({ orgId: args.orgId, jobId: args.jobId, photoId: main.photoId, filename: safeUploadFilename(args.originalFilename || args.filename, 'photo') })
  const signed = await signedUploadTokenForPath(admin, FILES_BUCKET, originalPath)
  if ('error' in signed) return { error: signed.error, status: 500 }
  return { ...main, original: { storagePath: originalPath, signedUploadToken: signed.token } }
}

/** A service visit's photo (no job): its own folder under the visit. */
export async function registerVisitPhotoUpload(admin: SupabaseClient, args: { orgId: string; visitId: string; filename: string }): Promise<Registered> {
  return registerPhoto(admin, args.filename, (photoId, filename) => buildVisitPhotoStoragePath({ orgId: args.orgId, visitId: args.visitId, photoId, filename }))
}

export async function finalizeJobPhotoUpload(
  admin: SupabaseClient,
  args: {
    orgId: string
    jobId: string
    photoId: string
    photoTag: string | null
    mimeType: string | null
    fileSize: number | null
    /** A staff user id; null for a crew upload through a trade link. */
    uploadedBy: string | null
    /** The trade (work order) the photo documents, when known. */
    workOrderId?: string | null
    /** Claim evidence: the original was uploaded to its own slot at register (`original`), or IS the stored file (`originalIsDisplay`). */
    original?: boolean
    originalIsDisplay?: boolean
  }
): Promise<{ photo: Record<string, unknown> } | { error: string; status: number }> {
  return finalizePhoto(admin, `${args.orgId}/jobs/${args.jobId}/photos`, { ...args, jobId: args.jobId }, args.original ? { folder: jobPhotoOriginalFolder(args.orgId, args.jobId), isDisplay: !!args.originalIsDisplay } : null)
}

/** Records a service visit's photo (`job_id` NULL, `work_order_id` = the visit) once it is in the visit's folder. */
export async function finalizeVisitPhotoUpload(
  admin: SupabaseClient,
  args: { orgId: string; visitId: string; photoId: string; photoTag: string | null; mimeType: string | null; fileSize: number | null; uploadedBy: string | null }
): Promise<{ photo: Record<string, unknown> } | { error: string; status: number }> {
  return finalizePhoto(admin, visitPhotoFolder(args.orgId, args.visitId), { ...args, jobId: null, workOrderId: args.visitId })
}

async function finalizePhoto(
  admin: SupabaseClient,
  folderPath: string,
  args: { orgId: string; jobId: string | null; photoId: string; photoTag: string | null; mimeType: string | null; fileSize: number | null; uploadedBy: string | null; workOrderId?: string | null },
  originalSlot: { folder: string; isDisplay: boolean } | null = null
): Promise<{ photo: Record<string, unknown> } | { error: string; status: number }> {
  const found = await findStorageObjectByRecordPrefix(admin, FILES_BUCKET, folderPath, args.photoId)
  if (!found) {
    return { error: 'Upload not found in storage. Try uploading again.', status: 400 }
  }
  // Already saved (a retry after a dropped answer): that photo is the answer, and nothing below may remove its file.
  try {
    const saved = await savedUpload(admin, args.orgId, 'photos', found.storagePath)
    if (saved) return { photo: saved }
  } catch {
    return { error: 'Couldn’t check the photo. Try again.', status: 503 }
  }
  // Size / type limits on what actually landed in storage (the browser's numbers are not trusted). The type is read from
  // the file's first bytes; a file that can't be read right now is left in place and the phone retries (503).
  const staff = !!args.uploadedBy
  const tooBig = (n: number | null) => n != null && n > MAX_PHOTO_BYTES
  const sniff = async (storagePath: string): Promise<string | null | 'unreadable'> => {
    const r = await checkStoredUpload(admin, FILES_BUCKET, storagePath, staff ? 'photo_or_pdf' : 'photo')
    return r.ok ? r.mime : r.reason === 'unreadable' ? 'unreadable' : null
  }
  if (tooBig(found.size)) {
    await admin.storage.from(FILES_BUCKET).remove([found.storagePath])
    await removePhotoPreview(admin, found.storagePath)
    return { error: 'That photo is too large (50 MB limit).', status: 400 }
  }
  const displayType = await sniff(found.storagePath)
  if (displayType === 'unreadable') return { error: 'Couldn’t check the photo. Try again.', status: 503 }
  if (!displayType) {
    await admin.storage.from(FILES_BUCKET).remove([found.storagePath])
    await removePhotoPreview(admin, found.storagePath)
    return { error: refusedTypeMessage(staff), status: 400 }
  }
  let originalPath: string | null = null
  if (originalSlot?.isDisplay) originalPath = found.storagePath
  else if (originalSlot) {
    const orig = await findStorageObjectByRecordPrefix(admin, FILES_BUCKET, originalSlot.folder, args.photoId)
    if (!orig) return { error: 'The original file did not arrive. Try uploading again.', status: 400 }
    const origType = tooBig(orig.size) ? null : await sniff(orig.storagePath)
    if (origType === 'unreadable') return { error: 'Couldn’t check the photo. Try again.', status: 503 }
    if (!origType) {
      await admin.storage.from(FILES_BUCKET).remove([orig.storagePath])
      await admin.storage.from(FILES_BUCKET).remove([found.storagePath])
      await removePhotoPreview(admin, found.storagePath)
      return { error: tooBig(orig.size) ? 'That photo is too large (50 MB limit).' : refusedTypeMessage(staff), status: 400 }
    }
    originalPath = orig.storagePath
  }

  const row = {
      id: args.photoId,
      org_id: args.orgId,
      job_id: args.jobId,
      work_order_id: args.workOrderId ?? null,
      storage_path: found.storagePath,
      filename: found.displayFilename,
      file_size: found.size ?? args.fileSize,
      // The type read from the file itself, never the one the phone sent.
      mime_type: displayType,
      photo_tag: args.photoTag || null,
      uploaded_by: args.uploadedBy,
  }
  const insert = (r: Record<string, unknown>) => admin.from('photos').insert(r).select('*').single()
  let { data: photo, error } = await insert(originalPath ? { ...row, original_path: originalPath } : row)
  // Migration 202612020030 (photos.original_path) not applied yet: save the photo without the link (the original stays in storage).
  if (error && originalPath && /original_path/i.test(error.message || '')) ({ data: photo, error } = await insert(row))

  if (error || !photo) {
    // Two at once: the other one saved it, so its file stays.
    const settled = await settleFailedSave(admin, { orgId: args.orgId, table: 'photos', storagePath: found.storagePath, error, alsoRemove: originalPath && originalPath !== found.storagePath ? [originalPath] : [] })
    if (settled.row) return { photo: settled.row }
    if (settled.removed) await removePhotoPreview(admin, found.storagePath)
    return { error: error?.message || 'Failed to save photo', status: 500 }
  }

  return { photo: photo as Record<string, unknown> }
}
