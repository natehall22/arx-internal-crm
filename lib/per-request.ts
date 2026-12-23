import * as React from 'react'

/**
 * React's per-request memo (`React.cache`) where it exists — the Next server runtime, scoped to ONE server request, so a value can
 * never be shared between two requests (or two people, or two companies). Elsewhere (node jest, where React 18 has no `cache`) it
 * is a plain call with no memo. The one copy of this guard: import it, never re-write it.
 *
 * Memoized functions are keyed on their arguments by identity (primitives by value), so pass ids, not freshly built objects.
 */
export const perRequest: <F extends (...args: never[]) => unknown>(fn: F) => F =
  typeof (React as { cache?: unknown }).cache === 'function' ? (React as unknown as { cache: <F>(fn: F) => F }).cache : (fn) => fn

const requestReads = perRequest(() => new WeakMap<object, Map<string, Promise<unknown>>>())

/**
 * One read per server render for the same database client + key (Today asked for the same permissions, time zone and
 * company settings many times over). Shares `perRequest`'s scope: nothing outlives the request, and outside a render
 * (route handlers, crons, jest) it is a plain call. A rejected read is forgotten, so a caller's retry really reads again.
 */
export function oncePerRequest<T>(client: object, key: string, load: () => Promise<T>): Promise<T> {
  const byClient = requestReads()
  let reads = byClient.get(client)
  if (!reads) byClient.set(client, (reads = new Map()))
  const hit = reads.get(key) as Promise<T> | undefined
  if (hit) return hit
  const read = load()
  reads.set(key, read)
  read.catch(() => reads.delete(key))
  return read
}
