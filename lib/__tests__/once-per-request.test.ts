/** oncePerRequest: one read per client + key inside a render; a failed read is forgotten so a retry reads again. */
jest.mock('react', () => {
  const caches: Array<() => void> = []
  return {
    cache: (fn: () => unknown) => {
      let value: unknown
      caches.push(() => { value = undefined })
      return () => (value ??= fn())
    },
    newRequest: () => caches.forEach((reset) => reset()),
  }
})

import * as React from 'react'
import { oncePerRequest } from '@/lib/per-request'

const newRequest = () => (React as unknown as { newRequest: () => void }).newRequest()

test('shares a read by client and key, never across clients or requests', async () => {
  const a = {}
  const load = jest.fn(async () => 'x')
  await Promise.all([oncePerRequest(a, 'k', load), oncePerRequest(a, 'k', load)])
  expect(load).toHaveBeenCalledTimes(1)
  await oncePerRequest({}, 'k', load)
  await oncePerRequest(a, 'other', load)
  expect(load).toHaveBeenCalledTimes(3)
  newRequest()
  await oncePerRequest(a, 'k', load)
  expect(load).toHaveBeenCalledTimes(4)
})

test('a rejected read is not remembered', async () => {
  const a = {}
  await expect(oncePerRequest(a, 'f', async () => { throw new Error('blip') })).rejects.toThrow('blip')
  await expect(oncePerRequest(a, 'f', async () => 'ok')).resolves.toBe('ok')
})
