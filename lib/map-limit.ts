/**
 * Runs `fn` over `items` with at most `limit` calls in flight and returns the results IN INPUT ORDER (like `Promise.all`
 * over `items.map(fn)`, but bounded so a long list does not open one database request per item at once).
 *
 * Errors: rejects with the error of the LOWEST-index item that failed — the same error a plain `for … await` loop would
 * have thrown first — after every started call has settled (no stray unhandled rejections, nothing left running). No new
 * item is started once one has failed.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  const errors = new Map<number, unknown>()
  let next = 0
  const worker = async () => {
    // Items start in index order, so when one fails every lower index has already started; stop starting new ones.
    while (next < items.length && errors.size === 0) {
      const i = next++
      try {
        results[i] = await fn(items[i], i)
      } catch (e) {
        errors.set(i, e)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
  if (errors.size) throw errors.get(Math.min(...Array.from(errors.keys())))
  return results
}
