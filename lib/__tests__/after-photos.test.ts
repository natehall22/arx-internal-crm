/** @jest-environment node */
/**
 * "Required after photos (front, back, left, right)" (2026-12-19, Nathan, Precision): lot stops AND recurring service visits on the crew phone
 * page can't be marked done until the four tagged photos are in. Default ON for lawn & landscape, OFF elsewhere; unreadable = OFF.
 */
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
const mockProfile = jest.fn(async (..._a: unknown[]) => ({ id: 'lawn_landscape' }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: (...a: unknown[]) => mockProfile(...a) }))
const mockFeature = jest.fn(async (..._a: unknown[]) => true)
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: (...a: unknown[]) => mockFeature(...a) }))
jest.mock('@/lib/org-features', () => ({ ...jest.requireActual('@/lib/org-features'), loadOrgFeatures: async (_c: unknown, orgId: string) => ({ servicePlans: await mockFeature(orgId, 'servicePlans') }) }))
let mockDb: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
const mockCrew = jest.fn()
jest.mock('@/lib/service-plans-access', () => ({ activeCrewDay: (...a: unknown[]) => mockCrew(...a) }))
const mockStops = jest.fn()
jest.mock('@/lib/crew-day-projects', () => ({ loadCrewProjectStops: (...a: unknown[]) => mockStops(...a) }))
const mockComplete = jest.fn()
jest.mock('@/lib/job-status-events', () => ({ completeTradeFromCrewPhotos: (...a: unknown[]) => mockComplete(...a) }))
const mockVisit = jest.fn()
const mockApply = jest.fn()
jest.mock('@/lib/service-plans-db', () => ({ loadCrewVisit: (...a: unknown[]) => mockVisit(...a), applyVisitAction: (...a: unknown[]) => mockApply(...a), CREW_VISIT_PHOTO_LIMIT: 20 }))

import { POST as lotDone } from '@/app/api/crew/day/[token]/stops/[id]/done/route'
import { POST as visitAction } from '@/app/api/crew/day/[token]/visits/[id]/route'
import { afterPhotoSlots, afterPhotosOn, afterPhotosRefusal, cleanOverrideReason, parseAfterPhotosPatch } from '@/lib/after-photos'
import { CREW_VISIT_REQUIRED_PHOTO_CAP, afterPhotoGateFor, countCrewVisitPhotos, jobIsOnLot, loadAfterPhotoRules, loadAfterPhotoTags } from '@/lib/after-photos-db'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-a'
const ALL = ['final_front', 'final_back', 'final_left', 'final_right']
const photo = (wo: string, tag: string, over: Record<string, unknown> = {}) => ({ id: `${wo}-${tag}`, org_id: O, work_order_id: wo, photo_tag: tag, deleted_at: null, ...over })
const seed = (settings: unknown = {}, photos: Record<string, unknown>[] = []) => ({
  orgs: [{ id: O, settings }],
  photos,
  work_orders: [{ id: 'v1', org_id: O, visit_step: 'service' }, { id: 'v2', org_id: O, visit_step: 'inspection' }],
  production_jobs: [{ id: 'j1', org_id: O, property_id: 'p1' }, { id: 'j2', org_id: O, property_id: null }, { id: 'j3', org_id: O, property_id: 'p3' }, { id: 'j4', org_id: O, property_id: 'p4' }],
  properties: [{ id: 'p1', org_id: O, lot: '14', community: 'Oak Ridge' }, { id: 'p3', org_id: O, lot: null, community: 'Elm' }, { id: 'p4', org_id: O, lot: null, community: null }],
})
const req = (body: unknown = {}) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) })
const lotP = { params: { token: 't', id: 'w1' } }
const visitP = (id = 'v1') => ({ params: { token: 't', id } })

beforeEach(() => {
  mockFeature.mockReset().mockResolvedValue(true)
  mockProfile.mockReset().mockResolvedValue({ id: 'lawn_landscape' })
  mockCrew.mockReset().mockResolvedValue({ orgId: O, subId: 's1', crewName: 'Crew' })
  mockStops.mockReset().mockResolvedValue([{ id: 'w1', jobId: 'j1', lot: 'Lot 14 · Oak Ridge', status: 'scheduled' }, { id: 'w2', jobId: 'j2', lot: null, status: 'scheduled' }])
  mockComplete.mockReset().mockResolvedValue({ completed: true })
  mockVisit.mockReset().mockImplementation(async (_a: unknown, _c: unknown, id: string) => ({ id, status: 'scheduled', customerId: null }))
  mockApply.mockReset().mockResolvedValue({ ok: true })
})

