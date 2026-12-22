/** @jest-environment node */
/**
 * The crew day routes take a repeat of the same tap (the phone's offline queue resending after a lost answer, or a double tap) as
 * done — one row, one move, one bell — and stamp a visit's Done with the time it was TAPPED. A dead link tells the phone to give up;
 * a My day link whose session ran out tells it to keep the tap.
 */
const mockCrew = jest.fn()
const mockSession = jest.fn()
const mockVisit = jest.fn()
const mockApply = jest.fn()
const mockRoll = jest.fn()
const mockFindRoll = jest.fn()
const mockNotify = jest.fn()
const mockStops = jest.fn()
const mockPallets = jest.fn()

let mockWo: Record<string, unknown> | null = null
const mockAdmin = {
  from: () => {
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'eq']) q[m] = () => q
    q.maybeSingle = async () => ({ data: mockWo, error: null })
    return q
  },
}
const mockComplete = jest.fn()
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockAdmin }))
jest.mock('@/lib/job-status-events', () => ({ completeTradeFromCrewPhotos: (...a: unknown[]) => mockComplete(...a) }))
jest.mock('@/lib/service-plans-access', () => ({ activeCrewDay: (...a: unknown[]) => mockCrew(...a) }))
jest.mock('@/lib/auth', () => ({ sessionState: () => mockSession() }))
jest.mock('@/lib/service-plans-db', () => ({ loadCrewVisit: (...a: unknown[]) => mockVisit(...a), applyVisitAction: (...a: unknown[]) => mockApply(...a), loadVisits: async () => [] }))
jest.mock('@/lib/after-photos-db', () => ({ loadAfterPhotoRules: async () => ({ visits: false, lot: true }), checkAfterPhotoGate: async () => ({ ok: true }) }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true, orgFeatureOffResponse: async () => null }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/crew-day-projects', () => ({ loadCrewProjectStops: (...a: unknown[]) => mockStops(...a) }))
jest.mock('@/lib/work-order-roll', () => ({ rollWorkOrder: (...a: unknown[]) => mockRoll(...a) }))
jest.mock('@/lib/work-order-moves-db', () => ({ findCrewRoll: (...a: unknown[]) => mockFindRoll(...a) }))
jest.mock('@/lib/crew-flow-db', () => ({ notifyOfficeCrewProblem: (...a: unknown[]) => mockNotify(...a) }))
jest.mock('@/lib/job-checklist-db', () => ({ jobChecklistLock: async () => null }))
jest.mock('@/lib/lot-pallets-db', () => ({ writeLotPalletsUsed: (...a: unknown[]) => mockPallets(...a) }))

import { POST as visitAction } from '@/app/api/crew/day/[token]/visits/[id]/route'
import { POST as roll } from '@/app/api/crew/day/[token]/roll/route'
import { POST as pallets } from '@/app/api/crew/day/[token]/pallets/route'
import { POST as stopDone } from '@/app/api/crew/day/[token]/stops/[id]/done/route'

const req = (body: unknown) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) })
const CREW = { orgId: 'o1', subId: 's1', crewName: 'Green Team' }

beforeEach(() => {
  jest.resetAllMocks()
  mockCrew.mockImplementation(async (_a: unknown, t: string) => (t === 't1' ? CREW : null))
  mockApply.mockResolvedValue({ ok: true })
  mockStops.mockResolvedValue([{ id: 'wo1', jobId: 'j1', lot: 'Lot 14', tradeLabel: 'Sod', jobNumber: '26-1' }])
  mockRoll.mockResolvedValue({ ok: true, from: '2026-12-20', to: '2026-12-21', rolls: 1 })
  mockFindRoll.mockResolvedValue(null)
  mockPallets.mockResolvedValue({ ok: true, changed: false })
  mockComplete.mockResolvedValue({ completed: true })
  mockWo = null
})

