/** @jest-environment jsdom */
/**
 * The canvass page with no signal (2026-12-28): a change to a pin that is ALREADY SAVED must wait on the phone like a new door
 * does. Before this, only the picture on the screen changed and a reload lost it.
 */
import { act, render, waitFor } from '@testing-library/react'

import { DOOR_QUEUE_KEY } from '@/lib/canvass-device'
import { useOfflineStore } from '@/app/(canvass-app)/canvass/lib/offlineStore'

let map: any = {}
let modal: any = null
jest.mock('next/navigation', () => ({ useRouter: () => ({ replace: jest.fn() }), useSearchParams: () => new URLSearchParams() }))
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgFeatures: () => ({}) }))
jest.mock('@/lib/service-worker-scope', () => ({ registerCanvassServiceWorker: async () => null, hasWaitingUpdate: () => false, applyWaitingUpdate: jest.fn() }))
jest.mock('@/components/canvass-territories/CanvassTerritoriesEditor', () => ({ CanvassTerritoriesEditor: () => null }))
jest.mock('@/app/(canvass-app)/canvass/components/CanvassMap', () => ({ __esModule: true, default: (p: any) => { map = p; return null } }))
jest.mock('@/app/(canvass-app)/canvass/components/LeadModal', () => ({ __esModule: true, default: (p: any) => { modal = p; return <div data-testid="modal" /> } }))
jest.mock('@/app/(canvass-app)/canvass/components/MovedHostNotice', () => ({ __esModule: true, default: () => null }))

// eslint-disable-next-line import/first
import CanvassPage from '@/app/(canvass-app)/canvass/page'

// jsdom has no randomUUID (every phone browser this app runs on does).
let uuids = 0
Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: () => `00000000-0000-4000-8000-${String(++uuids).padStart(12, '0')}` })

const PIN = '11111111-1111-4111-8111-111111111111'
const saved = { id: PIN, lat: 35.4, lng: -80.6, homeowner_name: 'Dana Whitfield', address_text: '9 Birch Ln', phone: '7045550142', email: '', status: 'new', canvass_disposition: 'not_home', canvass_notes: 'Gate code', created_at: '2026-12-01T15:00:00Z', updated_at: '2026-12-01T15:00:00Z', owner_user_id: 'ann' }
const form = (over: Record<string, unknown> = {}) => ({ homeowner_name: 'Dana Whitfield', address_text: '9 Birch Ln', phone: '7045550142', email: '', disposition: 'not_home', notes: 'Gate code', ...over })
const json = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) })
const queued = () => (JSON.parse(localStorage.getItem(DOOR_QUEUE_KEY) ?? 'null')?.state?.pendingLeads ?? []) as any[]

let leadPosts: any[] = []
let answer: (body: any) => any = () => json({ lead_id: PIN })
const setOnline = (on: boolean) => act(async () => { window.dispatchEvent(new Event(on ? 'online' : 'offline')) })
const alerts: string[] = []

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  leadPosts = []
  alerts.length = 0
  modal = null
  answer = () => json({ lead_id: PIN })
  window.alert = (m?: string) => { alerts.push(String(m)) }
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  useOfflineStore.setState({ pendingLeads: [], isOnline: true, isSyncing: false, syncLockAt: null, viewer: null, viewerConfirmed: false, signedInAsOther: false })
  global.fetch = jest.fn(async (url: string, init?: any) => {
    if (String(url).includes('/api/canvass/data')) return json({ currentUserId: 'ann', orgId: 'roofer', currentUserName: 'Ann' })
    if (String(url).includes('/api/canvass/leads/viewport')) return json({ leads: [saved], pins: [] })
    if (String(url).includes('/api/canvass/lead')) {
      const body = JSON.parse(init.body)
      leadPosts.push(body)
      return answer(body)
    }
    return json({})
  }) as never
})
afterEach(() => jest.restoreAllMocks())

/** The page with the saved pin on the map and its sheet open. */
async function openSavedPin() {
  const view = render(<CanvassPage />)
  await waitFor(() => expect(map.onPinClick).toBeTruthy())
  await waitFor(() => expect(useOfflineStore.getState().viewerConfirmed).toBe(true))
  await act(async () => { await map.onPinClick({ id: PIN, lat: 35.4, lng: -80.6, d: 'not_home', s: 'new', o: 'ann', t: saved.created_at }) })
  expect(modal.pin.id).toBe(PIN)
  return view
}
const save = (data: Record<string, unknown>) => act(async () => { await modal.onSave(data) })

it('a saved pin changed with no signal waits on the phone, survives a reload and is sent when the signal is back', async () => {
  const view = await openSavedPin()
  await setOnline(false)
  await save(form({ disposition: 'hot_lead', notes: 'Gate code. Wants a quote' }))
  expect(leadPosts).toEqual([])
  expect(queued()).toHaveLength(1)
  expect(view.container.textContent).toContain('waiting to send')
  expect(view.container.textContent).not.toContain('Synced')

  // Reload: a new page over the same phone storage.
  const onThePhone = localStorage.getItem(DOOR_QUEUE_KEY) as string
  view.unmount()
  act(() => useOfflineStore.setState({ pendingLeads: [], viewer: null, viewerConfirmed: false }))
  localStorage.setItem(DOOR_QUEUE_KEY, onThePhone)
  await act(async () => { await useOfflineStore.persist.rehydrate() })
  const again = render(<CanvassPage />)
  await waitFor(() => expect(again.container.textContent).toContain('1 waiting to send'))
  const shown = map.pins.find((p: any) => p.id === PIN)
  expect(shown).toMatchObject({ disposition: 'hot_lead', synced: false, created_at: saved.created_at })

  await setOnline(true)
  await waitFor(() => expect(queued()).toEqual([]))
  // Only what was changed goes out, as a change to THIS pin: never as a new door.
  expect(leadPosts).toHaveLength(1)
  expect(leadPosts[0]).toMatchObject({ lead_id: PIN, canvass_disposition: 'hot_lead', canvass_notes: 'Gate code. Wants a quote', knocked_by_user_id: 'ann' })
  expect(leadPosts[0]).not.toHaveProperty('phone')
  expect(leadPosts[0]).not.toHaveProperty('client_lead_id')
  expect(leadPosts[0]).not.toHaveProperty('lat')
  await waitFor(() => expect(again.container.textContent).toContain('Synced'))
})

