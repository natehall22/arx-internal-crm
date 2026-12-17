/** @jest-environment node */
/** Cmd-K keyword search over the work itself is only for companies with service plans or project tools; everyone else is unchanged. */
const runSearch = jest.fn(async (..._a: unknown[]) => [] as unknown[])
const features = { servicePlans: false, projectTools: false }
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'viewer-1' }, profile: { org_id: 'org-1', role: 'admin' } }) }))
jest.mock('@/lib/global-search', () => ({ cleanQuery: (q: string | null) => (q ?? '').trim(), hrefForHit: () => '/x', runSearch: (...a: unknown[]) => runSearch(...a) }))
jest.mock('@/lib/global-search-server', () => ({ searchGroupsForCaller: async () => [{ kinds: ['job'], owner: null }] }))
jest.mock('@/lib/threads/search', () => ({ searchMessages: async () => [] }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/customer-file/redirects', () => ({ customerFileDefaultFor: () => null }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: async () => ({ id: 'org-1', features }) }))
const org = { hasCustomFields: false }
const hasCustomFieldsProbe = jest.fn(async () => org.hasCustomFields)
jest.mock('@/lib/global-search-details', () => ({ orgHasActiveCustomFields: () => hasCustomFieldsProbe() }))
const detailsViewer = { userId: 'viewer-1', orgId: 'org-1' }
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async () => detailsViewer }))
import { GET } from '@/app/api/search/route'

const call = () => GET({ nextUrl: new URL('http://x/api/search?q=sprinkler') } as never)

beforeEach(() => {
  runSearch.mockClear()
  hasCustomFieldsProbe.mockClear()
  org.hasCustomFields = false
})

test('a company without service plans / project tools gets no viewer id (no keyword leg)', async () => {
  features.servicePlans = false
  features.projectTools = false
  await call()
  expect(runSearch.mock.calls[0][5]).toBeUndefined()
  // ARX today: no keyword search and no custom fields = no details leg either, so Cmd-K is exactly as before.
  expect(runSearch.mock.calls[0][7]).toBeUndefined()
})

test('custom fields alone turn on the details leg (custom field values, property notes) but not the work keyword leg', async () => {
  features.servicePlans = false
  features.projectTools = false
  org.hasCustomFields = true
  await call()
  expect(runSearch.mock.calls[0][5]).toBeUndefined()
  expect(runSearch.mock.calls[0][7]).toBe(detailsViewer)
})

test('service plans or project tools turn the keyword leg on', async () => {
  features.servicePlans = true
  await call()
  expect(runSearch.mock.calls[0][5]).toBe('viewer-1')
  expect(runSearch.mock.calls[0][7]).toBe(detailsViewer)
  // keyword search already turns the details leg on: the custom-field probe is not run
  expect(hasCustomFieldsProbe).not.toHaveBeenCalled()
  features.servicePlans = false
  features.projectTools = true
  await call()
  expect(runSearch.mock.calls[1][5]).toBe('viewer-1')
})
