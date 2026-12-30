import { chunks } from '@/lib/id-chunks'
import { mapLimit } from '@/lib/map-limit'

/** PostgREST default max rows per request (Supabase). */
const PAGE_SIZE = 1000
/** `.in()` lists are chunked so the request URL stays under the limit. */
export const IN_CHUNK = 200
/** Chunks read at the same time: enough that 5,000 ids wait about 4 times instead of 25, few enough for a small database. */
export const IN_AT_ONCE = 6

type QueryError = { message: string }
type PageResult<T> = PromiseLike<{ data: T[] | null | unknown; error: QueryError | null }>

/** A query error as an Error (the real client already throws Error subclasses; plain `{ message }` objects are wrapped). */
function asError(error: QueryError): Error {
  return error instanceof Error ? error : Object.assign(new Error(error.message), error)
}

/**
 * Fetch every row for a filtered query by paging `.range()` until a short page. The ONE pager (data health, catch-up,
 * reporting, payroll export … all read through it).
 */
export async function fetchSupabaseAllPages<T>(runRange: (from: number, to: number) => PageResult<T>): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const to = from + PAGE_SIZE - 1
    const { data, error } = await runRange(from, to)
    if (error) throw asError(error)
    const chunk = ((data as T[] | null) ?? []) as T[]
    if (chunk.length === 0) break
    rows.push(...chunk)
    if (chunk.length < PAGE_SIZE) break
  }
  return rows
}

/** One row per id, the first one: a row that changed place between two pages is read twice. */
export function oneRowPerId<T extends { id: string }>(rows: readonly T[]): T[] {
  const seen = new Set<string>()
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id))
}

/**
 * Every row of an `.in(ids)` query: chunks of {@link IN_CHUNK} ids, {@link IN_AT_ONCE} at a time, rows in the order of the ids'
 * chunks, and the error of the first chunk that failed. The ONE "read by a list of ids".
 *
 * An id column (`id`, one row per id) needs only `(chunk) => ...in('id', chunk)`. Any other column can have more rows than one answer
 * holds, so its builder takes the range and says the order: `(chunk, from, to) => ...in('job_id', chunk).order('id').range(from, to)`.
 * A builder without a range that fills a whole answer throws: there may be more rows, and a short list must never look like all of it.
 */
export async function selectIn<T>(ids: readonly string[], build: (chunk: string[], from: number, to: number) => PageResult<T>): Promise<T[]> {
  const parts = await mapLimit(chunks(ids, IN_CHUNK), IN_AT_ONCE, async (chunk) => {
    if (build.length > 1) return fetchSupabaseAllPages<T>((from, to) => build(chunk, from, to))
    const { data, error } = await build(chunk, 0, PAGE_SIZE - 1)
    if (error) throw asError(error)
    const rows = ((data as T[] | null) ?? []) as T[]
    if (rows.length >= PAGE_SIZE) throw new Error('selectIn: a full answer from a read with no range; give its builder (chunk, from, to)')
    return rows
  })
  return parts.flat()
}
