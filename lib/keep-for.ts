/**
 * Keeps the answer of an expensive read in this server's memory for a few minutes, and shares one that is still on its way. For numbers that
 * may be a few minutes old, never for who may see what: ask that every time, and put everything that changes the answer in the key (the company first).
 * A failed read is not kept. Server only.
 */
const MAX_KEPT = 24
type Kept = { until: number; value: Promise<unknown> }
const kept = new Map<string, Kept>()

export function __forgetKeptForTests(): void { kept.clear() }

export function keepFor<T>(key: string, keepMs: number | ((value: T) => number), read: () => Promise<T>): Promise<T> {
  const now = Date.now()
  const have = kept.get(key)
  if (have && have.until > now) return have.value as Promise<T>
  for (const [k, v] of Array.from(kept.entries())) if (v.until <= now) kept.delete(k)
  while (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value as string)
  const value = read()
  const entry: Kept = { until: typeof keepMs === 'number' ? now + keepMs : Infinity, value }
  kept.set(key, entry)
  const drop = () => { if (kept.get(key) === entry) kept.delete(key) }
  value.then((v) => { if (typeof keepMs !== 'number') entry.until = Date.now() + keepMs(v) }, drop)
  return value
}
