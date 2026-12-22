/**
 * What a file really is, from its first bytes (never the name or the type the uploader claimed). Pure; client-safe.
 * Used where a file arrives without our server seeing it on the way in (direct-to-storage photo uploads).
 */

export type SniffedType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic' | 'image/heif' | 'image/gif' | 'image/svg+xml' | 'text/html' | 'application/pdf'

/** Bytes needed to tell every type below apart. */
export const SNIFF_BYTES = 64

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...Array.from(b.subarray(from, to)))

export function sniffFileType(b: Uint8Array): SniffedType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 4) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png'
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp'
  if (b.length >= 6 && (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a')) return 'image/gif'
  if (b.length >= 5 && ascii(b, 0, 5) === '%PDF-') return 'application/pdf'
  // ISO base media (HEIC / HEIF from iPhones): "ftyp" at byte 4, then the brand.
  if (b.length >= 12 && ascii(b, 4, 8) === 'ftyp') {
    const brand = ascii(b, 8, 12)
    if (['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx'].includes(brand)) return 'image/heic'
    if (['mif1', 'msf1', 'heif'].includes(brand)) return 'image/heif'
    return null // video (mp4 / mov) and the rest
  }
  // SVG / XML: text that opens with <svg or <?xml (after a BOM and whitespace). Named so callers can refuse it plainly.
  const head = ascii(b, 0, Math.min(b.length, SNIFF_BYTES)).replace(/^\uFEFF|^\xEF\xBB\xBF/, '').trimStart().toLowerCase()
  if (head.startsWith('<svg') || head.startsWith('<?xml') || head.startsWith('<!doctype svg')) return 'image/svg+xml'
  if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('<script') || head.startsWith('<head') || head.startsWith('<body')) return 'text/html'
  return null
}

/** Photos a crew or the office may upload: real raster pictures only (never SVG, GIF or anything unknown). */
export const PHOTO_IMAGE_TYPES: ReadonlySet<SniffedType> = new Set<SniffedType>(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])

/**
 * What an upload may be, by kind (the ONE rule for direct-to-storage uploads; `checkStoredUpload` in lib/storage-head.ts
 * reads the bytes):
 * - photo: JPG / PNG / WebP / HEIC / HEIF only (crew photos, fleet problem pictures, inspection report photos).
 * - photo_or_pdf: the same, or a PDF (signed-in staff job photos).
 * - document: anything people file (PDF, Word, spreadsheets, pictures) EXCEPT active content (SVG, HTML), whatever its
 *   name or claimed type; the stored type is the sniffed one when known, else the claimed one unless that claims active
 *   content (then application/octet-stream).
 */
export type UploadKind = 'photo' | 'photo_or_pdf' | 'document'

// Types a browser would run as a page or script (never the office xml formats like .docx / .xlsx).
const ACTIVE_CLAIM = /svg|html|javascript|ecmascript|^text\/xml|^application\/xml/i

export function uploadContentAllowed(sniffed: SniffedType | null, kind: UploadKind, claimed?: string | null): { ok: true; mime: string } | { ok: false } {
  if (kind === 'document') {
    if (sniffed === 'image/svg+xml' || sniffed === 'text/html') return { ok: false }
    if (sniffed) return { ok: true, mime: sniffed }
    const c = typeof claimed === 'string' ? claimed.trim().slice(0, 120) : ''
    return { ok: true, mime: c && !ACTIVE_CLAIM.test(c) ? c : 'application/octet-stream' }
  }
  if (sniffed && PHOTO_IMAGE_TYPES.has(sniffed)) return { ok: true, mime: sniffed }
  if (kind === 'photo_or_pdf' && sniffed === 'application/pdf') return { ok: true, mime: sniffed }
  return { ok: false }
}
