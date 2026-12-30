/** @jest-environment node */
// Who reads a badge's note: the person it was given to and the people who run Sisu. Colleagues get the badge, not the note.
import { GET } from '@/app/api/sisu/badges/route'

const ME = '11111111-1111-1111-1111-111111111111'
const PEER = '22222222-2222-2222-2222-222222222222'
let caller = { id: ME, role: 'setter' }
const eqs: string[] = []
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: caller.id }, profile: { id: caller.id, org_id: 'org-1', role: caller.role } }) }))
jest.mock('@/lib/org-features-server', () => ({ orgFeatureOffResponse: async () => null }))
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (k: string, v: string) => { eqs.push(`${table}.${k}=${v}`); return q },
        single: async () => ({ data: { org_id: 'org-1' } }),
        order: async () => ({ data: [{ id: 'ub1', badge_id: 'b1', awarded_at: '2026-12-01T00:00:00Z', awarded_by: 'boss', note: 'Great week', incentive_badges: { name: 'First sale' } }], error: null }),
      }
      return q
    },
  }),
}))

const read = async (userId: string) => (await (await GET({ nextUrl: new URL(`https://x.test/api/sisu/badges?userId=${userId}`) } as never)).json()).badges[0]

describe('GET /api/sisu/badges', () => {
  it('never sends who awarded it, only that a person did; reads this company only', async () => {
    caller = { id: ME, role: 'setter' }
    const b = await read(ME)
    expect(b).toMatchObject({ by_hand: true, note: 'Great week' })
    expect(b).not.toHaveProperty('awarded_by')
    expect(eqs).toContain('user_badges.org_id=org-1')
  })
  it('a colleague gets no note; a manager does', async () => {
    caller = { id: ME, role: 'setter' }
    expect((await read(PEER)).note).toBeNull()
    caller = { id: ME, role: 'sales_manager' }
    expect((await read(PEER)).note).toBe('Great week')
  })
})
