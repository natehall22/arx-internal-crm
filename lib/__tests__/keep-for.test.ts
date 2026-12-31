/** An expensive read kept for a few minutes: shared, versioned, never kept when it failed, let go when it does not answer. */
import { __forgetKeptForTests, keepFor } from '@/lib/keep-for'

beforeEach(() => { __forgetKeptForTests(); jest.useFakeTimers({ now: 0 }) })
afterEach(() => jest.useRealTimers())
const reader = () => { let n = 0; return Object.assign(async () => ++n, { count: () => n }) }

it('is read once until its time is over, and again when something changed', async () => {
  const read = reader()
  const ask = (version = 'a') => keepFor('k', 600_000, read, version)
  expect(await Promise.all([ask(), ask()])).toEqual([1, 1])
  jest.setSystemTime(599_000)
  expect(await ask()).toBe(1)
  expect(await ask('b')).toBe(2)
  jest.setSystemTime(1_300_000)
  expect(await ask('b')).toBe(3)
})
it('a failed read is not kept', async () => {
  await expect(keepFor('k', 600_000, async () => { throw new Error('down') })).rejects.toThrow('down')
  expect(await keepFor('k', 600_000, async () => 'back')).toBe('back')
})
it('a read that never answers is let go after a minute', async () => {
  void keepFor('k', 600_000, () => new Promise(() => undefined))
  const read = reader()
  jest.setSystemTime(59_000)
  void keepFor('k', 600_000, read)
  expect(read.count()).toBe(0)
  jest.setSystemTime(61_000)
  expect(await keepFor('k', 600_000, read)).toBe(1)
})
