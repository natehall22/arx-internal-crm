/** @jest-environment node */
import { IN_AT_ONCE, IN_CHUNK, selectIn } from '@/lib/supabase-fetch-all-pages'

const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('selectIn, the one read by a list of ids', () => {
  it('runs a few chunks at once, never more, and keeps the order of the ids whatever order the answers come in', async () => {
    let open = 0
    let most = 0
    let calls = 0
    const rows = await selectIn<string>(ids(IN_CHUNK * 20 + 7), async (chunk) => {
      most = Math.max(most, ++open)
      await wait(calls++ % 3 ? 1 : 6) // later chunks often answer first
      open--
      return { data: chunk, error: null }
    })
    expect(rows).toEqual(ids(IN_CHUNK * 20 + 7))
    expect(calls).toBe(21)
    expect(most).toBe(IN_AT_ONCE)
  })

  it('reads every row of a chunk that has more than one answer holds', async () => {
    const rowsOf = (chunk: string[]) => chunk.flatMap((id) => Array.from({ length: 13 }, (_, n) => `${id}/${n}`))
    const ranges: string[] = []
    const rows = await selectIn<string>(ids(IN_CHUNK + 1), async (chunk, from, to) => {
      ranges.push(`${chunk.length}:${from}`)
      return { data: rowsOf(chunk).slice(from, Math.min(to, from + 999) + 1), error: null }
    })
    expect(rows).toEqual(rowsOf(ids(IN_CHUNK + 1)))
    expect(ranges.sort()).toEqual(['1:0', '200:0', '200:1000', '200:2000'])
  })

  it('answers with the error of the first chunk that failed, as one after another did, and starts nothing after it', async () => {
    const started: number[] = []
    const run = selectIn(ids(IN_CHUNK * 30), async (chunk) => {
      const n = Number(chunk[0].slice(3)) / IN_CHUNK
      started.push(n)
      await wait(n === 2 ? 15 : 1)
      return n === 2 ? { data: null, error: { message: 'second', code: '42703' } } : n === 3 ? { data: null, error: { message: 'third' } } : { data: chunk, error: null }
    })
    await expect(run).rejects.toMatchObject({ message: 'second', code: '42703' })
    expect(started.length).toBeLessThan(12)
  })

  it('a read with no range that fills a whole answer is refused, never taken as all of it', async () => {
    await expect(selectIn(ids(5), async (chunk) => ({ data: Array.from({ length: 1000 }, () => chunk[0]), error: null }))).rejects.toThrow(/no range/)
  })

  it('no ids: no read', async () => {
    const read = jest.fn()
    expect(await selectIn([], read)).toEqual([])
    expect(read).not.toHaveBeenCalled()
  })
})
