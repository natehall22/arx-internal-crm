import { mapLimit } from '@/lib/map-limit'

type Task = (() => PromiseLike<unknown>) | null | undefined | false
/** Distributes over the slot's union: a read answers its own type, a switched-off slot (null / false / undefined) answers null. */
type ResultOf<X> = X extends () => PromiseLike<infer R> ? Awaited<R> : null
type TaskResults<T extends readonly Task[]> = { -readonly [K in keyof T]: ResultOf<T[K]> }

/**
 * A fixed list of different reads, at most `limit` in flight (lib/map-limit.ts does the limiting; this only keeps each result's
 * type). A slot that is null / false (the read is switched off) answers null without a request. Results come back in the order
 * of the list, never in the order the reads finish. Errors are mapLimit's: the lowest-index failure, after every started read has
 * settled. Put reads that other reads wait on OUTSIDE the list (started first), never inside, so a waiting read can never hold the
 * only free slot its gate needs.
 */
export async function runTasksCapped<const T extends readonly Task[]>(tasks: T, limit: number): Promise<TaskResults<T>> {
  return (await mapLimit(tasks, limit, (t) => (t ? Promise.resolve(t()) : Promise.resolve(null)))) as TaskResults<T>
}
