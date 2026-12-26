/** @jest-environment node */
/**
 * Two companies knock the same street on the same day (audit 2026-12-26). Roofer A and lawn company B use the real routes over
 * one shared database: each gets its own pin, notes, phone and knocks, and neither ever sees or changes the other's.
 */
import { NextRequest } from 'next/server'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
const A = 'aaaaaaaa-0000-4000-8000-0000000000aa'
const B = 'bbbbbbbb-0000-4000-8000-0000000000bb'
const OFF = 'cccccccc-0000-4000-8000-0000000000cc'
const person = (id: string, org_id: string): Row => ({ id, org_id, role: 'admin', full_name: `${id} name`, active: true, custom_role_id: null, canvass_pin_visibility: 'org' })
const PEOPLE = { ann: person('ann', A), amy: person('amy', A), bob: person('bob', B), dee: person('dee', OFF) }

let db: ReturnType<typeof createFakeDb>
let current: Row

jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/supabase/active-session', () => ({ getActiveSessionUser: async () => ({ data: { user: { id: current.id, email: 'x@x.test' } }, error: null }) }))
jest.mock('@/lib/auth', () => ({
  CompanyLookupUnavailableError: class extends Error {},
  requireAuthApi: async () => ({ authUser: { id: current.id }, profile: current }),
}))
jest.mock('next/headers', () => ({ headers: () => new Headers(), cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false }) }))

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'

