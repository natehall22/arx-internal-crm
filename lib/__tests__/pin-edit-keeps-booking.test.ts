/** @jest-environment node */
/**
 * Editing a pin never touches its booking (2026-12-28). Every online edit wrote closer_user_id and inspection_scheduled_for as null:
 * the closer lost the lead, and a deal made from it afterwards credited whoever tapped. Moving or cancelling a visit updates the lead.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
let mockDb: ReturnType<typeof import('@/lib/test-helpers/fake-db').createFakeDb>
const mockBoss = { id: 'boss', org_id: 'o', role: 'admin', is_super_admin: true, active: true, full_name: 'Boss', category_limit: null, custom_role_id: null, can_receive_appointments: true }
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/auth', () => ({ CompanyLookupUnavailableError: class extends Error {}, requireAuthApi: async () => ({ authUser: { id: 'boss' }, profile: mockBoss }) }))
jest.mock('@/lib/supabase/active-session', () => ({ sessionUserRefusal: async () => null, getActiveSessionUser: async () => ({ data: { user: { id: 'boss' } }, error: null }) }))
jest.mock('@/lib/supabase-api-request-auth', () => ({ ...jest.requireActual('@/lib/supabase-api-request-auth'), resolveApiRequestAuthUser: async () => ({ user: { id: 'boss' }, accessToken: 't' }), getAccessTokenFromApiRequest: () => 't' }))
jest.mock('@/lib/mfa-server', () => ({ ...jest.requireActual('@/lib/mfa-server'), getUserMfaChecked: async () => ({ data: { user: { id: 'boss' } } }) }))
let mockCalendar: unknown = null
let mockClock: unknown = true
jest.mock('@/lib/calendar/connection', () => ({ getCalendarClient: async (_db: unknown, who: string) => (typeof mockCalendar === 'function' ? mockCalendar(who) : mockCalendar) }))
let mockAssign: unknown = { success: false, error: 'nobody free' }
jest.mock('@/lib/round-robin', () => ({ ...jest.requireActual('@/lib/round-robin'), getDefaultTeam: async () => 't', assignNextAvailableCloser: async () => mockAssign }))
jest.mock('next/cache', () => ({ revalidatePath: () => undefined }))
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: () => undefined }))

import { NextRequest } from 'next/server'

import { PATCH as patchVisit } from '@/app/api/appointments/[id]/route'
import { POST as saveLead } from '@/app/api/canvass/lead/route'
import { POST as rebook } from '@/app/api/inspections/reschedule/route'
import { POST as makeDeal } from '@/app/api/leads/[id]/opportunity/route'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
const WHEN = '2027-01-05T15:00:00.000Z'
const LATER = '2027-01-06T18:00:00.000Z'
const booking = { closer_user_id: 'closer', inspection_scheduled_for: WHEN }

beforeEach(() => {
  for (const m of ['log', 'error', 'warn'] as const) jest.spyOn(console, m).mockImplementation(() => undefined)
  mockCalendar = null
  mockAssign = { success: false, error: 'nobody free' }
  mockClock = true
  mockDb = createFakeDb({
    orgs: [{ id: 'o', name: 'Roofer', timezone: 'America/New_York', settings: { profile: 'roofing' } }],
    users: [mockBoss, { id: 'closer', org_id: 'o', role: 'closer', active: true, full_name: 'Closer' }, { id: 'closer2', org_id: 'o', role: 'closer', active: true, full_name: 'Second' }],
    teams: [], canvass_knocks: [], appointment_types: [], opportunities: [], close_appointments: [], pending_status_prompts: [], activities: [], customers: [],
    leads: [{ id: 'l', org_id: 'o', source: 'canvass', status: 'inspection', lat: 35, lng: -80, address_text: '9 Birch Ln', homeowner_name: 'Dana', phone: '7045550142', owner_user_id: 'setter', canvass_disposition: 'hot_lead', created_at: WHEN, updated_at: WHEN, ...booking }],
    scheduled_appointments: [{ id: 'v', org_id: 'o', lead_id: 'l', closer_user_id: 'closer', canvasser_user_id: 'setter', status: 'scheduled', appointment_type: 'inspection', scheduled_for: WHEN, duration_minutes: 60 }],
  }, { unique: { scheduled_appointments: [['lead_id', 'scheduled_for']] }, rpc: { lead_visit_time_keeps_clock: () => mockClock } })
})
afterEach(() => jest.restoreAllMocks())

const lead = () => mockDb.tables.leads[0]
const req = (method: string, body: Row) => new NextRequest('http://x.test/api', { method, body: JSON.stringify(body) })
/** The next `n` updates of a lead whose values pass `when` fail with this database code. */
const failLeadUpdates = (n: number, code: string, when: (patch: Row) => boolean = () => true) => {
  const db = mockDb.client as unknown as { from: (t: string) => { update: (p: Row) => unknown } }
  const from = db.from
  db.from = (t) => {
    const q = from(t)
    const update = q.update
    if (t === 'leads')
      q.update = (p) => {
        if (n < 1 || !when(p)) return update(p)
        n -= 1
        const failed: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code, message: 'db said no' } }).then(ok) }
        for (const k of ['eq', 'select', 'single']) failed[k] = () => failed
        return failed
      }
    return q
  }
}
const save = async (body: Row) => (await saveLead(req('POST', body))).status
const visit = async (body: Row) => ((await patchVisit(req('PATCH', body), { params: { id: 'v' } })) as Response).status

