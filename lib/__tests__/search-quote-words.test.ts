/** @jest-environment node */
/** Search says "awaiting approval" only for a quote that still waits (`quoteWaits`): never on a won or lost deal. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const mockDb = createFakeDb({
  proposals: ['open', 'won', 'lost'].map((s) => ({ id: `q-${s}`, org_id: 'org-1', status: 'sent', accepted_at: null, opportunity_id: `d-${s}` })),
  opportunities: ['open', 'won', 'lost'].map((s) => ({ id: `d-${s}`, org_id: 'org-1', status: s })),
})
const hits = ['open', 'won', 'lost'].map((s) => ({ kind: 'proposal', id: `q-${s}`, title: s, subtitle: 'Oak St · sent' }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'u' }, profile: { org_id: 'org-1', role: 'admin' } }) }))
jest.mock('@/lib/global-search', () => ({ cleanQuery: (q: string | null) => q ?? '', hrefForHit: () => '/x', runSearch: async () => hits }))
jest.mock('@/lib/global-search-server', () => ({ searchGroupsForCaller: async () => [{ kinds: ['proposal'], owner: null }] }))
jest.mock('@/lib/threads/search', () => ({ searchMessages: async () => [] }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/customer-file/redirects', () => ({ customerFileDefaultFor: () => null }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: async () => ({ id: 'org-1', features: {}, terms: { proposal: 'Quote' } }) }))
jest.mock('@/lib/customer-file/stage', () => ({ ...jest.requireActual('@/lib/customer-file/stage'), saleIsByApproval: () => true }))
jest.mock('@/lib/global-search-details', () => ({ orgHasActiveCustomFields: async () => false }))
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async () => undefined }))
import { GET } from '@/app/api/search/route'

test('only the open deal’s quote reads "awaiting approval"', async () => {
  const res = await GET({ nextUrl: new URL('http://x/api/search?q=oak') } as never)
  const { results } = await res.json()
  expect(results.map((r: { subtitle: string }) => r.subtitle)).toEqual(['Oak St · awaiting approval', 'Oak St · sent', 'Oak St · sent'])
})
