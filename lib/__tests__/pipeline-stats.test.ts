/** @jest-environment node */
import { NextRequest } from 'next/server'

import { isDealTile, isLeadWhen, leadWhenRange } from '@/lib/pipeline-tiles'
import { tickerWindows } from '@/lib/ticker-windows'

const TZ = 'America/New_York'
const at = (iso: string) => { jest.useFakeTimers().setSystemTime(new Date(iso)) }
afterEach(() => jest.useRealTimers())

describe('Leads list filter windows = the tile windows (DST-safe, half open)', () => {
  it('an ordinary week: this week so far and the same weekdays last week', () => {
    at('2026-01-14T17:00:00Z')
    const w = tickerWindows(TZ)
    expect(leadWhenRange('new_week', w)).toEqual({ kind: 'created', from: '2026-01-11T05:00:00.000Z', to: '2026-01-15T05:00:00.000Z' })
    expect(leadWhenRange('appt_prev', w)).toEqual({ kind: 'appt', from: '2026-01-04T05:00:00.000Z', to: '2026-01-08T05:00:00.000Z' })
    expect(leadWhenRange('deal_week', w).kind).toBe('deal')
  })
  it('March: the week that holds the spring-forward starts at Sunday 00:00 EST, and last week ends on the same wall-clock Thursday', () => {
    at('2026-03-12T16:00:00Z') // Thu Mar 12 (EDT)
    const w = tickerWindows(TZ)
    expect(leadWhenRange('new_week', w)).toEqual({ kind: 'created', from: '2026-03-08T05:00:00.000Z', to: '2026-03-13T04:00:00.000Z' })
    // Thu Mar 5 end of day is still EST (05:00Z): the previous window is not shifted by the clock change
    expect(leadWhenRange('new_prev', w)).toEqual({ kind: 'created', from: '2026-03-01T05:00:00.000Z', to: '2026-03-06T05:00:00.000Z' })
  })
  it('November: the week that holds the fall-back', () => {
    at('2026-11-05T16:00:00Z') // Thu Nov 5 (EST)
    const w = tickerWindows(TZ)
    expect(leadWhenRange('new_week', w)).toEqual({ kind: 'created', from: '2026-11-01T04:00:00.000Z', to: '2026-11-06T05:00:00.000Z' })
    expect(leadWhenRange('new_prev', w)).toEqual({ kind: 'created', from: '2026-10-25T04:00:00.000Z', to: '2026-10-30T04:00:00.000Z' })
  })
  it('only known keys pass', () => {
    expect(isLeadWhen('new_week')).toBe(true)
    expect(isLeadWhen('x; drop table')).toBe(false)
    expect(isDealTile('waiting')).toBe(true)
    expect(isDealTile('new_week')).toBe(false)
  })
})

