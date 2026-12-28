/**
 * Browser side of photo previews: make the small JPEG from the picture just uploaded and put it in the slot the register
 * route issued. BEST EFFORT and bounded in time: it never throws and never blocks the photo for long.
 */
import { makePhotoPreview } from '@/lib/photo-shrink'
import { uploadToSignedUrl } from '@/lib/supabase/client'

const PREVIEW_UPLOAD_TIMEOUT_MS = 15_000

export async function uploadPhotoPreview(bucket: string, slot: unknown, photo: Blob): Promise<void> {
  const s = slot as { storagePath?: unknown; signedUploadToken?: unknown } | null | undefined
  if (typeof s?.storagePath !== 'string' || typeof s.signedUploadToken !== 'string') return // no slot (old server, or none issued)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const preview = await makePhotoPreview(photo)
    if (!preview) return
    await Promise.race([
      uploadToSignedUrl(bucket, s.storagePath, s.signedUploadToken, preview, { contentType: 'image/jpeg' }),
      new Promise((resolve) => { timer = setTimeout(resolve, PREVIEW_UPLOAD_TIMEOUT_MS) }),
    ])
  } catch {
    // The photo is what matters; lists fall back to it.
  } finally {
    clearTimeout(timer)
  }
}
