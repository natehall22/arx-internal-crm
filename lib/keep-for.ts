/**
 * Keeps the answer of an expensive read in this server's memory for a few minutes, and shares one that is still on its way. For numbers that
 * may be a few minutes old, never for who may see what: ask that every time, and put everything that changes the answer in the key (the company first).
 * A failed read is not kept, and one that has not answered in a minute is let go: the next ask starts again. Server only.
 */
const MAX_KEPT = 24
/** How long an unfinished read is waited for by others. */
const PENDING_MS = 60_000
type Kept = { until: number; version: string; value: Promise<unknown> }
const kept = new Map<string, Kept>()

export function __forgetKeptForTests(): void { kept.clear() }

export function keepFor<T>(key: string, keepMs: number | ((value: T) => number), read: () => Promise<T>, /** What the answer was read from, as of now (`newestChange`): another version is another read, in the same place. */ version = ''): Promise<T> {
  const now = Date.now()
  const have = kept.get(key)
  if (have && have.until > now && have.version === version) return have.value as Promise<T>
  for (const [k, v] of Array.from(kept.entries())) if (v.until <= now) kept.delete(k)
  kept.delete(key)
  while (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value as string)
  const value = read()
  const entry: Kept = { until: now + PENDING_MS, version, value }
  kept.set(key, entry)
  const drop = () => { if (kept.get(key) === entry) kept.delete(key) }
  value.then((v) => { entry.until = Date.now() + (typeof keepMs === 'number' ? keepMs : keepMs(v)) }, drop)
  return value
}