describe('the setting', () => {
  it('lawn & landscape default ON (both boxes), every other company OFF (ARX unchanged)', async () => {
    mockDb = createFakeDb(seed())
    expect(await loadAfterPhotoRules(mockDb.client as never, O)).toEqual({ lot: true, visits: true, startAway: true })
    mockProfile.mockResolvedValue({ id: 'roofing' })
    expect(await loadAfterPhotoRules(mockDb.client as never, O)).toEqual({ lot: false, visits: false, startAway: true })
    expect(afterPhotosOn(null, 'roofing')).toBe(false)
    expect(afterPhotosOn(undefined, 'lawn_landscape')).toBe(true)
  })
  it('the owner switch wins per box, either way', async () => {
    mockDb = createFakeDb(seed({ afterPhotos: { lot: false, visits: true } }))
    expect(await loadAfterPhotoRules(mockDb.client as never, O)).toEqual({ lot: false, visits: true, startAway: true })
    mockProfile.mockResolvedValue({ id: 'roofing' })
    mockDb.tables.orgs[0].settings = { afterPhotos: { lot: true } }
    expect(await loadAfterPhotoRules(mockDb.client as never, O)).toEqual({ lot: true, visits: false, startAway: true })
  })
  it('"Flag job starts away from the lot" is ON by default for every company (owner decision 2026-12-21); an explicit false wins; OFF while service plans is off', async () => {
    for (const profile of ['roofing', 'lawn_landscape', 'home_builder']) {
      mockProfile.mockResolvedValue({ id: profile })
      mockDb = createFakeDb(seed())
      expect((await loadAfterPhotoRules(mockDb.client as never, O)).startAway).toBe(true)
    }
    mockDb = createFakeDb(seed({ afterPhotos: { startAway: false } }))
    expect((await loadAfterPhotoRules(mockDb.client as never, O)).startAway).toBe(false)
    mockDb = createFakeDb(seed({ afterPhotos: { startAway: true } }))
    expect((await loadAfterPhotoRules(mockDb.client as never, O)).startAway).toBe(true)
    mockFeature.mockResolvedValue(false)
    expect((await loadAfterPhotoRules(mockDb.client as never, O)).startAway).toBe(false)
  })
  it('is OFF when the service plans module is off (the card can not be reached)', async () => {
    mockDb = createFakeDb(seed())
    mockFeature.mockResolvedValue(false)
    expect(await loadAfterPhotoRules(mockDb.client as never, O)).toEqual({ lot: false, visits: false, startAway: false })
    expect(mockFeature).toHaveBeenCalledWith(O, 'servicePlans')
  })
  it('an unreadable setting is OFF', async () => {
    mockDb = createFakeDb(seed())
    mockProfile.mockRejectedValue(new Error('boom'))
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(await loadAfterPhotoRules(mockDb.client as never, O)).toEqual({ lot: false, visits: false, startAway: true }) // the start check reads its own setting (ON by default)
    spy.mockRestore()
  })
})

describe('pure rules', () => {
  it('lists the missing angles by name and is quiet when all four are in', () => {
    expect(afterPhotosRefusal(['final_front', 'final_right'])).toBe('Take the Back, Left photos first. All four are needed.')
    expect(afterPhotosRefusal(['final_front', 'final_back', 'final_left', 'final_right', 'visit'])).toBeNull()
    expect(afterPhotoSlots(['final_back']).map((s) => `${s.label}:${s.have}`)).toEqual(['Front:false', 'Back:true', 'Left:false', 'Right:false'])
  })
  it('the gate is a no-op when off, 409 with the missing tags when on', () => {
    expect(afterPhotoGateFor(false, [])).toEqual({ ok: true })
    expect(afterPhotoGateFor(true, ['final_front'])).toMatchObject({ ok: false, status: 409, missingPhotoTags: ['final_back', 'final_left', 'final_right'] })
    expect(afterPhotoGateFor(true, ALL)).toEqual({ ok: true })
  })
  it('an office override needs a real reason', () => {
    expect(cleanOverrideReason('  ')).toMatchObject({ ok: false })
    expect(cleanOverrideReason('x'.repeat(301))).toMatchObject({ ok: false })
    expect(cleanOverrideReason(' Builder signed off ')).toEqual({ ok: true, reason: 'Builder signed off' })
  })
  it('the setting save takes booleans or null only', () => {
    expect(parseAfterPhotosPatch({ lot: true, visits: null })).toEqual({ set: { lot: true, visits: null } })
    expect(parseAfterPhotosPatch({ lot: 'yes' })).toMatchObject({ error: expect.any(String) })
    expect(parseAfterPhotosPatch({ other: true })).toMatchObject({ error: expect.any(String) })
    expect(parseAfterPhotosPatch({})).toMatchObject({ error: expect.any(String) })
  })
})

