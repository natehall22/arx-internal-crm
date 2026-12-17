/** @jest-environment node */
/** lib/capped-tasks.ts: a fixed list of different reads through mapLimit — list order, null slots, the cap, mapLimit's errors. */
import { runTasksCapped } from '@/lib/capped-tasks'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('runTasksCapped', () => {
  it('answers in list order (not finish order); switched-off slots answer null without running', async () => {
    const [a, b, c, d] = await runTasksCapped([async () => { await wait(20); return 'a' }, null, async () => 3, false] as const, 2)
    expect([a, b, c, d]).toEqual(['a', null, 3, null])
  })

  it('never has more than the cap in flight, and fills it', async () => {
    let now = 0
    let max = 0
    const read = () => async () => { max = Math.max(max, ++now); await wait(5); now -= 1; return 1 }
    await runTasksCapped([read(), read(), read(), read(), read(), read(), read(), read(), read(), read()] as const, 3)
    expect(max).toBe(3)
  })

  it('accepts thenables (a query builder is not a Promise)', async () => {
    const thenable = { then: (ok: (v: string) => void) => ok('rows') } as PromiseLike<string>
    const [r] = await runTasksCapped([() => thenable] as const, 2)
    expect(r).toBe('rows')
  })

  it('rejects with the lowest-index failure after started reads settle', async () => {
    let settled = 0
    await expect(
      runTasksCapped([
        async () => { await wait(10); settled += 1; throw new Error('first') },
        async () => { settled += 1; throw new Error('second') },
      ] as const, 2)
    ).rejects.toThrow('first')
    expect(settled).toBe(2)
  })
})
