/**
 * @jest-environment node
 *
 * Same-day undo and plain errors on the comp plan routes (review 2026-12-07): the routes pick the audited SQL function
 * (cancel vs end vs undo a rate change) and say plainly when the database update is not in yet.
 */
jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ status: init?.status ?? 200, json: async () => body }),
  },
}))
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn() }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: jest.fn() }))
jest.mock('@/lib/payroll-admin-api', () => ({ payrollAdminAllowed: jest.fn(async () => true) }))
jest.mock('@/lib/project-tools/org-today', () => ({ orgTodayYmd: jest.fn(async () => '2026-12-07') }))

import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { DELETE as dataDELETE } from '@/app/api/admin/data/route'
import { DELETE as overlayDELETE, POST as overlayPOST } from '@/app/api/admin/comp-plan-overlays/route'

const mockAuth = requireAuthApi as jest.MockedFunction<typeof requireAuthApi>
const mockClient = createServiceClient as jest.MockedFunction<typeof createServiceClient>

function client(opts: { row?: Record<string, unknown> | null; rpcError?: { message: string; code?: string } | null }) {
  const rpc = jest.fn().mockResolvedValue({ data: 'x', error: opts.rpcError ?? null })
  const from = jest.fn(() => {
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'in', 'lte', 'order', 'limit', 'update']) chain[m] = jest.fn(() => chain)
    chain.maybeSingle = jest.fn(async () => ({ data: opts.row ?? null, error: null }))
    chain.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res)
    return chain
  })
  return { c: { from, rpc } as never, rpc }
}

const req = (url: string, body: Record<string, unknown>) => ({ url, json: async () => body }) as never

beforeEach(() => {
  jest.clearAllMocks()
  mockAuth.mockResolvedValue({ authUser: { id: 'admin-1' }, profile: { id: 'admin-1', org_id: 'org-1', role: 'admin' } } as never)
})

describe('DELETE /api/admin/data?resource=user_comp_plan', () => {
  const url = 'http://x/api/admin/data?resource=user_comp_plan&id=a1'

  it('undo of a plan that starts today goes to the cancel function (it checks "made today" and settled pay)', async () => {
    const { c, rpc } = client({ row: { id: 'a1', effective_from: '2026-12-07', effective_to: null } })
    mockClient.mockReturnValue(c)
    const res = await dataDELETE(req(url, { undo: true, change_reason: 'wrong person' }))
    expect(res.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('cancel_scheduled_primary_comp_plan', expect.objectContaining({ p_org_id: 'org-1', p_assignment_id: 'a1', p_change_reason: 'wrong person' }))
  })

  it('without undo, a plan that started today is ENDED (audited), not cancelled', async () => {
    const { c, rpc } = client({ row: { id: 'a1', effective_from: '2026-12-07', effective_to: null } })
    mockClient.mockReturnValue(c)
    await dataDELETE(req(url, { change_reason: 'left', effective_to: '2026-12-07' }))
    expect(rpc).toHaveBeenCalledWith('end_primary_comp_plan', expect.objectContaining({ p_effective_to: '2026-12-07' }))
  })

  it('undo on the old database says it needs the update', async () => {
    const { c } = client({ row: { id: 'a1', effective_from: '2026-12-07', effective_to: null }, rpcError: { message: 'future primary comp-plan assignment not found' } })
    mockClient.mockReturnValue(c)
    const res = await dataDELETE(req(url, { undo: true, change_reason: 'x' }))
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('needs_migration')
  })

  it('undo needs a reason', async () => {
    const { c, rpc } = client({ row: { id: 'a1', effective_from: '2026-12-07', effective_to: null } })
    mockClient.mockReturnValue(c)
    expect((await dataDELETE(req(url, { undo: true, change_reason: ' ' }))).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('/api/admin/comp-plan-overlays', () => {
  it('DELETE { version_id } undoes a team override rate change through its audited function', async () => {
    const { c, rpc } = client({})
    mockClient.mockReturnValue(c)
    const res = await overlayDELETE(req('http://x', { version_id: 'v1', change_reason: 'typo' }))
    expect(res.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('cancel_management_overlay_version', { p_org_id: 'org-1', p_version_id: 'v1', p_created_by_user_id: 'admin-1', p_change_reason: 'typo' })
  })

  it('DELETE { version_id } on the old database says it needs the update', async () => {
    const { c } = client({ rpcError: { message: 'Could not find the function public.cancel_management_overlay_version', code: 'PGRST202' } })
    mockClient.mockReturnValue(c)
    const res = await overlayDELETE(req('http://x', { version_id: 'v1', change_reason: 'typo' }))
    expect(res.status).toBe(409)
  })

  const body = { user_id: 'u1', comp_plan_id: 'p1', lane: 'closer', effective_from: '2026-12-07', change_reason: 'x', override_percent: 1 }
  it('POST on a primary plan before the update: "needs a database update"', async () => {
    const { c } = client({ row: { base_percentage: 7, plan_purpose: 'primary' }, rpcError: { message: 'active management overlay plan not found' } })
    mockClient.mockReturnValue(c)
    const res = await overlayPOST(req('http://x', body))
    expect(res.status).toBe(409)
  })

  it('POST refused for a turned-off plan says so (not "needs an update")', async () => {
    const { c } = client({ row: { base_percentage: 1, plan_purpose: 'management_overlay' }, rpcError: { message: 'active management overlay plan not found' } })
    mockClient.mockReturnValue(c)
    const res = await overlayPOST(req('http://x', body))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/turned off/)
  })

  it('POST racing another change gets a plain message, not the constraint text', async () => {
    const { c } = client({ row: { base_percentage: 1, plan_purpose: 'management_overlay' }, rpcError: { message: 'conflicting key value violates exclusion constraint "user_management_overlay_no_overlap"', code: '23P01' } })
    mockClient.mockReturnValue(c)
    const res = await overlayPOST(req('http://x', body))
    expect((await res.json()).error).toBe('Someone just changed this person’s plan. Refresh and try again.')
  })
})
