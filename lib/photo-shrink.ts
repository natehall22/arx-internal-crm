/**
 * Images before upload (browser only): long edge capped, re-encoded smaller. THE one shrinker for every browser
 * upload path (crew pages, job photos + files, customer documents, visits, proposal / pricebook pictures, bills).
 *
 * Rules (simple on purpose):
 *  - Only `image/*`. PDFs and every other file come back untouched (same object).
 *  - GIF and SVG are left alone (animation / vector). A browser that cannot decode the file (HEIC on most browsers)
 *    sends the original.
 *  - A picture already within the edge cap and under the size floor is left alone.
 *  - JPEG, WebP, HEIC and the rest become JPEG (EXIF orientation is applied while decoding, so the result is upright).
 *    PNG stays PNG, so a transparent picture keeps its see-through; a big PNG is only downscaled.
 *  - If the result is not smaller than the original, the original is sent.
 *  - `shrinkFileForUpload` returns a File whose name / type match what was actually made (a converted photo is `.jpg`,
 *    `image/jpeg`), so the registered filename, content type and the size sent to finalize all agree.
 */
import { safeUploadFilename } from '@/lib/files/storage'

/** Long edge in px. Phone originals are 3–8MB; this keeps uploads fast on one bar of signal. */
export const MAX_EDGE = 2400
/** A picture at or under the edge cap AND under this many bytes is not touched. */
export const KEEP_UNDER_BYTES = 2_500_000
const JPEG_QUALITY = 0.85

/** Never re-encoded: animated or vector. */
function isLeftAlone(type: string): boolean {
  return type === 'image/gif' || type === 'image/svg+xml'
}

export async function shrinkImage(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/') || isLeftAlone(file.type) || typeof createImageBitmap !== 'function') return file
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions)
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
    if (scale === 1 && file.size < KEEP_UNDER_BYTES) return file
    const outType = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    const ctx = canvas.getContext('2d')
    if (outType === 'image/jpeg' && ctx) {
      // JPEG has no see-through: a transparent source would turn black.
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, outType, outType === 'image/jpeg' ? JPEG_QUALITY : undefined))
    if (!blob || blob.size >= file.size) return file
    return blob
  } catch {
    // HEIC or anything the browser can't decode: send the original.
    return file
  }
}

/** The name a shrunk file should carry: the same name, with the extension of what was made. */
export function shrunkFileName(originalName: string, type: string): string {
  const ext = type === 'image/png' ? 'png' : 'jpg'
  const stem = (originalName || '').replace(/\.[^.]+$/, '') || 'photo'
  return safeUploadFilename(`${stem}.${ext}`, 'photo')
}

/** `shrinkImage` for callers that need a File (upload name + type must match the bytes). Not an image / not shrunk = the same File. */
export async function shrinkFileForUpload(file: File): Promise<File> {
  const out = await shrinkImage(file)
  if (out === file) return file
  return new File([out], shrunkFileName(file.name, out.type), { type: out.type, lastModified: file.lastModified })
}