describe('visit Done / Skip', () => {
  it('a repeat Done on a visit already done answers OK and writes nothing (one row)', async () => {
    mockVisit.mockResolvedValue({ id: 'v1', status: 'completed', customerId: 'c1' })
    const r = await visitAction(req({ action: 'done', tapId: 'tap-aaaaaaaa' }), { params: { token: 't1', id: 'v1' } })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ ok: true, alreadyDone: true })
    expect(mockApply).not.toHaveBeenCalled()
  })
  it('a repeat Skip likewise; Done on a SKIPPED visit is still refused by the writer (not a replay)', async () => {
    mockVisit.mockResolvedValue({ id: 'v1', status: 'skipped', customerId: 'c1' })
    expect((await visitAction(req({ action: 'skip', reason: 'rain' }), { params: { token: 't1', id: 'v1' } })).status).toBe(200)
    expect(mockApply).not.toHaveBeenCalled()
    mockApply.mockResolvedValue({ ok: false, status: 400, error: 'This visit is already closed' })
    expect((await visitAction(req({ action: 'done' }), { params: { token: 't1', id: 'v1' } })).status).toBe(400)
  })
  it('Done is stamped with the TAP time (a tap that waited with no signal), never a future one', async () => {
    mockVisit.mockResolvedValue({ id: 'v1', status: 'scheduled', customerId: 'c1' })
    const now = Date.now()
    const at = new Date(now - 3 * 3600_000).toISOString()
    await visitAction(req({ action: 'done', at, deviceNow: new Date(now).toISOString() }), { params: { token: 't1', id: 'v1' } })
    const opts = mockApply.mock.calls[0][5] as { tappedAt?: Date; onlySubId: string }
    expect(opts.onlySubId).toBe('s1')
    expect(Math.abs((opts.tappedAt as Date).getTime() - Date.parse(at))).toBeLessThan(5)
    await visitAction(req({ action: 'done', at: new Date(now + 86400_000).toISOString(), deviceNow: new Date(now).toISOString() }), { params: { token: 't1', id: 'v1' } })
    expect((mockApply.mock.calls[1][5] as { tappedAt: Date }).tappedAt.getTime()).toBeLessThanOrEqual(Date.now())
    await visitAction(req({ action: 'done' }), { params: { token: 't1', id: 'v1' } })
    expect((mockApply.mock.calls[2][5] as { tappedAt?: Date }).tappedAt).toBeUndefined()
  })
})

describe('roll / Can’t finish', () => {
  const body = { id: 'wo1', from: '2026-12-20', reason: 'weather', problem: { kind: 'cant_finish', reason: 'weather', palletsSoFar: '4', note: null } }
  it('first send rolls and rings the office once', async () => {
    const r = await roll(req(body), { params: { token: 't1' } })
    expect(await r.json()).toMatchObject({ ok: true, to: '2026-12-21' })
    expect(mockRoll).toHaveBeenCalledTimes(1)
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
  it('a repeat after the stop moved (no longer in today’s list) answers the first roll’s day: no second move, no second bell', async () => {
    mockStops.mockResolvedValue([])
    mockFindRoll.mockResolvedValue({ to: '2026-12-21' })
    const r = await roll(req(body), { params: { token: 't1' } })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ ok: true, to: '2026-12-21', replay: true })
    expect(mockFindRoll).toHaveBeenCalledWith(mockAdmin, 'o1', 'wo1', 's1', '2026-12-20')
    expect(mockRoll).not.toHaveBeenCalled()
    expect(mockNotify).not.toHaveBeenCalled()
  })
  it('"Already moved" from the writer is a replay only when THIS crew rolled it from that day; else the 409 stands', async () => {
    mockRoll.mockResolvedValue({ ok: false, status: 409, error: 'Already moved' })
    expect((await roll(req(body), { params: { token: 't1' } })).status).toBe(409)
    mockFindRoll.mockResolvedValue({ to: '2026-12-22' })
    const r = await roll(req(body), { params: { token: 't1' } })
    expect(await r.json()).toMatchObject({ ok: true, to: '2026-12-22', replay: true })
    expect(mockNotify).not.toHaveBeenCalled()
  })
  it('a stop that was never this crew’s is still 404', async () => {
    mockStops.mockResolvedValue([])
    expect((await roll(req(body), { params: { token: 't1' } })).status).toBe(404)
  })
})

