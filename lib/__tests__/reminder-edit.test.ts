/** @jest-environment node */
/**
 * Tasks (reminders), owner decisions 2026-12-19: only admins / owners make a task private; a task can be edited after it is made
 * (text, day, time / length, assignee) by its maker, its assignee or an admin / owner who can read it — audited, the calendar event
 * follows (moves, renames, is deleted, or hops calendars on a hand-off); quick add with just text works (me, today, no record).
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
/** Has a token row but its refresh fails (getCalendarClient answers null). */
const refreshBroken = new Set<string>()
const getCalendarClient = jest.fn(async (_admin: unknown, userId: string) => (connected.has(userId) ? { ...calendar, owner: userId } : null))
jest.mock('@/lib/calendar/connection', () => ({
  getCalendarClient: (...a: unknown[]) => (getCalendarClient as (...x: unknown[]) => unknown)(...a),
  calendarConnectedUserIds: async (_admin: unknown, ids: string[]) => new Set(ids.filter((x) => connected.has(x) || refreshBroken.has(x))),
}))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { DUE_RING_AGAIN, canMakeReminderPrivate, createReminder, notifyDueReminders, isReminderEdit, parseReminderEdit, reminderHref, setReminderPrivacy, updateReminder } from '@/lib/reminders'
import { loadRemindersQueue } from '@/lib/today'
import { taskEditBody } from '@/components/reminders/RemindButton'

const ORG = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const NY = 'America/New_York'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [SARAH, EVAN, BOSS, TOM, C1, ZED, ADMIN] = [1, 2, 3, 4, 5, 6, 7].map(id)
const viewer = (userId: string) => ({ userId, orgId: ORG, ownerLike: true, jobBoard: true, managerLike: false, pricingBarred: false }) as never
const maker = (userId: string, mayPrivate = false) => ({ id: userId, name: userId === SARAH ? 'Sarah' : 'Someone', viewer: viewer(userId), mayPrivate })
const editor = (userId: string, o: { seesAll?: boolean; mayEditAll?: boolean } = {}) => ({ id: userId, name: 'Editor', seesAll: !!o.seesAll, mayEditAll: !!o.mayEditAll })
// Fri Nov 20 2026, 22:30 in New York.
const NOW = new Date('2026-11-21T03:30:00Z')
const TODAY = '2026-11-20'

let seq = 100
const make = () =>
  createFakeDb({
    orgs: [{ id: ORG, timezone: NY, settings: {} }, { id: OTHER, timezone: NY, settings: {} }],
    users: [
      { id: SARAH, org_id: ORG, active: true, full_name: 'Sarah' },
      { id: EVAN, org_id: ORG, active: true, full_name: 'Evan' },
      { id: BOSS, org_id: ORG, active: true, full_name: 'Boss' },
      { id: TOM, org_id: ORG, active: true, full_name: 'Tom' },
      { id: ADMIN, org_id: ORG, active: true, full_name: 'Ada Admin' },
      { id: ZED, org_id: OTHER, active: true, full_name: 'Zed' },
    ],
    customers: [{ id: C1, org_id: ORG, name: 'Pat Lee' }],
    production_jobs: [], referral_partners: [], properties: [], reminders: [], notifications: [], reminder_changes: [], opportunities: [], service_plans: [],
  }, { idFactory: () => id(seq++) })

beforeEach(() => {
  connected.clear()
  refreshBroken.clear()
  created = 0
  calendar.createEvent.mockClear()
  calendar.updateEvent.mockClear()
  calendar.deleteEvent.mockClear()
  getCalendarClient.mockClear()
})

const rows = (db: ReturnType<typeof make>) => db.tables.reminders as Array<Record<string, unknown>>

