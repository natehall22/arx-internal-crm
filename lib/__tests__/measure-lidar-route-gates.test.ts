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
  exteriorMeasureErrorStatus: (e: { status?: number }) => e?.status ?? 500,
}))
jest.mock('@/lib/lidar-measure-ingest', () => ({
  ...jest.requireActual('@/lib/lidar-measure-ingest'),
  ingestLidarPayload: (...a: unknown[]) => ingest(...a),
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
    ingest.mockResolvedValue({ reportId: 'r', elevationIds: ['e'], created: ['e'], updated: [], needsConfirm: null, keptOld: [], replaced: [], skipped: 0 })
    const ok = await post()
    expect(ok.status).toBe(200)
  })

  it('answers 409 needs_confirm with the wall names only when the rep has to decide', async () => {
    ingest.mockResolvedValue({ reportId: 'r', elevationIds: [], created: [], updated: [], needsConfirm: ['Front'], keptOld: [], replaced: [], skipped: 0 })
    const res = await post()
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'needs_confirm', affected: ['Front'] })
  })

  it('passes confirmReplace through and names the rep; a conflict from a racing scan is a 409', async () => {
    ingest.mockRejectedValue(Object.assign(new Error('changed'), { status: 409 }))
    const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ confirmReplace: true, elevations: [{ elevation_name: 'Front', wall_width_ft: 10 }] }) }) as never, { params: { id: 'opp' } })
    expect(res.status).toBe(409)
    expect(ingest.mock.calls[0][1].payload.confirmReplace).toBe(true)
    expect(ingest.mock.calls[0][1]).toHaveProperty('userName')
  })

  it('Keep old with nothing else to write is a success; a scan of empty walls is a 400', async () => {
    ingest.mockResolvedValue({ reportId: 'r', elevationIds: [], created: [], updated: [], needsConfirm: null, keptOld: ['Front'], replaced: [], skipped: 0 })
    expect((await post()).status).toBe(200)
    ingest.mockResolvedValue({ reportId: '', elevationIds: [], created: [], updated: [], needsConfirm: null, keptOld: [], replaced: [], skipped: 1 })
    expect((await post()).status).toBe(400)
  })
})
