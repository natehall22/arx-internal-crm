/** @jest-environment jsdom */
/**
 * A shared truck phone: sign-out forgets every saved crew page (texted links, every My day, who is signed in) and the outbox's
 * sent / failed lists, but never a waiting tap; My day is saved under the signed-in person only.
 */
import { forgetCrewDataOnSignOut } from '@/lib/crew-sign-out'
import { CREW_META_CACHE, CREW_MY_CACHE_PREFIX, CREW_OWNER_KEY, CREW_PAGE_CACHE, registerCrewServiceWorker } from '@/lib/service-worker-scope'
import { useTimeClockQueue } from '@/lib/time-clock-queue'

type Store = Map<string, unknown>
let stores: Record<string, Store> = {}
function fakeCaches() {
  stores = {}
  const open = async (name: string) => {
    const m = (stores[name] ??= new Map())
    return {
      put: async (k: string, v: unknown) => void m.set(k, v),
      match: async (k: string) => m.get(k),
      delete: async (k: string) => m.delete(k),
      add: async (k: string) => void m.set(k, 'file'),
    }
  }
  ;(global as unknown as { caches: unknown }).caches = { open, keys: async () => Object.keys(stores), delete: async (n: string) => delete stores[n] }
}

beforeEach(() => {
  fakeCaches()
  useTimeClockQueue.setState({ pending: [], failed: [], sent: [], sending: false })
})

it('sign-out deletes every crew- cache and the sent / failed lists; waiting taps and other caches stay', async () => {
  stores[CREW_PAGE_CACHE] = new Map([['https://x/crew/day/t', 'day']])
  stores[`${CREW_MY_CACHE_PREFIX}lead-a`] = new Map([['https://x/my-day', 'A’s day']])
  stores[CREW_META_CACHE] = new Map([[CREW_OWNER_KEY, 'lead-a']])
  stores['canvass-v5'] = new Map()
  const tap = { id: 't1', endpoint: '/api/crew/day/me.c1/clock', body: {}, queuedAt: '2026-12-20T12:00:00.000Z', owner: 'lead-a' }
  useTimeClockQueue.setState({ pending: [tap], sent: [{ ...tap, id: 't0', sentAt: 'x', result: null }], failed: [{ ...tap, id: 't2', error: 'no' }] })
  await forgetCrewDataOnSignOut()
  expect(Object.keys(stores)).toEqual(['canvass-v5'])
  expect(useTimeClockQueue.getState().sent).toEqual([])
  expect(useTimeClockQueue.getState().failed).toEqual([])
  expect(useTimeClockQueue.getState().pending).toEqual([tap])
})

it('My day is saved under the signed-in person (and the phone notes who that is), never under the address alone', async () => {
  window.history.pushState({}, '', '/my-day')
  const href = `${window.location.origin}/my-day`
  stores[CREW_PAGE_CACHE] = new Map([[href, 'saved by the worker']])
  Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: { register: jest.fn(async () => ({})), getRegistrations: async () => [], controller: {} } })
  Object.defineProperty(window, 'performance', { configurable: true, value: { getEntriesByType: () => [] } })
  global.fetch = jest.fn(async (u: unknown) => (String(u).includes('day-sw') ? ({ ok: true, json: async () => ({ off: false }) } as Response) : ({ ok: true, redirected: false } as Response))) as never
  ;(global as unknown as { Response: unknown }).Response = class { constructor(public body: string) {} }
  await registerCrewServiceWorker('lead-b')
  expect(stores[`${CREW_MY_CACHE_PREFIX}lead-b`].get(href)).toBe('saved by the worker')
  expect(stores[CREW_PAGE_CACHE].has(href)).toBe(false)
  expect((stores[CREW_META_CACHE].get(CREW_OWNER_KEY) as { body: string }).body).toBe('lead-b')
})

it('My day with nobody known saves nothing', async () => {
  window.history.pushState({}, '', '/my-day')
  await registerCrewServiceWorker(null)
  expect(Object.keys(stores).filter((n) => n.startsWith(CREW_MY_CACHE_PREFIX) || n === CREW_META_CACHE)).toEqual([])
})
