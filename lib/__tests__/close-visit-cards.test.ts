/** @jest-environment node */
/**
 * Close visits (Nathan 2026-12-28): the pop-up opens the close cards for a close visit, each visit keeps its own answer, "needs another
 * visit" opens the one scheduler, and nothing people are paid or counted on moves. Real routes on the in-memory database.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
let me: Record<string, unknown> = {}
let mockDb: ReturnType<typeof import('@/lib/test-helpers/fake-db').createFakeDb>
const mockRoundRobin = jest.fn()
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/supabase/server', () => ({ createClient: () => mockDb.client, createServerClient: () => mockDb.client }))
jest.mock('@/lib/auth', () => ({ profileAllowedOnThisDeployment: () => true, requireAuthApi: async () => ({ authUser: { id: me.id }, profile: me }) }))
jest.mock('@/lib/supabase/active-session', () => ({ sessionUserRefusal: async () => null, getActiveSessionUser: async () => ({ data: { user: { id: me.id } }, error: null }) }))
jest.mock('@/lib/mfa-server', () => ({ ...jest.requireActual('@/lib/mfa-server'), getUserMfaChecked: async () => ({ data: { user: { id: me.id } } }) }))
jest.mock('@/lib/supabase-api-request-auth', () => ({ ...jest.requireActual('@/lib/supabase-api-request-auth'), getAccessTokenFromApiRequest: () => 't', resolveApiRequestAuthUser: async () => ({ user: { id: me.id }, accessToken: 't' }) }))
jest.mock('@/lib/setter-email', () => ({ sendSetterEmail: jest.fn(), getMailTransport: () => ({ sendMail: jest.fn() }) }))
jest.mock('@/lib/calendar/connection', () => ({ getCalendarClient: async () => null, calendarConnectedUserIds: async () => new Set(['closer2']) }))
jest.mock('@/lib/round-robin', () => ({ assignNextAvailableCloser: (...a: unknown[]) => mockRoundRobin(...a), getDefaultTeam: async () => 'team-1' }))
jest.mock('@/lib/cron-auth', () => ({ verifyCronSecret: () => null }))
jest.mock('next/cache', () => ({ revalidatePath: () => undefined }))

import { existsSync, readFileSync, readdirSync } from 'fs'
import { join } from 'path'

import { NextRequest } from 'next/server'

import { GET as appointments } from '@/app/api/appointments/route'
import { PATCH as changeVisit } from '@/app/api/appointments/[id]/route'
import { GET as closeContext } from '@/app/api/close-appointments/context/route'
import { GET as closeOutcomes } from '@/app/api/close-appointments/outcomes/route'
import { POST as closeSubmit } from '@/app/api/close-appointments/submit/route'
import { POST as reschedule } from '@/app/api/inspections/reschedule/route'
import { POST as scheduleClose } from '@/app/api/inspections/schedule-close/route'
import { POST as inspectionStatus } from '@/app/api/inspections/status/route'
import { bookVisitHref, feedbackHref } from '@/lib/appointment-outcome'
import { dropCloseClaim, unbookedNextVisit } from '@/lib/close-visit'
import { loadPendingPrompts } from '@/lib/dashboard-prompts'
import { fetchPeriodUnitPayLinesForUser } from '@/lib/comp-plan-period-unit-earnings'
import { CLOSE_ANSWER_SITS_FROM, fetchEffectiveSitOpportunitiesInPeriod } from '@/lib/dashboard-sit-metrics'
import { getSitOutcomeNormalizedIdSet } from '@/lib/inspection-outcomes'
import { GET as promote } from '@/app/api/cron/promote-insurance-follow-ups/route'
import { buildForecastRows, loadForecastDealList, startForecastReads } from '@/lib/forecast-rows'
import { getInsideSalesCallability, hasRepWorkingHandoffFollowUp } from '@/lib/inside-sales-follow-up'
import { leadVisitState } from '@/lib/lead-visit'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'o'
const person = (id: string, role = 'closer') => ({ id, org_id: ORG, role, full_name: id, is_super_admin: false, category_limit: null, custom_role_id: null, active: true })
const past = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
const INSPECTED = past(9)
const localDay = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

function seed(as = person('closer'), over: { settings?: Record<string, unknown>; deal?: Record<string, unknown>; close?: Record<string, unknown> } = {}) {
  me = as
  mockDb = createFakeDb(
    {
      users: [person('closer'), person('closer2'), person('setter', 'setter'), person('stranger', 'setter'), person('boss', 'owner'), person('ops', 'operations'), person('is', 'inside_sales')],
      orgs: [{ id: ORG, settings: over.settings ?? {}, timezone: 'America/New_York', default_scheduling_gap_minutes: 15 }],
      leads: [{ id: 'l', org_id: ORG, homeowner_name: 'Pat', address_text: '1 Main', owner_user_id: 'setter', closer_user_id: 'closer' }],
      opportunities: [{ id: 'd', org_id: ORG, lead_id: 'l', owner_user_id: 'inspector', setter_user_id: 'setter', status: 'in_progress', address_text: '1 Main', inspection_outcome: 'moving_to_close', inspection_outcome_at: INSPECTED, inspection_notes: 'Hail on the back slope', pipeline_stage: null, follow_up_at: null, ...over.deal }],
      scheduled_appointments: [
        { id: 'insp', org_id: ORG, lead_id: 'l', opportunity_id: 'd', closer_user_id: 'inspector', canvasser_user_id: 'setter', status: 'completed', appointment_type: 'inspection', scheduled_for: past(9), address_text: '1 Main', duration_minutes: 60 },
        { id: 'close1', org_id: ORG, lead_id: 'l', opportunity_id: 'd', closer_user_id: 'closer', canvasser_user_id: 'setter', status: 'scheduled', appointment_type: 'close', scheduled_for: past(1), address_text: '1 Main', duration_minutes: 60, ...over.close },
      ],
      inspection_status_updates: [{ id: 'isu', org_id: ORG, opportunity_id: 'd', lead_id: 'l', appointment_id: 'insp', outcome: 'moving_to_close', created_at: INSPECTED }],
      pending_status_prompts: [{ id: 'p1', org_id: ORG, appointment_id: 'close1', closer_user_id: 'closer', prompt_at: past(1), completed: false, snooze_count: 3 }],
      close_appointments: [],
      teams: [{ id: 'team-1', org_id: ORG, name: 'Sales' }],
    },
    { relations: { scheduled_appointments: { leads: { table: 'leads', fk: 'lead_id' } }, opportunities: { leads: { table: 'leads', fk: 'lead_id' } } } }
  )
}
const cookie = { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}` }
const call = async (fn: (r: never) => Promise<Response>, url: string, body?: unknown) => {
  const res = await fn(new NextRequest(`https://crm.example${url}`, { method: body ? 'POST' : 'GET', headers: cookie, ...(body ? { body: JSON.stringify(body) } : {}) }) as never)
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}
const answer = (outcome: string, more: Record<string, unknown> = {}) => call(closeSubmit as never, '/api', { opportunity_id: 'd', scheduled_appointment_id: 'close1', outcome, ...more })
const book = (more: Record<string, unknown> = {}) => call(scheduleClose as never, '/api', { original_appointment_id: 'close1', scheduled_for: `${localDay(5)}T10:00`, closer_user_id: 'closer', ...more })
const row = (table: string, id: string) => mockDb.tables[table].find((r) => r.id === id)!
const closeVisits = () => mockDb.tables.scheduled_appointments.filter((v) => v.appointment_type === 'close')

beforeEach(() => {
  mockRoundRobin.mockReset()
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  seed()
})

describe('which cards a visit opens', () => {
  it('a close visit opens the close cards; everything else keeps the visit cards', () => {
    expect(feedbackHref({ id: 'a', appointment_type: 'close', opportunity_id: 'd', lead_id: 'l' })).toBe('/appointments/close-feedback?scheduled_appointment_id=a&opportunity_id=d')
    expect(feedbackHref({ id: 'a', appointment_type: 'inspection', opportunity_id: 'd', lead_id: 'l' })).toBe('/appointments/feedback?id=a&lead_id=l')
    expect(feedbackHref({ id: 'a', lead_id: 'l' })).toBe('/appointments/feedback?id=a&lead_id=l')
  })
  it('a close visit with no deal, and an insurance call, always get a form that can finish the pop-up', () => {
    expect(feedbackHref({ id: 'a', appointment_type: 'close', opportunity_id: null, lead_id: 'l' })).toBe('/appointments/feedback?id=a&lead_id=l')
    expect(feedbackHref({ id: 'a', appointment_type: 'insurance_call', opportunity_id: 'd', lead_id: 'l' })).toBe('/appointments/feedback?id=a&lead_id=l')
  })
  it('the lead page (visits newest first) logs the newest one, by its type', () => {
    const { logVisit } = leadVisitState([{ id: 'close1', status: 'scheduled', appointment_type: 'close', scheduled_for: past(1), opportunity_id: 'd' }, { id: 'insp', status: 'completed', appointment_type: 'inspection', scheduled_for: past(9) }] as never, { status: 'inspection' } as never, false)
    expect(feedbackHref(logVisit as never)).toBe('/appointments/close-feedback?scheduled_appointment_id=close1&opportunity_id=d')
  })
  it('no screen links a feedback form by hand', () => {
    const files = (dir: string): string[] => readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
    const byHand = ['app', 'components', 'hooks'].flatMap(files).filter((f) => !/dev-harness|__tests__/.test(f) && /appointments\/feedback\?id=/.test(readFileSync(join(process.cwd(), f), 'utf8')))
    // The deal page's link is its inspection's own (never a close visit).
    expect(byHand).toEqual(['app/opportunities/[id]/OpportunityView.tsx'])
  })
  it('a page left open on the old form cannot put a close answer on the inspection', async () => {
    const res = await call(inspectionStatus as never, '/api', { appointment_id: 'close1', lead_id: 'l', outcome: 'said_no' })
    expect(res.status).toBe(409)
    expect(row('opportunities', 'd')).toMatchObject({ inspection_outcome: 'moving_to_close', status: 'in_progress' })
    expect(mockDb.tables.inspection_status_updates).toHaveLength(1)
  })
  it('a close visit with no deal is answered on the visit form: saved, and its pop-up ends', async () => {
    seed(person('closer'), { close: { opportunity_id: null } })
    expect((await call(inspectionStatus as never, '/api', { appointment_id: 'close1', lead_id: 'l', outcome: 'not_home' })).status).toBe(200)
    expect(row('pending_status_prompts', 'p1').completed).toBe(true)
  })
})

describe('a close answer', () => {
  it.each(['sold', 'said_no', 'not_home', 'rescheduled', 'needs_another_visit', 'waiting_on_insurance'])('%s: saved on its own row, the overdue pop-up ends, the inspection answer stays', async (outcome) => {
    const res = await answer(outcome, { notes: 'n' })
    expect(res.status).toBe(200)
    expect(res.json.needs_visit).toBe(outcome === 'needs_another_visit' || outcome === 'rescheduled')
    expect(mockDb.tables.close_appointments).toEqual([expect.objectContaining({ id: 'close1', scheduled_appointment_id: 'close1', outcome, notes: 'n', submitted_by: 'closer' })])
    expect(row('pending_status_prompts', 'p1').completed).toBe(true)
    expect(row('opportunities', 'd')).toMatchObject({ inspection_outcome: 'moving_to_close', inspection_outcome_at: expect.any(String), inspection_notes: 'Hail on the back slope' })
    expect(mockDb.tables.inspection_status_updates).toHaveLength(1)
    expect(row('scheduled_appointments', 'close1').status).toBe(outcome === 'not_home' ? 'no_show' : outcome === 'rescheduled' ? 'cancelled' : 'completed')
  })
  it('two taps at once and a retry: one answer, one history line, the setter told once', async () => {
    await Promise.all([answer('sold'), answer('sold')])
    await answer('sold')
    expect(mockDb.tables.close_appointments).toHaveLength(1)
    expect(mockDb.tables.activities.filter((a) => String(a.body).startsWith('Close appointment feedback')).length).toBe(1)
    const before = mockDb.tables.activities.length
    const told = mockDb.tables.notifications.length
    await answer('sold')
    expect(mockDb.tables.activities).toHaveLength(before)
    expect(mockDb.tables.notifications).toHaveLength(told)
    expect(mockDb.tables.projects).toHaveLength(1)
  })
  it('sold: won once, the deal gets its project, and the person who ran the close is credited on the open deal', async () => {
    await answer('sold')
    expect(row('opportunities', 'd')).toMatchObject({ status: 'won', owner_user_id: 'closer', setter_user_id: 'setter' })
    expect(mockDb.tables.projects).toEqual([expect.objectContaining({ opportunity_id: 'd', owner_user_id: 'closer' })])
    expect(mockDb.tables.production_jobs ?? []).toHaveLength(0)
  })
  it('a signed deal keeps its sale credit whatever is answered', async () => {
    mockDb.tables.order_form_contracts = [{ id: 'k', org_id: ORG, opportunity_id: 'd', status: 'completed', agreement_type: 'installation' }]
    await answer('sold')
    expect(row('opportunities', 'd').owner_user_id).toBe('inspector')
  })
  it('the setter hears the result without the closer’s notes', async () => {
    await answer('said_no', { notes: 'rude dog' })
    const n = mockDb.tables.notifications.filter((x) => x.recipient_user_id === 'setter')
    expect(n).toEqual([expect.objectContaining({ type: 'inspection_outcome', title: 'Close visit: Said No - Pat' })])
    expect(JSON.stringify(n)).not.toContain('rude dog')
  })
  it('answering an adjuster meeting here never marks it completed (that pays the person who booked it)', async () => {
    seed(person('closer'), { close: { appointment_type: 'insurance_follow_up' } })
    await answer('needs_another_visit')
    expect(row('scheduled_appointments', 'close1').status).toBe('scheduled')
    expect(row('pending_status_prompts', 'p1').completed).toBe(true)
  })
  it('insurance follow-up: company clock, and a retry books one visit', async () => {
    const at = { follow_up_date: '2027-01-12T10:00' }
    await answer('insurance_follow_up', at)
    expect((await answer('insurance_follow_up', at)).status).toBe(200)
    const visits = mockDb.tables.scheduled_appointments.filter((v) => v.appointment_type === 'insurance_follow_up')
    expect(visits.map((v) => v.scheduled_for)).toEqual(['2027-01-12T15:00:00.000Z'])
    seed()
    await answer('insurance_follow_up', { follow_up_date: '2027-07-12T10:00' })
    expect(mockDb.tables.scheduled_appointments.find((v) => v.appointment_type === 'insurance_follow_up')!.scheduled_for).toBe('2027-07-12T14:00:00.000Z')
  })
  it('a half-filled callback is refused before anything is saved', async () => {
    expect((await answer('not_home', { knockback_reason: 'not_ready' })).status).toBe(400)
    expect(mockDb.tables.close_appointments).toHaveLength(0)
  })
})

describe('booking the next visit', () => {
  it('as many visits as it takes: each answered visit is its own row, and each new one is its own', async () => {
    await answer('needs_another_visit')
    expect((await book()).status).toBe(200)
    const second = closeVisits().find((v) => v.id !== 'close1')!
    expect(second).toMatchObject({ opportunity_id: 'd', closer_user_id: 'closer', canvasser_user_id: 'setter', status: 'scheduled' })
    const res = await call(closeSubmit as never, '/api', { opportunity_id: 'd', scheduled_appointment_id: second.id, outcome: 'sold' })
    expect(res.status).toBe(200)
    expect(mockDb.tables.close_appointments.map((r) => [r.scheduled_appointment_id, r.outcome])).toEqual([['close1', 'needs_another_visit'], [second.id, 'sold']])
  })
  it('the pop-up asks again after the new visit, on the close cards', async () => {
    await answer('needs_another_visit')
    expect(await loadPendingPrompts(mockDb.client, { id: 'closer', org_id: ORG })).toEqual([])
    await book()
    const next = closeVisits().find((v) => v.id !== 'close1')!
    // The database queues the prompt itself, for every kind of visit with a person on it (trigger in the production schema).
    const sql = readFileSync(join(process.cwd(), 'supabase/tests/money/baseline/prod_baseline_schema.sql'), 'utf8')
    expect(sql).toContain('CREATE TRIGGER create_status_prompt_on_appointment AFTER INSERT ON public.scheduled_appointments FOR EACH ROW EXECUTE FUNCTION public.create_inspection_status_prompt();')
    expect(sql.split('CREATE FUNCTION public.create_inspection_status_prompt()')[1].split('$$;')[0]).not.toContain('appointment_type')
    mockDb.tables.pending_status_prompts.push({ id: 'p2', org_id: ORG, appointment_id: next.id, closer_user_id: next.closer_user_id, prompt_at: past(0), completed: false })
    expect((await loadPendingPrompts(mockDb.client, { id: 'closer', org_id: ORG })).map((p) => p.id)).toEqual(['p2'])
    expect(feedbackHref(next as never)).toBe(`/appointments/close-feedback?scheduled_appointment_id=${next.id}&opportunity_id=d`)
  })
  it('taking a visit off the calendar keeps the answers of the visits around it', async () => {
    await book()
    const second = closeVisits().find((v) => v.id !== 'close1')!
    await call(closeSubmit as never, '/api', { opportunity_id: 'd', scheduled_appointment_id: second.id, outcome: 'needs_another_visit' })
    me = person('boss', 'owner')
    const res = await changeVisit(new NextRequest('https://crm.example/api', { method: 'PATCH', headers: cookie, body: JSON.stringify({ status: 'cancelled' }) }) as never, { params: { id: 'close1' } } as never)
    expect(res.status).toBe(200)
    expect(mockDb.tables.close_appointments.map((r) => [r.scheduled_appointment_id, r.outcome])).toEqual([[second.id, 'needs_another_visit']])
  })
  it('two taps at once and a later retry: one visit, one close row', async () => {
    const [a, b] = await Promise.all([book(), book()])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect((await book()).json).toMatchObject({ success: true, already_booked: true })
    expect(closeVisits()).toHaveLength(2)
    expect(mockDb.tables.close_appointments).toHaveLength(1)
  })
  it('round robin: two taps call the rotation once, with the same arguments as before', async () => {
    mockRoundRobin.mockImplementation(async () => {
      mockDb.tables.scheduled_appointments.push({ id: 'rr', org_id: ORG, opportunity_id: 'd', lead_id: 'l', closer_user_id: 'closer2', scheduled_for: new Date(`${localDay(5)}T15:00:00Z`).toISOString(), status: 'scheduled' })
      return { success: true, appointmentId: 'rr', closerId: 'closer2', closerName: 'closer2', googleEventId: 'g' }
    })
    await Promise.all([book({ use_round_robin: true, team_id: 'team-1' }), book({ use_round_robin: true, team_id: 'team-1' })])
    expect(mockRoundRobin).toHaveBeenCalledTimes(1)
    const [, team, , minutes, lead, deal, , setter, org, tz, details, gap, buffer] = mockRoundRobin.mock.calls[0]
    expect({ team, minutes, lead, deal, setter, org, tz, gap, label: details.eventLabel, buffer: typeof buffer }).toEqual({ team: 'team-1', minutes: 60, lead: 'l', deal: 'd', setter: 'setter', org: ORG, tz: undefined, gap: 15, label: 'close', buffer: 'number' })
    expect(row('scheduled_appointments', 'rr').appointment_type).toBe('close')
  })
  it('nobody free: nothing is left behind, and the same time can be tried again', async () => {
    mockRoundRobin.mockResolvedValue({ success: false, error: 'No available closers at that time' })
    expect((await book({ use_round_robin: true })).status).toBe(409)
    expect(mockDb.tables.close_appointments).toHaveLength(0)
    expect((await book()).status).toBe(200)
  })
  it('a booking the server never finished can be taken over after a while, not at once', async () => {
    const real = mockDb.tables.scheduled_appointments
    await book()
    const claim = mockDb.tables.close_appointments[0]
    mockDb.tables.scheduled_appointments = real.filter((v) => v.id === 'insp' || v.id === 'close1')
    claim.scheduled_appointment_id = null
    expect((await book()).status).toBe(409)
    claim.created_at = past(1)
    expect((await book()).status).toBe(200)
    expect(mockDb.tables.close_appointments).toHaveLength(1)
  })
  it('a hold on a time that carries an answer is never taken over or thrown away', async () => {
    await book()
    const held = mockDb.tables.close_appointments[0]
    mockDb.tables.scheduled_appointments = mockDb.tables.scheduled_appointments.filter((v) => v.id === 'insp' || v.id === 'close1')
    Object.assign(held, { scheduled_appointment_id: null, created_at: past(1), outcome: 'said_no', outcome_submitted_at: past(0.5) })
    expect((await book()).status).toBe(409)
    expect(mockDb.tables.close_appointments[0].created_at).toBe(held.created_at)
    await dropCloseClaim(mockDb.client, ORG, held.id as string)
    expect(mockDb.tables.close_appointments).toHaveLength(1)
    Object.assign(mockDb.tables.close_appointments[0], { outcome: null, outcome_submitted_at: null })
    await dropCloseClaim(mockDb.client, ORG, held.id as string)
    expect(mockDb.tables.close_appointments).toHaveLength(0)
  })
  it('inside sales waits until after the booked visit', async () => {
    await answer('needs_another_visit')
    const held = row('opportunities', 'd')
    expect(hasRepWorkingHandoffFollowUp(held as never)).toBe(true)
    expect(getInsideSalesCallability(held as never)?.callableNow).toBe(false)
    await book()
    expect(Date.parse(String(row('opportunities', 'd').follow_up_at))).toBeGreaterThan(Date.now() + 6 * 86_400_000)
  })
  it('from a deal whose visit was never on the calendar', async () => {
    expect((await call(scheduleClose as never, '/api', { opportunity_id: 'd', scheduled_for: `${localDay(3)}T09:00`, closer_user_id: 'closer' })).status).toBe(200)
    expect(closeVisits().at(-1)).toMatchObject({ opportunity_id: 'd', lead_id: 'l', address_text: '1 Main' })
  })
  it('someone who does not book visits: told so, no scheduler, nothing written; the people on the visit and the office may', async () => {
    seed(person('stranger', 'setter'))
    expect((await call(closeContext as never, '/api?opportunity_id=d&scheduled_appointment_id=close1&book=1')).json).toMatchObject({ can_book: false, users: [], teams: [] })
    expect((await book()).status).toBe(403)
    expect(closeVisits()).toHaveLength(1)
    for (const who of [person('setter', 'setter'), person('closer'), person('boss', 'owner'), person('ops', 'operations'), person('is', 'inside_sales')]) {
      seed(who as never)
      expect([who.id, (await call(closeContext as never, '/api?opportunity_id=d&scheduled_appointment_id=close1&book=1')).json.can_book]).toEqual([who.id, true])
    }
  })
  it('the scheduler opens on the person who ran the visit, calendar or not; what they wrote about the customer is not handed to the booking (it reaches the setter)', async () => {
    await answer('needs_another_visit', { notes: 'Bring the shingle board' })
    const { json } = await call(closeContext as never, '/api?opportunity_id=d&scheduled_appointment_id=close1&book=1')
    expect(json).toMatchObject({ closer_user_id: 'closer', opportunity: { customer_name: 'Pat', address_text: '1 Main' } })
    expect(json.users).toEqual([{ id: 'closer', full_name: 'closer', has_calendar: false }, { id: 'closer2', full_name: 'closer2', has_calendar: true }])
    expect(JSON.stringify(json)).not.toContain('shingle')
  })
  it('"Reschedule" on a close visit is a close answer too', async () => {
    expect((await call(reschedule as never, '/api', { original_appointment_id: 'close1', new_scheduled_for: `${localDay(4)}T11:00` })).status).toBe(200)
    expect(mockDb.tables.inspection_status_updates).toHaveLength(1)
    expect(mockDb.tables.close_appointments.map((r) => r.outcome ?? null)).toEqual(['rescheduled', null])
  })
})

describe('not booked yet', () => {
  const owed = () => unbookedNextVisit(mockDb.client, { orgId: ORG, opportunityId: 'd', inspectionOutcome: row('opportunities', 'd').inspection_outcome as string, closeOutcomes: null })
  it('the deal says so from the answer until the visit is booked', async () => {
    expect(await owed()).toBeNull() // the close visit is still waiting for its answer
    await answer('needs_another_visit')
    expect(await owed()).toEqual({ visitId: 'close1' })
    await book()
    expect(await owed()).toBeNull()
  })
  it('Moving to close with no close visit; never on a deal with an old close visit, or after sold', async () => {
    mockDb.tables.scheduled_appointments = mockDb.tables.scheduled_appointments.filter((v) => v.id === 'insp')
    expect(await owed()).toEqual({ visitId: 'insp' })
    seed(person('closer'), { close: { status: 'completed' } })
    expect(await owed()).toBeNull()
    await answer('sold')
    expect(await owed()).toBeNull()
  })
  it('a close visit with no deal, answered "Moving to close" on the visit cards, says so too', async () => {
    seed(person('closer'), { close: { status: 'completed' } })
    const said = (inspectionOutcomeAt: string) => unbookedNextVisit(mockDb.client, { orgId: ORG, opportunityId: 'd', inspectionOutcome: 'moving_to_close', inspectionOutcomeAt, closeOutcomes: null })
    expect(await said(past(0))).toEqual({ visitId: 'close1' })
    expect(await said(INSPECTED)).toBeNull()
  })
  it('the link carries the deal and the visit', () => expect(bookVisitHref('d', 'v')).toBe('/appointments/close-feedback?opportunity_id=d&scheduled_appointment_id=v&book=1'))
})

describe('the numbers', () => {
  const sits = (eligibilityMode: 'latest' | 'first_qualifying') =>
    fetchEffectiveSitOpportunitiesInPeriod(mockDb.client, { orgId: ORG, startIso: past(400), endIso: past(-1), sitOutcomeIdSet: getSitOutcomeNormalizedIdSet(null), eligibilityMode }).then((r) => r.map((x) => [x.id, x.setter_user_id, x.inspection_outcome_at]))
  it.each(['sold', 'said_no', 'not_home', 'needs_another_visit', 'rescheduled'])('inspection was a sit: sit pay and the sits count are the same before and after "%s"', async (outcome) => {
    const [pay, board] = [await sits('first_qualifying'), await sits('latest')]
    expect(pay).toHaveLength(1)
    await answer(outcome)
    expect(await sits('first_qualifying')).toEqual(pay)
    expect(await sits('latest')).toEqual(board)
  })
  it('old answers logged on the inspection form keep paying and counting as they did', async () => {
    mockDb.tables.inspection_status_updates.push({ id: 'old', org_id: ORG, opportunity_id: 'd', lead_id: 'l', appointment_id: 'close1', outcome: 'said_no', created_at: past(1) })
    expect(await sits('first_qualifying')).toEqual([['d', 'setter', mockDb.tables.inspection_status_updates[0].created_at]])
    expect(await sits('latest')).toEqual([['d', 'setter', mockDb.tables.inspection_status_updates[1].created_at]])
  })
  it('the appointments list still shows how a close visit went, and no longer asks', async () => {
    await answer('needs_another_visit', { notes: 'x' })
    const { json } = await call(appointments as never, '/api/appointments?filter=past')
    expect(json.appointments.find((a: { id: string }) => a.id === 'close1')).toMatchObject({ status: 'completed', feedback: { outcome: 'Needs Another Visit', notes: 'x' } })
  })
})

describe('a company that is not a roofer (its own words, no insurance, no calendars)', () => {
  it('no insurance answers are offered, and the flow is the same', async () => {
    seed(person('closer'), { settings: { profile: { id: 'lawn_landscape', version: 1 }, features: { insurance: false } } })
    const { json } = await call(closeOutcomes as never, '/api')
    const ids = json.outcomes.map((o: { id: string }) => o.id)
    expect(ids).toEqual(expect.arrayContaining(['sold', 'needs_another_visit', 'said_no', 'not_home']))
    expect(ids.filter((i: string) => i.includes('insurance'))).toEqual([])
    expect((await answer('needs_another_visit')).json.needs_visit).toBe(true)
    expect((await book()).status).toBe(200)
  })
  it('a company’s own answer that kept the built-in name still opens the scheduler', async () => {
    seed(person('closer'), { settings: { close_outcomes: [{ id: 'outcome_17', label: 'Needs another visit', active: true, sort_order: 0 }] } })
    expect((await answer('outcome_17')).json.needs_visit).toBe(true)
  })
})

describe('every answer corrected to every other', () => {
  const ALL = ['sold', 'said_no', 'needs_another_visit', 'waiting_on_insurance', 'not_home', 'rescheduled']
  /** The inspection form's word for it: what main did with the same tap. */
  const MAIN: Record<string, string> = { sold: 'sale', said_no: 'said_no', needs_another_visit: 'moving_to_close', waiting_on_insurance: 'insurance_follow_up', not_home: 'not_home', rescheduled: 'rescheduled' }
  const pairs = ALL.flatMap((a) => ALL.filter((b) => b !== a).map((b) => [a, b] as const))
  const onMain = async (outcome: string) => {
    // Main's route is this one without the close-visit guard.
    Object.assign(row('scheduled_appointments', 'close1'), { appointment_type: 'inspection' })
    expect((await call(inspectionStatus as never, '/api', { appointment_id: 'close1', lead_id: 'l', outcome: MAIN[outcome] })).status).toBe(200)
    Object.assign(row('scheduled_appointments', 'close1'), { appointment_type: 'close' })
  }
  it.each(pairs)('%s, then %s: the deal ends where it does on main, or open where main left it closed by mistake', async (a, b) => {
    await onMain(a); await onMain(b)
    const main = row('opportunities', 'd').status
    seed()
    expect([(await answer(a)).status, (await answer(b)).status]).toEqual([200, 200])
    // Main leaves "Not home" / "Rescheduled" on a deal it had just closed; nobody signed, so it is open again.
    const undone = (b === 'not_home' || b === 'rescheduled') && (a === 'sold' || a === 'said_no')
    expect(main).toBe(undone ? (a === 'sold' ? 'won' : 'lost') : { sale: 'won', said_no: 'lost' }[MAIN[b]] ?? 'in_progress')
    expect(row('opportunities', 'd').status).toBe(undone ? 'in_progress' : main)
  })
  it('a deal lost before, with a new close visit: an open answer opens it again, and inside sales gets its follow-up', async () => {
    seed(person('closer'), { deal: { status: 'lost' } })
    await answer('needs_another_visit')
    expect(row('opportunities', 'd')).toMatchObject({ status: 'in_progress', follow_up_at: expect.any(String) })
  })
  const HAND = (status: string, closed_at: string | null) => seed(person('closer'), { deal: { status, closed_at } })
  const OPEN = ['needs_another_visit', 'waiting_on_insurance', 'not_home', 'rescheduled']
  it.each(['not_home', 'rescheduled'])('%s on a deal the office marked lost after the visit: stays lost; a visit after it was lost opens it', async (o) => {
    HAND('lost', past(0.5)) // the visit was a day ago
    await answer(o)
    expect(row('opportunities', 'd').status).toBe('lost')
    HAND('lost', past(3))
    await answer(o)
    expect(row('opportunities', 'd').status).toBe('in_progress')
    HAND('lost', null) // no date kept: leave it
    await answer(o)
    expect(row('opportunities', 'd').status).toBe('lost')
  })
  it('the office marked it lost, the closer said "Said no" too, then "Not home": still the office’s decision', async () => {
    HAND('lost', past(0.5))
    await answer('said_no'); await answer('not_home')
    expect(row('opportunities', 'd').status).toBe('lost')
  })
  it.each(OPEN)('%s on a deal won by hand: stays won, before and after the visit', async (o) => {
    for (const at of [past(0.5), past(3), null]) {
      HAND('won', at)
      expect((await answer(o)).status).toBe(200)
      expect(row('opportunities', 'd').status).toBe('won')
    }
  })
  it.each(OPEN)('%s on a deal whose job was cancelled: left as it is, won or lost', async (o) => {
    for (const status of ['won', 'lost']) {
      HAND(status, past(3))
      mockDb.tables.projects = [{ id: 'pr', org_id: ORG, opportunity_id: 'd' }]
      mockDb.tables.production_jobs = [{ id: 'j', org_id: ORG, project_id: 'pr', status: 'cancelled' }]
      await answer(o)
      expect(row('opportunities', 'd').status).toBe(status)
    }
  })
  it('an approved quote keeps a won deal won, and never holds a deal at lost', async () => {
    for (const [status, after] of [['won', 'won'], ['lost', 'in_progress']]) {
      HAND(status, past(0.5))
      mockDb.tables.proposals = [{ id: 'q', org_id: ORG, opportunity_id: 'd', status: 'accepted' }]
      await answer('needs_another_visit')
      expect(row('opportunities', 'd').status).toBe(after)
    }
    seed()
    await answer('said_no')
    mockDb.tables.proposals = [{ id: 'q', org_id: ORG, opportunity_id: 'd', status: 'accepted' }]
    await answer('not_home')
    expect(row('opportunities', 'd').status).toBe('in_progress')
  })
  it('this visit’s "Sold" is taken back only while nobody else closed the deal since', async () => {
    await answer('sold')
    row('opportunities', 'd').closed_at = new Date().toISOString()
    await answer('needs_another_visit')
    expect(row('opportunities', 'd').status).toBe('in_progress')
    // The office wins it by hand a day later.
    Object.assign(row('opportunities', 'd'), { status: 'won', closed_at: past(-1) })
    await answer('not_home')
    expect(row('opportunities', 'd').status).toBe('won')
  })
  const sign = () => void (mockDb.tables.order_form_contracts = [{ id: 'k', org_id: ORG, opportunity_id: 'd', status: 'completed', agreement_type: 'installation' }])
  it.each(ALL)('signed and won, then %s: stays won', async (b) => {
    seed(person('closer'), { deal: { status: 'won' } }); sign()
    const res = await answer(b)
    expect(row('opportunities', 'd').status).toBe('won')
    if (b !== 'said_no') return expect(res.status).toBe(200)
    expect(res).toMatchObject({ status: 409, json: { error: expect.stringContaining('This deal is signed') } })
    expect(mockDb.tables.close_appointments).toHaveLength(0)
    expect(row('pending_status_prompts', 'p1').completed).toBe(false)
  })
  it('won by an approved quote: "Needs another visit" does not take the approval back', async () => {
    seed(person('closer'), { deal: { status: 'won' } })
    mockDb.tables.proposals = [{ id: 'q', org_id: ORG, opportunity_id: 'd', status: 'accepted' }]
    await answer('needs_another_visit')
    expect(row('opportunities', 'd').status).toBe('won')
  })
})