const COOKIE = `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 'tok' }))}`
const as = (who: keyof typeof PEOPLE) => { current = PEOPLE[who] }
const req = (url: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  new NextRequest(`http://x${url}`, { method, headers: { 'Content-Type': 'application/json', cookie: COOKIE }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  db = createFakeDb(
    {
      orgs: [
        { id: A, name: 'Roofer', timezone: 'America/New_York', settings: { profile: 'roofing' } },
        { id: B, name: 'Lawn', timezone: 'America/New_York', settings: { profile: 'lawn_landscape', features: { canvassing: true } } },
        { id: OFF, name: 'No doors', timezone: 'America/New_York', settings: { features: { canvassing: false } } },
      ],
      users: Object.values(PEOPLE),
      teams: [], leads: [], canvass_knocks: [], appointment_types: [], mobile_device_tokens: [], canvass_territories: [], canvass_territory_users: [], canvass_territory_teams: [],
    },
    {
      unique: { leads: [['org_id', 'owner_user_id', 'client_lead_id']] },
      rpc: {
        log_canvass_knock: (a, t) => {
          const at = a.p_created_at ?? new Date().toISOString()
          if (!t.canvass_knocks.some((k) => k.lead_id === a.p_lead_id && k.user_id === a.p_user_id && k.created_at === at)) t.canvass_knocks.push({ org_id: a.p_org_id, lead_id: a.p_lead_id, user_id: a.p_user_id, created_at: at })
          return null
        },
      },
    }
  )
})
afterEach(() => jest.restoreAllMocks())

const knock = async (extra: Row = {}) => {
  const { POST } = await import('@/app/api/canvass/lead/route')
  const res = await POST(req('/api/canvass/lead', { lat: 35.4, lng: -80.6, address_text: '12 Oak St', canvass_disposition: 'go_back', source: 'canvass', knocked_at: new Date().toISOString(), ...extra }))
  return { status: res.status, body: await res.json() }
}

it('the same house, the same day: two pins, one knock each, each with its own notes and phone', async () => {
  as('ann')
  const a = await knock({ homeowner_name: 'Told Ann', phone: '7045550001', canvass_notes: 'A only', client_lead_id: 'same-id' })
  as('bob')
  const b = await knock({ homeowner_name: 'Told Bob', phone: '7045550002', canvass_notes: 'B only', client_lead_id: 'same-id' })
  expect([a.status, b.status]).toEqual([200, 200])
  expect(db.tables.leads).toHaveLength(2)
  for (const l of db.tables.leads) l.created_at = new Date().toISOString() // the database's own default
  expect(db.tables.canvass_knocks.map((k) => k.org_id).sort()).toEqual([A, B])

  const viewport = await import('@/app/api/canvass/leads/viewport/route')
  const data = await import('@/app/api/canvass/data/route')
  const mobile = await import('@/app/api/mobile/leads/route')
  const pins = await import('@/app/api/canvass/my-pins/route')
  for (const [who, other, mine] of [['ann', 'B only|Told Bob|7045550002', a], ['bob', 'A only|Told Ann|7045550001', b]] as const) {
    as(who)
    const box = await viewport.GET(req('/api/canvass/leads/viewport?minLat=35.3&maxLat=35.5&minLng=-80.7&maxLng=-80.5&zoom=17'))
    expect((await box.json()).pins.map((l: Row) => l.id)).toEqual([mine.body.lead_id])
    // Asking for both ids by hand still answers only your own.
    const details = await viewport.POST(req('/api/canvass/leads/viewport', { ids: [a.body.lead_id, b.body.lead_id] }))
    const texts = [JSON.stringify(await details.json()), JSON.stringify(await (await data.GET(req('/api/canvass/data'))).json()), JSON.stringify(await (await mobile.GET()).json())]
    for (const t of texts) {
      expect(t).toContain(mine.body.lead_id)
      expect(t).not.toMatch(new RegExp(other))
    }
    const mineOnly = await (await pins.GET(req(`/api/canvass/my-pins?since=${encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString())}`))).json()
    expect(mineOnly.pins).toHaveLength(1)
  }
})

it('B can’t re-knock or take over A’s pin, even after 14 days', async () => {
  as('ann')
  const a = await knock({ homeowner_name: 'Told Ann' })
  const row = db.tables.leads[0]
  row.updated_at = row.created_at = '2026-01-01T00:00:00Z'
  const before = JSON.stringify(row)
  as('bob')
  expect((await knock({ lead_id: a.body.lead_id, homeowner_name: 'Bob was here' })).status).toBeGreaterThanOrEqual(400)
  expect(JSON.stringify(db.tables.leads[0])).toBe(before)
  expect(db.tables.canvass_knocks).toHaveLength(1)
})

describe('a door carries the login it was knocked under', () => {
  it.each([
    ['another company', 'bob', { knocked_by_user_id: 'ann', knocked_by_org_id: A }],
    ['another rep of the same company', 'amy', { knocked_by_user_id: 'ann', knocked_by_org_id: A }],
    ['the same person now in another company', 'ann', { knocked_by_user_id: 'ann', knocked_by_org_id: B }],
  ] as const)('refused for %s, nothing written', async (_n, who, tag) => {
    as(who)
    const r = await knock(tag)
    expect(r.status).toBe(409)
    expect(r.body.code).toBe('DOOR_OWNER_MISMATCH')
    expect(db.tables.leads).toEqual([])
    expect(db.tables.canvass_knocks).toEqual([])
  })
  it('its own login, and the iPhone app’s untagged save, go in', async () => {
    as('ann')
    expect((await knock({ knocked_by_user_id: 'ann', knocked_by_org_id: A })).status).toBe(200)
    expect((await knock({ lat: 35.41, client_lead_id: 'phone-1' })).status).toBe(200)
    expect(db.tables.leads.map((l) => l.owner_user_id)).toEqual(['ann', 'ann'])
  })
  it('the same door sent twice (answer lost, or a double send at once) is one pin and one knock', async () => {
    as('ann')
    const door = { client_lead_id: 'door-1', knocked_at: '2026-12-26T15:00:00.000Z', knocked_by_user_id: 'ann', knocked_by_org_id: A }
    const first = await knock(door)
    const [x, y] = await Promise.all([knock(door), knock(door)])
    expect([first.status, x.status, y.status]).toEqual([200, 200, 200])
    expect(db.tables.leads).toHaveLength(1)
    expect(db.tables.canvass_knocks).toHaveLength(1)
  })
})

describe('Door knocking off for the company', () => {
  it('no pin is saved, deleted or listed; the office’s people list still answers, with no pins', async () => {
    as('dee')
    db.tables.leads.push({ id: 'old', org_id: OFF, lat: 35.4, lng: -80.6, owner_user_id: 'dee', created_at: new Date().toISOString(), homeowner_name: 'Old pin' })
    const lead = await import('@/app/api/canvass/lead/route')
    expect((await knock()).status).toBe(403)
    expect((await lead.DELETE(req('/api/canvass/lead?id=old', undefined, 'DELETE'))).status).toBe(403)
    expect((await (await import('@/app/api/canvass/my-pins/route')).GET(req('/api/canvass/my-pins?since=2026-12-25T00:00:00Z'))).status).toBe(403)
    expect((await (await import('@/app/api/canvass/scheduling-meta/route')).GET()).status).toBe(403)
    expect((await (await import('@/app/api/canvass/reverse-geocode/route')).GET(req('/api/canvass/reverse-geocode?lat=35.4&lng=-80.6'))).status).toBe(403)
    expect((await (await import('@/app/api/mobile/leads/route')).GET()).status).toBe(403)
    const data = await (await import('@/app/api/canvass/data/route')).GET(req('/api/canvass/data'))
    expect(data.status).toBe(200)
    expect(await data.json()).toMatchObject({ leads: [], assignedTerritories: [], currentUserId: 'dee' })
    expect(db.tables.leads).toHaveLength(1)
  })
  it('booking an inspection on an existing lead (the deal page) is not refused by the switch', async () => {
    as('dee')
    db.tables.leads.push({ id: 'old', org_id: OFF, lat: 35.4, lng: -80.6, owner_user_id: 'dee' })
    expect((await knock({ lead_id: 'old', schedule_inspection: true })).body.code).not.toBe('feature_off')
  })
})

describe('a phone changes hands (push token)', () => {
  const TOKEN = 'f'.repeat(64)
  const register = async (who: keyof typeof PEOPLE, token = TOKEN) => {
    as(who)
    const { POST } = await import('@/app/api/mobile/push-token/route')
    return (await POST(req('/api/mobile/push-token', { device_token: token, environment: 'production' }))).status
  }
  const owners = (token = TOKEN) => db.tables.mobile_device_tokens.filter((r) => r.device_token === token).map((r) => r.user_id)
  /** An earlier sign-in on this phone. */
  const earlier = (user_id: string, org_id: string, device_token = TOKEN) => db.tables.mobile_device_tokens.push({ id: `${user_id}-${device_token[0]}`, user_id, org_id, device_token, platform: 'ios', environment: 'production', last_seen_at: '2026-12-01T00:00:00.000Z' })

  it('only the newest person keeps it, across companies and inside one; other phones are untouched', async () => {
    earlier('ann', A)
    earlier('amy', A)
    earlier('ann', A, 'e'.repeat(64))
    expect(await register('bob')).toBe(200)
    expect(owners()).toEqual(['bob'])
    expect(owners('e'.repeat(64))).toEqual(['ann'])
  })
  it('the same person registering again keeps their token', async () => {
    earlier('ann', A)
    expect(await register('ann')).toBe(200)
    expect(owners()).toEqual(['ann'])
  })
  it('a late request never takes the phone from someone who registered after it', async () => {
    db.tables.mobile_device_tokens.push({ id: 'new', user_id: 'bob', org_id: B, device_token: TOKEN, last_seen_at: '2999-01-01T00:00:00.000Z' })
    await register('ann')
    expect(owners()).toContain('bob')
  })
})
