/**
 * The deal page's banner for an approval with no job: open the approved quote, never the job board.
 * The page is called and its element tree read; nothing is rendered.
 * @jest-environment node
 */
let mockRows: Record<string, unknown[]> = {}
let mockRole = 'admin'
let mockJobError = false
let mockProfileId = 'lawn_landscape'
let mockFeatures: Record<string, boolean> = {}
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const rows = mockRows[table] ?? []
      const chain: unknown = new Proxy({}, {
        get(_t, key: string) {
          if (key === 'maybeSingle' || key === 'single') return async () => ({ data: rows[0] ?? null, error: null })
          if (key === 'then') return (res: (v: unknown) => unknown) => Promise.resolve(table === 'production_jobs' && mockJobError ? { data: null, error: { message: 'down' } } : { data: rows, error: null, count: rows.length }).then(res)
          return () => chain
        },
      })
      return chain
    },
    rpc: async () => ({ data: null, error: null }),
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }), list: async () => ({ data: [], error: null }) }) },
  }),
}))
jest.mock('@/lib/auth', () => ({ requireAuth: async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'o', role: mockRole, full_name: 'A' } }) }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn(), unstable_noStore: jest.fn(), unstable_cache: (f: unknown) => f }))
jest.mock('@/lib/org-profile', () => {
  const actual = jest.requireActual('@/lib/org-profile')
  return { ...actual, loadOrgProfile: async () => actual.resolveOrgProfile(mockProfileId === 'roofing' ? {} : { profile: { id: mockProfileId } }) }
})
jest.mock('@/lib/org-features-server', () => {
  const actual = jest.requireActual('@/lib/org-features-server')
  return { ...actual, getOrgFeatures: async (o: string) => ({ ...(await actual.getOrgFeatures(o)), ...mockFeatures }) }
})

import OpportunityView from '@/app/opportunities/[id]/OpportunityView'

function hrefs(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => hrefs(n, out))
  else if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props: Record<string, unknown> }).props
    if (typeof props.href === 'string') out.push(props.href)
    Object.values(props).forEach((v) => hrefs(v, out))
  }
  return out
}
const page = async () => hrefs(await OpportunityView({ params: { id: 'd1' }, searchParams: {}, embedded: true } as never))

beforeEach(() => {
  mockFeatures = {}
  mockRole = 'admin'
  mockJobError = false
  mockProfileId = 'lawn_landscape'
  mockRows = {
    opportunities: [{ id: 'd1', org_id: 'o', status: 'won', address_text: '1 Oak St', inspection_outcome: 'x' }],
    proposals: [{ id: 'p1', status: 'accepted', total: 500, accepted_at: '2026-01-01' }],
  }
})

it('no job: opens the approved quote', async () => {
  const links = await page()
  expect(links).toContain('/proposals/p1')
  expect(links).not.toContain('/ops')
})
it('with a job: the job board, as before', async () => {
  mockRows.production_jobs = [{ id: 'j1' }]
  expect(await page()).toContain('/ops')
})
it('ARX: unchanged', async () => {
  mockProfileId = 'roofing'
  expect(await page()).toContain('/ops')
})
it('a failed job read is not "no job": the old step stays', async () => {
  mockJobError = true
  const links = await page()
  expect(links).toContain('/ops')
})
it.each(['lawn_landscape', 'roofing'])('inside sales on a won deal (%s): no link to the board or a quote', async (profileId) => {
  mockRole = 'inside_sales'
  mockRows.opportunities = [{ ...(mockRows.opportunities[0] as object), owner_user_id: 'u1' }]
  mockProfileId = profileId
  const links = await page()
  expect(links).not.toContain('/ops')
  expect(links).not.toContain('/proposals/p1')
})

describe('a quote not approved yet', () => {
  const words = (node: unknown): string => (typeof node === 'string' ? node : Array.isArray(node) ? node.map(words).join(' ') : node && typeof node === 'object' && 'props' in node ? Object.values((node as { props: object }).props).map(words).join(' ') : '')
  const text = async () => words(await OpportunityView({ params: { id: 'd1' }, searchParams: {}, embedded: true } as never))
  const withQuotes = (proposals: unknown[]) => { mockRows.opportunities = [{ ...(mockRows.opportunities[0] as object), status: 'open' }]; mockRows.proposals = proposals; mockFeatures = { quoteApproval: true, canvassing: false } }
  it('a draft says send it; one the customer has says awaiting approval, and opens that one', async () => {
    withQuotes([{ id: 'p1', status: 'draft', total: 500 }])
    expect(await text()).toContain('Send the quote for approval')
    withQuotes([{ id: 'p2', status: 'draft', total: 500 }, { id: 'p1', status: 'sent', total: 500 }])
    const sent = await text()
    expect(sent).toContain('Quote awaiting approval')
    expect(sent).not.toContain('Send the quote for approval')
    expect(await page()).toContain('/proposals/p1')
  })
})