describe('a try that stops half way', () => {
  /** The nth write throws, as when the server dies there. */
  const dieAt = (n: number) => {
    const client = mockDb.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }
    const from = client.from
    let k = 0
    client.from = (t) => {
      const b = from(t)
      for (const op of ['insert', 'update', 'upsert'] as const) {
        const real = b[op]
        b[op] = (...a) => { if (k++ === n) throw new Error('server died'); return real(...a) }
      }
      return b
    }
    return () => { client.from = from; return k }
  }
  const state = () => ({
    deal: row('opportunities', 'd').status, visit: row('scheduled_appointments', 'close1').status, asked: row('pending_status_prompts', 'p1').completed,
    answers: mockDb.tables.close_appointments.map((r) => r.outcome), projects: mockDb.tables.projects?.length ?? 0,
    lines: (mockDb.tables.activities ?? []).map((a) => String(a.body)).sort(), told: (mockDb.tables.notifications ?? []).map((x) => x.title),
  })
  it.each(['sold', 'said_no', 'needs_another_visit'])('%s: died at any write, sent again = the same as once, and it keeps asking until all is done', async (outcome) => {
    const count = dieAt(-1)
    await answer(outcome)
    const writes = count()
    const whole = state()
    expect(whole.asked).toBe(true)
    expect(writes).toBeGreaterThan(5)
    for (let n = 0; n < writes; n++) {
      seed()
      const back = dieAt(n)
      const first = await answer(outcome)
      back()
      expect([n, first.status]).toEqual([n, 500])
      expect([n, row('pending_status_prompts', 'p1').completed]).toEqual([n, false])
      expect((await answer(outcome)).status).toBe(200)
      expect([n, state()]).toEqual([n, whole])
    }
  })
  it('the database refuses the deal update: told so, and the pop-up keeps asking', async () => {
    const client = mockDb.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => any> }
    const from = client.from
    client.from = (t) => {
      const b = from(t)
      if (t === 'opportunities') b.update = () => { const q: any = { eq: () => q, select: async () => ({ data: null, error: { message: 'no' } }) }; return q }
      return b
    }
    expect(await answer('sold')).toMatchObject({ status: 500, json: { error: expect.stringContaining('Send it again') } })
    expect(row('pending_status_prompts', 'p1').completed).toBe(false)
    client.from = from
    expect((await answer('sold')).status).toBe(200)
    expect(row('opportunities', 'd').status).toBe('won')
  })
})