describe('private: admins and owners only', () => {
  test('the rule: owner (role or super admin) and admin yes; operations, managers, crew, inactive no', () => {
    expect(canMakeReminderPrivate({ role: 'owner' })).toBe(true)
    expect(canMakeReminderPrivate({ role: 'admin' })).toBe(true)
    expect(canMakeReminderPrivate({ role: 'operations', is_super_admin: true })).toBe(true)
    for (const role of ['operations', 'sales_manager', 'sales_rep', 'setter', 'field_tech', 'crew_lead']) expect(canMakeReminderPrivate({ role })).toBe(false)
    expect(canMakeReminderPrivate({ role: 'admin', active: false })).toBe(false)
    expect(canMakeReminderPrivate(null)).toBe(false)
  })
  test('create: a non-admin asking for private gets 403 and nothing is saved; an admin saves it', async () => {
    const db = make()
    expect(await createReminder(db.client as never, ORG, maker(TOM), { assigneeId: EVAN, dueOn: TODAY, body: 'Secret', customerId: C1, isPrivate: true }, NOW)).toMatchObject({ ok: false, status: 403 })
    expect(rows(db)).toHaveLength(0)
    expect(await createReminder(db.client as never, ORG, maker(SARAH, true), { assigneeId: EVAN, dueOn: TODAY, body: 'Secret', customerId: C1, isPrivate: true }, NOW)).toMatchObject({ ok: true, reminder: { isPrivate: true } })
  })
  test('privacy change: a non-admin maker may make their own private task public, never private', async () => {
    const db = make()
    // An existing private task made by a non-admin before this rule: left as it is.
    rows(db).push({ id: id(40), org_id: ORG, assignee_user_id: EVAN, created_by: TOM, body: 'Old secret', due_on: TODAY, done_at: null, customer_id: C1, is_private: true, visible_user_ids: null })
    rows(db).push({ id: id(41), org_id: ORG, assignee_user_id: EVAN, created_by: TOM, body: 'Open', due_on: TODAY, done_at: null, customer_id: C1 })
    expect(await setReminderPrivacy(db.client as never, ORG, { id: TOM, seesAll: false }, id(41), { isPrivate: true })).toMatchObject({ ok: false, status: 403 })
    expect(rows(db).find((r) => r.id === id(41))!.is_private).toBeUndefined()
    expect(await setReminderPrivacy(db.client as never, ORG, { id: TOM, seesAll: false }, id(40), { isPrivate: false })).toMatchObject({ ok: true, isPrivate: false })
    expect(rows(db).find((r) => r.id === id(40))).toMatchObject({ is_private: null })
  })
})

describe('quick add: just text', () => {
  test('text + defaults (me, today, no record) saves, needs no bell, opens Today and shows as due today', async () => {
    const db = make()
    const r = await createReminder(db.client as never, ORG, maker(TOM), { assigneeId: TOM, dueOn: TODAY, body: 'Order gutter guards' }, NOW)
    expect(r).toMatchObject({ ok: true, reminder: { body: 'Order gutter guards', dueOn: TODAY, assigneeId: TOM, jobId: null, customerId: null, partnerId: null, dueTime: null } })
    expect(db.tables.notifications).toEqual([])
    expect(r.ok && reminderHref(r.reminder)).toBeNull()
    const q = await loadRemindersQueue(db.client as never, ORG, { id: TOM }, 'mine', NOW)
    expect(q.items.map((i) => [i.title, i.href, i.note])).toEqual([['Order gutter guards', '/today', 'Due today']])
  })
})

