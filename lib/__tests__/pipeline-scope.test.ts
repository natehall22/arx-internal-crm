/** @jest-environment node */
const mockEffective = jest.fn()
const mockInside = jest.fn()
const mockCategory = jest.fn()
jest.mock('@/lib/effective-permissions', () => ({
  ...jest.requireActual('@/lib/effective-permissions'),
  resolveEffectivePermissionNames: (...a: unknown[]) => mockEffective(...a),
}))
jest.mock('@/lib/pipeline-stage-db', () => ({
  ...jest.requireActual('@/lib/pipeline-stage-db'),
  isInsideSalesScoped: (...a: unknown[]) => mockInside(...a),
}))
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), resolveCategoryScope: (...a: unknown[]) => mockCategory(...a) }))

import { resolvePipelineScope } from '@/lib/pipeline-scope'

/** A fake admin whose opportunities reads return the given lead ids (assigned first, then the queue). */
function fakeAdmin(assigned: string[], queued: string[]) {
  let n = 0
  const chain = (rows: string[]): any => {
    const c: any = { select: () => c, eq: () => c, not: () => c, in: () => c, order: () => c, limit: async () => ({ data: rows.map((lead_id) => ({ lead_id })), error: null }) }
    return c
  }
  return { from: () => chain(n++ === 0 ? assigned : queued) } as never
}
const profile = (role: string, extra: Record<string, unknown> = {}) => ({ org_id: 'org1', role, custom_role_id: null, ...extra })
const perms = (names: string[], fullAccess = false) => mockEffective.mockResolvedValue({ fullAccess, permissionNames: new Set(names) })

beforeEach(() => {
  mockEffective.mockReset()
  mockInside.mockReset().mockResolvedValue(false)
  mockCategory.mockReset().mockResolvedValue({ limited: false })
})

describe('pipeline scope = what the two lists show', () => {
  it('owner / admin: everything, deal mode all, stage tabs on, no category limit', async () => {
    perms([], true)
    const s = await resolvePipelineScope(fakeAdmin([], []), 'u1', profile('admin', { is_super_admin: true }) as never)
    expect(s).toMatchObject({ canViewLeads: true, canViewDeals: true, leadScope: 'all', insideIds: [], inboundAll: true, cat: null, stageTabs: true, dealMode: 'all' })
  })
  it('a closer sees their own deals (self) and only the leads their role is allowed', async () => {
    perms(['leads:view', 'opportunities:view'])
    const s = await resolvePipelineScope(fakeAdmin([], []), 'u1', profile('closer') as never)
    expect(s.dealMode).toBe('self')
    expect(s.inboundAll).toBe(false)
    expect(s.canViewDeals).toBe(true)
  })
  it('a manager is team scoped', async () => {
    perms(['leads:view', 'opportunities:view'])
    expect((await resolvePipelineScope(fakeAdmin([], []), 'u1', profile('sales_manager') as never)).dealMode).toBe('team')
  })
  it('a setter sees only their own leads and no deals tab numbers without opportunities:view', async () => {
    perms(['leads:view'])
    const s = await resolvePipelineScope(fakeAdmin([], []), 'u1', profile('setter') as never)
    expect(s).toMatchObject({ leadScope: 'own', canViewLeads: true, canViewDeals: false, stageTabs: false })
  })
  it('nobody without a leads permission gets leads numbers', async () => {
    perms(['opportunities:view'])
    expect((await resolvePipelineScope(fakeAdmin([], []), 'u1', profile('closer') as never)).canViewLeads).toBe(false)
  })
  it('inside sales: own + assigned / queued leads (deduped), inbound by permission, no stage tabs', async () => {
    perms(['leads:view', 'leads:view_inbound', 'opportunities:view'])
    mockInside.mockResolvedValue(true)
    const s = await resolvePipelineScope(fakeAdmin(['a', 'b'], ['b', 'c']), 'u1', profile('sales_rep') as never)
    expect(s).toMatchObject({ leadScope: 'inside', inboundPerm: true, inboundAll: true, stageTabs: false })
    expect(s.insideIds.sort()).toEqual(['a', 'b', 'c'])
  })
  it('the work-category limit is passed through (an empty limit allows nothing, never everything)', async () => {
    perms(['leads:view', 'opportunities:view'])
    mockCategory.mockResolvedValue({ limited: true, allowed: new Set(['roof', '__none']) })
    expect((await resolvePipelineScope(fakeAdmin([], []), 'u1', profile('closer') as never)).cat).toEqual(['roof', '__none'])
    mockCategory.mockResolvedValue({ limited: true, allowed: new Set() })
    expect((await resolvePipelineScope(fakeAdmin([], []), 'u1', profile('closer') as never)).cat).toEqual([])
  })
})
