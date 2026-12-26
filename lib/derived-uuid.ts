/** One id for one thing: the same text always gives the same uuid, so the primary key refuses a second copy. Server only. */
import { createHash } from 'crypto'

export function derivedUuid(text: string): string {
  const h = createHash('sha256').update(text).digest('hex')
  // Shaped as a v4-style UUID (version and variant bits set) so it is a valid uuid for the column.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`
}
