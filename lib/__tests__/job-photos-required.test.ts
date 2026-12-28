/** @jest-environment node */
/** "Finished jobs" photo rule: roofing four walk-around photos (unchanged), service trades none, the company's setting wins. */
import { jobPhotosRequired, parseAfterPhotosPatch } from '@/lib/after-photos'
import { loadJobPhotoRule, loadJobPhotosRequired } from '@/lib/job-photos-db'
import { WORK_DONE_PHOTO_TAG, REQUIRED_FINAL_PHOTO_TAGS } from '@/lib/final-photo-tags'
import { completeTradeFromCrewPhotos, tradeDoneFromCrewPhotos } from '@/lib/job-status-events'
import { crewAddsLotItemsOn } from '@/lib/lot-work'
import { resolveOrgProfile } from '@/lib/org-profile'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

jest.mock('@/lib/job-checklist-db', () => ({ jobChecklistLock: async () => null }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true }))

const ORG = 'org1'
const seed = (profile: string, jobs?: boolean, tags: readonly string[] = []) =>
  createFakeDb({
    orgs: [{ id: ORG, settings: { profile: { id: profile, version: 1 }, ...(jobs === undefined ? {} : { afterPhotos: { jobs } }) }, plan_entitlements: null }],
    work_orders: [{ id: 'wo1', org_id: ORG, job_id: 'j1', status: 'scheduled', assigned_sub_id: 's1' }],
    photos: tags.map((t, i) => ({ id: `p${i}`, org_id: ORG, job_id: 'j1', work_order_id: 'wo1', photo_tag: t, deleted_at: null })),
    production_jobs: [],
  })
const complete = (db: ReturnType<typeof seed>, crewSaidDone?: boolean) => completeTradeFromCrewPhotos(db.client, { orgId: ORG, jobId: 'j1', workOrderId: 'wo1', crewSaidDone })

describe('job completion photos', () => {
  it('profile default: every profile requires them except service trades; a company setting wins either way', () => {
    for (const id of ['roofing', 'lawn_landscape', 'exterior_cleaning', 'home_builder', null]) expect([id, jobPhotosRequired(null, id)]).toEqual([id, true])
    expect(jobPhotosRequired(null, 'service_trades')).toBe(false)
    expect(jobPhotosRequired(true, 'service_trades')).toBe(true)
    expect(jobPhotosRequired(false, 'roofing')).toBe(false)
    expect(parseAfterPhotosPatch({ jobs: false })).toEqual({ set: { jobs: false } })
  })

  it('reads the company setting from org settings', async () => {
    expect(await loadJobPhotosRequired(seed('roofing').client, ORG)).toBe(true)
    expect(await loadJobPhotosRequired(seed('service_trades').client, ORG)).toBe(false)
    expect(await loadJobPhotosRequired(seed('service_trades', true).client, ORG)).toBe(true)
  })

  it('roofing still needs all four; a crew saying done does not skip them', async () => {
    expect((await complete(seed('roofing', undefined, REQUIRED_FINAL_PHOTO_TAGS.slice(0, 3)), true)).completed).toBe(false)
    expect((await complete(seed('roofing', undefined, [WORK_DONE_PHOTO_TAG]))).completed).toBe(false)
    expect((await complete(seed('roofing', undefined, REQUIRED_FINAL_PHOTO_TAGS))).completed).toBe(true)
  })

  it('service trades need none, but only finish when the crew says so', async () => {
    expect((await complete(seed('service_trades'))).completed).toBe(false)
    expect((await complete(seed('service_trades'), true)).completed).toBe(true)
    expect((await complete(seed('service_trades', undefined, [WORK_DONE_PHOTO_TAG]))).completed).toBe(true)
    expect((await complete(seed('service_trades', true), true)).completed).toBe(false)
    expect(tradeDoneFromCrewPhotos({ status: 'scheduled', assigned_sub_id: null }, [], { required: false, crewSaidDone: true })).toBe(false)
  })

  it('service trades: crews add items in the field like lawn, and Financing programs stays in Settings', () => {
    expect(crewAddsLotItemsOn(null, 'service_trades')).toBe(true)
    expect(crewAddsLotItemsOn(false, 'service_trades')).toBe(false)
    expect(crewAddsLotItemsOn(null, 'roofing')).toBe(false)
    expect(resolveOrgProfile({ profile: { id: 'service_trades' } }).settingsHidden).not.toContain('/admin/financing-programs')
    expect(resolveOrgProfile({ profile: { id: 'lawn_landscape' } }).settingsHidden).toContain('/admin/financing-programs')
  })
})

describe('per crew: four walk-around photos are exterior work (2026-12-28 walkthrough)', () => {
  it('a yard company is not asked for them on clean-up or lawn crews; gutters and siding still are; roofing companies unchanged', () => {
    for (const trade of ['clean_up', 'lawn_care']) expect([trade, jobPhotosRequired(null, 'lawn_landscape', trade)]).toEqual([trade, false])
    for (const trade of ['roofing', 'siding', 'gutters', 'windows']) expect([trade, jobPhotosRequired(null, 'lawn_landscape', trade)]).toEqual([trade, true])
    for (const profile of ['roofing', null]) expect([profile, jobPhotosRequired(null, profile, 'other')]).toEqual([profile, true])
    expect(jobPhotosRequired(true, 'lawn_landscape', 'clean_up')).toBe(true)
    expect(jobPhotosRequired(false, 'roofing', 'roofing')).toBe(false)
  })

  it('a clean-up crew link finishes on the crew\u2019s word; the owner\u2019s switch and a builder\u2019s lot still ask for all four', async () => {
    const yard = seed('lawn_landscape')
    yard.tables.work_orders[0].trade = 'clean_up'
    expect((await complete(yard, true)).completed).toBe(true)
    const on = seed('lawn_landscape', true)
    on.tables.work_orders[0].trade = 'clean_up'
    expect((await complete(on, true)).completed).toBe(false)
    const lot = seed('lawn_landscape')
    lot.tables.production_jobs.push({ id: 'j1', org_id: ORG, property_id: 'p1' })
    lot.tables.properties = [{ id: 'p1', org_id: ORG, community: 'Oak Ridge', lot: '14' }]
    expect((await loadJobPhotoRule(lot.client, ORG, ['j1']))('clean_up', 'j1')).toBe(true)
  })
})
