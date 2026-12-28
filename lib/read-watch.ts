/**
 * "Did every read answer?" A failed read must never look like a fixed item or an all-clear list. This wraps a Supabase client and
 * notes any query that errors or rejects, whoever catches it later. `capReads` limits how many run at once, through the same wrapper.
 */
import { AsyncLocalStorage } from 'async_hooks'
import type { SupabaseClient } from '@supabase/supabase-js'

/** For readers that make their own client (the company's module switches): they report a failure to whoever is tracking. */
const tracked = new AsyncLocalStorage<{ failed: boolean }>()
export function noteFailedRead(): void {
  const t = tracked.getStore()
  if (t) t.failed = true
}
export async function trackFailedReads<T>(run: () => Promise<T>): Promise<{ value: T; failed: boolean }> {
  const t = { failed: false }
  const value = await tracked.run(t, run)
  return { value, failed: t.failed }
}

/** Answers that are not failures: no row on a single(), and the two "not migrated yet" cases their readers already handle. */
const expected = (e: { code?: string; message?: string }) => e.code === 'PGRST116' || e.code === '42P01' || (e.code === '42703' && !!/entitlements/.test(e.message ?? ''))

export type ReadWatch = { client: SupabaseClient; failed: () => boolean }

/**
 * The same client with `around` run around every request it sends (`send` sends it; its answer goes on to the caller). The ONE client
 * wrapper: reads are watched and capped through it.
 */
function aroundReads(admin: SupabaseClient, around: (send: () => Promise<unknown>) => Promise<unknown>): SupabaseClient {
  const seen = new WeakMap<object, unknown>()
  const wrap = <T>(value: T): T => {
    if (!value || typeof value !== 'object') return value
    const target = value as unknown as Record<string | symbol, unknown>
    const have = seen.get(target)
    if (have) return have as T
    const proxy = new Proxy(target, {
      get(t, prop) {
        const got = Reflect.get(t, prop, t)
        if (prop === 'then' && typeof got === 'function') {
          const send = () => new Promise<unknown>((ok, bad) => { (got as (a: (r: unknown) => void, b: (e: unknown) => void) => unknown).call(t, ok, bad) })
          return (ok?: (r: unknown) => unknown, bad?: (e: unknown) => unknown) => around(send).then(ok, bad)
        }
        if (typeof got !== 'function') return got
        return (...args: unknown[]) => wrap((got as (...a: unknown[]) => unknown).apply(t, args))
      },
    })
    seen.set(target, proxy)
    return proxy as unknown as T
  }
  return new Proxy(admin as unknown as Record<string | symbol, unknown>, {
    get(t, prop) {
      const got = Reflect.get(t, prop, t)
      if ((prop === 'from' || prop === 'rpc' || prop === 'schema') && typeof got === 'function') return (...args: unknown[]) => wrap((got as (...a: unknown[]) => unknown).apply(t, args))
      return typeof got === 'function' ? (got as (...a: unknown[]) => unknown).bind(t) : got
    },
  }) as unknown as SupabaseClient
}

export function watchReads(admin: SupabaseClient): ReadWatch {
  let failed = false
  const client = aroundReads(admin, async (send) => {
    try {
      const r = await send()
      const error = (r as { error?: unknown } | null)?.error
      if (error && !expected(error as { code?: string; message?: string })) failed = true
      return r
    } catch (e) {
      failed = true
      throw e
    }
  })
  return { client, failed: () => failed }
}

/**
 * One cap for a whole screen: every client passed through the returned function shares `most` requests at a time, first come first
 * served. A place is held only while a request is out, so reads that wait on each other cannot lock up. Wrap once per page and use
 * that client throughout: the per-request memos are keyed on the client.
 */
export function capReads(most: number): (client: SupabaseClient) => SupabaseClient {
  let out = 0
  const waiting: Array<() => void> = []
  return (client) =>
    aroundReads(client, async (send) => {
      if (out >= most) await new Promise<void>((go) => waiting.push(go)) // the place is handed over, so `out` stays
      else out++
      try {
        return await send()
      } finally {
        const next = waiting.shift()
        if (next) next()
        else out--
      }
    })
}
