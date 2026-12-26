/** @jest-environment jsdom */
/**
 * One browser, two people (2026-12-26): doors knocked with no signal belong to the person and company they were knocked under.
 * They are never shown to, sent by, or thrown away by anyone else, and they are never lost.
 */
import { DOOR_QUEUE_KEY, forgetCanvassIfPersonChanged, forgetCanvassOnThisPhone, offlineDoorOwner, readDeviceOwner, writeDeviceOwner } from '@/lib/canvass-device'
import { DOOR_OWNER_MISMATCH, doorTagMismatch, splitDoors } from '@/lib/canvass-door-owner'
import { useOfflineStore } from '@/app/(canvass-app)/canvass/lib/offlineStore'
import { enqueuePhotos, flushPhotoQueue, memoryPhotoStore } from '@/lib/job-photo-queue'
import { signOutWarning, unsentOnThisPhone } from '@/lib/sign-out'

const ANN = { userId: 'ann', orgId: 'roofer' }
const AMY = { userId: 'amy', orgId: 'roofer' }
const BOB = { userId: 'bob', orgId: 'lawn' }
const door = (id: string, extra: Record<string, unknown> = {}) => ({ id, client_lead_id: `c-${id}`, lat: 1, lng: 2, status: 'new', homeowner_name: 'Private Name', created_at: '2026-12-24T20:10:00Z', synced: false, ...extra })
const store = () => useOfflineStore.getState()
const onPage = (uid: string | null) => (uid ? document.documentElement.setAttribute('data-uid', uid) : document.documentElement.removeAttribute('data-uid'))

