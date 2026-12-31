/** Database rounds of a read: how many times it waits for an earlier answer (lib/__tests__/my-pay-speed.test.ts, pay-year-speed.test.ts). */

/** Holds every read until nothing else can start, then answers them all together: one round. */
export function countRounds(db: { from: (t: string) => unknown }) {
  const seen = { rounds: 0, reads: [] as string[] }
  let waiting: Array<() => void> = []
  const gate = () =>
    new Promise<void>((go) => {
      waiting.push(go)
      if (waiting.length > 1) return
      setTimeout(() => {
        const all = waiting
        waiting = []
        seen.rounds++
        all.forEach((f) => f())
      }, 5)
    })
  const hold = (q: object, table: string): unknown =>
    new Proxy(q, {
      get(target, key) {
        const v = Reflect.get(target, key) as unknown
        if (typeof v !== 'function') return v
        if (key === 'then') {
          return (ok: never, no: never) => {
            seen.reads.push(table)
            return gate().then(() => target as never).then(ok, no)
          }
        }
        return (...args: unknown[]) => {
          const next = (v as (...a: unknown[]) => unknown).apply(target, args)
          return next && typeof next === 'object' ? hold(next, table) : next
        }
      },
    })
  return { seen, client: new Proxy(db, { get: (t, k) => (k === 'from' ? (table: string) => hold(t.from(table) as object, table) : Reflect.get(t, k)) }) }
}
