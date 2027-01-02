/**
 * What a report photo file says about itself. The date taken is kept (in the report doc); nothing else is, so a place (GPS) never
 * reaches a customer or a carrier.
 */

const isExifAt = (b: Uint8Array, i: number) =>
  b[i] === 0x45 && b[i + 1] === 0x78 && b[i + 2] === 0x69 && b[i + 3] === 0x66 && b[i + 4] === 0 && b[i + 5] === 0 &&
  ((b[i + 6] === 0x49 && b[i + 7] === 0x49 && b[i + 8] === 0x2a) || (b[i + 6] === 0x4d && b[i + 7] === 0x4d && b[i + 9] === 0x2a))

/** The date taken as the camera wrote it (local clock, no zone): "2026-12-31T10:22:05". Works on JPEG and HEIC. null = not there. */
export function readTakenAt(b: Uint8Array): string | null {
  for (let i = b.indexOf(0x45); i >= 0 && i + 14 < b.length; i = b.indexOf(0x45, i + 1)) {
    if (!isExifAt(b, i)) continue
    const found = tiffDate(b.subarray(i + 6))
    if (found) return found
  }
  return null
}

function tiffDate(t: Uint8Array): string | null {
  const le = t[0] === 0x49
  const u16 = (o: number) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1])
  const u32 = (o: number) => (le ? u16(o) + u16(o + 2) * 65536 : u16(o) * 65536 + u16(o + 2))
  /** tag -> the entry's value field offset, for one directory */
  const dir = (at: number): Map<number, number> => {
    const m = new Map<number, number>()
    if (!at || at + 2 > t.length) return m
    for (let k = 0, n = u16(at); k < n && at + 2 + k * 12 + 12 <= t.length; k++) m.set(u16(at + 2 + k * 12), at + 2 + k * 12 + 8)
    return m
  }
  const text = (entry: number | undefined): string | null => {
    if (entry === undefined) return null
    const at = u32(entry)
    if (at + 19 > t.length) return null
    const s = String.fromCharCode(...Array.from(t.subarray(at, at + 19)))
    const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s)
    return m && m[1] !== '0000' ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null
  }
  const first = dir(u32(4))
  const sub = first.get(0x8769)
  const exif = dir(sub === undefined ? 0 : u32(sub))
  // Only when the camera took it: tag 0x0132 is when the file was last changed, which is not the same thing.
  return text(exif.get(0x9003)) ?? text(exif.get(0x9004))
}

const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/**
 * A JPEG or PNG without the blocks that can say where it was taken (Exif and XMP in a JPEG; eXIf and the text chunks in a PNG).
 * Anything that is not a readable picture of those kinds comes back as it was.
 */
export function stripPhotoMetadata<T extends Uint8Array>(b: T): T | Uint8Array {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return stripPng(b)
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return b
  const keep: Uint8Array[] = [b.subarray(0, 2)]
  let i = 2
  let dropped = false
  while (i + 4 <= b.length && b[i] === 0xff) {
    if (b[i + 1] === 0xff) {
      i++ // fill byte before a marker
      continue
    }
    if (b[i + 1] === 0xda || b[i + 1] === 0xd9) break
    const end = i + 2 + ((b[i + 2] << 8) | b[i + 3])
    if (end < i + 4 || end > b.length) return b
    if (b[i + 1] === 0xe1) dropped = true
    else keep.push(b.subarray(i, end))
    i = end
  }
  if (!dropped) return b
  keep.push(b.subarray(i))
  return join(keep)
}

function stripPng<T extends Uint8Array>(b: T): T | Uint8Array {
  const keep: Uint8Array[] = [b.subarray(0, 8)]
  let dropped = false
  let i = 8
  while (i + 12 <= b.length) {
    const end = i + 12 + b[i] * 16777216 + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3]
    if (end > b.length) return b
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7])
    if (['eXIf', 'tEXt', 'zTXt', 'iTXt'].includes(type)) dropped = true
    else keep.push(b.subarray(i, end))
    i = end
  }
  if (!dropped) return b
  keep.push(b.subarray(i))
  return join(keep)
}
