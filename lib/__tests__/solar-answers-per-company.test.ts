/** @jest-environment node */
/**
 * Two companies with the solar layer on the same street (audit 2026-12-26, finding 3): an answer changes only the map of the
 * company that gave it, permit records and homeowner names stay with the original company, and everything works before the migration.
 */
import { NextRequest } from 'next/server'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

const A = 'org-a'
const B = 'org-b'
let db: ReturnType<typeof createFakeDb>
let org = A
let tableThere = true

jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (t: string) => {
      const q = (db.client as unknown as { from: (t: string) => unknown }).from(t)
      if (t !== 'solar_candidate_answers' || tableThere) return q
      const missing: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => ok({ data: null, error: { code: 'PGRST205', message: 'not in the schema cache' } }) }
      for (const m of ['select', 'upsert', 'eq', 'gte', 'lte', 'limit']) missing[m] = () => missing
      return missing
    },
  }),
}))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: `rep-${org}` }, profile: { id: `rep-${org}`, org_id: org } }) }))
jest.mock('@/lib/org-features-server', () => ({ orgFeatureOffResponse: async () => null }))

type Feature = { geometry: { coordinates: number[] }; properties: { kind: string; candidateId?: string; ownerName?: string | null } }
const map = async (who: string): Promise<Feature[]> => {
  org = who
  let GET!: (r: NextRequest) => Promise<Response>
  jest.isolateModules(() => { ({ GET } = jest.requireActual('@/app/api/canvass/solar/route')) }) // a fresh answer cache
  const res = await GET(new NextRequest('http://x/api/canvass/solar?n=35.41&s=35.39&e=-80.59&w=-80.61'))
  return (await res.json()).features
}
const answer = async (who: string, hasSolar: boolean, candidateId = 'c1') => {
  org = who
  const { POST } = await import('@/app/api/canvass/solar/verify/route')
  return (await POST(new NextRequest('http://x/api/canvass/solar/verify', { method: 'POST', body: JSON.stringify({ candidateId, hasSolar }) }))).status
}
const kinds = (f: Feature[]) => f.map((x) => x.properties.kind).sort()

beforeEach(() => {
  tableThere = true
  db = createFakeDb({
    orgs: [{ id: A, name: 'Roofer', original_brand: true, settings: {} }, { id: B, name: 'Other', original_brand: false, settings: {} }],
    solar_candidates: [{ id: 'c1', lat: 35.4, lng: -80.6, owner_name: 'Pat Homeowner', verified_has_solar: null, expires_at: '2999-01-01T00:00:00Z' }],
    solar_installs: [{ id: 'i1', pin: 'p1', address: '9 Oak St', lat: 35.401, lng: -80.601, issued_on: '2020-01-01', installer_name_raw: 'Sunny', owner_is_original: true, solar_installers: null }],
    solar_candidate_answers: [],
  })
})

it('one company’s answer leaves the other company’s question alone', async () => {
  expect(await answer(A, false)).toBe(200)
  expect(kinds(await map(A))).toEqual(['permit']) // only its permit record: the question is answered
  expect(kinds(await map(B))).toEqual(['candidate'])
  expect(await answer(B, true)).toBe(200)
  expect(kinds(await map(B))).toEqual(['permit']) // B's own yes
  expect(kinds(await map(A))).toEqual(['permit'])
  expect(db.tables.solar_candidates[0].verified_has_solar).toBeNull()
  expect(db.tables.solar_candidate_answers.map((r) => [r.org_id, r.has_solar])).toEqual([[A, false], [B, true]])
})

it('a second answer from the same company replaces the first', async () => {
  await answer(A, false)
  await answer(A, true)
  expect(db.tables.solar_candidate_answers).toHaveLength(1)
  expect(db.tables.solar_candidate_answers[0].has_solar).toBe(true)
})

it('a yes stays on that company’s map after the detection is purged', async () => {
  await answer(B, true)
  db.tables.solar_candidates.length = 0
  expect(kinds(await map(B))).toEqual(['permit'])
})

it('permit records and homeowner names answer only for the original company', async () => {
  expect(JSON.stringify(await map(A))).toContain('Pat Homeowner')
  expect(kinds(await map(A))).toEqual(['candidate', 'permit'])
  const b = await map(B)
  expect(kinds(b)).toEqual(['candidate'])
  expect(b[0].properties.ownerName).toBeNull()
})

it('before the migration: the answer goes on the shared row and shows, as today', async () => {
  tableThere = false
  expect(await answer(A, true)).toBe(200)
  expect(db.tables.solar_candidates[0]).toMatchObject({ verified_has_solar: true, source: 'rep_verified' })
  expect(kinds(await map(A))).toEqual(['permit', 'permit'])
})

it('a detection that is gone answers 404', async () => {
  expect(await answer(A, true, 'nope')).toBe(404)
})
