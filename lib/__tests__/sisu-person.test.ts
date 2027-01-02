/** @jest-environment node */
/** A person's Sisu page, server side (lib/sisu-person.ts + GET /api/sisu/people/[id]): this company only, no sub login. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { loadPersonPage } from '@/lib/sisu-person'

const ORG = 'org-a'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ANN = id(1), BOB = id(2), SET = id(3), OWN = id(4), FOE = id(5), SUB = id(6)

let mockProfile: Record<string, unknown> | null = null
let mockDb: ReturnType<typeof createFakeDb>
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => { if (!mockProfile) throw new Error('no'); return { profile: mockProfile } } }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/org-features-server', () => ({ orgFeatureOffResponse: async () => null }))

const person = (uid: string, role: string, name: string, org = ORG) => ({ id: uid, org_id: org, full_name: name, role, manager_user_id: null, show_in_reports: true, active: true, custom_role_id: null })
const def = (bid: string, criteria_type: string, criteria_value: number | null = null, org = ORG) => ({ id: bid, org_id: org, name: bid, description: null, icon_key: 'star', color_hex: '#000000', image_url: null, criteria_type, criteria_value, is_active: true, sort_order: 1 })
const sale = (n: number, closer: string, org = ORG) => ({ org_id: org, agreement_id: `ag${closer}${n}`, approval_id: null, opportunity_id: `op${closer}${n}`, closer_user_id: closer, setter_user_id: null, signed_at: new Date().toISOString(), agreement_type: 'roof', is_soft_wash: false })

function seed(extra: Record<string, unknown[]> = {}) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }, { id: 'org-b', timezone: 'America/New_York', settings: {} }],
      users: [person(ANN, 'sales_rep', 'Ann Lee'), person(BOB, 'sales_rep', 'Bob Ray'), person(SET, 'setter', 'Sue Set'), person(OWN, 'owner', 'Ola Own'), person(FOE, 'sales_rep', 'Foe Far', 'org-b'), person(SUB, 'sub', 'Subby')],
      custom_roles: [],
      incentive_badges: [def('winner', 'spiff_winner'), def('ten', 'closed_sales_milestone', 10), def('hand', 'close_rate_threshold', 40), def('theirs', 'closed_sales_milestone', 2, 'org-b')],
      user_badges: [],
      sisu_contests: [
        { id: 'c1', org_id: ORG, name: 'Final one', status: 'settled', parent_id: null, ends_at: '2026-12-01T00:00:00Z' },
        { id: 'c2', org_id: ORG, name: 'Cancelled', status: 'cancelled', parent_id: null, ends_at: '2026-12-02T00:00:00Z' },
        { id: 'c3', org_id: ORG, name: 'Running', status: 'open', parent_id: null, ends_at: '2027-12-02T00:00:00Z' },
        { id: 'c4', org_id: ORG, name: 'A week of a season', status: 'settled', parent_id: 'c1', ends_at: '2026-12-02T00:00:00Z' },
        { id: 'c5', org_id: ORG, name: 'Final two', status: 'settled', parent_id: null, ends_at: '2026-12-20T00:00:00Z' },
      ],
      sisu_contest_entrants: ['c1', 'c2', 'c3', 'c4', 'c5'].map((c) => ({ id: `e${c}`, org_id: ORG, contest_id: c, user_id: ANN, place: null, rank: 1, value: 3 })),
      leads: [], canvass_knocks: [], rpt_inspection_sets: [], rpt_sits: [], rpt_appointments: [], opportunity_agreements: [],
      rpt_sales: [sale(1, ANN), sale(2, ANN), sale(3, ANN), sale(1, BOB)],
      ...extra,
    } as never,
    { relations: { canvass_knocks: { leads: { table: 'leads', fk: 'lead_id' } }, user_badges: { incentive_badges: { table: 'incentive_badges', fk: 'badge_id' } } } },
  )
}
const page = (personId: string, viewer: string, role = 'sales_rep') => loadPersonPage(mockDb.client as never, ORG, { id: viewer, role }, personId, { scope: 'national', points: false })

beforeEach(() => {
  mockDb = seed()
  mockProfile = { id: BOB, org_id: ORG, role: 'sales_rep' }
})

it('places, "you vs them", the next badge and only final contest wins', async () => {
  const p = (await page(ANN, BOB))!
  expect(p.periods!.month).toMatchObject({ place: 1, value: 3, matchup: { you: 1, them: { id: ANN, value: 3 } } })
  expect(p.wins.map((w) => w.name)).toEqual(['Final two', 'Final one'])
  expect(p.next).toMatchObject({ id: 'ten', progress: { have: 3, need: 10, noun: 'sale', when: 'this month' } })
  // Someone else's page never lists what they still have to get, and nothing about money or goals.
  expect(p.locked).toEqual([])
  expect(JSON.stringify(p)).not.toMatch(/amount|revenue|payout|goal|cash/i)
})

it('your own page: compared with the person just ahead, and every badge still to get (this company only)', async () => {
  const p = (await page(BOB, BOB))!
  expect(p.periods!.month.matchup).toMatchObject({ you: 1, them: { id: ANN, value: 3 } })
  expect(p.locked.map((b) => [b.id, b.progress?.have ?? null])).toEqual([['winner', null], ['ten', 1], ['hand', null]])
})

it('not on the board yet, and a different role is not compared', async () => {
  const p = (await page(SET, BOB))!
  expect(p.periods!.month).toEqual({ place: null, value: 0, matchup: null })
  const owner = (await page(OWN, BOB))!
  expect(owner.periods).toBeNull()
  expect(owner.metric).toBeNull()
  expect(owner.next).toBeNull()
})

it('a deal signed twice counts in every period either signature falls in, as the leaderboard counts it', async () => {
  jest.useFakeTimers({ now: new Date('2026-12-16T18:00:00Z'), doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] })
  try {
    const signed = (at: string) => ({ ...sale(1, ANN), signed_at: at })
    mockDb = seed({ rpt_sales: [signed('2026-12-02T15:00:00Z'), signed('2026-12-16T15:00:00Z')] })
    const periods = (await page(ANN, BOB))!.periods!
    expect([periods.day.value, periods.week.value, periods.month.value]).toEqual([1, 1, 1])
  } finally {
    jest.useRealTimers()
  }
})

it('another team: the default (team) board has no place for them, the company-wide one a contest asks for does', async () => {
  mockDb = seed({ users: [{ ...person(ANN, 'sales_rep', 'Ann Lee'), manager_user_id: OWN }, { ...person(BOB, 'sales_rep', 'Bob Ray'), manager_user_id: SET }, person(SET, 'manager', 'Sue Set'), person(OWN, 'manager', 'Ola Own')] })
  const at = async (scope: 'national' | null) => (await loadPersonPage(mockDb.client as never, ORG, { id: BOB, role: 'sales_rep' }, ANN, { scope, points: false }))!.periods!.month
  expect(await at(null)).toMatchObject({ place: null, value: 0 })
  expect(await at('national')).toMatchObject({ place: 1, value: 3 })
})

it("another company's person, a sub and nobody are all null", async () => {
  expect(await page(FOE, BOB)).toBeNull()
  expect(await page(SUB, BOB)).toBeNull()
  expect(await page(id(99), BOB)).toBeNull()
})

it('a colleague never gets the note; the person does', async () => {
  mockDb = seed({ user_badges: [{ id: 'ub', org_id: ORG, user_id: ANN, badge_id: 'hand', awarded_at: '2026-12-10T00:00:00Z', awarded_by: OWN, note: 'private words' }] })
  expect((await page(ANN, BOB))!.badges[0]).toMatchObject({ by_hand: true, note: null })
  expect((await page(ANN, ANN))!.badges[0]).toMatchObject({ note: 'private words' })
  expect(JSON.stringify(await page(ANN, ANN))).not.toContain('awarded_by')
})

describe('the route', () => {
  const get = async (personId: string, q = '') => {
    const { GET } = await import('@/app/api/sisu/people/[id]/route')
    const { NextRequest } = await import('next/server')
    return GET(new NextRequest(`http://x/api/sisu/people/${personId}${q}`), { params: { id: personId } })
  }
  it('401 signed out, 403 sub login, 404 other company or junk, 400 bad scope, 200 otherwise', async () => {
    expect((await get(ANN)).status).toBe(200)
    expect((await get(FOE)).status).toBe(404)
    expect((await get('nope')).status).toBe(404)
    expect((await get(ANN, '?scope=galaxy')).status).toBe(400)
    mockProfile = { id: SUB, org_id: ORG, role: 'sub' }
    expect((await get(ANN)).status).toBe(403)
    mockProfile = null
    expect((await get(ANN)).status).toBe(401)
  })
})
