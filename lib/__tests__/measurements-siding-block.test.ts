/** @jest-environment node */
/** A siding scan with no customer/opportunity must not be saved into roof_measurements. */
const insert = jest.fn()
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: { id: 'u', org_id: 'org', role: 'admin' }, authUser: { id: 'u' } }) }))
jest.mock('@/lib/org-features-server', () => ({ orgFeatureOffResponse: async () => null }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
jest.mock('@/lib/category-scope', () => ({ dealHiddenFrom: async () => false, categoryScopeOf: () => null, filterProposalsToScope: async (_c: unknown, _o: unknown, _s: unknown, rows: unknown) => rows }))
jest.mock('@/lib/supabase/org-db', () => ({ firstForeignRef: async () => null }))
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: () => ({ insert: (row: unknown) => { insert(row); return { select: () => ({ single: async () => ({ data: { id: 'm1' }, error: null }) }) } } }),
  }),
}))

import { POST } from '@/app/api/measurements/route'

const post = (body: unknown) => POST(new Request('http://x/api/measurements', { method: 'POST', body: JSON.stringify(body) }) as never)

describe('POST /api/measurements siding guard', () => {
  beforeEach(() => insert.mockClear())

  it('refuses a siding scan with no opportunity, with a clear message, and saves nothing', async () => {
    const res = await post({ measurements: { scan_type: 'siding', address: '1 Main', total_squares: 10 } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/siding scan must be saved to a customer/i)
    expect(insert).not.toHaveBeenCalled()
  })

  it('still saves a roof measurement with no opportunity (the web roof tool sends no scan_type)', async () => {
    const res = await post({ measurements: { address: '1 Main', total_squares: 10 } })
    expect(res.status).toBe(200)
    expect(insert).toHaveBeenCalledTimes(1)
  })

  it('a roof scan from the phone is unaffected', async () => {
    const res = await post({ measurements: { scan_type: 'roof', address: '1 Main', total_squares: 10 } })
    expect(res.status).toBe(200)
  })
})
