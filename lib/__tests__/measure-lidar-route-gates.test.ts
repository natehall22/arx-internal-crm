/** @jest-environment node */
const ingest = jest.fn()
let barred = false
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: { id: 'u', org_id: 'org', role: 'sales_rep' }, authUser: { id: 'u' } }) }))
jest.mock('@/lib/org-features-server', () => ({ orgFeatureOffResponse: async () => null }))
jest.mock('@/lib/category-scope', () => ({ dealHiddenFrom: async () => false, jobHiddenFrom: async () => false }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => barred }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
jest.mock('@/lib/exterior-measure-api', () => ({
  resolveOpportunityMeasureContext: async () => ({ orgId: 'org', opportunityId: 'opp', jobId: null }),
  loadExteriorMeasure: async () => ({ report: null, elevations: [], photos: [] }),
}))
jest.mock('@/lib/lidar-measure-ingest', () => ({
  ingestLidarPayload: (...a: unknown[]) => ingest(...a),
  ingestWroteSomething: (r: { created: unknown[]; updated: unknown[]; held: Array<{ stored: boolean }> }) => r.created.length + r.updated.length + r.held.filter((h) => h.stored).length > 0,
}))

import { POST } from '@/app/api/opportunities/[id]/measure/lidar/route'

const post = () => POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ elevations: [{ elevation_name: 'Front', wall_width_ft: 10 }] }) }) as never, { params: { id: 'opp' } })

describe('opportunity lidar upload', () => {
  beforeEach(() => { barred = false; ingest.mockReset() })

  it('refuses setter / inside-sales / field roles, and lets a sales rep upload', async () => {
    barred = true
    expect((await post()).status).toBe(403)
    expect(ingest).not.toHaveBeenCalled()
    barred = false
    ingest.mockResolvedValue({ reportId: 'r', elevationIds: ['e'], created: ['e'], updated: [], held: [], skipped: 0 })
    const ok = await post()
    expect(ok.status).toBe(200)
  })

  it('answers 409 with a plain message when nothing at all was written', async () => {
    ingest.mockResolvedValue({ reportId: 'r', elevationIds: [], created: [], updated: [], held: [{ kind: 'wall', elevationId: 'e', name: 'Front', reason: 'has_values', stored: false, values: {} }], skipped: 0 })
    const res = await post()
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/nothing was written/i)
  })

  it('a scan whose walls are all held and stored is a success the phone can report', async () => {
    ingest.mockResolvedValue({ reportId: 'r', elevationIds: ['e'], created: [], updated: [], held: [{ kind: 'wall', elevationId: 'e', name: 'Front', reason: 'has_values', stored: true, values: {} }], skipped: 0 })
    const res = await post()
    expect(res.status).toBe(200)
    expect((await res.json()).held).toHaveLength(1)
  })
})
