/**
 * Split an id list for `.in('id', …)` reads: a long list in one request overflows the URL and fails or comes back short.
 * The ONE chunker (lib/service-billing-db.ts re-exports it with its own default size). Callers read the chunks at the same time.
 */
/** Most ids one `.in()` may carry; past it, chunk the reads or filter after the read. */
export const ID_CHUNK_SIZE = 100

export function chunks<T>(list: readonly T[], size = ID_CHUNK_SIZE): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}
