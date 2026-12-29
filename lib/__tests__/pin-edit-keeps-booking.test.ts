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
jest.mock('@/lib/calendar/connection', () => ({ getCalendarClient: async () => null }))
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
  mockDb = createFakeDb({
    orgs: [{ id: 'o', name: 'Roofer', timezone: 'America/New_York', settings: { profile: 'roofing' } }],
    users: [mockBoss, { id: 'closer', org_id: 'o', role: 'closer', active: true, full_name: 'Closer' }],
    teams: [], canvass_knocks: [], appointment_types: [], opportunities: [], close_appointments: [], pending_status_prompts: [], activities: [], customers: [],
    leads: [{ id: 'l', org_id: 'o', source: 'canvass', status: 'inspection', lat: 35, lng: -80, address_text: '9 Birch Ln', homeowner_name: 'Dana', phone: '7045550142', owner_user_id: 'setter', canvass_disposition: 'hot_lead', created_at: WHEN, updated_at: WHEN, ...booking }],
    scheduled_appointments: [{ id: 'v', org_id: 'o', lead_id: 'l', closer_user_id: 'closer', canvasser_user_id: 'setter', status: 'scheduled', appointment_type: 'inspection', scheduled_for: WHEN, duration_minutes: 60 }],
  })
})
afterEach(() => jest.restoreAllMocks())

const lead = () => mockDb.tables.leads[0]
const req = (method: string, body: Row) => new NextRequest('http://x.test/api', { method, body: JSON.stringify(body) })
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

  it('nothing but the id is a visit, not an error', async () => {
    expect(await save({ lead_id: 'l' })).toBe(200)
    expect(lead()).toMatchObject(booking)
  })
})

it('a booking still writes both', async () => {
  Object.assign(lead(), { closer_user_id: null, inspection_scheduled_for: null })
  mockDb.tables.scheduled_appointments.length = 0
  await save({ lead_id: 'l', schedule_inspection: true, inspection_scheduled_for: '2027-01-05T10:00', use_round_robin: false })
  expect(lead().inspection_scheduled_for).toBe(WHEN)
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
  it('a lead that shows another visit, and a close visit, are left alone', async () => {
    lead().inspection_scheduled_for = LATER
    await visit({ status: 'cancelled' })
    expect(lead().inspection_scheduled_for).toBe(LATER)
    mockDb.tables.scheduled_appointments.push({ id: 'v', org_id: 'o', lead_id: 'l', closer_user_id: 'closer', status: 'scheduled', appointment_type: 'close', scheduled_for: LATER })
    await visit({ status: 'cancelled' })
    expect(lead().inspection_scheduled_for).toBe(LATER)
  })
})
