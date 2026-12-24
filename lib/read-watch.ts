/**
 * "Did every read answer?" A failed read must never look like a fixed item or an all-clear list. This wraps a Supabase client and
 * notes any query that errors or rejects, whoever catches it later.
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
const expected = (e: { code?: string; message?: string }) => e.code === 'PGRST116' || e.code === '42P01' || (e.code === '42703' && !!e.message?.includes('plan_entitlements'))

export type ReadWatch = { client: SupabaseClient; failed: () => boolean }

export function watchReads(admin: SupabaseClient): ReadWatch {
  let failed = false
  const note = (error: unknown) => {
    if (error && !expected(error as { code?: string; message?: string })) failed = true
  }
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
          return (ok?: (r: unknown) => unknown, bad?: (e: unknown) => unknown) =>
            (got as (a: (r: unknown) => unknown, b: (e: unknown) => unknown) => unknown).call(
              t,
              (r) => {
                note((r as { error?: unknown } | null)?.error)
                return ok ? ok(r) : r
              },
              (e) => {
                failed = true
                if (bad) return bad(e)
                throw e
              }
            )
        }
        if (typeof got !== 'function') return got
        return (...args: unknown[]) => wrap((got as (...a: unknown[]) => unknown).apply(t, args))
      },
    })
    seen.set(target, proxy)
    return proxy as unknown as T
  }
  const client = new Proxy(admin as unknown as Record<string | symbol, unknown>, {
    get(t, prop) {
      const got = Reflect.get(t, prop, t)
      if ((prop === 'from' || prop === 'rpc' || prop === 'schema') && typeof got === 'function') return (...args: unknown[]) => wrap((got as (...a: unknown[]) => unknown).apply(t, args))
      return typeof got === 'function' ? (got as (...a: unknown[]) => unknown).bind(t) : got
    },
  }) as unknown as SupabaseClient
  return { client, failed: () => failed }
}
