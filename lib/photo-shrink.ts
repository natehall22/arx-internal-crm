/**
 * Images before upload (browser only): long edge capped, re-encoded smaller. THE one shrinker for every browser
 * upload path (crew pages, job photos + files, customer documents, visits, proposal / pricebook pictures, bills).
 *
 * Rules (simple on purpose):
 *  - Only `image/*`. PDFs and every other file come back untouched (same object).
 *  - GIF, SVG and WebP are left alone (animation / vector / may carry transparency we cannot see cheaply). A browser
 *    that cannot decode the file (HEIC on most browsers) sends the original.
 *  - A JPEG's EXIF block (date taken, GPS, camera) is copied into the shrunk JPEG with the orientation tag reset to 1
 *    (the pixels are already upright): job photos are evidence.
 *  - The decoded bitmap is always closed. Callers shrink ONE file at a time (several decoded 12 MP bitmaps at once
 *    crash old Android tabs).
 *  - A picture already within the edge cap and under the size floor is left alone.
 *  - JPEG, WebP, HEIC and the rest become JPEG (EXIF orientation is applied while decoding, so the result is upright).
 *    PNG stays PNG, so a transparent picture keeps its see-through; a big PNG is only downscaled.
 *  - If the result is not smaller than the original, the original is sent.
 *  - CLAIM EVIDENCE (a job with `job_source = 'insurance'`; a photo has no flag of its own, the job is the narrowest thing known at
 *    upload time) keeps the original WITHOUT changing what everything else loads:
 *      photos          BOTH files: this shrunk JPEG is the display copy (screens, thumbnails, the portal, the claim email all read
 *                      `photos.storage_path`) and the untouched original goes to its own slot (`photos.original_path`, evidence
 *                      downloads only: `.../photos/<id>/download?original=1`). See lib/job-photo-queue.ts.
 *      job documents   the original only (they are downloaded, never thumbnailed or emailed): `documentImageMayShrink(..., true)`.
 *    Decided to STAY shrunk on insurance jobs: daily-log photos and cost receipts / attachments (not claim evidence), and the
 *    sub's work-done / cleanup photos (they travel as a multipart body capped near 4.5 MB, so an original cannot go through that
 *    route). Customer documents are not tied to a job; claim paperwork there is category `insurance` / contract / permit etc.,
 *    which `documentImageMayShrink` already keeps full size (only plain "misc" pictures shrink).
 *  - `shrinkFileForUpload` returns a File whose name / type match what was actually made (a converted photo is `.jpg`,
 *    `image/jpeg`), so the registered filename, content type and the size sent to finalize all agree.
 */
import { PREVIEW_EDGE, PREVIEW_MAX_BYTES, PREVIEW_TARGET_BYTES } from '@/lib/files/photo-preview'
import { safeUploadFilename } from '@/lib/files/storage'

/** Long edge in px. Phone originals are 3–8MB; this keeps uploads fast on one bar of signal. */
export const MAX_EDGE = 2400
/** A picture at or under the edge cap AND under this many bytes is not touched. */
export const KEEP_UNDER_BYTES = 2_500_000
const JPEG_QUALITY = 0.85

/** Never re-encoded: animated, vector, or possibly transparent. */
function isLeftAlone(type: string): boolean {
  return type === 'image/gif' || type === 'image/svg+xml' || type === 'image/webp'
}

/** Paperwork (contracts, permits, invoices, warranties, insurance, signed copies) keeps its full-size picture; only plain
 *  "misc" documents are shrunk. */
export function documentImageMayShrink(category: string | null | undefined, role?: string | null, keepOriginal = false): boolean {
  return !keepOriginal && (category || 'misc') === 'misc' && role !== 'signed_executed'
}

async function readBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer())
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer))
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(blob)
  })
}

/** The Exif APP1 segment (marker + length + payload) of a JPEG, or null. Only the leading segments are scanned. */
export function extractExifApp1(b: Uint8Array): Uint8Array | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  let i = 2
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1]
    if (marker === 0xda || marker === 0xd9) return null // start of scan / end: no EXIF before pixels
    const len = (b[i + 2] << 8) | b[i + 3]
    if (len < 2 || i + 2 + len > b.length) return null
    if (marker === 0xe1 && len >= 8 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66 && b[i + 8] === 0 && b[i + 9] === 0) {
      return b.slice(i, i + 2 + len)
    }
    i += 2 + len
  }
  return null
}

