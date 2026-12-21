/** @jest-environment node */
/**
 * Pin follow-ups (owner 2026-12-21): from a canvass pin, a timed task for the rep that lands on their own calendar as
 * "Follow up: <address> — <note>". Private tasks stay "Private task". Works before migration 202612210110 (no pin link).
 */
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
let created = 0
const calendar = {
  provider: 'google' as const,
  createEvent: jest.fn(async (e: Record<string, unknown>): Promise<Record<string, unknown>> => ({ ...e, id: `ev${++created}` })),
  updateEvent: jest.fn(async (_id: string, e: Record<string, unknown>) => e),
  deleteEvent: jest.fn(async () => undefined),
}
const connected = new Set<string>()
jest.mock('@/lib/calendar/connection', () => ({
  getCalendarClient: async (_admin: unknown, userId: string) => (connected.has(userId) ? calendar : null),
  calendarConnectedUserIds: async (_admin: unknown, ids: string[]) => new Set(ids.filter((x) => connected.has(x))),
}))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { buildTaskEvent } from '@/lib/reminder-calendar'
import { createReminder, parseReminderInput, reminderHref, resetReminderColumnCacheForTests, updateReminder } from '@/lib/reminders'
import { createPinFollowUp, followUpBody, followUpPresets, loadPinFollowUps, readPinFollowUpInput } from '@/lib/pin-follow-up'

const ORG = '11111111-1111-4111-8111-111111111111'
const ORG_B = '22222222-2222-4222-8222-222222222222'
const NY = 'America/New_York'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [REP, OTHER, PIN, PIN_OTHER, PIN_B, OUTSIDER, SALES_LEAD, OWNPINS] = [1, 2, 3, 4, 5, 6, 7, 8].map(id)
// Fri Nov 20 2026, 3:30 PM in New York.
const NOW = new Date('2026-11-20T20:30:00Z')
const TOMORROW = '2026-11-21'
const rep = { id: REP, org_id: ORG, full_name: 'Rep', role: 'sales_rep', active: true }

let seq = 100
const make = (o: { features?: Record<string, boolean>; visibility?: string } = {}) =>
  createFakeDb({
    orgs: [{ id: ORG, timezone: NY, settings: { features: o.features ?? { reminders: true, canvassing: true } } }, { id: ORG_B, timezone: NY, settings: {} }],
    users: [
      { id: REP, org_id: ORG, active: true, full_name: 'Rep', role: 'sales_rep', canvass_pin_visibility: o.visibility ?? 'org', team_id: null, region_id: null },
      { id: OTHER, org_id: ORG, active: true, full_name: 'Other', role: 'sales_rep', canvass_pin_visibility: 'org', team_id: null, region_id: null },
      { id: OUTSIDER, org_id: ORG_B, active: true, full_name: 'B person', role: 'sales_rep' },
      { id: OWNPINS, org_id: ORG, active: true, full_name: 'Own pins only', role: 'sales_rep', canvass_pin_visibility: 'own', team_id: null, region_id: null },
    ],
    leads: [
      { id: PIN, org_id: ORG, address_text: '410 Amhurst St SW', lat: 35.4, lng: -80.6, owner_user_id: REP, pin_attributed_user_id: REP, category: null },
      { id: PIN_OTHER, org_id: ORG, address_text: '12 Oak St', lat: 35.41, lng: -80.61, owner_user_id: OTHER, pin_attributed_user_id: OTHER, category: null },
      { id: SALES_LEAD, org_id: ORG, address_text: '1 Main St', lat: null, lng: null, owner_user_id: REP, pin_attributed_user_id: REP, category: null },
      { id: PIN_B, org_id: ORG_B, address_text: '9 Elm St', lat: 35.4, lng: -80.6, owner_user_id: OUTSIDER, pin_attributed_user_id: OUTSIDER, category: null },
    ],
    customers: [], production_jobs: [], referral_partners: [], properties: [], reminders: [], notifications: [], ai_audit_log: [],
    canvass_territory_users: [], canvass_territory_teams: [], canvass_territories: [], custom_roles: [],
  }, { idFactory: () => id(seq++) })

