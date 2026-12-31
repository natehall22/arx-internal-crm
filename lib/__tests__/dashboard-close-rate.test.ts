/** @jest-environment node */
/** The Dashboard's close rates are Team Coaching's: each sit matched to its own deal's sale over up to a year, never one period's sales over its sits. */
import { NextRequest } from 'next/server'
import { __forgetKeptForTests } from '@/lib/keep-for'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
let db: ReturnType<typeof createFakeDb>
let who: Row
let broken = ''
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: who, authUser: { id: who.id } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => {
  const client = db.client as unknown as { from: (t: string) => unknown }
  return { ...client, from: (t: string) => { if (t === broken) throw new Error('down'); return client.from(t) } }
} }))

import { GET as personal } from '@/app/api/dashboard/personal-stats/route'
import { GET as teamStats } from '@/app/api/dashboard/team-stats/route'
import { GET as coaching } from '@/app/api/coaching/trend/route'

const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString()
const person = (id: string, role: string): Row => ({ id, org_id: 'o1', role, team_id: 't1', region_id: null, full_name: id, active: true, show_in_reports: true, custom_role_id: null })
/** Ana sat 40, 8 signed; this week three more sales came with no sit saved, which read as 3 sales over 1 sit before. */
function seed() {
  const deals = Array.from({ length: 40 }, (_, i) => ({ id: `d${i}`, org_id: 'o1', owner_user_id: 'ana', setter_user_id: 'sid', lead_id: null, status: i % 5 ? 'open' : 'won', created_at: iso(20 + i), updated_at: iso(20 + i), inspection_outcome: i % 5 ? 'said_no' : 'sale', inspection_outcome_at: iso(20 + i) }))
  const sale = (id: string, deal: string, daysAgo: number) => ({ org_id: 'o1', contract_id: id, opportunity_id: deal, agreement_type: 'installation', amount: 1, signed_at: iso(daysAgo), closer_user_id: 'ana', setter_user_id: null })
  return createFakeDb({
    users: [person('boss', 'admin'), person('ana', 'rep'), person('sid', 'setter')], teams: [{ id: 't1', org_id: 'o1', region_id: null }],
    orgs: [{ id: 'o1', timezone: 'America/New_York', plan_entitlements: null, settings: { inspection_outcomes: [{ id: 'sale', active: true, counts_as_sit: true }, { id: 'said_no', active: true, counts_as_sit: true }] } }],
    opportunities: deals, rpt_sales: [...deals.filter((_, i) => i % 5 === 0).map((d, i) => sale(`c${i}`, d.id, 19 + i * 5)), ...[0, 1, 2].map((i) => sale(`n${i}`, `bare${i}`, 0.01))],
    scheduled_appointments: [], inspection_status_updates: [], canvass_knocks: [], leads: [], proposals: [], user_incentive_goals: [],
  })
}
const get = async (route: typeof personal, path: string) => (await route(new NextRequest(`https://crm.example/api/${path}`))).json()
beforeEach(() => { __forgetKeptForTests(); db = seed(); broken = ''; jest.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => jest.restoreAllMocks())

it.each([['ana', false], ['boss', true]])('%s: the tile, the scoreboard and Team Coaching show one rate, and what it rests on', async (id, all) => {
  who = [person('boss', 'admin'), person('ana', 'rep')].find((u) => u.id === id)!
  const mine = await get(personal, 'dashboard/personal-stats?timeframe=today')
  // The newest sits are still being decided and are left out, so a little under 8 of 40; 3 or more sales on no sit today never read as 100%.
  expect(mine.closeRate).toBeGreaterThan(14)
  expect(mine.closeRate).toBeLessThan(24)
  expect([mine.sales >= 3, mine.closeRateHint]).toEqual([true, expect.stringMatching(/^\d+ of \d+ signed, last (\d+ days|year)$/)])
  const page = await get(coaching as typeof personal, 'coaching/trend?lookback=4w')
  const same = all ? page.team : page.members[0]
  expect(Math.round(same.close.rate * 100)).toBe(mine.closeRate)
  const board = await get(teamStats as typeof personal, 'dashboard/team-stats?timeframe=year')
  expect(board.closerStats.find((r: Row) => r.id === 'ana').closeRate).toBe(String(mine.closeRate))
})
it('under 20 sits there is no rate, and it says so', async () => {
  who = person('ana', 'rep')
  db.tables.opportunities = (db.tables.opportunities as Row[]).slice(0, 12)
  expect(await get(personal, 'dashboard/personal-stats?timeframe=today')).toMatchObject({ closeRate: null, closeRateHint: 'Too early to say' })
})
it('a close rate that could not be read is a dash; the rest of the Dashboard still loads', async () => {
  who = person('ana', 'rep')
  broken = 'opportunities'
  expect(await get(personal, 'dashboard/personal-stats?timeframe=today')).toMatchObject({ closeRate: null })
})
it('one company rate: the sits of someone who has left count on the Dashboard and in Team Coaching alike', async () => {
  who = person('boss', 'admin')
  const left = Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, org_id: 'o1', owner_user_id: 'gone', setter_user_id: null, lead_id: null, status: 'open', created_at: iso(25 + i), updated_at: iso(25 + i), inspection_outcome: 'said_no', inspection_outcome_at: iso(25 + i) }))
  ;(db.tables.opportunities as Row[]).push(...left)
  const [tile, page] = [await get(personal, 'dashboard/personal-stats?timeframe=today'), await get(coaching as typeof personal, 'coaching/trend?lookback=3mo')]
  expect(Math.round(page.team.close.rate * 100)).toBe(tile.closeRate)
  expect(page.team.close.sample).toBeGreaterThan(page.members.find((m: Row) => m.id === 'ana').close.sample)
})
it('a setter has no close rate tile; a failed custom roles read is a dash, never a broken Dashboard', async () => {
  who = person('sid', 'setter')
  expect(await get(personal, 'dashboard/personal-stats?timeframe=today')).toMatchObject({ closeRate: null, closeRateHint: null })
  who = { ...person('ana', 'rep'), custom_role_id: 'cr' }
  broken = 'custom_roles'
  expect(await get(personal, 'dashboard/personal-stats?timeframe=today')).toMatchObject({ closeRate: null, closeRateHint: 'Could not be read' })
})
