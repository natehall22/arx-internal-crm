/** @jest-environment node */
/** POST /api/canvass/lead with a change that waited on a phone (2026-12-28), on the real route. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
const ORG = 'aaaaaaaa-0000-4000-8000-0000000000aa'
const ANN = { id: 'ann', org_id: ORG, role: 'admin', full_name: 'Ann', active: true, custom_role_id: null }
let db: ReturnType<typeof createFakeDb>
let me: Row = ANN
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/auth', () => ({ CompanyLookupUnavailableError: class extends Error {}, requireAuthApi: async () => ({ authUser: { id: me.id }, profile: me }) }))

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
let mine: string[] = []
beforeEach(() => {
  me = ANN
  mine = []
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  db = createFakeDb(
    {
      orgs: [{ id: ORG, name: 'Roofer', timezone: 'America/New_York', settings: { profile: 'roofing' } }],
      users: [ANN], teams: [], canvass_knocks: [], appointment_types: [],
      leads: [{ id: 'L1', org_id: ORG, source: 'canvass', status: 'inspection', lat: 35, lng: -80, owner_user_id: 'ann', homeowner_name: 'Dana', phone: '7045550142', email: null, address_text: '9 Birch Ln', notes: null, canvass_notes: null, canvass_disposition: 'not_home', closer_user_id: 'closer-1', inspection_scheduled_for: '2026-12-30T14:00:00Z', created_at: ago(9999), updated_at: ago(9999) }],
    },
    {
      rpc: {
        my_lead_ids: () => mine,
        // The database's own rule: one knock per person and pin within 30 minutes.
        log_canvass_knock: (a, t) => {
          const at = String(a.p_created_at)
          if (!t.canvass_knocks.some((k) => k.lead_id === a.p_lead_id && k.user_id === a.p_user_id && Math.abs(Date.parse(String(k.created_at)) - Date.parse(at)) <= 30 * 60_000)) t.canvass_knocks.push({ lead_id: a.p_lead_id, user_id: a.p_user_id, created_at: at, disposition: a.p_disposition })
          return null
        },
      },
    }
  )
})
afterEach(() => jest.restoreAllMocks())

const lead = () => db.tables.leads[0]
const send = async (body: Row) => {
  const { POST } = await import('@/app/api/canvass/lead/route')
  const res = await POST(new Request('http://x/api/canvass/lead', { method: 'POST', body: JSON.stringify({ lead_id: 'L1', ...body }) }))
  return { status: res.status, body: await res.json() }
}
const waited = (min: number, seen: Record<string, string[]>, knock_disposition = 'hot_lead') => ({ knocked_at: ago(min), queued_edit: { age_ms: min * 60_000, seen, knock_disposition } })

it('writes only what changed and leaves the appointment someone booked meanwhile alone', async () => {
  const r = await send({ canvass_disposition: 'hot_lead', ...waited(90, { canvass_disposition: ['not_home'] }) })
  expect(r.status).toBe(200)
  expect(r.body).not.toHaveProperty('kept_newer')
  expect(lead()).toMatchObject({ canvass_disposition: 'hot_lead', phone: '7045550142', closer_user_id: 'closer-1', inspection_scheduled_for: '2026-12-30T14:00:00Z' })
})

it('sent twice (the answer was lost): one knock, at the time of the knock', async () => {
  const change = { canvass_disposition: 'hot_lead', ...waited(90, { canvass_disposition: ['not_home'] }) }
  await send(change)
  const again = await send(change)
  expect(again.body).not.toHaveProperty('kept_newer')
  expect(db.tables.canvass_knocks).toHaveLength(1)
  expect(db.tables.canvass_knocks[0]).toMatchObject({ user_id: 'ann', created_at: change.knocked_at, disposition: 'hot_lead' })
})

it('someone else’s newer result and phone stay, the rest is saved, and the knock says what the rep found', async () => {
  Object.assign(lead(), { canvass_disposition: 'not_interested', phone: '7049998888', updated_at: ago(10) })
  const r = await send({ canvass_disposition: 'hot_lead', phone: '7041112222', canvass_notes: 'Back door', ...waited(90, { canvass_disposition: ['not_home'], phone: ['7045550142'], canvass_notes: [''] }) })
  expect(r.body.kept_newer.sort()).toEqual(['canvass_disposition', 'phone'])
  expect(lead()).toMatchObject({ canvass_disposition: 'not_interested', phone: '7049998888', canvass_notes: 'Back door' })
  expect(db.tables.canvass_knocks[0]).toMatchObject({ disposition: 'hot_lead' })
})

it('nothing changed (still not home): a visit, not an error', async () => {
  const r = await send(waited(90, {}, 'not_home'))
  expect(r.status).toBe(200)
  expect(lead().canvass_disposition).toBe('not_home')
  expect(db.tables.canvass_knocks).toHaveLength(1)
})

it('deleted meanwhile: a final no with its own code, and no knock', async () => {
  db.tables.leads.length = 0
  expect(await send({ phone: '1', ...waited(90, { phone: [''] }) })).toMatchObject({ status: 404, body: { code: 'PIN_GONE' } })
  expect(db.tables.canvass_knocks).toEqual([])
})

it('transferred to someone else meanwhile: a setter’s blank never erases what they can no longer see', async () => {
  me = { ...ANN, role: 'setter' }
  Object.assign(lead(), { owner_user_id: 'bob', updated_at: ago(10) })
  const r = await send({ phone: '', canvass_disposition: 'hot_lead', ...waited(90, { phone: ['7045550142'], canvass_disposition: ['not_home'] }) })
  expect(r.status).toBe(200)
  expect(lead()).toMatchObject({ owner_user_id: 'bob', phone: '7045550142', canvass_disposition: 'hot_lead' })
  expect(db.tables.canvass_knocks[0]).toMatchObject({ user_id: 'ann' })
})

it('a door at 10:00 changed at 10:10 and 10:35 is two knocks, as online', async () => {
  const from = Date.now() - 120 * 60_000
  const when = (min: number) => new Date(from + min * 60_000).toISOString()
  const run = async (queued: boolean) => {
    db.tables.canvass_knocks.length = 0
    for (const [min, d] of [[0, 'not_home'], [10, 'go_back'], [35, 'hot_lead']] as const)
      await send({ canvass_disposition: d, knocked_at: when(min), ...(queued && min ? { queued_edit: { age_ms: Date.now() - from - min * 60_000, seen: {}, knock_disposition: d } } : {}) })
    return db.tables.canvass_knocks.map((k) => [k.created_at, k.disposition])
  }
  const online = await run(false)
  expect(online).toEqual([[when(0), 'not_home'], [when(35), 'hot_lead']])
  Object.assign(lead(), { updated_at: ago(9999) })
  expect(await run(true)).toEqual(online)
})

describe('Ann, Bob, Ann: the newest wins, and Ann’s first waiting change does not beat her second', () => {
  const annThenAnn = async (first: number, second: number, between: () => void = () => undefined) => {
    const one = await send({ canvass_disposition: 'go_back', ...waited(first, { canvass_disposition: ['not_home'] }) })
    between()
    const two = await send({ canvass_disposition: 'hot_lead', knocked_at: ago(second), queued_edit: { age_ms: second * 60_000, seen: { canvass_disposition: ['not_home', 'go_back'] }, knock_disposition: 'hot_lead', own_save: one.body.own_save } })
    return [one.body.kept_newer, two.body.kept_newer, lead().canvass_disposition]
  }
  it('Bob in between: his beats her first, her second beats his', async () => {
    Object.assign(lead(), { canvass_disposition: 'renter', updated_at: ago(60) })
    expect(await annThenAnn(90, 30)).toEqual([['canvass_disposition'], undefined, 'hot_lead'])
  })
  it('Bob after both: his stays', async () => {
    Object.assign(lead(), { canvass_disposition: 'renter', updated_at: ago(10) })
    expect(await annThenAnn(90, 30)).toEqual([['canvass_disposition'], ['canvass_disposition'], 'renter'])
  })
  it('Bob saves while Ann’s are being sent: his stays', async () => {
    expect(await annThenAnn(90, 30, () => Object.assign(lead(), { canvass_disposition: 'renter', updated_at: new Date(Date.now() + 5).toISOString() }))).toEqual([undefined, ['canvass_disposition'], 'renter'])
  })
})

it('the 14-day take-over rule counts from the knock, not from when the signal came back', async () => {
  const day = 24 * 60
  Object.assign(lead(), { owner_user_id: 'bob', updated_at: ago(15 * day) })
  await send({ canvass_disposition: 'hot_lead', ...waited(2 * day, { canvass_disposition: ['not_home'] }) })
  expect(lead().owner_user_id).toBe('bob')
  Object.assign(lead(), { updated_at: ago(17 * day) })
  await send({ canvass_disposition: 'go_back', ...waited(2 * day, { canvass_disposition: ['hot_lead'] }) })
  expect(lead().owner_user_id).toBe('ann')
})

it('an online save is as it was', async () => {
  Object.assign(lead(), { canvass_disposition: 'not_interested', updated_at: ago(0) })
  await send({ canvass_disposition: 'hot_lead', knocked_at: ago(0) })
  expect(lead().canvass_disposition).toBe('hot_lead')
})