beforeEach(() => {
  resetReminderColumnCacheForTests()
  connected.clear()
  created = 0
  calendar.createEvent.mockClear()
})

describe('event text', () => {
  test('address + note; a pin follow-up is titled with its own text; private stays private; other tasks keep "Task:"', () => {
    const body = followUpBody('410  Amhurst St SW', ' come back after 5 ')
    expect(body).toBe('Follow up: 410 Amhurst St SW — come back after 5')
    expect(followUpBody('410 Amhurst St SW', '')).toBe('Follow up: 410 Amhurst St SW')
    expect(followUpBody('', 'x')).toBe('Follow up: pinned house — x')
    const base = { dueOn: TOMORROW, dueTime: '17:30', durationMinutes: 30 }
    expect(buildTaskEvent({ ...base, body, isPrivate: false, leadId: PIN }, NY).summary).toBe('Follow up: 410 Amhurst St SW — come back after 5')
    expect(buildTaskEvent({ ...base, body, isPrivate: true, leadId: PIN }, NY).summary).toBe('Private task')
    expect(buildTaskEvent({ ...base, body: 'Call Pat', isPrivate: false }, NY).summary).toBe('Task: Call Pat')
    const ev = buildTaskEvent({ ...base, body, isPrivate: false, leadId: PIN }, NY)
    expect(ev).not.toHaveProperty('description')
    expect(ev).not.toHaveProperty('attendees')
    expect(reminderHref({ jobId: null, customerId: null, partnerId: null, leadId: PIN })).toBe(`/canvass?lead=${PIN}`)
  })

  test('presets are on the company day; input shape checks', () => {
    expect(followUpPresets('2026-11-20').map((p) => [p.key, p.dueOn, p.dueTime])).toEqual([
      ['tomorrow_morning', TOMORROW, '09:00'],
      ['tomorrow_evening', TOMORROW, '17:30'],
      ['in_3_days', '2026-11-23', '17:30'],
    ])
    expect(readPinFollowUpInput({ leadId: 'nope', dueOn: TOMORROW, dueTime: '09:00' })).toEqual({ error: 'Save the pin first' })
    expect(readPinFollowUpInput({ leadId: PIN, dueOn: TOMORROW })).toEqual({ error: 'Pick a time' })
    expect(readPinFollowUpInput({ leadId: PIN, dueOn: TOMORROW, dueTime: '09:00', note: 'x'.repeat(201) })).toMatchObject({ error: expect.stringContaining('200') })
  })
})

describe('create from a pin', () => {
  test('a timed, linked task for the rep on their own calendar, with an audit row; a double submit makes one', async () => {
    const db = make()
    connected.add(REP)
    const input = { leadId: PIN, dueOn: TOMORROW, dueTime: '17:30', note: 'come back after 5' }
    const r = await createPinFollowUp(db.client as never, rep, input, NOW)
    expect(r).toMatchObject({ ok: true, linked: true, reused: false, reminder: { body: 'Follow up: 410 Amhurst St SW — come back after 5', dueTime: '17:30', durationMinutes: 30, assigneeId: REP, leadId: PIN, isPrivate: false } })
    const row = db.tables.reminders[0] as Record<string, unknown>
    expect(row).toMatchObject({ lead_id: PIN, assignee_user_id: REP, created_by: REP })
    expect('is_private' in row).toBe(false)
    expect(calendar.createEvent).toHaveBeenCalledTimes(1)
    expect((calendar.createEvent.mock.calls[0] as unknown[])[0]).toMatchObject({ summary: 'Follow up: 410 Amhurst St SW — come back after 5' })
    expect((calendar.createEvent.mock.calls[0] as unknown[])[2]).toBe('none')
    // Set for yourself: no bell.
    expect(db.tables.notifications).toHaveLength(0)
    const audit = db.tables.ai_audit_log as Array<Record<string, unknown>>
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ tool: 'canvass.pin_follow_up', user_id: REP })
    expect(String(audit[0].detail)).not.toContain('Amhurst')

    const again = await createPinFollowUp(db.client as never, rep, input, NOW)
    expect(again).toMatchObject({ ok: true, reused: true, reminder: { id: r.ok ? r.reminder.id : '' } })
    expect(db.tables.reminders).toHaveLength(1)
    expect(calendar.createEvent).toHaveBeenCalledTimes(1)
    expect(db.tables.ai_audit_log).toHaveLength(1)

    const list = await loadPinFollowUps(db.client as never, rep, PIN, NOW)
    expect(list).toMatchObject({ ok: true, linkReady: true, today: '2026-11-20' })
    expect(list.ok && list.followUps.map((f) => f.id)).toEqual([r.ok ? r.reminder.id : ''])
  })
})