describe('sit pay, side by side with main', () => {
  const WEEKS = ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25'].map((d) => `${d}T05:00:00.000Z`)
  const MAIN: Record<string, string> = { sold: 'sale', said_no: 'said_no', needs_another_visit: 'moving_to_close', waiting_on_insurance: 'insurance_follow_up', not_home: 'not_home', rescheduled: 'rescheduled' }
  const at = (iso: string) => jest.setSystemTime(new Date(iso))
  beforeEach(() => void jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'queueMicrotask'] }))
  afterEach(() => void jest.useRealTimers())
  const world = (inspection: string | null, corrections: boolean) => {
    at('2027-01-05T15:00:00Z')
    seed()
    Object.assign(mockDb.tables.orgs[0], { inside_sales_sit_credit_enabled: true, inside_sales_sit_credit_effective_from: '2026-01-01' })
    Object.assign(mockDb.tables.opportunities[0], { inspection_outcome: inspection, inspection_outcome_at: inspection ? '2027-01-05T15:00:00.000Z' : null })
    mockDb.tables.inspection_status_updates = inspection ? [{ id: 'isu', org_id: ORG, opportunity_id: 'd', lead_id: 'l', appointment_id: 'insp', outcome: inspection, created_at: '2027-01-05T15:00:00.000Z' }] : []
    // Inside sales booked an adjuster meeting that happened: paid once, and not again to someone already paid for the sit.
    if (corrections) mockDb.tables.scheduled_appointments.push({ id: 'adj', org_id: ORG, lead_id: 'l', opportunity_id: 'd', closer_user_id: 'closer', status: 'completed', appointment_type: 'adjuster_meeting', scheduled_for: '2027-01-20T15:00:00.000Z', inside_sales_booked_by_user_id: 'setter' })
  }
  const paid = async () => {
    const out: unknown[] = []
    for (const who of ['setter', 'is', 'closer', 'inspector'])
      for (let w = 0; w < WEEKS.length - 1; w++) {
        const { sitLines } = await fetchPeriodUnitPayLinesForUser(mockDb.client, { orgId: ORG, userId: who, startIso: WEEKS[w], endIso: WEEKS[w + 1], unitTypes: ['sit'], sitRate: 50, saleRate: 0 })
        for (const l of sitLines) out.push([who, w, l.amount, l.eventDate])
      }
    return out
  }
  const inspections = [null, 'moving_to_close', 'not_home', 'rescheduled', 'said_no']
  const answers: string[][] = [...Object.keys(MAIN).map((a) => [a]), ...Object.keys(MAIN).flatMap((a) => Object.keys(MAIN).map((b) => [a, b])), ['not_home', 'needs_another_visit', 'sold'], ['said_no', 'not_home', 'sold']]
  const cases = inspections.flatMap((i) => answers.map((a) => [i, a.join(' > '), a] as const))
  it.each(cases)('inspection %s, close visit answered %s: the same lines in the same weeks', async (inspection, _name, said) => {
    for (const booker of [false, true]) {
      const days = ['2027-01-07T16:00:00Z', '2027-01-13T16:00:00Z', '2027-01-19T16:00:00Z']
      world(inspection, booker)
      for (const [k, o] of Array.from(said.entries())) {
        at(days[k])
        Object.assign(row('scheduled_appointments', 'close1'), { appointment_type: 'inspection' })
        expect((await call(inspectionStatus as never, '/api', { appointment_id: 'close1', lead_id: 'l', outcome: MAIN[o] })).status).toBe(200)
        Object.assign(row('scheduled_appointments', 'close1'), { appointment_type: 'close' })
      }
      const main = await paid()
      world(inspection, booker)
      for (const [k, o] of Array.from(said.entries())) {
        at(days[k])
        expect((await answer(o)).status).toBe(200)
      }
      expect(await paid()).toEqual(main)
      // It is a real comparison: someone is paid wherever anybody sat down.
      const sat = [inspection ?? '', ...said].some((o) => !['', 'not_home', 'rescheduled'].includes(o))
      expect(main.length).toBe(sat || booker ? 1 : 0)
    }
  })
  it('an answer from before the release, on the close form, pays nothing (as on main)', async () => {
    world('not_home', false)
    mockDb.tables.close_appointments = [{ id: 'old', org_id: ORG, opportunity_id: 'd', scheduled_appointment_id: 'close1', outcome: 'sold', outcome_submitted_at: new Date(Date.parse(CLOSE_ANSWER_SITS_FROM) - 1000).toISOString(), scheduled_for: past(1) }]
    const all = await fetchEffectiveSitOpportunitiesInPeriod(mockDb.client, { orgId: ORG, startIso: '2020-01-01T00:00:00Z', endIso: '2030-01-01T00:00:00Z', sitOutcomeIdSet: getSitOutcomeNormalizedIdSet(null), eligibilityMode: 'first_qualifying' })
    expect(all).toEqual([])
  })
  it('a visit corrected to "Not home" and then taken off the calendar still pays what its first answer earned, as on main', async () => {
    world('not_home', false)
    at('2027-01-07T16:00:00Z'); await answer('said_no')
    at('2027-01-08T16:00:00Z'); await answer('not_home')
    const before = await paid()
    expect(before).toHaveLength(1)
    me = person('boss', 'owner')
    expect((await changeVisit(new NextRequest('https://crm.example/api', { method: 'PATCH', headers: cookie, body: JSON.stringify({ status: 'cancelled' }) }) as never, { params: { id: 'close1' } } as never)).status).toBe(200)
    expect(await paid()).toEqual(before)
  })
  it('the release time is one constant: a close answer a moment before it pays nothing, as on main, and from it on it pays', async () => {
    const from = Date.parse(CLOSE_ANSWER_SITS_FROM)
    const range = { orgId: ORG, startIso: '2020-01-01T00:00:00Z', endIso: '2030-01-01T00:00:00Z', sitOutcomeIdSet: getSitOutcomeNormalizedIdSet(null), eligibilityMode: 'first_qualifying' as const }
    for (const [ms, sits] of [[from - 1, 0], [from, 1]]) {
      world('not_home', false)
      at(new Date(ms).toISOString())
      expect((await answer('sold')).status).toBe(200)
      expect(await fetchEffectiveSitOpportunitiesInPeriod(mockDb.client, range)).toHaveLength(sits)
    }
    const files = (dir: string): string[] => readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [`${dir}/${e.name}`] : []))
    const text = ['app', 'lib'].flatMap(files).map((f) => [f, readFileSync(join(process.cwd(), f), 'utf8')] as const)
    expect(text.filter(([, s]) => s.includes('CLOSE_ANSWER_SITS_FROM')).map(([f]) => f)).toEqual(['lib/dashboard-sit-metrics.ts'])
    expect(text.find(([f]) => f === 'lib/dashboard-sit-metrics.ts')![1].match(/CLOSE_ANSWER_SITS_FROM = '[^']+' \/\/ set at merge/g)).toHaveLength(1)
  })
  it('a failed read of the close answers stops pay instead of paying less', async () => {
    world('not_home', false)
    const client = mockDb.client as unknown as { from: (t: string) => any }
    const from = client.from
    client.from = (t) => { if (t !== 'close_appointments') return from(t); const q: any = new Proxy({}, { get: (_x, k) => (k === 'then' ? (r: any) => Promise.resolve({ data: null, error: { message: 'down' } }).then(r) : () => q) }); return q }
    await expect(paid()).rejects.toThrow('down')
  })
})

