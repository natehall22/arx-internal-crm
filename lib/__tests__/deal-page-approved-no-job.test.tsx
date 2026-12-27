/**
 * The deal page's banner for an approval with no job: open the approved quote, never the job board.
 * The page is called and its element tree read; nothing is rendered.
 * @jest-environment node
 */
let mockRows: Record<string, unknown[]> = {}
let mockBarred = false
let mockProfileId = 'lawn_landscape'
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const rows = mockRows[table] ?? []
      const chain: unknown = new Proxy({}, {
        get(_t, key: string) {
          if (key === 'maybeSingle' || key === 'single') return async () => ({ data: rows[0] ?? null, error: null })
          if (key === 'then') return (res: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(res)
          return () => chain
        },
      })
      return chain
    },
    rpc: async () => ({ data: null, error: null }),
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }), list: async () => ({ data: [], error: null }) }) },
  }),
}))
jest.mock('@/lib/auth', () => ({ requireAuth: async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'o', role: 'admin', full_name: 'A' } }) }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn(), unstable_noStore: jest.fn(), unstable_cache: (f: unknown) => f }))
jest.mock('@/lib/sales-doc-access', () => ({ ...jest.requireActual('@/lib/sales-doc-access'), resolveSalesDocAccessBarred: async () => mockBarred }))
jest.mock('@/lib/org-profile', () => {
  const actual = jest.requireActual('@/lib/org-profile')
  return { ...actual, loadOrgProfile: async () => actual.resolveOrgProfile(mockProfileId === 'roofing' ? {} : { profile: { id: mockProfileId } }) }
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
const page = async () => hrefs(await OpportunityView({ params: { id: 'd1' }, searchParams: {} } as never))

beforeEach(() => {
  mockBarred = false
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
it('no pricing access: neither the board nor a button', async () => {
  mockBarred = true
  const links = await page()
  expect(links).not.toContain('/ops')
  expect(links.filter((h) => h === '/proposals/p1').length).toBeLessThanOrEqual(1) // the quote list row only
})