describe('permission', () => {
  test('a pin the rep cannot see (own-pins visibility, another company, feature off) is a 404 and writes nothing', async () => {
    const own = make({ visibility: 'own' })
    const input = { leadId: PIN_OTHER, dueOn: TOMORROW, dueTime: '09:00', note: '' }
    expect(await createPinFollowUp(own.client as never, rep, input, NOW)).toEqual({ ok: false, status: 404, error: 'House not found' })
    expect(await loadPinFollowUps(own.client as never, rep, PIN_OTHER, NOW)).toMatchObject({ ok: false, status: 404 })
    // Their own pin is fine under the same setting.
    expect(await createPinFollowUp(own.client as never, rep, { ...input, leadId: PIN }, NOW)).toMatchObject({ ok: true })

    const db = make()
    expect(await createPinFollowUp(db.client as never, rep, { ...input, leadId: PIN_B }, NOW)).toMatchObject({ ok: false, status: 404 })
    // A lead with no point is not a pin.
    expect(await createPinFollowUp(db.client as never, rep, { ...input, leadId: SALES_LEAD }, NOW)).toMatchObject({ ok: false, status: 404 })
    // The generic task route never links a pin (leadId in a request body is ignored); the trusted extra is still pin-checked.
    const parsed = parseReminderInput({ assigneeId: REP, dueOn: TOMORROW, body: 'x', leadId: PIN }, '2026-11-20')
    expect(parsed.ok && parsed.input).not.toHaveProperty('leadId')
    const viewer = { userId: REP, orgId: ORG, ownerLike: false, jobBoard: false, managerLike: false, pricingBarred: false } as never
    expect(await createReminder(own.client as never, ORG, { id: REP, name: 'Rep', viewer }, { assigneeId: REP, dueOn: TOMORROW, body: 'x' }, NOW, { leadId: PIN_OTHER })).toMatchObject({ ok: false, status: 404 })
    expect(db.tables.reminders).toHaveLength(0)

    const off = make({ features: { reminders: false, canvassing: true } })
    expect(await createPinFollowUp(off.client as never, rep, { ...input, leadId: PIN }, NOW)).toMatchObject({ ok: false, status: 404 })
    expect(off.tables.reminders).toHaveLength(0)
  })
})