describe('inside sales and a booked visit', () => {
  it('holds off after the nightly job already put the deal in its queue, and the job leaves a deal with a visit to come alone', async () => {
    await answer('needs_another_visit')
    Object.assign(row('opportunities', 'd'), { pipeline_stage: 'inside_sales_insurance_follow_up', follow_up_at: past(0) })
    expect(getInsideSalesCallability(row('opportunities', 'd') as never)?.callableNow).toBe(true)
    await book()
    expect(getInsideSalesCallability(row('opportunities', 'd') as never)?.callableNow).toBe(false)
    // Waiting its turn and overdue, visit booked: not promoted. Without the visit it is.
    const due = () => Object.assign(row('opportunities', 'd'), { pipeline_stage: 'rep_working_insurance_follow_up', follow_up_at: past(1), inspection_outcome_at: past(8) })
    due()
    expect((await promote(new NextRequest('https://crm.example/api/cron') as never)).status).toBe(200)
    expect(row('opportunities', 'd').pipeline_stage).toBe('rep_working_insurance_follow_up')
    mockDb.tables.scheduled_appointments = mockDb.tables.scheduled_appointments.filter((v) => v.id === 'insp' || v.id === 'close1')
    await promote(new NextRequest('https://crm.example/api/cron') as never)
    expect(row('opportunities', 'd').pipeline_stage).toBe('inside_sales_insurance_follow_up')
  })
  it('the answer sent again after the booking does not bring the call forward', async () => {
    await answer('needs_another_visit')
    await book()
    const held = row('opportunities', 'd').follow_up_at
    await answer('needs_another_visit')
    expect(row('opportunities', 'd').follow_up_at).toBe(held)
  })
})