// ---- the stats route ----
const mockRequireAuthApi = jest.fn()
const mockRpc = jest.fn()
const mockScope = jest.fn()
jest.mock('@/lib/auth', () => ({ requireAuthApi: (...a: unknown[]) => mockRequireAuthApi(...a) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ rpc: (...a: unknown[]) => mockRpc(...a) }) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/pipeline-scope', () => ({ ...jest.requireActual('@/lib/pipeline-scope'), resolvePipelineScope: (...a: unknown[]) => mockScope(...a) }))

const baseScope = {
  orgId: 'org1', userId: 'u1', canViewLeads: true, canViewDeals: true, leadScope: 'all', insideIds: [], insideSalesScoped: false,
  inboundPerm: true, inboundAll: true, cat: null, stageTabs: true, dealMode: 'all',
}
const call = async (qs: string) => {
  const { GET } = await import('@/app/api/pipeline/stats/route')
  return GET(new NextRequest(`http://x/api/pipeline/stats?${qs}`))
}

describe('GET /api/pipeline/stats', () => {
  beforeEach(() => {
    at('2026-01-14T17:00:00Z')
    mockRequireAuthApi.mockReset().mockResolvedValue({ authUser: { id: 'u1' }, profile: { org_id: 'org1', role: 'admin' } })
    mockRpc.mockReset()
    mockScope.mockReset().mockResolvedValue(baseScope)
  })
  it('401 without a session, 400 for an unknown view or tile', async () => {
    mockRequireAuthApi.mockRejectedValueOnce(new Error('no'))
    expect((await call('view=leads')).status).toBe(401)
    expect((await call('view=money')).status).toBe(400)
    expect((await call('view=deals&tile=bogus')).status).toBe(400)
    expect((await call('view=leads&tile=waiting')).status).toBe(400)
    expect(mockRpc).not.toHaveBeenCalled()
  })
  it('403 when the person cannot open that list (same gates as the list routes)', async () => {
    mockScope.mockResolvedValue({ ...baseScope, canViewDeals: false })
    expect((await call('view=deals')).status).toBe(403)
    mockScope.mockResolvedValue({ ...baseScope, canViewLeads: false })
    expect((await call('view=leads')).status).toBe(403)
    expect(mockRpc).not.toHaveBeenCalled()
  })
  it('leads: ONE aggregate call with the scope and the company week; rows come back as a tile map', async () => {
    mockScope.mockResolvedValue({ ...baseScope, leadScope: 'inside', insideIds: ['l1'], cat: ['roof'], dealMode: 'team' })
    mockRpc.mockResolvedValue({ data: [{ tile: 'new_week', n: '4' }, { tile: 'not_contacted', n: 9 }], error: null })
    const res = await call('view=leads')
    const body = await res.json()
    expect(body.stats).toEqual({ new_week: 4, not_contacted: 9 })
    expect(mockRpc).toHaveBeenCalledTimes(1)
    expect(mockRpc).toHaveBeenCalledWith('pipeline_lead_stats', {
      p_org: 'org1', p_user: 'u1', p_deal_mode: 'team', p_cat: ['roof'], p_lead_scope: 'inside', p_inside_ids: ['l1'], p_inbound_perm: true, p_inbound_all: true,
      p_stage_tabs: true, p_w0: '2026-01-11T05:00:00.000Z', p_w1: '2026-01-15T05:00:00.000Z', p_p0: '2026-01-04T05:00:00.000Z', p_p1: '2026-01-08T05:00:00.000Z',
    })
  })
  it('deals: one aggregate call; a tile returns its ids (paged) and the count is the ids', async () => {
    mockRpc.mockResolvedValueOnce({ data: [{ tile: 'waiting', n: 2 }], error: null })
    expect((await (await call('view=deals')).json()).stats).toEqual({ waiting: 2 })
    expect(mockRpc.mock.calls[0][0]).toBe('pipeline_deal_stats')
    const page = Array.from({ length: 1000 }, (_, i) => `d${i}`)
    const range = jest.fn().mockResolvedValueOnce({ data: page, error: null }).mockResolvedValueOnce({ data: ['d1000', { pipeline_deal_tile_ids: 'd1001' }], error: null })
    mockRpc.mockReturnValue({ range })
    const body = await (await call('view=deals&tile=waiting')).json()
    expect(body.ids).toHaveLength(1002)
    expect(mockRpc).toHaveBeenLastCalledWith('pipeline_deal_tile_ids', expect.objectContaining({ p_tile: 'waiting', p_deal_mode: 'all', p_cat: null }))
    expect(range).toHaveBeenCalledWith(0, 999)
    expect(range).toHaveBeenCalledWith(1000, 1999)
  })
  it('a failed read (migration not applied) is null: dashes, never a false 0', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'function does not exist' } })
    const body = await (await call('view=leads')).json()
    expect(body.stats).toBeNull()
    mockRpc.mockReturnValueOnce({ range: async () => ({ data: null, error: { message: 'x' } }) })
    expect((await (await call('view=deals&tile=waiting')).json()).ids).toBeNull()
  })
})
