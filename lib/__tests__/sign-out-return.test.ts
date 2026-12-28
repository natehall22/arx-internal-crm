/** @jest-environment jsdom */
/**
 * Signing out with something unsent: the next sign-in stays on this address and leads to a page that sends it. A plain /login
 * on an old address goes to the new one, where the phone's queue looks empty (lib/old-address.ts).
 */
import { DOOR_QUEUE_KEY } from '@/lib/canvass-device'
import { movingPath } from '@/lib/old-address'
import { signInAfterSignOut, signOutOfThisPhone } from '@/lib/sign-out'

jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: async () => true }))

const none = { doors: 0, photos: 0 }
const doors = { doors: 2, photos: 0 }
const photo = { doors: 0, photos: 1, jobId: 'j1' }
const CANVASS = '/login?next=%2Fcanvass'

test.each([
  ['nothing unsent, a staff page', { left: none, page: '/today', canvass: true }, '/login'],
  ['nothing unsent, a kept page', { left: none, page: '/ops/jobs/j1', canvass: true }, '/login'],
  ['on a canvass page', { left: none, page: '/canvass/settings', canvass: null }, CANVASS],
  ['doors, any page', { left: doors, page: '/today', canvass: true }, CANVASS],
  ['doors, switch unknown', { left: doors, page: '/today', canvass: null }, CANVASS],
  ['photos, canvass on', { left: photo, page: '/ops/jobs/j1', canvass: true }, CANVASS],
  ['photos, canvass off, on a kept page', { left: photo, page: '/c/c1/d/d1/files', canvass: false }, '/login?next=%2Fc%2Fc1%2Fd%2Fd1%2Ffiles'],
  ['photos, canvass off, on a page that moves', { left: photo, page: '/today', canvass: false }, '/login?next=%2Fops%2Fjobs%2Fj1'],
  ['photos, switch unknown', { left: photo, page: '/today', canvass: null }, '/login?next=%2Fops%2Fjobs%2Fj1'],
])('%s', (_n, input, want) => {
  const to = signInAfterSignOut(input)
  expect(to).toBe(want)
  // Everything but the plain sign-in stays on the old address.
  const [p, q] = to.split('?')
  expect(movingPath(p, q ? `?${q}` : '') === null).toBe(want !== '/login')
})

describe('the button', () => {
  const calls: string[] = []
  let answer: unknown = null
  beforeEach(() => {
    calls.length = 0
    jest.useFakeTimers({ doNotFake: ['setTimeout', 'clearTimeout', 'queueMicrotask', 'nextTick', 'setImmediate'], now: Date.now() + 60_000 * (1 + Math.random() * 1000) }) // past the shared answer's reuse window
    localStorage.clear()
    window.history.pushState({}, '', '/today')
    ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async (u: string) => {
      calls.push(u)
      return { ok: true, status: 200, json: async () => answer }
    })
  })
  afterEach(() => jest.useRealTimers())
  const waiting = () => localStorage.setItem(DOOR_QUEUE_KEY, JSON.stringify({ state: { pendingLeads: [{ id: '1' }] }, version: 0 }))
  const press = async () => {
    let to = ''
    await signOutOfThisPhone((p) => { to = p })
    return to
  }

  test('unsent door, canvass on: asked while still signed in, then back to /canvass', async () => {
    waiting()
    answer = { fullAccess: false, permissions: ['canvass:view'], flags: { features: { canvassing: true } } }
    expect(await press()).toBe(CANVASS)
    expect(calls).toEqual(['/api/me/effective-permissions', '/api/auth/logout'])
  })
  test('canvass off, on a job page: back to the job page', async () => {
    waiting()
    window.history.pushState({}, '', '/ops/jobs/j9')
    answer = { fullAccess: true, permissions: [], flags: { features: { canvassing: false } } }
    expect(await press()).toBe('/login?next=%2Fops%2Fjobs%2Fj9')
  })
  test('no permission for canvass counts as off', async () => {
    waiting()
    window.history.pushState({}, '', '/ops/jobs/j9')
    answer = { fullAccess: false, permissions: [], flags: { features: { canvassing: true } } }
    expect(await press()).toBe('/login?next=%2Fops%2Fjobs%2Fj9')
  })
  test('nothing unsent: plain sign-in, nothing extra asked', async () => {
    expect(await press()).toBe('/login')
    expect(calls).toEqual(['/api/auth/logout'])
  })
})