describe('before migration 202612210110 (no reminders.lead_id)', () => {
  test('still saves as a timed task with the address and syncs the calendar; no link, empty pin list', async () => {
    const db = make()
    connected.add(REP)
    const realFrom = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    const missing = { code: '42703', message: 'column reminders.lead_id does not exist' }
    const missingQ: Record<string, unknown> = {}
    for (const k of ['or', 'is', 'eq', 'gte', 'lte', 'order', 'limit', 'maybeSingle']) missingQ[k] = () => missingQ
    ;(missingQ as { then: unknown }).then = (res: (v: unknown) => unknown) => res({ data: null, error: missing })
    ;(db.client as { from: unknown }).from = (table: string) => {
      const q = (realFrom as (t: string) => unknown)(table) as Record<string, (...a: unknown[]) => unknown>
      if (table !== 'reminders') return q
      return {
        ...q,
        select: (cols: string) => (/lead_id/.test(cols) ? missingQ : q.select(cols)),
        insert: (row: Record<string, unknown>) => ('lead_id' in row ? { select: () => ({ single: () => Promise.resolve({ data: null, error: { ...missing, code: 'PGRST204' } }) }) } : q.insert(row)),
      }
    }
    const r = await createPinFollowUp(db.client as never, rep, { leadId: PIN, dueOn: TOMORROW, dueTime: '17:30', note: 'come back after 5' }, NOW)
    expect(r).toMatchObject({ ok: true, linked: false, reminder: { body: 'Follow up: 410 Amhurst St SW — come back after 5', dueTime: '17:30', leadId: null } })
    const row = db.tables.reminders[0] as Record<string, unknown>
    expect('lead_id' in row).toBe(false)
    expect(calendar.createEvent).toHaveBeenCalledTimes(1)
    expect((calendar.createEvent.mock.calls[0] as unknown[])[0]).toMatchObject({ summary: 'Task: Follow up: 410 Amhurst St SW — come back after 5' })
    expect(await loadPinFollowUps(db.client as never, rep, PIN, NOW)).toMatchObject({ ok: true, linkReady: false, followUps: [] })
    // No link, but the audit marker still stops a hand-off to someone who can't see the house.
    const other = { ...rep, id: OTHER }
    const o = await createPinFollowUp(db.client as never, other, { leadId: PIN_OTHER, dueOn: TOMORROW, dueTime: '09:00', note: '' }, NOW)
    if (!o.ok) throw new Error('setup')
    expect(await updateReminder(db.client as never, ORG, { id: OTHER, name: 'Other', seesAll: false, mayEditAll: false }, o.reminder.id, { assigneeId: OWNPINS }, NOW)).toMatchObject({ ok: false, status: 403 })
  })
})

describe('hand-off of a follow-up (it names an address)', () => {
  const office = { id: REP, name: 'Rep', seesAll: false, mayEditAll: false }
  test('linked: only to someone who can see the pin', async () => {
    const db = make()
    const r = await createPinFollowUp(db.client as never, rep, { leadId: PIN_OTHER, dueOn: TOMORROW, dueTime: '09:00', note: '' }, NOW)
    if (!r.ok) throw new Error('setup')
    expect(await updateReminder(db.client as never, ORG, office, r.reminder.id, { assigneeId: OWNPINS }, NOW)).toMatchObject({ ok: false, status: 403 })
    expect((db.tables.reminders[0] as Record<string, unknown>).assignee_user_id).toBe(REP)
    expect(await updateReminder(db.client as never, ORG, office, r.reminder.id, { assigneeId: OTHER }, NOW)).toMatchObject({ ok: true })
  })

  test('audit row failing = no task; a plain task still hands off freely', async () => {
    const db = make()
    const realFrom = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    ;(db.client as { from: unknown }).from = (table: string) => {
      const q = (realFrom as (t: string) => unknown)(table) as Record<string, unknown>
      return table === 'ai_audit_log' ? { ...q, insert: () => Promise.resolve({ data: null, error: { message: 'down' } }) } : q
    }
    expect(await createPinFollowUp(db.client as never, rep, { leadId: PIN, dueOn: TOMORROW, dueTime: '09:00', note: '' }, NOW)).toMatchObject({ ok: false, status: 503 })
    expect(db.tables.reminders).toHaveLength(0)
    const viewer = { userId: REP, orgId: ORG, ownerLike: true, jobBoard: true, managerLike: false, pricingBarred: false } as never
    const plain = await createReminder(db.client as never, ORG, { id: REP, name: 'Rep', viewer }, { assigneeId: REP, dueOn: TOMORROW, body: 'Call', dueTime: '10:00' }, NOW)
    if (!plain.ok) throw new Error('setup')
    expect(await updateReminder(db.client as never, ORG, office, plain.reminder.id, { assigneeId: OWNPINS }, NOW)).toMatchObject({ ok: true })
  })
})
