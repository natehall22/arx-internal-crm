/** @jest-environment jsdom */
/**
 * The crew day page with no signal (2026-12-20): the ONE outbox (tap order across endpoints, a double tap is one tap, a resend is
 * the same tap, permanent refusals vs retry, a clock stop that follows only a roll that went through, a Done that waits for its
 * photos), the tap time a late tap carries, and the page's picture rebuilt from the outbox after a reload with no signal.
 */
import { AFTER_FAILED_ERROR, SENT_KEEP, WAIT_MAX_MS, setOutboxGate, setOutboxOwner, useTimeClockQueue } from '@/lib/time-clock-queue'
import { applyVisitOverlay, crewDayOverlay, crewTapDay, crewTapTime, crewVisitReplay, lotLinesOverlay, offlineNote, overlayItems, STALE_PAGE_MS } from '@/lib/crew-offline'
import { summarize } from '@/lib/crew-photo-queue'

jest.mock('@/lib/visit-photo-upload', () => ({ visitPhotoUploadSteps: () => ({}) }))
jest.mock('@/components/job/useJobPhotoQueue', () => ({ shrinkQueuedPhoto: async () => null }))

type Sent = { url: string; method: string; body: Record<string, unknown> }
const sent: Sent[] = []
/** url → answers in order (last one repeats). */
let answers: Record<string, Array<{ status: number; body: Record<string, unknown> } | 'offline'>> = {}
const T = '/api/crew/day/tok1/'

beforeEach(() => {
  sent.length = 0
  answers = {}
  setOutboxGate(null)
  setOutboxOwner(null)
  useTimeClockQueue.setState({ pending: [], failed: [], sent: [], sending: false })
  global.fetch = jest.fn(async (u: unknown, init?: { body?: string; method?: string }) => {
    const url = String(u)
    const list = answers[url] ?? [{ status: 200, body: { ok: true } }]
    const a = list.length > 1 ? list.shift()! : list[0]
    if (a === 'offline') throw new TypeError('Failed to fetch')
    sent.push({ url, method: init?.method ?? 'GET', body: JSON.parse(String(init?.body ?? '{}')) })
    return { ok: a.status < 300, status: a.status, json: async () => a.body } as Response
  }) as never
})

const q = () => useTimeClockQueue.getState()
const tick = () => new Promise((r) => setTimeout(r, 10))