describe('a dead link vs a signed-out My day', () => {
  it('a texted link that died: 404 permanent (the phone lists it, never retries forever)', async () => {
    for (const r of [await roll(req({ id: 'wo1', from: '2026-12-20' }), { params: { token: 'dead' } }), await pallets(req({ id: 'wo1', used: 3 }), { params: { token: 'dead' } }), await visitAction(req({ action: 'done' }), { params: { token: 'dead', id: 'v1' } })]) {
      expect(r.status).toBe(404)
      expect((await r.json()).permanent).toBe(true)
    }
    expect(mockSession).not.toHaveBeenCalled()
  })
  it('My day with the session run out: 404 permanent:false (kept on the phone); a refused session: permanent', async () => {
    mockSession.mockResolvedValue('signed_out')
    const a = await pallets(req({ id: 'wo1', used: 3 }), { params: { token: 'me.c1' } })
    expect(await a.json()).toEqual({ error: 'Signed out — sign in again to send this tap.', permanent: false })
    mockSession.mockResolvedValue('refused')
    const b = await pallets(req({ id: 'wo1', used: 3 }), { params: { token: 'me.c1' } })
    expect((await b.json()).permanent).toBe(true)
  })
  it('pallets are an absolute count: a resend writes the same number again (no doubling)', async () => {
    await pallets(req({ id: 'wo1', used: '10' }), { params: { token: 't1' } })
    await pallets(req({ id: 'wo1', used: '10' }), { params: { token: 't1' } })
    expect(mockPallets.mock.calls.map((c) => c[3])).toEqual([mockPallets.mock.calls[0][3], mockPallets.mock.calls[0][3]])
  })
})

describe('review fixes: next-morning sync, office moved first', () => {
  const nyDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d)
  it('a lot Done tapped yesterday afternoon and sent this morning is checked against YESTERDAY’s stops (accepted, not 404)', async () => {
    const now = Date.now()
    const tapped = new Date(now - 20 * 3600_000)
    mockStops.mockImplementation(async (_a: unknown, _c: unknown, day: string) => (day === nyDay(tapped) ? [{ id: 'wo1', jobId: 'j1', lot: 'Lot 14', status: 'scheduled' }] : []))
    const r = await stopDone(req({ at: tapped.toISOString(), deviceNow: new Date(now).toISOString() }), { params: { token: 't1', id: 'wo1' } })
    expect(r.status).toBe(200)
    expect(mockComplete).toHaveBeenCalledTimes(1)
  })
  it('pallets likewise use the tap day; a tap older than yesterday is checked against today', async () => {
    const now = Date.now()
    const tapped = new Date(now - 20 * 3600_000)
    await pallets(req({ id: 'wo1', used: 3, at: tapped.toISOString(), deviceNow: new Date(now).toISOString() }), { params: { token: 't1' } })
    expect(mockStops.mock.calls[0][2]).toBe(nyDay(tapped))
    await pallets(req({ id: 'wo1', used: 3, at: new Date(now - 5 * 86400_000).toISOString(), deviceNow: new Date(now).toISOString() }), { params: { token: 't1' } })
    expect(mockStops.mock.calls[1][2]).toBe(nyDay(new Date(now)))
  })
  it('the office moved this crew’s stop first: the refusal says alreadyMoved (the phone still stops the clock)', async () => {
    mockRoll.mockResolvedValue({ ok: false, status: 409, error: 'Already moved' })
    mockWo = { status: 'scheduled', scheduled_date: '2026-12-23', assigned_sub_id: 's1' }
    const r = await roll(req({ id: 'wo1', from: '2026-12-20' }), { params: { token: 't1' } })
    expect(r.status).toBe(409)
    expect(await r.json()).toEqual({ error: 'Already moved', alreadyMoved: true })
  })
  it('a stop handed to another crew is not "settled" for this crew; one never this crew’s stays 404 with no flag', async () => {
    mockRoll.mockResolvedValue({ ok: false, status: 409, error: 'Already moved' })
    mockWo = { status: 'scheduled', scheduled_date: '2026-12-23', assigned_sub_id: 'other' }
    expect((await (await roll(req({ id: 'wo1', from: '2026-12-20' }), { params: { token: 't1' } })).json()).alreadyMoved).toBeUndefined()
    mockStops.mockResolvedValue([])
    const r = await roll(req({ id: 'wo9', from: '2026-12-20' }), { params: { token: 't1' } })
    expect(r.status).toBe(404)
  })
})
