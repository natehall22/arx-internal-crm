/** @jest-environment node */
/** A member can point a photo row at any stored file. Neither photo route may open a trade partner's papers that way. */
const ORG = 'org-1'
const W9 = `${ORG}/trade-partners/s1/papers/p1_w9.pdf`
let mockPath = W9
const mockSigned: string[] = []
const mockChain: Record<string, unknown> = {}
for (const m of ['select', 'eq', 'is']) mockChain[m] = () => mockChain
mockChain.single = mockChain.maybeSingle = async () => ({ data: { id: 'ph', storage_path: mockPath, original_path: mockPath }, error: null })
const mockAdmin = { from: () => mockChain, storage: { from: () => ({ createSignedUrl: async (p: string) => (mockSigned.push(p), { data: { signedUrl: `https://files.test/${p}` }, error: null }) }) } }
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: { id: 'u', org_id: ORG, role: 'closer' } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockAdmin }))
jest.mock('@/lib/category-scope', () => ({ jobHiddenFrom: async () => false, recordHiddenFrom: async () => false, visitInScope: jest.fn() }))
jest.mock('@/lib/service-plans-access', () => ({ servicePlanRouteAuth: async () => ({ admin: mockAdmin, orgId: ORG, profile: {} }) }))

import { GET as jobPhoto } from '@/app/api/ops/jobs/[id]/photos/[photoId]/download/route'
import { GET as visitPhoto } from '@/app/api/ops/visits/[id]/photos/[photoId]/route'

const params = { params: { id: 'j', photoId: 'ph' } }
const routes: Array<[string, () => Promise<Response>]> = [
  ['job photo', () => jobPhoto(new Request('http://x.test/p'), params)],
  ['job photo, original', () => jobPhoto(new Request('http://x.test/p?original=1'), params)],
  ['visit photo', () => visitPhoto(new Request('http://x.test/p'), params)],
]
beforeEach(() => void (mockSigned.length = 0))
it.each(routes)('%s: a W-9 path is refused and never signed; a real photo still opens', async (_n, open) => {
  mockPath = W9
  expect((await open()).status).toBe(404)
  mockPath = `org-2/jobs/j/photos/a.jpg`
  expect((await open()).status).toBe(404)
  expect(mockSigned).toEqual([])
  mockPath = `${ORG}/jobs/j/photos/a.jpg`
  const ok = await open()
  expect(ok.status).toBe(307)
  expect(ok.headers.get('location')).toBe(`https://files.test/${mockPath}`)
})