describe('the one outbox', () => {
  it('sends every crew write in TAP order across endpoints, each with its tap time and a send time', async () => {
    answers[`${T}pallets`] = ['offline']
    q().enqueue(`${T}pallets`, { id: 'wo1', used: '10', at: '2026-12-20T13:00:00.000Z' })
    q().enqueue(`${T}stops/wo1/done`, { at: '2026-12-20T13:00:01.000Z' })
    q().enqueue(`${T}clock`, { action: 'clock_out', at: '2026-12-20T13:00:02.000Z' })
    await tick()
    expect(sent).toHaveLength(0) // no signal: nothing jumps the line
    expect(q().pending).toHaveLength(3)
    answers[`${T}pallets`] = [{ status: 200, body: { ok: true } }]
    await q().flush()
    expect(sent.map((s) => s.url)).toEqual([`${T}pallets`, `${T}stops/wo1/done`, `${T}clock`])
    expect(sent[0].body).toMatchObject({ used: '10', at: '2026-12-20T13:00:00.000Z' })
    expect(typeof sent[0].body.deviceNow).toBe('string')
    expect(typeof sent[0].body.tapId).toBe('string')
    expect(q().pending).toHaveLength(0)
    expect(q().sent.map((s) => s.endpoint)).toEqual([`${T}pallets`, `${T}stops/wo1/done`, `${T}clock`])
  })

  it('a double tap (same tap id) is ONE tap, also after it was sent', async () => {
    q().enqueue(`${T}lot-items`, { tapId: 'tap-aaaaaaaa', id: 'wo1', itemId: 'i1', qty: 1 })
    q().enqueue(`${T}lot-items`, { tapId: 'tap-aaaaaaaa', id: 'wo1', itemId: 'i1', qty: 1 })
    await tick()
    q().enqueue(`${T}lot-items`, { tapId: 'tap-aaaaaaaa', id: 'wo1', itemId: 'i1', qty: 1 })
    await q().flush()
    expect(sent).toHaveLength(1)
  })

  it('a lost answer is resent with the SAME tap id (the server answers the repeat as done)', async () => {
    answers[`${T}visits/v1`] = ['offline', { status: 200, body: { ok: true, alreadyDone: true } }]
    q().enqueue(`${T}visits/v1`, { action: 'done', at: '2026-12-20T13:00:00.000Z' })
    await tick()
    expect(q().pending).toHaveLength(1)
    const id = q().pending[0].id
    await q().flush()
    expect(sent).toHaveLength(1)
    expect(sent[0].body.tapId).toBe(id)
    expect(q().pending).toHaveLength(0)
  })

  it('server trouble (5xx) keeps the tap and its place; a permanent refusal is listed with its words; the next tap still goes', async () => {
    answers[`${T}roll`] = [{ status: 503, body: { error: 'busy' } }, { status: 409, body: { error: 'Already moved' } }]
    q().enqueue(`${T}roll`, { id: 'wo1', from: '2026-12-20' }, undefined, { label: 'Lot 14 rolled' })
    q().enqueue(`${T}load`, { palletsLoaded: '30' })
    await tick()
    expect(q().pending.map((t) => t.endpoint)).toEqual([`${T}roll`, `${T}load`])
    await q().flush()
    expect(q().failed[0]).toMatchObject({ label: 'Lot 14 rolled', error: 'Already moved' })
    expect(sent.map((s) => s.url)).toEqual([`${T}roll`, `${T}roll`, `${T}load`]) // 503, then the refusal, then the next tap
  })

  it('a dead texted link is final; a My day tap refused while signed out (permanent: false) stays on the phone', async () => {
    answers['/api/crew/day/me.c1/clock'] = [{ status: 404, body: { error: 'Signed out — sign in again to send this tap.', permanent: false } }]
    answers[`${T}clock`] = [{ status: 404, body: { error: 'This link is no longer active', permanent: true } }]
    q().enqueue(`${T}clock`, { action: 'day_start' })
    await tick()
    expect(q().failed).toHaveLength(1)
    q().enqueue('/api/crew/day/me.c1/clock', { action: 'day_start' })
    await tick()
    expect(q().pending).toHaveLength(1)
    expect(q().failed).toHaveLength(1)
  })

  it('a clock stop queued AFTER a roll is not sent when the roll is refused (the job is still open)', async () => {
    answers[`${T}roll`] = [{ status: 409, body: { error: 'Already moved' } }]
    const rollId = q().enqueue(`${T}roll`, { id: 'wo1', from: '2026-12-20' })
    q().enqueue(`${T}clock`, { action: 'clock_out' }, undefined, { after: rollId })
    await tick()
    expect(sent.map((s) => s.url)).toEqual([`${T}roll`])
    expect(q().failed.map((f) => f.error)).toEqual(['Already moved', AFTER_FAILED_ERROR])
  })

  it('a Done waits while its photos upload (the gate), never sends before them, and holds with no page open', async () => {
    let busy = true
    q().enqueue(`${T}stops/wo1/done`, {}, undefined, { waitFor: 'photos:wo1' })
    await tick()
    expect(sent).toHaveLength(0) // no gate registered (no crew page): wait
    setOutboxGate(async () => busy)
    await q().flush()
    expect(sent).toHaveLength(0)
    busy = false
    await q().flush()
    expect(sent.map((s) => s.url)).toEqual([`${T}stops/wo1/done`])
  })

  it('PATCH / DELETE go with their method', async () => {
    q().enqueue(`${T}lot-items`, { id: 'wo1', lineId: 'l1' }, undefined, { method: 'DELETE' })
    await tick()
    expect(sent[0].method).toBe('DELETE')
  })
})