describe('photos already uploaded count', () => {
  it('reads only this company, only the four tags, never deleted ones', async () => {
    mockDb = createFakeDb(seed({}, [photo('w1', 'final_front'), photo('w1', 'final_front'), photo('w1', 'other_final'), photo('w1', 'final_back', { deleted_at: '2026-12-01' }), photo('w1', 'final_left', { org_id: 'org-b' }), photo('v1', 'final_right')]))
    expect(await loadAfterPhotoTags(mockDb.client as never, O, ['w1', 'v1'])).toEqual({ w1: ['final_front'], v1: ['final_right'] })
  })
  it('a lot job is one whose property has a lot', async () => {
    mockDb = createFakeDb(seed())
    expect(await jobIsOnLot(mockDb.client as never, O, 'j1')).toBe(true)
    expect(await jobIsOnLot(mockDb.client as never, O, 'j2')).toBe(false)
    // the same test as the crew page's stop label (lotLabel): a community alone counts, a bare property does not
    expect(await jobIsOnLot(mockDb.client as never, O, 'j3')).toBe(true)
    expect(await jobIsOnLot(mockDb.client as never, O, 'j4')).toBe(false)
  })
  it('required angles never count against the visit photo limit; deleted photos do not count at all', async () => {
    mockDb = createFakeDb(seed({}, [...ALL.map((t) => photo('v1', t)), photo('v1', 'visit'), photo('v1', 'other_final'), photo('v1', 'visit', { id: 'gone', deleted_at: '2026-12-01' })]))
    expect(await countCrewVisitPhotos(mockDb.client as never, O, 'v1')).toEqual({ extras: 2, required: 4 })
    expect(CREW_VISIT_REQUIRED_PHOTO_CAP).toBeGreaterThanOrEqual(4)
  })
})

describe('lot stop Done (crew phone)', () => {
  it('is refused while angles are missing, naming them, and completes nothing', async () => {
    mockDb = createFakeDb(seed({}, [photo('w1', 'final_front'), photo('w1', 'final_back')]))
    const r = await lotDone(req(), lotP)
    expect(r.status).toBe(409)
    const b = await r.json()
    expect(b.missingPhotoTags).toEqual(['final_left', 'final_right'])
    expect(b.error).toMatch(/Left, Right/)
    expect(mockComplete).not.toHaveBeenCalled()
  })
  it('completes through the one completer once all four are in', async () => {
    mockDb = createFakeDb(seed({}, ALL.map((t) => photo('w1', t))))
    expect((await lotDone(req(), lotP)).status).toBe(200)
    expect(mockComplete).toHaveBeenCalledWith(mockDb.client, { orgId: O, jobId: 'j1', workOrderId: 'w1' })
  })
  it('the setting OFF is a 403 (ARX unchanged: no new way to finish a stop), and a non-lot stop is a 404', async () => {
    mockDb = createFakeDb(seed({ afterPhotos: { lot: false } }, ALL.map((t) => photo('w1', t))))
    expect((await lotDone(req(), lotP)).status).toBe(403)
    mockDb = createFakeDb(seed({}, ALL.map((t) => photo('w2', t))))
    expect((await lotDone(req(), { params: { token: 't', id: 'w2' } })).status).toBe(404)
    expect(mockComplete).not.toHaveBeenCalled()
  })
  it('a dead link is 404', async () => {
    mockDb = createFakeDb(seed())
    mockCrew.mockResolvedValue(null)
    expect((await lotDone(req(), lotP)).status).toBe(404)
  })
})

describe('service visit Done (crew phone)', () => {
  it('is blocked until the four tagged photos are in; skip is never blocked', async () => {
    mockDb = createFakeDb(seed({}, [photo('v1', 'final_front'), photo('v1', 'visit')]))
    const r = await visitAction(req({ action: 'done' }), visitP())
    expect(r.status).toBe(409)
    expect((await r.json()).missingPhotoTags).toEqual(['final_back', 'final_left', 'final_right'])
    expect(mockApply).not.toHaveBeenCalled()
    expect((await visitAction(req({ action: 'skip', reason: 'rain' }), visitP())).status).toBe(200)
  })
  it('goes through with all four, and with the visits box OFF (roofing / owner switch)', async () => {
    mockDb = createFakeDb(seed({}, ALL.map((t) => photo('v1', t))))
    expect((await visitAction(req({ action: 'done' }), visitP())).status).toBe(200)
    mockApply.mockClear()
    mockDb = createFakeDb(seed({ afterPhotos: { visits: false } }))
    expect((await visitAction(req({ action: 'done' }), visitP())).status).toBe(200)
    mockProfile.mockResolvedValue({ id: 'roofing' })
    mockDb = createFakeDb(seed())
    expect((await visitAction(req({ action: 'done' }), visitP())).status).toBe(200)
    expect(mockApply).toHaveBeenCalledTimes(2)
  })
  it('a follow-on step visit (inspection) is not gated', async () => {
    mockDb = createFakeDb(seed())
    expect((await visitAction(req({ action: 'done', result: 'green' }), visitP('v2'))).status).toBe(200)
  })
})

describe('the settings card saves only what the owner changed', () => {
  it('an untouched box is never sent, so saving the card never pins the company default', async () => {
    const { changedRules } = await import('@/components/service-plans/AfterPhotosSettingsCard')
    const loaded = { lot: true, visits: true, startAway: true }
    expect(changedRules(loaded, { lot: false, visits: true, startAway: true })).toEqual({ lot: false })
    expect(changedRules(loaded, { ...loaded })).toBeNull()
    expect(changedRules(loaded, { lot: true, visits: true, startAway: false })).toEqual({ startAway: false })
  })
})
