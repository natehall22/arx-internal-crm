/**
 * Browser side of a service-visit photo: register → straight to storage → finalize, through the same three steps as
 * job photos (`UploadSteps`, lib/job-photo-queue.ts). `base` is the visit's photo API: `/api/ops/visits/<id>/photos`
 * (office, signed in) or `/api/crew/day/<token>/visits/<id>/photos` (crew phone link). Client only.
 */
import type { UploadSteps } from '@/lib/job-photo-queue'
import { uploadPhotoPreview } from '@/lib/photo-preview-upload'
import { shrinkFileForUpload } from '@/lib/photo-shrink'
import { uploadToSignedUrl } from '@/lib/supabase/client'

async function post(url: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Upload failed — try again')
  return data
}

export function visitPhotoUploadSteps(base: string, photoTag?: string): UploadSteps {
  return {
    async register(_id, filename) {
      const b = await post(`${base}/register`, { filename, ...(photoTag ? { photo_tag: photoTag } : {}) })
      return { photoId: String(b.photoId), storagePath: String(b.storagePath), bucket: String(b.bucket), signedUploadToken: String(b.signedUploadToken), preview: (b.preview ?? null) as { storagePath: string; signedUploadToken: string } | null }
    },
    async upload(reg, blob, mime) {
      const { error } = await uploadToSignedUrl(reg.bucket, reg.storagePath, reg.signedUploadToken, blob, { contentType: mime || 'application/octet-stream' })
      if (error) throw new Error(error.message)
    },
    async uploadPreview(reg, photo) {
      return uploadPhotoPreview(reg.bucket, reg.preview, photo)
    },
    async finalize(_id, body) {
      return post(`${base}/finalize`, { photoId: body.photoId, mime_type: body.mime_type, file_size: body.file_size, ...(photoTag ? { photo_tag: photoTag } : {}) })
    },
  }
}

/** Upload photos one after another; stops at the first failure and says which. Returns how many went up. */
export async function uploadVisitPhotos(base: string, files: File[]): Promise<{ uploaded: number; error: string | null }> {
  const steps = visitPhotoUploadSteps(base)
  let uploaded = 0
  let previewsSlow = false
  for (const file of files) {
    try {
      const blob = await shrinkFileForUpload(file)
      const mime = blob.type || 'image/jpeg'
      const name = blob.name || 'photo.jpg'
      const reg = await steps.register('', name)
      await steps.upload(reg, blob, mime)
      await steps.finalize('', { photoId: reg.photoId, photo_tag: 'visit', mime_type: mime, file_size: blob.size, work_order_id: null })
      uploaded += 1
      if (!previewsSlow) previewsSlow = (await steps.uploadPreview?.(reg, blob)) === false
    } catch (e) {
      return { uploaded, error: e instanceof Error ? e.message : 'Upload failed — try again' }
    }
  }
  return { uploaded, error: null }
}

/**
 * Upload photos under one tag (the daily log: tag `daily_log`) and hand back their ids. `base` is a job photo API with
 * `/register` and `/finalize` under it: `/api/ops/jobs/<id>/photos` (office) or `/api/crew/<token>/photos` (crew link).
 * Stops at the first failure; ids of the ones that went up are still returned.
 */
export async function uploadTaggedPhotos(base: string, files: File[], tag: string): Promise<{ ids: string[]; error: string | null }> {
  const steps = visitPhotoUploadSteps(base, tag)
  const ids: string[] = []
  let previewsSlow = false
  for (const file of files) {
    try {
      const blob = await shrinkFileForUpload(file)
      const mime = blob.type || 'image/jpeg'
      const name = blob.name || 'photo.jpg'
      const reg = await steps.register('', name)
      await steps.upload(reg, blob, mime)
      await steps.finalize('', { photoId: reg.photoId, photo_tag: tag, mime_type: mime, file_size: blob.size, work_order_id: null })
      ids.push(reg.photoId)
      if (!previewsSlow) previewsSlow = (await steps.uploadPreview?.(reg, blob)) === false
    } catch (e) {
      return { ids, error: e instanceof Error ? e.message : 'Upload failed — try again' }
    }
  }
  return { ids, error: null }
}
