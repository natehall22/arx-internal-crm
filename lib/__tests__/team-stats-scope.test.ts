/** @jest-environment node */
/**
 * /api/dashboard/team-stats honours a picked Team / Region / National scope only for people who see the Team
 * scoreboard (owners/admins, sales and regional managers, anyone on a team) or who use Sisu (incentives on). A crew
 * lead or field tech asking for ?scope=national gets their own default scope instead (review finding, 2026-12-16).
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let profile: Record<string, unknown> = {}
let incentivesOn = false
const scopes: unknown[] = []
jest.mock('@/lib/auth', () => ({ requireAuthApi: jest.fn(async () => ({ authUser: { id: profile.id }, profile })) }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: jest.fn(async () => incentivesOn) }))
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/reporting/rankings', () => ({
  rankReps: jest.fn(async (_c: unknown, a: { scope: unknown }) => {
    scopes.push(a.scope)
    return { scope: a.scope ?? 'team', start: '', end: '', setters: [], closers: [], sitOpportunities: 0, saleOpportunities: 0 }
  }),
  teamScoreboard: () => ({ teamMemberStats: [], setterStats: [], closerStats: [], distinctDealCounts: {} }),
}))

import { GET } from '@/app/api/dashboard/team-stats/route'

const req = (path: string) => {
  const r = new Request(`https://crm.example${path}`) as Request & { nextUrl: URL }
  r.nextUrl = new URL(r.url)
  return r as never
}

async function pickedScope(p: Record<string, unknown>, on: boolean): Promise<unknown> {
  profile = { org_id: 'org-a', ...p }
  incentivesOn = on
  db = createFakeDb({ orgs: [{ id: 'org-a', timezone: null }] })
  scopes.length = 0
  const res = await GET(req('/api/dashboard/team-stats?scope=national'))
  expect(res.status).toBe(200)
  return scopes[0]
}

describe('team-stats ?scope=', () => {
  it('a field tech or crew lead (no team, Sisu off) gets their default, not the company', async () => {
    expect(await pickedScope({ id: 'ft', role: 'field_tech', team_id: null }, false)).toBeNull()
    expect(await pickedScope({ id: 'ops', role: 'operations', team_id: null }, false)).toBeNull()
  })
  it('people who see the scoreboard may pick a scope', async () => {
    expect(await pickedScope({ id: 'ad', role: 'admin', team_id: null }, false)).toBe('national')
    expect(await pickedScope({ id: 'sm', role: 'sales_manager', team_id: null }, false)).toBe('national')
    expect(await pickedScope({ id: 'r', role: 'sales_rep', team_id: 't1' }, false)).toBe('national')
  })
  it('with Sisu on, every rep may pick (the owner approved National for reps)', async () => {
    expect(await pickedScope({ id: 'ft', role: 'canvasser', team_id: null }, true)).toBe('national')
  })
})