describe('the tap time a late tap carries (server)', () => {
  const now = new Date('2026-12-20T18:00:00.000Z')
  it('uses the phone tap time when the phone clock is right', () => {
    expect(crewTapTime({ at: '2026-12-20T13:05:00.000Z', deviceNow: '2026-12-20T18:00:10.000Z' }, now)?.toISOString()).toBe('2026-12-20T13:05:00.000Z')
  })
  it('moves it by the phone clock error, never into the future', () => {
    expect(crewTapTime({ at: '2026-12-20T14:00:00.000Z', deviceNow: '2026-12-20T19:00:00.000Z' }, now)?.toISOString()).toBe('2026-12-20T13:00:00.000Z')
    expect(crewTapTime({ at: '2026-12-21T14:00:00.000Z', deviceNow: '2026-12-20T18:00:00.000Z' }, now)?.toISOString()).toBe(now.toISOString())
  })
  it('no times, bad times or a tap older than the clock takes = null (the server stamps now; the save is never refused for it)', () => {
    expect(crewTapTime({}, now)).toBeNull()
    expect(crewTapTime({ at: 'x', deviceNow: 'y' }, now)).toBeNull()
    expect(crewTapTime({ at: '2026-12-01T13:00:00.000Z', deviceNow: '2026-12-20T18:00:00.000Z' }, now)).toBeNull()
  })
  it('a repeat Done / Skip on a visit already in that state is a replay', () => {
    expect(crewVisitReplay('done', 'completed')).toBe(true)
    expect(crewVisitReplay('skip', 'skipped')).toBe(true)
    expect(crewVisitReplay('done', 'skipped')).toBe(false)
    expect(crewVisitReplay('done', 'scheduled')).toBe(false)
  })
})

describe('the page rebuilt from the outbox (a reload with no signal shows what was tapped)', () => {
  const visit = { id: 'v1', status: 'scheduled', skipReason: null, accessNotes: 'Gate 1234', checklist: [{ label: 'Mow', done: false }, { label: 'Edge', done: false }] }
  const pending = [
    { id: 'a', endpoint: `${T}visits/v1/checklist`, body: { label: 'Mow', done: true } },
    { id: 'b', endpoint: `${T}visits/v1`, body: { action: 'done', result: 'ok' } },
    { id: 'c', endpoint: `${T}roll`, body: { id: 'wo2', from: '2026-12-20' }, label: 'Lot 15 rolled' },
    { id: 'd', endpoint: `${T}pallets`, body: { id: 'wo1', used: '9' } },
    { id: 'e', endpoint: `${T}stops/wo1/done`, body: {} },
    { id: 'f', endpoint: `${T}load`, body: { palletsLoaded: '30' } },
    { id: 'g', endpoint: '/api/crew/day/OTHER/visits/v9', body: { action: 'done' } },
  ]
  it('waiting taps show: visit done (gate code hidden), ticks, rolled away, pallets, lot done, pallets loaded; another link’s taps never', () => {
    const o = crewDayOverlay(overlayItems(pending, [], 'tok1', '2026-12-20T11:00:00.000Z'), 'tok1')
    expect(applyVisitOverlay(visit, o.visits.v1)).toMatchObject({ status: 'completed', accessNotes: null, checklist: [{ label: 'Mow', done: true }, { label: 'Edge', done: false }] })
    expect(o.rolled).toEqual(['wo2'])
    expect(o.lastRoll).toEqual({ id: 'wo2', label: 'Lot 15 rolled', to: null })
    expect(o.pallets).toEqual({ wo1: 9 })
    expect(o.stopsDone).toEqual(['wo1'])
    expect(o.loaded).toBe(30)
    expect(o.visits.v9).toBeUndefined()
  })
  it('a sent tap counts only when it went AFTER the page was read; its answer (the roll day) is used', () => {
    const sentList = [
      { id: 'x', endpoint: `${T}roll`, body: { id: 'wo3' }, label: 'Lot 3 rolled', sentAt: '2026-12-20T12:00:00.000Z', result: { ok: true, to: '2026-12-21' } },
      { id: 'y', endpoint: `${T}stops/wo9/done`, body: {}, sentAt: '2026-12-20T10:00:00.000Z', result: { ok: true } },
    ]
    const o = crewDayOverlay(overlayItems([], sentList, 'tok1', '2026-12-20T11:00:00.000Z'), 'tok1')
    expect(o.rolled).toEqual(['wo3'])
    expect(o.lastRoll?.to).toBe('2026-12-21')
    expect(o.stopsDone).toEqual([])
  })
  it('an office change wins over nothing: a visit closed on the server stays as the server says', () => {
    const o = crewDayOverlay([{ id: 'b', endpoint: `${T}visits/v1`, body: { action: 'skip', reason: 'rain' } }], 'tok1')
    expect(applyVisitOverlay({ ...visit, status: 'completed' }, o.visits.v1).status).toBe('completed')
  })
  it('lot items: an add on the phone is a waiting line; once sent it has its id (never twice); change and remove apply', () => {
    const mine = [{ id: 'l1', description: 'Sod', unit: 'pallet', qty: 2, note: null, fraction: false, canChange: true }]
    const items = [
      { id: 't1', endpoint: `${T}lot-items`, body: { id: 'wo1', itemId: 'i2', qty: 3 }, label: 'Pine straw bale' },
      { id: 't2', endpoint: `${T}lot-items`, body: { id: 'wo1', itemId: 'i2', qty: 1 }, label: 'Pine straw bale', sentAt: 'x', result: { id: 'l1' } },
      { id: 't3', endpoint: `${T}lot-items`, method: 'PATCH', body: { id: 'wo1', lineId: 'l1', qty: 5 } },
      { id: 't4', endpoint: `${T}lot-items`, body: { id: 'wo2', itemId: 'i2', qty: 1 }, label: 'other stop' },
    ]
    const out = lotLinesOverlay(mine, items, 'wo1', [{ id: 'i2', unit: 'bale', fraction: false }])
    expect(out).toEqual([
      { ...mine[0], qty: 5 },
      { id: 'waiting:t1', description: 'Pine straw bale', unit: 'bale', qty: 3, note: null, fraction: false, canChange: false, waiting: true },
    ])
    expect(lotLinesOverlay(mine, [{ id: 't5', endpoint: `${T}lot-items`, method: 'DELETE', body: { id: 'wo1', lineId: 'l1' } }], 'wo1', [])).toEqual([])
  })
  it('"Offline — showing the day as of 6:42 AM" (company zone) when offline or when the saved copy opened; nothing when fresh and online', () => {
    const at = '2026-12-20T11:42:00.000Z'
    expect(offlineNote(at, 'America/New_York', { openedAt: Date.parse(at) + 1000, online: true })).toBeNull()
    expect(offlineNote(at, 'America/New_York', { openedAt: Date.parse(at) + 1000, online: false })).toBe('Offline — showing the day as of 6:42 AM')
    expect(offlineNote(at, 'America/New_York', { openedAt: Date.parse(at) + STALE_PAGE_MS + 1, online: true })).toBe('Offline — showing the day as of 6:42 AM')
  })
  it('queued photos count as taken (their tags), and the ones that stopped retrying are counted apart', () => {
    const base = { workOrderId: null, filename: 'a.jpg', mime: 'image/jpeg', size: 1, createdAt: 1, lastError: null, blob: new Blob() }
    const s = summarize([
      { ...base, id: '1', jobId: 'wo1', tag: 'final_front', attempts: 0 },
      { ...base, id: '2', jobId: 'wo1', tag: 'final_back', attempts: 6, lastError: 'Too many photos' },
      { ...base, id: '3', jobId: 'v1', tag: null, attempts: 0 },
    ])
    expect(s.wo1).toEqual({ count: 2, tags: ['final_front', 'final_back'], failed: 1, lastError: 'Too many photos' })
    expect(s.v1.count).toBe(1)
  })
})

