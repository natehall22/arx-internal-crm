/** @jest-environment jsdom */
/** Changes to saved pins waiting on a phone (2026-12-28): what is kept, in what order it goes, and what the server writes. */
import { ownerOfDoor, splitDoors } from '@/lib/canvass-door-owner'
import { editBody, fieldWords, newEdit, readQueuedEdit, resolveQueuedEdit } from '@/lib/canvass-queued-edit'
import { useOfflineStore, waitingPins } from '@/app/(canvass-app)/canvass/lib/offlineStore'
import type { CanvassPin } from '@/app/(canvass-app)/canvass/page'

// jsdom has no randomUUID (every phone browser this app runs on does).
let uuids = 0
Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: () => `00000000-0000-4000-8000-${String(++uuids).padStart(12, '0')}` })

const ANN = { userId: 'ann', orgId: 'o' }
const BOB = { userId: 'bob', orgId: 'o' }
const T0 = Date.parse('2026-12-28T15:00:00Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const pin = (over: Partial<CanvassPin> = {}): CanvassPin => ({ id: 'L1', lat: 1, lng: 2, status: 'new', disposition: 'not_home', phone: '', notes: '', homeowner_name: 'Dana', address_text: '9 Birch Ln', email: '', created_at: at(-9999), synced: true, ...over })
const store = () => useOfflineStore.getState()
const shown = () => waitingPins(splitDoors(store().pendingLeads, store().viewer).mine)

type Sent = Record<string, any>
let sent: Sent[]
let reply: (b: Sent) => { status: number; body?: unknown } | Promise<{ status: number; body?: unknown }>
beforeEach(() => {
  localStorage.clear()
  sent = []
  reply = () => ({ status: 200, body: { lead_id: 'L1' } })
  global.fetch = jest.fn(async (_u: string, init: { body: string }) => {
    const b = JSON.parse(init.body)
    sent.push(b)
    const r = await reply(b)
    return { ok: r.status < 300, status: r.status, text: async () => JSON.stringify(r.body ?? {}) }
  }) as never
  useOfflineStore.setState({ pendingLeads: [], sentIds: {}, keptNewer: [], isSyncing: false, syncLockAt: null, signedInAsOther: false })
  store().setViewer(ANN, true)
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

describe('on the phone', () => {
  it('every save goes on its own, in order, with its own time and result (the server drops the repeats)', async () => {
    store().addEdit(pin(), { disposition: 'go_back', phone: '7045550001' }, at(0))
    store().addEdit(shown()[0], { disposition: 'hot_lead', phone: '7045550001', notes: 'After 5' }, at(20))
    expect(store().pendingLeads).toHaveLength(2)
    expect(shown()).toMatchObject([{ id: 'L1', disposition: 'hot_lead', phone: '7045550001', notes: 'After 5', synced: false }])
    await store().syncLeads()
    expect(sent).toMatchObject([
      { lead_id: 'L1', canvass_disposition: 'go_back', phone: '7045550001', knocked_at: at(0), queued_edit: { knock_disposition: 'go_back' } },
      { lead_id: 'L1', canvass_disposition: 'hot_lead', canvass_notes: 'After 5', knocked_at: at(20), queued_edit: { knock_disposition: 'hot_lead', seen: { canvass_disposition: ['not_home', 'go_back'] } } },
    ])
    expect(sent[1]).not.toHaveProperty('phone')
    expect(store().pendingLeads).toEqual([])
  })

  it('the answer’s save time goes with the next change of that pin only', async () => {
    store().addEdit(pin(), { disposition: 'go_back' }, at(0))
    store().addEdit(pin({ id: 'L2' }), { disposition: 'renter' }, at(1))
    store().addEdit(shown().find((p) => p.id === 'L1')!, { disposition: 'hot_lead' }, at(2))
    reply = (b) => ({ status: 200, body: { lead_id: b.lead_id, own_save: { at: 'S', before: 'B' } } })
    await store().syncLeads()
    expect(sent.map((b) => [b.lead_id, b.queued_edit.own_save])).toEqual([['L1', undefined], ['L2', undefined], ['L1', { at: 'S', before: 'B' }]])
  })

  it('the same result again (still not home) still goes: it is a knock', async () => {
    store().addEdit(pin(), { disposition: 'not_home' }, at(0))
    await store().syncLeads()
    expect(sent[0]).toMatchObject({ lead_id: 'L1', knocked_at: at(0), queued_edit: { knock_disposition: 'not_home' } })
    expect(sent[0]).not.toHaveProperty('canvass_disposition')
  })

  it('a change to a door that is itself waiting: the door first, then the change to the lead it became, even from a sheet left open', async () => {
    const door = pin({ id: 'offline_1', client_lead_id: 'c1', created_at: at(0), synced: false })
    store().addLead(door)
    store().addEdit(shown()[0], { disposition: 'hot_lead' }, at(2))
    let release: () => void = () => undefined
    reply = async (b) => {
      if (!b.lead_id) await new Promise<void>((r) => { release = r })
      return { status: 200, body: { lead_id: 'LEAD9' } }
    }
    const run = store().syncLeads()
    await Promise.resolve()
    store().addEdit(shown()[0], { disposition: 'hot_lead', notes: 'typed while the door was going' }, at(3))
    release()
    await run
    store().addEdit({ ...door }, { disposition: 'not_home', phone: '7045550001' }, at(4))
    await store().syncLeads()
    expect(sent.map((b) => b.lead_id)).toEqual([undefined, 'LEAD9', 'LEAD9', 'LEAD9'])
    expect(sent[1]).toMatchObject({ canvass_disposition: 'hot_lead' })
    expect(sent[2]).toMatchObject({ canvass_notes: 'typed while the door was going' })
    expect(sent[3]).toMatchObject({ phone: '7045550001' })
    expect(store().pendingLeads).toEqual([])
  })

  it('an older change that was refused and goes again never counts a newer one’s save as its own', async () => {
    store().addEdit(pin(), { disposition: 'go_back' }, at(0))
    store().addEdit(shown()[0], { disposition: 'hot_lead' }, at(20))
    reply = (b) => (b.canvass_disposition === 'go_back' ? { status: 400 } : { status: 200, body: { lead_id: 'L1', own_save: { at: 'S', before: 'B' } } })
    await store().syncLeads()
    expect(store().pendingLeads).toHaveLength(1)
    await store().syncLeads()
    expect(sent.map((b) => [b.canvass_disposition, b.queued_edit.own_save])).toEqual([['go_back', undefined], ['hot_lead', undefined], ['go_back', undefined]])
  })

  it('changed again while it is being sent: the newer change goes next', async () => {
    store().addEdit(pin(), { disposition: 'go_back' }, at(0))
    reply = () => {
      if (sent.length === 1) store().addEdit(shown()[0], { disposition: 'hot_lead' }, at(1))
      return { status: 200, body: { lead_id: 'L1', own_save: { at: 'S', before: 'B' } } }
    }
    await store().syncLeads()
    expect(store().pendingLeads).toHaveLength(1)
    await store().syncLeads()
    expect(sent[1]).toMatchObject({ canvass_disposition: 'hot_lead', queued_edit: { seen: { canvass_disposition: ['not_home', 'go_back'] }, own_save: { at: 'S', before: 'B' } } })
    expect(store().pendingLeads).toEqual([])
  })

  it('an earlier change that did not get through holds the later ones of that pin, not other pins', async () => {
    store().addEdit(pin(), { disposition: 'go_back' }, at(0))
    store().addEdit(shown()[0], { disposition: 'hot_lead' }, at(180))
    store().addEdit(pin({ id: 'L2' }), { disposition: 'renter' }, at(181))
    reply = (b) => ({ status: b.lead_id === 'L1' ? 503 : 200 })
    await store().syncLeads()
    expect(sent.map((b) => b.canvass_disposition)).toEqual(['go_back', 'renter'])
    expect(store().pendingLeads.map((l) => l.edit?.of)).toEqual(['L1', 'L1'])
    expect(store().pendingLeads.some((l) => l.sync_error)).toBe(false)
  })

  it('refused for good: kept, marked, said in plain words; a new change is tried on its own', async () => {
    store().addEdit(pin(), { phone: 'x' }, at(0))
    reply = () => ({ status: 404, body: { error: 'This pin was deleted.', code: 'PIN_GONE' } })
    await store().syncLeads()
    expect(store().pendingLeads[0].sync_error).toMatchObject({ status: 404, code: 'PIN_GONE', message: 'This pin was deleted.' })
    expect(shown()[0].sync_error).toBeTruthy()
    store().addEdit(shown()[0], { phone: '7045550001' }, at(1))
    reply = () => ({ status: 200 })
    await store().syncLeads()
    expect(sent.slice(1).map((b) => b.phone)).toEqual(['x', '7045550001'])
  })

  it('a new door the server refused: the details are corrected in the door, its own result stays, and the visit goes too', async () => {
    store().addLead(pin({ id: 'offline_1', client_lead_id: 'c1', phone: 'bad', synced: false, sync_error: { status: 400, message: 'phone', at: '' } }))
    store().addEdit(shown()[0], { phone: '7045550001', disposition: 'hot_lead' }, at(1))
    await store().syncLeads()
    expect(sent).toMatchObject([{ phone: '7045550001', canvass_disposition: 'not_home' }, { lead_id: 'L1', canvass_disposition: 'hot_lead', knocked_at: at(1) }])
  })

  it('its door was thrown away: the change is marked, never sent to a made-up id', async () => {
    store().addEdit(pin({ id: 'offline_7' }), { phone: '1' }, at(0))
    await store().syncLeads()
    expect(sent).toEqual([])
    expect(store().pendingLeads[0].sync_error?.message).toMatch(/not on this phone/)
  })

  it('belongs to the person who made it: held through a sign-out, sent when they are back', async () => {
    store().addEdit(pin({ owner_user_id: 'bob' }), { disposition: 'hot_lead' }, at(0))
    store().setViewer(BOB, true)
    expect(shown()).toEqual([])
    await store().syncLeads()
    expect(sent).toEqual([])
    store().setViewer(ANN, true)
    await store().syncLeads()
    expect(sent).toMatchObject([{ knocked_by_user_id: 'ann', knocked_by_org_id: 'o' }])
  })

  it('an older copy of the app reads it as another login’s door, so it is never sent as a NEW door', () => {
    store().addEdit(pin(), { disposition: 'hot_lead' }, at(0))
    const { edit, ...asOldCodeSeesIt } = store().pendingLeads[0]
    expect(edit?.by).toEqual(ANN)
    expect(splitDoors([asOldCodeSeesIt], ANN).others).toHaveLength(1)
    expect(ownerOfDoor(store().pendingLeads[0])).toEqual(ANN)
  })

  it('doors queued before this update still go, exactly as before', async () => {
    useOfflineStore.setState({ pendingLeads: [{ ...pin({ id: 'offline_5', client_lead_id: 'c5', owner_user_id: 'ann', created_at: at(0) }), queued_by: undefined }] })
    await store().syncLeads()
    expect(sent).toMatchObject([{ client_lead_id: 'c5', knocked_at: at(0), lat: 1, lng: 2, canvass_disposition: 'not_home' }])
    expect(sent[0]).not.toHaveProperty('queued_edit')
    expect(store().pendingLeads).toEqual([])
  })

  it('theirs stayed: remembered for the rep until they say OK', async () => {
    store().addEdit(pin(), { phone: '7045550001' }, at(0))
    reply = () => ({ status: 200, body: { lead_id: 'L1', kept_newer: ['phone'] } })
    await store().syncLeads()
    expect(store().keptNewer).toMatchObject([{ by: ANN, where: '9 Birch Ln', fields: ['phone'] }])
    store().dismissKeptNewer(store().keptNewer[0].id)
    expect(store().keptNewer).toEqual([])
  })
})

describe('on the server', () => {
  const edit = (form: Record<string, string>, base: Partial<CanvassPin> = {}, savedMin = 0) => {
    const body = editBody(newEdit({ of: 'L1', by: ANN, pin: pin(base), form, at: at(savedMin) }), T0 + 60 * 60_000)
    const { queued_edit, knocked_at: _k, ...patch } = body
    return { patch, q: readQueuedEdit(queued_edit)! }
  }
  const now = T0 + 60 * 60_000
  const row = (over: Record<string, unknown>) => ({ canvass_disposition: 'not_home', phone: null, notes: null, canvass_notes: null, updated_at: at(30), ...over })

  it('nobody else touched the field: written, also when the row was saved since for another reason', () => {
    const { patch, q } = edit({ disposition: 'hot_lead' })
    expect(resolveQueuedEdit(patch, row({}), q, now)).toMatchObject({ patch: { canvass_disposition: 'hot_lead' }, kept: [] })
  })
  it('someone changed it AFTER the rep: theirs stays, field by field', () => {
    const { patch, q } = edit({ disposition: 'hot_lead', phone: '7045550001' })
    expect(resolveQueuedEdit(patch, row({ canvass_disposition: 'not_interested' }), q, now)).toEqual({ patch: { phone: '7045550001' }, kept: ['canvass_disposition'], rowSaved: at(30) })
  })
  it('someone changed it BEFORE the rep: the rep’s is newer', () => {
    const { patch, q } = edit({ disposition: 'hot_lead' })
    expect(resolveQueuedEdit(patch, row({ canvass_disposition: 'renter', updated_at: at(-5) }), q, now)).toMatchObject({ patch: { canvass_disposition: 'hot_lead' }, kept: [] })
  })
  it('the first try got through and its answer was lost: the second changes nothing and blames nobody', () => {
    const { patch, q } = edit({ disposition: 'hot_lead', phone: '7045550001', notes: 'After 5' })
    const r = resolveQueuedEdit(patch, row({ canvass_disposition: 'hot_lead', phone: '(704) 555-0001', canvass_notes: 'After 5' }), q, now)
    expect(r.kept).toEqual([])
    expect(r.patch).toEqual(patch)
  })
  it('a phone clock that is hours wrong does not matter', () => {
    const wrong = 5 * 60 * 60_000
    const e = newEdit({ of: 'L1', by: ANN, pin: pin(), form: { disposition: 'hot_lead' }, at: new Date(T0 + wrong).toISOString() })
    const q = readQueuedEdit(editBody(e, now + wrong).queued_edit)!
    expect(resolveQueuedEdit({ canvass_disposition: 'hot_lead' }, row({ canvass_disposition: 'renter' }), q, now).kept).toEqual(['canvass_disposition'])
  })
  it('notes from both are kept, once', () => {
    const { patch, q } = edit({ notes: 'Gate code 12. Wants a quote' }, { notes: 'Gate code 12' })
    const theirs = 'Gate code 12, dog in yard'
    const one = resolveQueuedEdit(patch, row({ canvass_notes: theirs }), q, now)
    expect(one).toMatchObject({ patch: { canvass_notes: `${theirs}\nWants a quote` }, kept: [] })
    expect(resolveQueuedEdit(patch, row({ canvass_notes: one.patch.canvass_notes }), q, now).patch).toEqual(one.patch)
  })
  it('notes the sheet showed from the lead itself count as known', () => {
    const { patch, q } = edit({ notes: 'Old lead note. New' }, { notes: 'Old lead note' })
    expect(resolveQueuedEdit(patch, row({ notes: 'Old lead note' }), q, now).patch).toEqual({ canvass_notes: 'Old lead note. New' })
  })
  it('rubbish or nothing in queued_edit: an ordinary save', () => {
    for (const raw of [undefined, null, 'x', []]) expect(readQueuedEdit(raw)).toBeNull()
    expect(readQueuedEdit({ age_ms: 'x', seen: { phone: 'no' } })).toEqual({ ageMs: 0, seen: {}, knockDisposition: null, own: null })
  })
})

it('words for the rep', () => {
  expect(fieldWords(['phone', 'canvass_disposition', 'email'])).toBe('phone, result and email')
})

describe('the phone is out of storage', () => {
  const full = () => jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
  it('a new door or change is not kept, and says so', () => {
    store().addEdit(pin(), { disposition: 'go_back' }, at(0))
    const before = store().pendingLeads
    const disk = full()
    expect(store().addEdit(pin(), { disposition: 'hot_lead' }, at(1))).toBe(false)
    expect(store().addLead(pin({ id: 'offline_1' }))).toBe(false)
    expect(store().pendingLeads).toEqual(before)
    disk.mockRestore()
    expect(store().addEdit(pin(), { disposition: 'hot_lead' }, at(2))).toBe(true)
  })
  it('what already waits still goes', async () => {
    store().addEdit(pin(), { disposition: 'go_back' }, at(0))
    full()
    await store().syncLeads()
    expect(sent).toHaveLength(1)
    expect(store()).toMatchObject({ pendingLeads: [], isSyncing: false })
  })
})