/** The server, with a session: files a door for whoever is signed in, once per door id, and refuses another login's. */
let session = ANN
let filed: Array<{ user: string; org: string; id: string }> = []
let dropAnswers = 0
const server = jest.fn(async (_url: string, init: { body: string }) => {
  const body = JSON.parse(init.body)
  if (doorTagMismatch(body, { id: session.userId, org_id: session.orgId })) return { ok: false, status: 409, text: async () => JSON.stringify({ code: DOOR_OWNER_MISMATCH }) }
  if (!filed.some((f) => f.id === body.client_lead_id && f.user === session.userId)) filed.push({ user: session.userId, org: session.orgId, id: body.client_lead_id })
  if (dropAnswers > 0) {
    dropAnswers -= 1
    throw new TypeError('Failed to fetch')
  }
  return { ok: true, status: 200, text: async () => '' }
})
const signIn = (who: typeof ANN) => {
  session = who
  onPage(who.userId)
  store().setViewer(who, true)
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  filed = []
  dropAnswers = 0
  session = ANN
  onPage(null)
  global.fetch = server as never
  server.mockClear()
  useOfflineStore.setState({ pendingLeads: [], isSyncing: false, syncLockAt: null, viewer: null, viewerConfirmed: false, signedInAsOther: false })
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

describe.each([['another company', BOB], ['the same company', AMY]])('someone from %s signs in with doors unsent', (_name, next) => {
  it('sends nothing and shows nothing, then all three go under the person who knocked', async () => {
    signIn(ANN)
    for (const id of ['1', '2', '3']) store().addLead(door(id))
    signIn(next)
    await store().syncLeads()
    expect(server).not.toHaveBeenCalled()
    expect(splitDoors(store().pendingLeads, next)).toMatchObject({ mine: [], unclaimed: [], others: [{ id: '3' }, { id: '2' }, { id: '1' }] })
    // Their own door goes out past the waiting ones.
    store().addLead(door('4'))
    await store().syncLeads()
    expect(filed).toEqual([{ user: next.userId, org: next.orgId, id: 'c-4' }])
    signIn(ANN)
    await store().syncLeads()
    expect(filed.filter((f) => f.user === 'ann').map((f) => f.id).sort()).toEqual(['c-1', 'c-2', 'c-3'])
    expect(store().pendingLeads).toEqual([])
  })
})

it('nothing goes until the server has said who is signed in', async () => {
  store().setViewer(ANN, false)
  store().addLead(door('1'))
  await store().syncLeads()
  expect(server).not.toHaveBeenCalled()
  expect(store().pendingLeads[0].queued_by).toEqual(ANN)
  signIn(ANN)
  await store().syncLeads()
  expect(filed).toHaveLength(1)
})

it('another tab signed in as someone else: the server refuses, the doors stay unmarked and sending stops', async () => {
  signIn(ANN)
  store().addLead(door('1'))
  store().addLead(door('2'))
  session = BOB
  await store().syncLeads()
  expect(server).toHaveBeenCalledTimes(1)
  expect(filed).toEqual([])
  expect(store()).toMatchObject({ signedInAsOther: true, viewerConfirmed: false })
  expect(store().pendingLeads).toHaveLength(2)
  expect(store().pendingLeads.some((l) => l.sync_error)).toBe(false)
})

describe('doors queued before the tag', () => {
  it('the rep’s own id on the pin settles it: sent for them, held from anyone else', async () => {
    useOfflineStore.setState({ pendingLeads: [door('1', { owner_user_id: 'ann' })] })
    signIn(BOB)
    await store().syncLeads()
    expect(filed).toEqual([])
    expect(splitDoors(store().pendingLeads, BOB).others).toHaveLength(1)
    signIn(ANN)
    await store().syncLeads()
    expect(filed).toEqual([{ user: 'ann', org: 'roofer', id: 'c-1' }])
  })
  it('no name at all: kept and never sent until the person signed in says they are theirs', async () => {
    useOfflineStore.setState({ pendingLeads: [door('1'), door('2', { owner_user_id: 'bob' })] })
    signIn(ANN)
    await store().syncLeads()
    expect(filed).toEqual([])
    expect(splitDoors(store().pendingLeads, ANN).unclaimed).toHaveLength(1)
    store().claimUnclaimed()
    await store().syncLeads()
    expect(filed).toEqual([{ user: 'ann', org: 'roofer', id: 'c-1' }])
    expect(store().pendingLeads.map((l) => l.id)).toEqual(['2']) // Bob's stays
  })
  it('nobody confirmed can claim nothing', () => {
    useOfflineStore.setState({ pendingLeads: [door('1')] })
    store().setViewer(ANN, false)
    store().claimUnclaimed()
    expect(store().pendingLeads[0].queued_by).toBeUndefined()
  })
})

it('the answer is lost on the way back: the retry sends the same door and it is filed once', async () => {
  signIn(ANN)
  store().addLead(door('1'))
  dropAnswers = 1
  await store().syncLeads()
  expect(store().pendingLeads).toHaveLength(1)
  await store().syncLeads()
  expect(store().pendingLeads).toEqual([])
  expect(filed).toEqual([{ user: 'ann', org: 'roofer', id: 'c-1' }])
})

it('two sends at once (double tap) send each door once', async () => {
  signIn(ANN)
  store().addLead(door('1'))
  await Promise.all([store().syncLeads(), store().syncLeads()])
  expect(server).toHaveBeenCalledTimes(1)
})

it('Clear cache throws away only the signed-in person’s own doors', () => {
  signIn(ANN)
  store().addLead(door('1'))
  useOfflineStore.setState({ pendingLeads: [...store().pendingLeads, door('2', { queued_by: BOB }), door('3')] })
  store().discardMine()
  expect(store().pendingLeads.map((l) => l.id)).toEqual(['2', '3'])
})

it('another tab added a door: this tab reads it, so its next save does not drop it', () => {
  signIn(ANN)
  store().addLead(door('1'))
  const saved = JSON.parse(localStorage.getItem(DOOR_QUEUE_KEY)!)
  saved.state.pendingLeads.push(door('2', { queued_by: BOB }))
  localStorage.setItem(DOOR_QUEUE_KEY, JSON.stringify(saved))
  window.dispatchEvent(new StorageEvent('storage', { key: DOOR_QUEUE_KEY }))
  expect(store().pendingLeads.map((l) => l.id)).toEqual(['1', '2'])
  expect(store().viewer).toEqual(ANN)
})

describe('what the phone forgets', () => {
  let cached: string[] = []
  beforeEach(() => {
    cached = ['canvass-v5', 'canvass-runtime-v5', 'crew-pages-v1']
    ;(global as unknown as { caches: unknown }).caches = { keys: async () => [...cached], delete: async (n: string) => { cached = cached.filter((c) => c !== n); return true } }
    writeDeviceOwner(ANN)
    localStorage.setItem('canvass:pin-exclude-filter', '!solar_home')
    localStorage.setItem(DOOR_QUEUE_KEY, JSON.stringify({ state: { pendingLeads: [door('1', { queued_by: ANN })] }, version: 0 }))
    sessionStorage.setItem('cvp_v2:tiles', '["a"]')
    sessionStorage.setItem('softwash-inperson:tok', '{"email":"private@example.test"}')
    sessionStorage.setItem('softwash-key:l1', '{"answers":"[\\"Private Name\\"]"}')
  })
  const gone = () => {
    expect(readDeviceOwner()).toBeNull()
    expect(localStorage.getItem('canvass:pin-exclude-filter')).toBeNull()
    expect(sessionStorage.length).toBe(0)
    expect(cached).toEqual(['crew-pages-v1'])
    expect(localStorage.getItem(DOOR_QUEUE_KEY)).toContain('Private Name') // unsent doors always stay
  }
  it('sign-out', async () => {
    await forgetCanvassOnThisPhone()
    gone()
  })
  it('someone else signed in without a sign-out', async () => {
    onPage('bob')
    await forgetCanvassIfPersonChanged()
    gone()
  })
  it('the same person, or nobody signed in: nothing', async () => {
    for (const uid of ['ann', null]) {
      onPage(uid)
      await forgetCanvassIfPersonChanged()
      expect(readDeviceOwner()).toEqual(ANN)
      expect(cached).toHaveLength(3)
    }
  })
  it('offline, a door is filed under the person the page was made for, never a remembered someone else', () => {
    onPage('ann')
    expect(offlineDoorOwner()).toEqual(ANN)
    onPage('bob')
    expect(offlineDoorOwner()).toEqual({ userId: 'bob', orgId: null })
  })
})

describe('sign-out warning', () => {
  it('counts the leaving person’s doors (and ones with no name), not another login’s', async () => {
    localStorage.setItem(DOOR_QUEUE_KEY, JSON.stringify({ state: { pendingLeads: [door('1', { queued_by: ANN }), door('2'), door('3', { queued_by: BOB })] } }))
    onPage('ann')
    expect(await unsentOnThisPhone()).toEqual({ doors: 2, photos: 0 })
  })
  it('says how many, and nothing when all is sent', () => {
    expect(signOutWarning({ doors: 0, photos: 0 })).toBeNull()
    expect(signOutWarning({ doors: 3, photos: 1 })?.title).toBe('3 unsent doors and 1 unsent photo on this phone')
    expect(signOutWarning({ doors: 1, photos: 0 })?.description).toContain('it stays on this phone and sends only when you sign in here again')
  })
})

it('job photos wait for the person who took them; photos from before the tag still go', async () => {
  const s = memoryPhotoStore()
  const file = Object.assign(new Blob(['x']), { name: 'a.jpg' })
  const base = { jobId: 'j1', file, tag: null, workOrderId: null, filename: 'a.jpg' }
  await enqueuePhotos(s, [{ ...base, owner: 'ann' }, { ...base, owner: 'bob' }, base])
  const steps = { register: jest.fn(async () => ({ photoId: 'p', storagePath: 's', bucket: 'b', signedUploadToken: 't' })), upload: jest.fn(async () => undefined), finalize: jest.fn(async () => ({})) }
  const r = await flushPhotoQueue(s, steps, { skip: (p) => !!p.owner && p.owner !== 'bob' })
  expect(r).toMatchObject({ uploaded: 2, remaining: 1 })
  expect((await s.list())[0].owner).toBe('ann')
})