/** Copy of an APP1 segment with the Orientation tag (0x0112) in IFD0 set to 1 (top-left, upright). */
export function resetExifOrientation(seg: Uint8Array): Uint8Array {
  const out = seg.slice()
  const t = 10 // TIFF header starts after marker(2) + length(2) + "Exif\0\0"(6)
  if (out.length < t + 8) return out
  const le = out[t] === 0x49 // "II"
  if (!le && out[t] !== 0x4d) return out
  const u16 = (o: number) => (le ? out[o] | (out[o + 1] << 8) : (out[o] << 8) | out[o + 1])
  const u32 = (o: number) => (le ? (out[o] | (out[o + 1] << 8) | (out[o + 2] << 16) | (out[o + 3] << 24)) >>> 0 : ((out[o] << 24) | (out[o + 1] << 16) | (out[o + 2] << 8) | out[o + 3]) >>> 0)
  const ifd = t + u32(t + 4)
  if (ifd + 2 > out.length) return out
  const n = u16(ifd)
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12
    if (e + 12 > out.length) break
    if (u16(e) === 0x0112) {
      // type SHORT, count 1: the value sits in the first two bytes of the value field
      if (le) { out[e + 8] = 1; out[e + 9] = 0 } else { out[e + 8] = 0; out[e + 9] = 1 }
      break
    }
  }
  return out
}

/** A JPEG with `app1` placed right after its SOI (the browser's canvas encoder writes no Exif of its own). */
export function spliceExif(jpeg: Uint8Array, app1: Uint8Array): Uint8Array {
  if (jpeg.length < 2 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg
  const out = new Uint8Array(2 + app1.length + jpeg.length - 2)
  out.set([0xff, 0xd8], 0)
  out.set(app1, 2)
  out.set(jpeg.subarray(2), 2 + app1.length)
  return out
}

/** Best effort: the original's EXIF (orientation reset) put into the shrunk JPEG; any trouble = the shrunk JPEG as it was. */
async function keepExif(original: File, shrunk: Blob): Promise<Blob> {
  try {
    const head = await readBytes(original.slice(0, 131072))
    const seg = extractExifApp1(head)
    if (!seg) return shrunk
    const merged = spliceExif(await readBytes(shrunk), resetExifOrientation(seg))
    return new Blob([merged as BlobPart], { type: 'image/jpeg' })
  } catch {
    return shrunk
  }
}

/** The one draw-and-encode step: the decoded (already upright) picture at `scale`. The canvas writes no EXIF. */
async function drawEncoded(bitmap: ImageBitmap, scale: number, outType: string, quality: number): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d')
  if (ctx) ctx.imageSmoothingQuality = 'high'
  if (outType === 'image/jpeg' && ctx) {
    // JPEG has no see-through: a transparent source would turn black.
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  ctx?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, outType, outType === 'image/jpeg' ? quality : undefined))
}

/** Preview attempts, best first: [long edge, JPEG quality]. The first that fits PREVIEW_TARGET_BYTES wins. */
const PREVIEW_STEPS: Array<[number, number]> = [[PREVIEW_EDGE, 0.7], [PREVIEW_EDGE, 0.55], [PREVIEW_EDGE * 0.75, 0.5]]

/**
 * The small JPEG a list shows (lib/files/photo-preview.ts). No EXIF of any kind (no GPS); the orientation is applied to the
 * pixels on decode. Null = no preview (not a picture, can't be decoded, or it would not be smaller): the list shows the
 * full picture. Never throws.
 */
export async function makePhotoPreview(source: Blob): Promise<Blob | null> {
  if (!source.type.startsWith('image/') || source.type === 'image/svg+xml' || typeof createImageBitmap !== 'function') return null
  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' } as ImageBitmapOptions)
    let blob: Blob | null = null
    for (const [edge, quality] of PREVIEW_STEPS) {
      blob = await drawEncoded(bitmap, Math.min(1, edge / Math.max(bitmap.width, bitmap.height)), 'image/jpeg', quality)
      if (!blob || blob.size <= PREVIEW_TARGET_BYTES) break
    }
    return blob && blob.type === 'image/jpeg' && blob.size < source.size && blob.size <= PREVIEW_MAX_BYTES ? blob : null
  } catch {
    return null
  } finally {
    bitmap?.close?.()
  }
}

export async function shrinkImage(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/') || isLeftAlone(file.type) || typeof createImageBitmap !== 'function') return file
  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions)
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
    if (scale === 1 && file.size < KEEP_UNDER_BYTES) return file
    const outType = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
    let blob = await drawEncoded(bitmap, scale, outType, JPEG_QUALITY)
    if (blob && file.type === 'image/jpeg') blob = await keepExif(file, blob)
    if (!blob || blob.size >= file.size) return file
    return blob
  } catch {
    // HEIC or anything the browser can't decode: send the original.
    return file
  } finally {
    bitmap?.close?.()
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