describe('a plain edit', () => {
  // What each app really sends: the web names no booking field, the iPhone sends its own source and place.
  const web = { lead_id: 'l', homeowner_name: 'Dana', phone: '7045550142', email: '', address_text: '9 Birch Ln', canvass_notes: 'Side door', canvass_disposition: 'hot_lead', knocked_at: new Date().toISOString() }
  const iphone = { lead_id: 'l', lat: 35, lng: -80, address_text: '9 Birch Ln', homeowner_name: 'Dana', phone: '7045550142', canvass_disposition: 'hot_lead', canvass_notes: 'Side door', source: 'canvass' }
  it.each([['web', web], ['iPhone', iphone], ['web, result changed away from booked', { ...web, canvass_disposition: 'not_interested' }]])('%s: the closer and the time stay', async (_n, body) => {
    expect(await save(body)).toBe(200)
    expect(lead()).toMatchObject({ canvass_notes: 'Side door', canvass_disposition: body.canvass_disposition, status: 'inspection', ...booking })
  })

  it('pay: a deal made from the lead after the edit still credits its closer, not the person who tapped', async () => {
    await save(web)
    await makeDeal(new NextRequest('http://x.test/api', { method: 'POST', headers: { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}` } }), { params: { id: 'l' } })
    expect(mockDb.tables.opportunities).toMatchObject([{ lead_id: 'l', owner_user_id: 'closer', setter_user_id: 'setter' }])
  })

  it('naming the fields still works: null takes the booking off, a value sets it', async () => {
    await save({ lead_id: 'l', closer_user_id: null, inspection_scheduled_for: null })
    expect(lead()).toMatchObject({ closer_user_id: null, inspection_scheduled_for: null, homeowner_name: 'Dana' })
    await save({ lead_id: 'l', closer_user_id: 'closer' })
    expect(lead()).toMatchObject({ closer_user_id: 'closer', inspection_scheduled_for: null })
  })

  it.each([['a lock timeout', '55P03', 503], ['a statement timeout', '57014', 503], ['a lost connection', '', 503], ['a bad value', '22P02', 400], ['a broken rule', '23514', 400], ['no such row', 'PGRST116', 400]])('%s answers as something to try again, or not', async (_n, code, status) => {
    failLeadUpdates(1, code)
    expect(await save(web)).toBe(status)
    expect(mockDb.tables.canvass_knocks).toEqual([])
  })

  it('nothing but the id is a visit, not an error', async () => {
    expect(await save({ lead_id: 'l' })).toBe(200)
    expect(lead()).toMatchObject(booking)
  })
})

describe('booking', () => {
  const book = async (body: Row = {}) => {
    const res = await saveLead(req('POST', { lead_id: 'l', schedule_inspection: true, closer_user_id: 'closer', inspection_scheduled_for: '2027-01-06T13:00', ...body }))
    return { status: res.status, code: ((await res.json()) as { code?: string }).code }
  }
  const booked = () => { const l = lead(); return { closer: l.closer_user_id, at: l.inspection_scheduled_for, status: l.status, stamped: l.inspection_scheduled_at } }
  const visits = () => mockDb.tables.scheduled_appointments
  beforeEach(() => { mockCalendar = { getFreeBusy: async () => [], createEvent: async () => ({ id: 'ev' }) } })
  const unbook = () => {
    Object.assign(lead(), { closer_user_id: null, inspection_scheduled_for: null, status: 'new', inspection_scheduled_at: null })
    visits().length = 0
  }

  it('that goes through puts the closer, time and status on the lead', async () => {
    unbook()
    expect((await book()).status).toBe(200)
    expect(booked()).toMatchObject({ closer: 'closer', at: LATER, status: 'inspection', stamped: expect.any(String) })
    expect(visits()).toMatchObject([{ closer_user_id: 'closer', scheduled_for: LATER }])
    expect(mockDb.tables.opportunities).toMatchObject([{ owner_user_id: 'closer' }])
  })

  it('by the team: the closer it picked is on the lead', async () => {
    unbook()
    visits().push({ id: 'rr', org_id: 'o', lead_id: 'l', closer_user_id: 'picked', status: 'scheduled', scheduled_for: LATER.replace('18', '19') })
    mockAssign = { success: true, closerId: 'picked', closerName: 'Picked', appointmentId: 'rr', googleEventId: 'ev' }
    expect((await book({ closer_user_id: null })).status).toBe(200)
    expect(booked()).toMatchObject({ closer: 'picked', at: LATER, status: 'inspection' })
  })

  it('for another deal, on a lead with a closed deal: the visit is booked on that deal and the lead keeps following the closed one', async () => {
    Object.assign(lead(), { closer_user_id: 'first', status: 'won' })
    visits().length = 0
    mockDb.tables.opportunities.push({ id: 'sold', org_id: 'o', lead_id: 'l', status: 'won', owner_user_id: 'first' }, { id: 'addon', org_id: 'o', lead_id: 'l', status: 'open', owner_user_id: 'first' })
    const before = booked()
    expect((await book({ opportunity_id: 'addon' })).status).toBe(200)
    expect(booked()).toEqual(before)
    expect(visits()).toMatchObject([{ opportunity_id: 'addon', closer_user_id: 'closer', scheduled_for: LATER }])
  })

  describe('two bookings of one lead at once: the first waits on the calendar and is refused, the second goes through meanwhile', () => {
    /** The first closer's calendar answers "busy" only when told to. */
    const holdFirst = () => {
      let answer: () => void = () => undefined
      let reached: () => void = () => undefined
      const waiting = new Promise<void>((r) => { reached = r })
      const held = new Promise<void>((r) => { answer = r })
      const busy = async () => { reached(); await held; return [{ start: LATER, end: '2027-01-06T19:00:00.000Z' }] }
      mockCalendar = (who: string) => ({ createEvent: async () => ({ id: 'ev' }), getFreeBusy: who === 'closer' ? busy : async () => [] })
      return { waiting, answer: () => answer() }
    }
    const goes = { closer_user_id: 'closer2', inspection_scheduled_for: '2027-01-07T13:00' }

    it('an existing lead: the second keeps its visit, its deal and the lead', async () => {
      unbook()
      const cal = holdFirst()
      const first = book()
      await cal.waiting
      expect((await book(goes)).status).toBe(200)
      const after = JSON.stringify([booked(), visits(), mockDb.tables.opportunities])
      cal.answer()
      expect(await first).toEqual({ status: 409, code: 'SCHEDULING_CONFLICT' })
      expect(JSON.stringify([booked(), visits(), mockDb.tables.opportunities])).toBe(after)
      expect(mockDb.tables.opportunities).toMatchObject([{ owner_user_id: 'closer2' }])
      expect(visits()).toMatchObject([{ closer_user_id: 'closer2', opportunity_id: mockDb.tables.opportunities[0].id }])
      expect(mockDb.writes.filter((w) => w.op === 'delete')).toEqual([])
    })

    it('a new pin sent twice: the refused one does not take away the lead the other one booked', async () => {
      const pin = { lead_id: undefined, client_lead_id: 'c-1', lat: 35.5, lng: -80.5, address_text: '1 New St', homeowner_name: 'New', phone: '7045550001' }
      const cal = holdFirst()
      const first = book(pin)
      await cal.waiting
      const made = mockDb.tables.leads.find((l) => l.client_lead_id === 'c-1')!
      made.created_at = new Date().toISOString() // the database's own default
      expect((await book({ ...pin, ...goes })).status).toBe(200)
      cal.answer()
      expect((await first).code).toBe('SCHEDULING_CONFLICT')
      expect(mockDb.tables.leads.filter((l) => l.client_lead_id === 'c-1')).toMatchObject([{ closer_user_id: 'closer2', status: 'inspection' }])
    })
  })

  it('a new pin refused on its own is taken back, so a retry does not leave two', async () => {
    mockCalendar = { getFreeBusy: async () => [{ start: LATER, end: '2027-01-06T19:00:00.000Z' }] }
    expect((await book({ lead_id: undefined, client_lead_id: 'c-2', lat: 35.5, lng: -80.5, address_text: '1 New St' })).code).toBe('SCHEDULING_CONFLICT')
    expect(mockDb.tables.leads).toHaveLength(1)
    expect(mockDb.tables.opportunities).toEqual([])
  })

  it('booked but the lead could not be written: tried once more', async () => {
    failLeadUpdates(1, '55P03', (p) => 'inspection_scheduled_at' in p)
    lead().closer_user_id = 'first'
    expect((await book()).status).toBe(200)
    expect(booked()).toMatchObject({ closer: 'closer', at: LATER })
  })

  // Each of the ways the route can refuse once the lead has been read.
  const refusals: Array<[string, number, () => Row | void]> = [
    ['MAP_PIN_FAILED', 400, () => { Object.assign(lead(), { lat: null, lng: null, address_text: null }) }],
    ['NO_CLOSER_ASSIGNED', 409, () => ({ closer_user_id: null })],
    ['SCHEDULING_CONFLICT', 409, () => { visits().push({ id: 'busy', org_id: 'o', lead_id: 'other', closer_user_id: 'closer', status: 'scheduled', scheduled_for: LATER, duration_minutes: 60 }) }],
    // The same slot on this lead was cancelled before: the database's unique (lead, time) refuses the insert.
    ['APPOINTMENT_INSERT_FAILED', 400, () => { visits().push({ id: 'old', org_id: 'o', lead_id: 'l', closer_user_id: 'closer', status: 'cancelled', scheduled_for: LATER }) }],
  ]
  describe.each([['with no visit', false], ['with a live visit', true]])('refused, on a lead %s', (_n, hasVisit) => {
    it.each(refusals)('%s leaves the lead, its visit and its deals as they were', async (code, status, arrange) => {
      if (hasVisit) lead().inspection_scheduled_at = '2026-12-01T00:00:00Z'
      else unbook()
      // Someone else than the one asked for now: a refused booking must not hand the lead over.
      if (hasVisit) { lead().closer_user_id = 'first'; visits()[0].closer_user_id = 'first' }
      const body = arrange() ?? {}
      const before = JSON.stringify([booked(), visits(), mockDb.tables.opportunities])
      expect(await book(body)).toEqual({ status, code })
      expect(JSON.stringify([booked(), visits(), mockDb.tables.opportunities])).toBe(before)
    })
  })
})

describe('the lead follows its visit', () => {
  it('moved on the calendar', async () => {
    expect(await visit({ scheduled_for: LATER })).toBe(200)
    expect(lead()).toMatchObject({ inspection_scheduled_for: LATER, closer_user_id: 'closer' })
  })
  it('rebooked from the schedule', async () => {
    expect((await rebook(req('POST', { original_appointment_id: 'v', new_scheduled_for: LATER }))).status).toBe(200)
    expect(lead()).toMatchObject({ inspection_scheduled_for: LATER, closer_user_id: 'closer' })
  })
  it('cancelled: no time is shown any more, the rep keeps the lead', async () => {
    expect(await visit({ status: 'cancelled' })).toBe(200)
    expect(lead()).toMatchObject({ inspection_scheduled_for: null, closer_user_id: 'closer' })
  })
  it.each([['the migration is not in', null], ['the old trigger is back', false]])('%s: the lead is not written at all (its save time decides who owns the pin)', async (_n, answer) => {
    mockClock = answer
    await visit({ scheduled_for: LATER })
    await visit({ status: 'cancelled' })
    expect(lead()).toMatchObject({ inspection_scheduled_for: WHEN, updated_at: WHEN })
    expect(mockDb.writes.filter((w) => w.table === 'leads')).toEqual([])
  })
  it('a lead that shows another visit, and a close visit, are left alone', async () => {
    lead().inspection_scheduled_for = LATER
    await visit({ status: 'cancelled' })
    expect(lead().inspection_scheduled_for).toBe(LATER)
    mockDb.tables.scheduled_appointments.push({ id: 'v', org_id: 'o', lead_id: 'l', closer_user_id: 'closer', status: 'scheduled', appointment_type: 'close', scheduled_for: LATER })
    await visit({ status: 'cancelled' })
    expect(lead().inspection_scheduled_for).toBe(LATER)
  })
})
