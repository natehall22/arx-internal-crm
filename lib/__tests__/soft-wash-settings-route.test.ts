/** @jest-environment node */
/**
 * PATCH /api/admin/soft-wash: picking / changing the sub moves upcoming soft wash visits (on no crew; the previous sub's only when the
 * owner said so), and a failed move is reported (assignFailed) instead of a plain "Saved". The writers are stubbed at their own doors.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-a'
const A = '22222222-2222-4222-8222-222222222222'
const B = '33333333-3333-4333-8333-333333333333'
let fake: ReturnType<typeof createFakeDb>

jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: { id: 'owner-1', org_id: 'org-a', role: 'owner' } }) }))
jest.mock('@/lib/super-admin', () => ({ isSuperAdmin: () => true }))
jest.mock('@/lib/online-payments/access', () => ({ crossSiteWrite: () => false }))
jest.mock('@/lib/org-crew-list', () => ({ loadSubCrews: async () => [{ id: '22222222-2222-4222-8222-222222222222', name: 'Sub A' }, { id: '33333333-3333-4333-8333-333333333333', name: 'Sub B' }] }))
jest.mock('@/lib/quotes/recurring', () => ({ templateOfferedOnQuote: () => true }))
jest.mock('@/lib/service-plans-db', () => ({ loadTemplates: async () => ({ templates: [] }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => fake.client }))
jest.mock('@/lib/org-settings', () => ({
  mergeOrgSettings: async (_a: unknown, orgId: string, set: Record<string, unknown>) => {
    const org = fake.tables.orgs.find((o) => o.id === orgId)!
    const settings = org.settings as { softWash: Record<string, unknown> }
    settings.softWash = { ...settings.softWash, ...set }
    return { error: null }
  },
}))
const moves: Array<{ to: string; from: string | null }> = []
let failMove = false
jest.mock('@/lib/soft-wash-db', () => ({
  loadUpcomingSoftWashVisits: async () => [],
  moveUpcomingSoftWashVisits: async (_a: unknown, _o: string, to: string, _u: string, from: string | null) => {
    if (failMove) throw new Error('db down')
    moves.push({ to, from })
    return from === null ? 2 : 3
  },
}))

// eslint-disable-next-line import/first
import { PATCH } from '@/app/api/admin/soft-wash/route'

const patch = async (body: unknown): Promise<Response> => (await PATCH(new Request('http://localhost/api/admin/soft-wash', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })))!

beforeEach(() => {
  fake = createFakeDb({ orgs: [{ id: ORG, settings: { softWash: { subId: A } } }] })
  moves.length = 0
  failMove = false
})

describe('soft wash setup: changing the sub', () => {
  it('A → B without the owner saying yes: only washes on no crew move; A keeps its own', async () => {
    const res = await patch({ softWash: { subId: B } })
    expect(await res.json()).toMatchObject({ ok: true, assigned: 2, assignFailed: false })
    expect(moves).toEqual([{ to: B, from: null }])
  })

  it('A → B with moveFromPrevious: A\u2019s upcoming washes move to B too', async () => {
    const res = await patch({ softWash: { subId: B }, moveFromPrevious: true })
    expect(await res.json()).toMatchObject({ ok: true, assigned: 5, assignFailed: false })
    expect(moves).toEqual([{ to: B, from: null }, { to: B, from: A }])
  })

  it('the move fails: the sub is saved, the answer says assignFailed (never a plain Saved)', async () => {
    failMove = true
    const res = await patch({ softWash: { subId: B }, moveFromPrevious: true })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, assigned: null, assignFailed: true })
    expect((fake.tables.orgs[0].settings as { softWash: { subId: string } }).softWash.subId).toBe(B)
  })

  it('a save that does not touch the sub moves nothing', async () => {
    const res = await patch({ softWash: { maxPerDay: 4 } })
    expect(await res.json()).toMatchObject({ ok: true, assigned: null, assignFailed: false })
    expect(moves).toEqual([])
  })
})
