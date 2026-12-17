import { mapLimit } from '@/lib/map-limit'

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('mapLimit (bounded Promise.all, results in input order)', () => {
  it('returns results in input order even when later items finish first', async () => {
    const out = await mapLimit([30, 5, 20, 1], 4, async (ms, i) => {
      await tick(ms)
      return `${i}:${ms}`
    })
    expect(out).toEqual(['0:30', '1:5', '2:20', '3:1'])
  })

  it('never has more than `limit` calls in flight', async () => {
    let inFlight = 0
    let peak = 0
    await mapLimit(Array.from({ length: 20 }, (_, i) => i), 3, async () => {
      peak = Math.max(peak, ++inFlight)
      await tick(2)
      inFlight--
    })
    expect(peak).toBe(3)
  })

  it('throws the lowest-index failure (what a one-by-one loop would have thrown), after started calls settle', async () => {
    const settled: number[] = []
    const run = mapLimit([0, 1, 2, 3], 4, async (i) => {
      await tick(i === 1 ? 20 : 1)
      settled.push(i)
      if (i === 1 || i === 3) throw new Error(`fail ${i}`)
      return i
    })
    await expect(run).rejects.toThrow('fail 1')
    expect(settled.sort()).toEqual([0, 1, 2, 3])
  })

  it('starts no new item once one has failed', async () => {
    const started: number[] = []
    await expect(
      mapLimit([0, 1, 2, 3, 4, 5], 2, async (i) => {
        started.push(i)
        await tick(1)
        if (i === 1) throw new Error('boom')
        return i
      })
    ).rejects.toThrow('boom')
    expect(started).not.toContain(5)
  })

  it('an empty list is an empty answer', async () => {
    expect(await mapLimit([], 4, async () => 1)).toEqual([])
  })
})