describe('edit', () => {
  const seed = async (o: { time?: boolean; private?: boolean } = {}) => {
    const db = make()
    const r = await createReminder(db.client as never, ORG, maker(SARAH, true), { assigneeId: EVAN, dueOn: TODAY, body: 'Call Pat', customerId: C1, ...(o.time ? { dueTime: '14:00', durationMinutes: 60 } : {}), ...(o.private ? { isPrivate: true, visibleUserIds: [TOM] } : {}) }, NOW)
    if (!r.ok) throw new Error(r.error)
    return { db, rid: r.reminder.id }
  }

  test('parse: only present fields; a new past day is refused, keeping an overdue day is fine; a length needs a time', () => {
    const cur = { dueOn: '2026-11-18', dueTime: null, durationMinutes: null }
    expect(parseReminderEdit({ body: ' New text ' }, TODAY, cur)).toMatchObject({ ok: true, edit: { body: 'New text' } })
    expect(parseReminderEdit({ dueOn: '2026-11-18', body: 'x' }, TODAY, cur)).toMatchObject({ ok: true })
    expect(parseReminderEdit({ dueOn: '2026-11-19' }, TODAY, cur)).toMatchObject({ ok: false, status: 400 })
    expect(parseReminderEdit({ durationMinutes: 30 }, TODAY, cur)).toMatchObject({ ok: false, status: 400 })
    expect(parseReminderEdit({ dueTime: null }, TODAY, { ...cur, dueTime: '14:00', durationMinutes: 60 })).toMatchObject({ ok: true, dueTime: null, durationMinutes: null })
    expect(parseReminderEdit({}, TODAY, cur)).toMatchObject({ ok: false, error: 'Nothing to change' })
    expect(parseReminderEdit({ body: '  ' }, TODAY, cur)).toMatchObject({ ok: false })
    expect(isReminderEdit({ done: true })).toBe(false)
    expect(isReminderEdit({ dueTime: null })).toBe(true)
  })

  test('who may edit: maker, assignee, admin / owner who can read it; operations (sees all) and strangers may not', async () => {
    const { db, rid } = await seed()
    expect(await updateReminder(db.client as never, ORG, editor(TOM), rid, { body: 'x' }, NOW)).toMatchObject({ ok: false, status: 404 })
    expect(await updateReminder(db.client as never, ORG, editor(BOSS, { seesAll: true }), rid, { body: 'x' }, NOW)).toMatchObject({ ok: false, status: 403 })
    expect(await updateReminder(db.client as never, ORG, editor(SARAH), rid, { body: 'By maker' }, NOW)).toMatchObject({ ok: true, reminder: { body: 'By maker' } })
    expect(await updateReminder(db.client as never, ORG, editor(EVAN), rid, { body: 'By assignee' }, NOW)).toMatchObject({ ok: true })
    expect(await updateReminder(db.client as never, ORG, editor(ADMIN, { seesAll: true, mayEditAll: true }), rid, { body: 'By admin' }, NOW)).toMatchObject({ ok: true, reminder: { body: 'By admin' } })
    expect(rows(db)[0]).toMatchObject({ body: 'By admin' })
  })

  test('a private task: an admin who is not on it cannot edit it (Not found)', async () => {
    const { db, rid } = await seed({ private: true })
    expect(await updateReminder(db.client as never, ORG, editor(ADMIN, { seesAll: true, mayEditAll: true }), rid, { body: 'x' }, NOW)).toMatchObject({ ok: false, status: 404 })
    expect(await updateReminder(db.client as never, ORG, editor(EVAN), rid, { body: 'Still private' }, NOW)).toMatchObject({ ok: true, reminder: { isPrivate: true } })
  })

  test('another company: its row is Not found, and its people cannot be assigned', async () => {
    const { db, rid } = await seed()
    expect(await updateReminder(db.client as never, OTHER, editor(ZED, { seesAll: true, mayEditAll: true }), rid, { body: 'x' }, NOW)).toMatchObject({ ok: false, status: 404 })
    expect(await updateReminder(db.client as never, ORG, editor(SARAH), rid, { assigneeId: ZED }, NOW)).toMatchObject({ ok: false, status: 400 })
    expect(rows(db)[0]).toMatchObject({ body: 'Call Pat', assignee_user_id: EVAN })
  })

  test('audit row with old → new; nothing changed = no row; a done task must be reopened first', async () => {
    const { db, rid } = await seed()
    await updateReminder(db.client as never, ORG, editor(SARAH), rid, { body: 'Call Pat back', dueOn: '2026-11-23' }, NOW)
    // The first row is the creation.
    expect((db.tables.reminder_changes as unknown[]).slice(1)).toEqual([expect.objectContaining({ org_id: ORG, reminder_id: rid, changed_by: SARAH, changes: [
      { field: 'body', label: 'Text', old: 'Call Pat', new: 'Call Pat back' },
      { field: 'due_on', label: 'Day', old: TODAY, new: '2026-11-23' },
    ] })])
    expect(await updateReminder(db.client as never, ORG, editor(SARAH), rid, { body: 'Call Pat back' }, NOW)).toMatchObject({ ok: true, changed: [] })
    expect(db.tables.reminder_changes).toHaveLength(2)
    rows(db)[0].done_at = '2026-11-20T15:00:00Z'
    expect(await updateReminder(db.client as never, ORG, editor(SARAH), rid, { body: 'x' }, NOW)).toMatchObject({ ok: false, status: 409 })
  })

  test('reassign: the new assignee gets the assigned bell; a private task\'s bell has no text', async () => {
    const { db, rid } = await seed({ private: true })
    const before = (db.tables.notifications as unknown[]).length
    expect(await updateReminder(db.client as never, ORG, editor(SARAH), rid, { assigneeId: TOM }, NOW)).toMatchObject({ ok: true, reminder: { assigneeId: TOM, assigneeName: 'Tom' } })
    const bells = (db.tables.notifications as Array<{ recipient_user_id: string; type: string; body: string }>).slice(before)
    expect(bells).toEqual([expect.objectContaining({ recipient_user_id: TOM, type: 'reminder_reassigned' })])
    expect(bells[0].body).not.toContain('Call Pat')
    expect(bells[0].body).toContain('private reminder')
    // Handing it to yourself rings nothing.
    await updateReminder(db.client as never, ORG, editor(SARAH), rid, { assigneeId: SARAH }, NOW)
    expect((db.tables.notifications as unknown[]).length).toBe(before + 1)
  })

  test('reassign moves the calendar event: deleted from the old assignee\'s calendar, created on the new one\'s', async () => {
    connected.add(EVAN)
    connected.add(TOM)
    const { db, rid } = await seed({ time: true })
    expect(rows(db)[0]).toMatchObject({ calendar_event_id: 'ev1', calendar_event_user_id: EVAN })
    await updateReminder(db.client as never, ORG, editor(SARAH), rid, { assigneeId: TOM }, NOW)
    expect(calendar.deleteEvent).toHaveBeenCalledWith('ev1', 'primary', 'none')
    expect(getCalendarClient.mock.calls.map((c) => c[1])).toEqual(expect.arrayContaining([EVAN, TOM]))
    expect(calendar.createEvent).toHaveBeenCalledTimes(2)
    expect(rows(db)[0]).toMatchObject({ calendar_event_id: 'ev2', calendar_event_user_id: TOM })
  })

  test('a new time moves the event in place; removing the time deletes it; an unscheduled task edited stays off the calendar', async () => {
    connected.add(EVAN)
    const { db, rid } = await seed({ time: true })
    await updateReminder(db.client as never, ORG, editor(SARAH), rid, { dueTime: '16:00', durationMinutes: 30, body: 'Call Pat at four' }, NOW)
    expect(calendar.updateEvent).toHaveBeenCalledWith('ev1', expect.objectContaining({ summary: 'Task: Call Pat at four', start: expect.objectContaining({ dateTime: '2026-11-20T21:00:00.000Z' }) }), 'primary', 'none')
    expect(rows(db)[0]).toMatchObject({ due_time: '16:00', duration_minutes: 30 })
    await updateReminder(db.client as never, ORG, editor(SARAH), rid, { dueTime: null }, NOW)
    expect(calendar.deleteEvent).toHaveBeenCalledWith('ev1', 'primary', 'none')
    expect(rows(db)[0]).toMatchObject({ due_time: null, duration_minutes: null, calendar_event_id: null })

    const plain = await seed()
    calendar.createEvent.mockClear()
    await updateReminder(plain.db.client as never, ORG, editor(SARAH), plain.rid, { body: 'Still any time', dueOn: '2026-11-23' }, NOW)
    expect(calendar.createEvent).not.toHaveBeenCalled()
    expect('due_time' in rows(plain.db)[0]).toBe(false)
  })

  test('a lost race (finished or handed off meanwhile) is a 409, never an overwrite', async () => {
    const { db, rid } = await seed()
    const client = db.client as unknown as { from: (t: string) => unknown }
    const real = client.from.bind(client)
    let flip = true
    // Between the read and the write someone else hands it to Tom.
    client.from = (t: string) => {
      if (t === 'reminders' && flip) {
        const q = real(t) as unknown as { update: (...a: unknown[]) => unknown }
        const orig = q.update.bind(q)
        q.update = (...a: unknown[]) => { flip = false; rows(db)[0].assignee_user_id = TOM; return orig(...a) }
        return q
      }
      return real(t)
    }
    expect(await updateReminder(db.client as never, ORG, editor(SARAH), rid, { assigneeId: BOSS }, NOW)).toMatchObject({ ok: false, status: 409 })
    expect(rows(db)[0]).toMatchObject({ assignee_user_id: TOM })
  })
})