describe('review fixes (2026-12-20): no global head-of-line block, per-person taps, sign-out', () => {
  it('a Done waiting for its photos holds only that stop: the clock tap and another stop’s taps behind it still go', async () => {
    setOutboxGate(async (key) => key === 'photos:wo1')
    q().enqueue(`${T}stops/wo1/done`, {}, undefined, { waitFor: 'photos:wo1' })
    q().enqueue(`${T}clock`, { action: 'clock_out' })
    q().enqueue(`${T}stops/wo2/done`, {}, undefined, { waitFor: 'photos:wo2' })
    q().enqueue('/api/time/clock', { action: 'clock_in' })
    await q().flush()
    expect(sent.map((x) => x.url)).toEqual([`${T}clock`, `${T}stops/wo2/done`, '/api/time/clock'])
    expect(q().pending.map((t) => t.endpoint)).toEqual([`${T}stops/wo1/done`])
  })
  it('after WAIT_MAX_MS the Done goes anyway and the server’s own photo check decides', async () => {
    setOutboxGate(async () => true)
    q().enqueue(`${T}stops/wo1/done`, {}, undefined, { waitFor: 'photos:wo1' })
    await q().flush()
    expect(sent).toHaveLength(0)
    useTimeClockQueue.setState((st) => ({ pending: st.pending.map((t) => ({ ...t, queuedAt: new Date(Date.now() - WAIT_MAX_MS - 1000).toISOString() })) }))
    await q().flush()
    expect(sent.map((x) => x.url)).toEqual([`${T}stops/wo1/done`])
  })
  it('a My day tap is sent only while the person who made it is signed in; another lead’s session holds it (and that link’s later taps); texted links go', async () => {
    const ME = '/api/crew/day/me.crew1/'
    setOutboxOwner('lead-a')
    answers[`${ME}clock`] = ['offline']
    q().enqueue(`${ME}clock`, { action: 'day_start' })
    q().enqueue(`${ME}pallets`, { id: 'wo1', used: 3 })
    await tick()
    expect(q().pending.map((t) => t.owner)).toEqual(['lead-a', 'lead-a'])
    answers[`${ME}clock`] = [{ status: 200, body: { ok: true } }]
    setOutboxOwner('lead-b')
    q().enqueue(`${T}load`, { palletsLoaded: '30' })
    await q().flush()
    expect(sent.map((x) => x.url)).toEqual([`${T}load`])
    setOutboxOwner(null)
    await q().flush()
    expect(sent).toHaveLength(1)
    setOutboxOwner('lead-a')
    await q().flush()
    expect(sent.map((x) => x.url)).toEqual([`${T}load`, `${ME}clock`, `${ME}pallets`])
  })
  it('sign-out forgets the sent and failed lists but never a waiting tap', async () => {
    answers[`${T}roll`] = [{ status: 409, body: { error: 'Already moved' } }]
    q().enqueue(`${T}roll`, { id: 'wo1' })
    q().enqueue(`${T}pallets`, { id: 'wo1', used: 3 })
    await tick()
    answers[`${T}load`] = ['offline']
    q().enqueue(`${T}load`, { palletsLoaded: 1 })
    await tick()
    expect(q().sent).toHaveLength(1)
    expect(q().failed).toHaveLength(1)
    q().forgetOnSignOut()
    expect(q().sent).toEqual([])
    expect(q().failed).toEqual([])
    expect(q().pending.map((t) => t.endpoint)).toEqual([`${T}load`])
  })
  it('the sent list keeps no note text and only a few taps', async () => {
    q().enqueue(`${T}pallets`, { id: 'wo1', used: 3, note: 'Dog bit Marcus' })
    q().enqueue(`${T}roll`, { id: 'wo2', problem: { note: 'Customer yelled' } })
    await q().flush()
    expect(JSON.stringify(q().sent)).not.toMatch(/Dog bit|yelled/)
    for (let i = 0; i < SENT_KEEP + 5; i++) q().enqueue(`${T}load`, { palletsLoaded: i })
    await q().flush()
    expect(q().sent.length).toBe(SENT_KEEP)
    expect(SENT_KEEP).toBeLessThanOrEqual(40)
  })
  it('the office moved the stop first (alreadyMoved): the clock stop riding after the roll still goes', async () => {
    answers[`${T}roll`] = [{ status: 409, body: { error: 'Already moved', alreadyMoved: true } }]
    const rollId = q().enqueue(`${T}roll`, { id: 'wo1', from: '2026-12-20' })
    q().enqueue(`${T}clock`, { action: 'clock_out' }, undefined, { after: rollId })
    await tick()
    expect(sent.map((x) => x.url)).toEqual([`${T}roll`, `${T}clock`])
    expect(q().failed).toHaveLength(1)
  })
  it('the tap day: a 4:30 PM tap sent next morning belongs to yesterday; older or missing = today', () => {
    const now = new Date('2026-12-21T13:00:00.000Z') // 8 AM New York
    expect(crewTapDay({ at: '2026-12-20T21:30:00.000Z', deviceNow: now.toISOString() }, 'America/New_York', now)).toBe('2026-12-20')
    expect(crewTapDay({ at: '2026-12-18T21:30:00.000Z', deviceNow: now.toISOString() }, 'America/New_York', now)).toBe('2026-12-21')
    expect(crewTapDay({}, 'America/New_York', now)).toBe('2026-12-21')
  })
  it('another person’s waiting My day taps never show on this page', () => {
    const items = [{ id: 'a', endpoint: '/api/crew/day/me.c1/visits/v1', body: { action: 'done' }, owner: 'lead-a' }]
    expect(overlayItems(items, [], 'me.c1', '', 'lead-b')).toEqual([])
    expect(overlayItems(items, [], 'me.c1', '', 'lead-a')).toHaveLength(1)
    const base = { workOrderId: null, filename: 'a.jpg', mime: 'image/jpeg', size: 1, createdAt: 1, lastError: null, blob: new Blob(), attempts: 0, tag: null }
    expect(summarize([{ ...base, id: '1', jobId: 'v1', owner: 'lead-a' }], 'lead-b')).toEqual({})
  })
})
