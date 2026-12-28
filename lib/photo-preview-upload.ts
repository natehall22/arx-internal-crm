/**
 * Browser side of photo previews: make the small JPEG from the picture just uploaded and put it in the slot the register
 * route issued. BEST EFFORT: it runs only AFTER the photo is recorded (finalize), never throws, and the whole step (decode
 * and upload together) is capped in time.
 */
import { makePhotoPreview } from '@/lib/photo-shrink'
import { uploadToSignedUrl } from '@/lib/supabase/client'

export const PREVIEW_TIMEOUT_MS = 5_000

/** False = it ran out of time: the caller skips previews for the rest of its run. */
export async function uploadPhotoPreview(bucket: string, slot: unknown, photo: Blob): Promise<boolean> {
  const s = slot as { storagePath?: unknown; signedUploadToken?: unknown } | null | undefined
  if (typeof s?.storagePath !== 'string' || typeof s.signedUploadToken !== 'string') return true // no slot (old server, or none issued)
  const { storagePath, signedUploadToken } = s
  let timer: ReturnType<typeof setTimeout> | undefined
  let late = false
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => { late = true; resolve(false) }, PREVIEW_TIMEOUT_MS)
  })
  const work = async () => {
    const preview = await makePhotoPreview(photo)
    // The storage client takes no abort signal: an upload already under way is left to finish or fail on its own.
    if (preview && !late) await uploadToSignedUrl(bucket, storagePath, signedUploadToken, preview, { contentType: 'image/jpeg' })
    return true
  }
  try {
    return await Promise.race([work().catch(() => true), timedOut]) // the photo is what matters; lists fall back to it
  } finally {
    clearTimeout(timer)
  }
}
