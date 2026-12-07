/** @jest-environment node */
/**
 * PATCH /api/admin/payroll/self-generated now also carries setter / closer, so it needs every gate its home route
 * (PATCH /api/opportunities/[id]) has: role, work-category scope (404), rep access (404).
 */
import { NextRequest } from 'next/server'

const mockSave = jest.fn()
const mockHidden = jest.fn()
const mockRep = jest.fn()
const mockPayrollAdmin = jest.fn()
let mockOpp: unknown = { id: 'O1', setter_user_id: 's', owner_user_id: 'c', lead_id: null }
const profile = { id: 'u1', org_id: 'org', role: 'operations', is_super_admin: false }

jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile, authUser: { id: 'u1' } }) }))
jest.mock('@/lib/payroll-admin-api', () => ({ payrollAdminAllowed: (...a: unknown[]) => mockPayrollAdmin(...a) }))
jest.mock('@/lib/category-scope', () => ({ dealHiddenFrom: (...a: unknown[]) => mockHidden(...a) }))
jest.mock('@/lib/deal-scope', () => ({ canRepAccessOpportunity: (...a: unknown[]) => mockRep(...a) }))
jest.mock('@/lib/deal-sale-credit', () => ({ saveDealSaleCredit: (...a: unknown[]) => mockSave(...a) }))
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => {
    const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: mockOpp }) }
    return { from: () => q }
  },
}))

import { PATCH } from '@/app/api/admin/payroll/self-generated/route'

const call = (body: unknown) => PATCH(new NextRequest('http://x/api/admin/payroll/self-generated', { method: 'PATCH', body: JSON.stringify(body) }))

beforeEach(() => {
  jest.clearAllMocks()
  mockPayrollAdmin.mockResolvedValue(true)
  mockHidden.mockResolvedValue(false)
  mockRep.mockResolvedValue(true)
  mockOpp = { id: 'O1', setter_user_id: 's', owner_user_id: 'c', lead_id: null }
  mockSave.mockResolvedValue({ ok: true, changed: { isSelfGenerated: false }, credit: { closerUserId: 'c', setterUserId: 's', isSelfGenerated: false }, locked: false })
})

describe('self-generated route gates', () => {
  it('a category-limited user gets 404 on an out-of-category deal, and nothing is written', async () => {
    mockHidden.mockResolvedValue(true)
    const res = await call({ opportunity_id: 'O1', is_self_generated: false })
    expect(res.status).toBe(404)
    expect(mockHidden).toHaveBeenCalledWith(expect.anything(), profile, 'O1')
    expect(mockSave).not.toHaveBeenCalled()
  })
  it('a deal this role may not reach (rep access) is 404 too', async () => {
    mockRep.mockResolvedValue(false)
    expect((await call({ opportunity_id: 'O1', is_self_generated: false })).status).toBe(404)
    expect(mockSave).not.toHaveBeenCalled()
  })
  it('a deal that does not exist in the org is 404', async () => {
    mockOpp = null
    expect((await call({ opportunity_id: 'O1', is_self_generated: false })).status).toBe(404)
    expect(mockSave).not.toHaveBeenCalled()
  })
  it('the role gate still applies', async () => {
    mockPayrollAdmin.mockResolvedValue(false)
    expect((await call({ opportunity_id: 'O1', is_self_generated: false })).status).toBe(403)
  })
  it('an allowed deal goes to the one writer with setter, closer, flag and reason together', async () => {
    const res = await call({ opportunity_id: 'O1', is_self_generated: false, setter_user_id: null, owner_user_id: 'c', reason: 'why' })
    expect(res.status).toBe(200)
    expect(mockSave).toHaveBeenCalledTimes(1)
    expect(mockSave.mock.calls[0][1]).toMatchObject({ orgId: 'org', opportunityId: 'O1', next: { isSelfGenerated: false, setterUserId: null, closerUserId: 'c' }, reason: 'why' })
  })
  it('rejects a body with nothing to change, and a non-boolean flag', async () => {
    expect((await call({ opportunity_id: 'O1' })).status).toBe(400)
    expect((await call({ opportunity_id: 'O1', is_self_generated: 'yes' })).status).toBe(400)
  })
})