it('screen and booking ask about the same people: whoever may see the scheduler may book, and the other way round', async () => {
  for (const [table, id, field] of [['scheduled_appointments', 'close1', 'closer_user_id'], ['scheduled_appointments', 'close1', 'canvasser_user_id'], ['opportunities', 'd', 'owner_user_id'], ['opportunities', 'd', 'setter_user_id'], ['leads', 'l', 'owner_user_id'], ['leads', 'l', 'closer_user_id']] as const) {
    seed(person('stranger', 'setter'))
    row(table, id)[field] = 'stranger'
    const screen = (await call(closeContext as never, '/api?opportunity_id=d&scheduled_appointment_id=close1&book=1')).json.can_book
    expect([field, table, screen, (await book()).status]).toEqual([field, table, true, 200])
  }
})

describe('what is gone', () => {
  const GONE = ['app/api/opportunities/[id]/inspection-photos', 'app/api/opportunities/[id]/inspection-result', 'app/api/cron/cleanup-inspection-photos', 'components/inspection/CloseVisitDebriefWizard.tsx', 'components/inspection/close-visit-shared.tsx', 'lib/closer-briefing-email.ts']
  it('the debrief, its photo upload and its delete job; nothing in the website or the iPhone app calls them (a stray call is a plain 404)', () => {
    expect(GONE.filter((p) => existsSync(join(process.cwd(), p)))).toEqual([])
    const files = (dir: string): string[] => readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.(tsx?|swift)$/.test(e.name) && !/\.test\./.test(e.name) ? [`${dir}/${e.name}`] : []))
    const callers = ['app', 'components', 'hooks', 'lib', 'ARX Sales'].flatMap(files).filter((f) => /\/inspection-photos[`'"/]|\/inspection-result[`'"/]|cleanup-inspection-photos/.test(readFileSync(join(process.cwd(), f), 'utf8')))
    expect(callers).toEqual([])
    expect(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')).not.toContain('cleanup-inspection-photos')
  })
})

describe('the forecast reads the newest answer, inspection or close visit', () => {
  const rowOf = async () => {
    const now = Date.now()
    const settings = Promise.resolve(mockDb.tables.orgs?.find((o) => o.id === ORG)?.settings)
    const rows = buildForecastRows(await loadForecastDealList(mockDb.client, ORG, startForecastReads(mockDb.client, ORG), 'boss', now, settings), { shape: 'field', now, averageSale: null })
    return Array.from(rows.values()).find((r) => r.ids.includes('d'))?.key
  }
  it('said no at the inspection, then "Needs another visit" at a close visit: live again, not "said no"', async () => {
    seed(person('closer'), { deal: { inspection_outcome: 'said_no', created_at: past(20), updated_at: past(9) } })
    expect(await rowOf()).toBe('said_no')
    await answer('needs_another_visit')
    expect(await rowOf()).not.toBe('said_no')
    // The office opens a deal again after "Said no" at the close: its last result is still that no, as on main.
    await answer('said_no')
    row('opportunities', 'd').status = 'open'
    expect(await rowOf()).toBe('said_no')
  })
})