describe('review fixes', () => {
  const seedPrivate = async (viewers: string[]) => {
    const db = make()
    const r = await createReminder(db.client as never, ORG, maker(SARAH, true), { assigneeId: EVAN, dueOn: TODAY, body: 'Raise for Evan', customerId: C1, isPrivate: true, visibleUserIds: viewers }, NOW)
    if (!r.ok) throw new Error(r.error)
    return { db, rid: r.reminder.id }
  }
  test('M1: a private task is handed off only by its maker or an admin, and only to someone who can already read it', async () => {
    const { db, rid } = await seedPrivate([BOSS, ADMIN])
    // The assignee may edit the text but may not pass it on.
    expect(await updateReminder(db.client as never, ORG, editor(EVAN), rid, { assigneeId: BOSS }, NOW)).toMatchObject({ ok: false, status: 403 })
    // The maker may not hand it to someone who is not on it.
    expect(await updateReminder(db.client as never, ORG, editor(SARAH), rid, { assigneeId: TOM }, NOW)).toMatchObject({ ok: false, status: 403 })
    expect(rows(db)[0]).toMatchObject({ assignee_user_id: EVAN })
    expect((db.tables.notifications as Array<{ recipient_user_id: string }>).some((n) => n.recipient_user_id === TOM)).toBe(false)
    // A listed person is fine; the list never repeats the assignee.
    expect(await updateReminder(db.client as never, ORG, editor(SARAH), rid, { assigneeId: BOSS }, NOW)).toMatchObject({ ok: true, reminder: { assigneeId: BOSS } })
    expect(rows(db)[0]).toMatchObject({ visible_user_ids: [ADMIN] })
    // An admin on it may add a new person in the same edit (additions only), then hand it to them.
    expect(await updateReminder(db.client as never, ORG, editor(ADMIN, { seesAll: true, mayEditAll: true }), rid, { assigneeId: TOM, visibleUserIds: [] }, NOW)).toMatchObject({ ok: false, status: 400 })
    expect(await updateReminder(db.client as never, ORG, editor(ADMIN, { seesAll: true, mayEditAll: true }), rid, { assigneeId: ZED, visibleUserIds: [ADMIN, ZED] }, NOW)).toMatchObject({ ok: false, status: 400 })
    expect(await updateReminder(db.client as never, ORG, editor(ADMIN, { seesAll: true, mayEditAll: true }), rid, { assigneeId: TOM, visibleUserIds: [ADMIN, TOM] }, NOW)).toMatchObject({ ok: true, reminder: { assigneeId: TOM, isPrivate: true } })
    expect(rows(db)[0]).toMatchObject({ assignee_user_id: TOM, visible_user_ids: [ADMIN] })
    // A non-admin cannot use the list to widen it.
    const other = await seedPrivate([])
    expect(await updateReminder(other.db.client as never, ORG, editor(SARAH), other.rid, { assigneeId: TOM, visibleUserIds: [TOM] }, NOW)).toMatchObject({ ok: false, status: 403 })
    // A normal task: anyone who may edit can hand it off (unchanged).
    const plain = make()
    const n = await createReminder(plain.client as never, ORG, maker(SARAH), { assigneeId: EVAN, dueOn: TODAY, body: 'Open one', customerId: C1 }, NOW)
    expect(n.ok && (await updateReminder(plain.client as never, ORG, editor(EVAN), n.reminder.id, { assigneeId: TOM }, NOW))).toMatchObject({ ok: true })
  })

  test('M2: moved to a later day after its due bell, it rings again on the new day — once; not moved = once (unchanged)', async () => {
    const db = make()
    const r = await createReminder(db.client as never, ORG, maker(SARAH), { assigneeId: EVAN, dueOn: TODAY, body: 'Call Pat', customerId: C1 }, NOW)
    if (!r.ok) throw new Error(r.error)
    const due = () => (db.tables.notifications as Array<{ type: string; body: string; data: Record<string, unknown> }>).filter((n) => n.type.startsWith('reminder_due'))
    expect(await notifyDueReminders(db.client as never, ORG, NOW)).toBe(1)
    expect(due()).toEqual([expect.objectContaining({ type: 'reminder_due', body: 'Due today: Call Pat', data: { reminder_id: r.reminder.id, due_on: TODAY } })])
    expect(await notifyDueReminders(db.client as never, ORG, NOW)).toBe(0)
    // Moved to Monday: nothing until Monday, then one bell, then no more.
    await updateReminder(db.client as never, ORG, editor(SARAH), r.reminder.id, { dueOn: '2026-11-23' }, NOW)
    // The mark lives on the task row (the bell never reads notifications).
    expect(rows(db)[0].due_notified_at).toBe(DUE_RING_AGAIN)
    expect(await notifyDueReminders(db.client as never, ORG, NOW)).toBe(0)
    const MONDAY = new Date('2026-11-23T13:00:00Z')
    expect(await notifyDueReminders(db.client as never, ORG, MONDAY)).toBe(1)
    expect(due().map((n) => [n.type, n.body, n.data.due_on])).toEqual([['reminder_due', 'Due today: Call Pat', TODAY], ['reminder_due_again', 'Due today: Call Pat', '2026-11-23']])
    expect(await notifyDueReminders(db.client as never, ORG, MONDAY)).toBe(0)
    // Moved EARLIER (or only the text changed): no second bell.
    await updateReminder(db.client as never, ORG, editor(SARAH), r.reminder.id, { body: 'Call Pat now' }, MONDAY)
    expect(await notifyDueReminders(db.client as never, ORG, MONDAY)).toBe(0)
  })

  test('M2: never rung then moved later = the normal first bell; two morning runs at once ring the new day once', async () => {
    const db = make()
    const r = await createReminder(db.client as never, ORG, maker(SARAH), { assigneeId: EVAN, dueOn: TODAY, body: 'Later', customerId: C1 }, NOW)
    if (!r.ok) throw new Error(r.error)
    await updateReminder(db.client as never, ORG, editor(SARAH), r.reminder.id, { dueOn: '2026-11-23' }, NOW)
    expect(rows(db)[0].due_notified_at ?? null).toBeNull()
    const MONDAY = new Date('2026-11-23T13:00:00Z')
    expect(await notifyDueReminders(db.client as never, ORG, MONDAY)).toBe(1)
    expect((db.tables.notifications as Array<{ type: string }>).map((n) => n.type)).toEqual(['reminder_assigned', 'reminder_due'])
    // Rung, moved again: the marked row is claimed before the bell, so two runs ring once.
    await updateReminder(db.client as never, ORG, editor(SARAH), r.reminder.id, { dueOn: '2026-11-24' }, MONDAY)
    const TUESDAY = new Date('2026-11-24T13:00:00Z')
    const [a, b] = await Promise.all([notifyDueReminders(db.client as never, ORG, TUESDAY), notifyDueReminders(db.client as never, ORG, TUESDAY)])
    expect(a + b).toBe(1)
  })

  test('L4: old calendar unreachable on a hand-off: the new assignee still gets the event', async () => {
    connected.add(EVAN)
    connected.add(TOM)
    const db = make()
    const r = await createReminder(db.client as never, ORG, maker(SARAH), { assigneeId: EVAN, dueOn: TODAY, body: 'Call Pat', customerId: C1, dueTime: '14:00' }, NOW)
    if (!r.ok) throw new Error(r.error)
    connected.delete(EVAN)
    refreshBroken.add(EVAN)
    await updateReminder(db.client as never, ORG, editor(SARAH), r.reminder.id, { assigneeId: TOM }, NOW)
    expect(rows(db)[0]).toMatchObject({ calendar_event_id: 'ev2', calendar_event_user_id: TOM })
  })
})

describe('composer edit body', () => {
  test('only changed fields; clearing the time sends null for time and length', () => {
    const before = { body: 'Call Pat', dueOn: TODAY, assigneeId: EVAN, dueTime: '14:00', durationMinutes: 60 }
    expect(taskEditBody(before, { body: 'Call Pat', dueOn: TODAY, assigneeId: EVAN, dueTime: '14:00', duration: '60' })).toEqual({})
    expect(taskEditBody(before, { body: ' Call Pat now ', dueOn: TODAY, assigneeId: TOM, dueTime: '14:00', duration: '60' })).toEqual({ body: 'Call Pat now', assigneeId: TOM })
    expect(taskEditBody(before, { body: 'Call Pat', dueOn: TODAY, assigneeId: EVAN, dueTime: '', duration: '' })).toEqual({ dueTime: null, durationMinutes: null })
    expect(taskEditBody({ ...before, dueTime: null, durationMinutes: null }, { body: 'Call Pat', dueOn: '2026-11-23', assigneeId: EVAN, dueTime: '', duration: '' })).toEqual({ dueOn: '2026-11-23' })
  })
})