it('the signal drops while saving: the change waits instead of asking the rep to try again', async () => {
  await openSavedPin()
  answer = () => { throw new TypeError('Failed to fetch') }
  await save(form({ phone: '7045559999' }))
  expect(alerts).toEqual([])
  expect(queued()).toHaveLength(1)
  expect(queued()[0].edit.changed).toEqual({ phone: '7045559999' })
})

it('a change to a pin with something waiting goes behind it, also with signal', async () => {
  await openSavedPin()
  answer = () => json({ error: 'busy' }, 503)
  await setOnline(false)
  await save(form({ disposition: 'go_back' }))
  await setOnline(true)
  await act(async () => { await map.onPinClick({ id: PIN, d: 'not_home' }) })
  expect(modal.pin).toMatchObject({ id: PIN, disposition: 'go_back', synced: false })
  await save(form({ disposition: 'hot_lead' }))
  expect(queued().map((q) => q.edit.changed)).toEqual([{ disposition: 'hot_lead' }, { disposition: 'go_back' }])
})

it('no storage left on the phone: said plainly, and the sheet stays open with what was typed', async () => {
  const view = await openSavedPin()
  await setOnline(false)
  const disk = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
  await save(form({ disposition: 'hot_lead' }))
  expect(alerts).toEqual([expect.stringMatching(/^Not saved\./)])
  expect(view.queryByTestId('modal')).not.toBeNull()
  disk.mockRestore()
  await save(form({ disposition: 'hot_lead' }))
  expect(view.queryByTestId('modal')).toBeNull()
  // A new door the same way.
  const again = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
  await act(async () => { map.onMapClick(35.5, -80.5) })
  await save(form())
  expect(alerts).toHaveLength(2)
  expect(view.queryByTestId('modal')).not.toBeNull()
  again.mockRestore()
  expect(queued()).toHaveLength(1)
})

it('an unsent new door changed with no signal keeps the change', async () => {
  render(<CanvassPage />)
  await waitFor(() => expect(useOfflineStore.getState().viewerConfirmed).toBe(true))
  await setOnline(false)
  await act(async () => { map.onMapClick(35.5, -80.5) })
  await save(form({ disposition: 'not_home', notes: '' }))
  const id = queued()[0].id
  expect(map.pins.filter((p: any) => p.id === id)).toHaveLength(1) // once, not a second copy on top
  await act(async () => { await map.onPinClick(map.pins.find((p: any) => p.id === id)) })
  await save(form({ disposition: 'hot_lead', notes: '' }))
  expect(queued()).toHaveLength(2)
  expect(map.pins.filter((p: any) => p.id === id)).toMatchObject([{ disposition: 'hot_lead', synced: false }])
  await setOnline(true)
  await waitFor(() => expect(queued()).toEqual([]))
  expect(leadPosts.map((b) => [b.lead_id, b.canvass_disposition])).toEqual([[undefined, 'not_home'], [PIN, 'hot_lead']])
  await waitFor(() => expect(map.pins.map((p: any) => p.id)).toEqual([PIN])) // the phone's own copy is gone
})

it('an appointment is never queued: the rep is told it was not booked', async () => {
  await openSavedPin()
  const booking = form({ schedule_inspection: true, closer_user_id: 'c', inspection_scheduled_for: '2026-12-30T09:00' })
  await setOnline(false)
  await save(booking)
  await setOnline(true)
  answer = () => { throw new TypeError('Failed to fetch') }
  await save(booking)
  // No signal: certain. Lost on the way: only the answer may be missing, so never "not booked".
  expect(alerts).toEqual([expect.stringMatching(/^Not booked\./), 'We could not confirm it. Check the pin before booking again.'])
  expect(queued()).toEqual([])
})

it('someone else changed it since: the map shows theirs and the rep is told', async () => {
  const view = await openSavedPin()
  await setOnline(false)
  await save(form({ phone: '7045559999' }))
  answer = () => json({ lead_id: PIN, kept_newer: ['phone'] })
  await setOnline(true)
  await waitFor(() => expect(view.container.textContent).toContain('someone changed the phone after you did'))
  expect(queued()).toEqual([])
})

it('the pin was deleted meanwhile: the rep is told and can take the change off the phone', async () => {
  const view = await openSavedPin()
  await setOnline(false)
  await save(form({ phone: '7045559999' }))
  answer = () => json({ error: 'This pin was deleted.', code: 'PIN_GONE' }, 404)
  await setOnline(true)
  await waitFor(() => expect(view.container.textContent).toContain('your change was not saved. This pin was deleted.'))
  expect(queued()).toHaveLength(1)
  expect(view.container.textContent).not.toContain('Synced')
})
