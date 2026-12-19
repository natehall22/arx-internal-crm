/** @jest-environment node */
/**
 * Task times (Precision: Sarah schedules tasks for Evan). Unscheduled tasks must behave EXACTLY as before; timed ones show their
 * time, sit at it on the All work calendar, ride on the assignee's calendar, and print. DST: March + November.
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
const getCalendarClient = jest.fn(async (_admin: unknown, userId: string) => (connected.has(userId) ? calendar : null))
jest.mock('@/lib/calendar/connection', () => ({
  getCalendarClient: (...a: unknown[]) => (getCalendarClient as (...x: unknown[]) => unknown)(...a),
  calendarConnectedUserIds: async (_admin: unknown, ids: string[]) => new Set(ids.filter((x) => connected.has(x) || refreshBroken.has(x))),
}))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { bellText, createReminder, listReminders, notifyDueReminders, parseReminderInput, reminderTimesReady, setReminderDone, setReminderPrivacy } from '@/lib/reminders'
import { loadRemindersQueue } from '@/lib/today'
import { formatDateWeekday } from '@/lib/format'
import { buildTaskEvent, syncReminderCalendar } from '@/lib/reminder-calendar'
import { durationLabel, parseDueTime, parseDuration, taskTimeLabel, taskWindow } from '@/lib/reminder-time'
import { loadPrintableTasks, parsePrintFilter, printRange } from '@/lib/reminder-print'
import { loadAllWork } from '@/lib/all-work-db'
import { CalendarApiError } from '@/lib/calendar/provider'

const ORG = '11111111-1111-4111-8111-111111111111'
const NY = 'America/New_York'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [SARAH, EVAN, BOSS, C1, J1, TOM] = [1, 2, 3, 4, 5, 6].map(id)
const viewer = (over: Record<string, unknown> = {}) => ({ userId: SARAH, orgId: ORG, ownerLike: true, jobBoard: true, managerLike: false, pricingBarred: false, ...over }) as never
const actor = { id: SARAH, name: 'Sarah', viewer: viewer() }
// Fri Nov 20 2026, 22:30 in New York (03:30 UTC on the 21st).
const NOW = new Date('2026-11-21T03:30:00Z')
const TODAY = '2026-11-20'

let seq = 100
const make = () =>
  createFakeDb({
    orgs: [{ id: ORG, timezone: NY, settings: {} }],
    users: [
      { id: SARAH, org_id: ORG, active: true, full_name: 'Sarah' },
      { id: EVAN, org_id: ORG, active: true, full_name: 'Evan' },
      { id: BOSS, org_id: ORG, active: true, full_name: 'Boss' },
      { id: TOM, org_id: ORG, active: true, full_name: 'Tom' },
    ],
    customers: [{ id: C1, org_id: ORG, name: 'Pat Lee' }],
    production_jobs: [{ id: J1, org_id: ORG, job_number: '26-0040', address_text: '12 Oak St', customer_id: C1, status: 'scheduled', cancelled_at: null }],
    referral_partners: [], properties: [], reminders: [], notifications: [], opportunities: [], service_plans: [],
    org_trades: [], work_orders: [], job_stages: [], sub_contractors: [], scheduled_appointments: [], work_order_moves: [],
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

describe('time + length input', () => {
  test('both optional; a bad time or length is a 400; a length needs a time', () => {
    const base = { body: 'Call Pat', dueOn: TODAY, assigneeId: EVAN, customerId: C1 }
    const plain = parseReminderInput(base, TODAY)
    expect(plain).toMatchObject({ ok: true, input: { dueTime: null, durationMinutes: null } })
    expect(parseReminderInput({ ...base, dueTime: '14:00', durationMinutes: 60 }, TODAY)).toMatchObject({ ok: true, input: { dueTime: '14:00', durationMinutes: 60 } })
    expect(parseReminderInput({ ...base, dueTime: '', durationMinutes: '' }, TODAY)).toMatchObject({ ok: true, input: { dueTime: null, durationMinutes: null } })
    expect(parseReminderInput({ ...base, dueTime: '25:00' }, TODAY)).toMatchObject({ ok: false, status: 400 })
    expect(parseReminderInput({ ...base, dueTime: '14:00', durationMinutes: 2 }, TODAY)).toMatchObject({ ok: false, status: 400 })
    expect(parseReminderInput({ ...base, durationMinutes: 30 }, TODAY)).toMatchObject({ ok: false, error: 'Pick a time first, or leave the length empty' })
    expect(parseDueTime('09:05:00')).toBe('09:05')
    expect(parseDuration('90')).toBe(90)
    expect(durationLabel(90)).toBe('1 h 30 min')
    expect(taskTimeLabel('14:00', 60)).toBe('2:00 PM (1 h)')
    expect(taskTimeLabel(null, 60)).toBe('')
  })
})

describe('unscheduled tasks due today work exactly as before (owner: "make sure unscheduled tasks still work")', () => {
  test('create writes the same row (no time columns), the bell, Today, the morning bell and the list are unchanged', async () => {
    const db = make()
    connected.add(EVAN)
    const r = await createReminder(db.client as never, ORG, actor, { assigneeId: EVAN, dueOn: TODAY, body: 'Call Pat', customerId: C1 }, NOW)
    expect(r).toMatchObject({ ok: true, reminder: { dueTime: null, durationMinutes: null } })
    const row = db.tables.reminders[0] as Record<string, unknown>
    expect('due_time' in row).toBe(false)
    expect('duration_minutes' in row).toBe(false)
    // No calendar is touched for an unscheduled task.
    expect(getCalendarClient).not.toHaveBeenCalled()
    expect((db.tables.notifications as Array<{ body: string }>).map((n) => n.body)).toEqual(['Due today: Call Pat'])
    expect(bellText({ body: 'Call Pat' }, TODAY, TODAY)).toBe('Due today: Call Pat')

    const q = await loadRemindersQueue(db.client as never, ORG, { id: EVAN }, 'mine', NOW)
    expect(q.count).toBe(1)
    expect(q.items[0]).toMatchObject({ title: 'Call Pat', note: 'Due today', detail: `Today · ${formatDateWeekday(TODAY)} · from Sarah` })

    expect(await notifyDueReminders(db.client as never, ORG, NOW)).toBe(1)
    expect((db.tables.notifications as Array<{ type: string; body: string }>).find((n) => n.type === 'reminder_due')?.body).toBe('Due today: Call Pat')

    const office = await listReminders(db.client as never, ORG, { viewerId: BOSS, all: true })
    expect(office.map((x) => [x.body, x.dueTime])).toEqual([['Call Pat', null]])

    expect(await setReminderDone(db.client as never, ORG, { id: EVAN, seesAll: false }, r.ok ? r.reminder.id : '', true)).toEqual({ ok: true })
    expect(calendar.deleteEvent).not.toHaveBeenCalled()
  })

  test('on All work an unscheduled task leads its day under "Tasks"', async () => {
    const db = make()
    db.tables.reminders.push(
      { id: id(50), org_id: ORG, assignee_user_id: EVAN, created_by: SARAH, body: 'At two', due_on: TODAY, due_time: '14:00:00', duration_minutes: 30, done_at: null, customer_id: C1 },
      { id: id(51), org_id: ORG, assignee_user_id: EVAN, created_by: SARAH, body: 'Any time', due_on: TODAY, due_time: null, done_at: null, customer_id: C1 },
      { id: id(52), org_id: ORG, assignee_user_id: EVAN, created_by: SARAH, body: 'Done one', due_on: TODAY, done_at: '2026-11-20T12:00:00Z', customer_id: C1 }
    )
    const w = await loadAllWork(db.client as never, ORG, '2026-11-16', '2026-11-22', { visits: false, appointments: false, timeZone: NY, tasks: { viewerId: EVAN, seesAll: false } })
    expect(w.items.map((i) => [i.title, i.time, i.techName])).toEqual([['Any time', null, 'Evan'], ['At two', '14:00', 'Evan']])
    expect(w.items[0]).toMatchObject({ kind: 'task', type: 'task', href: `/customers/${C1}` })
    // Reminders off = no tasks at all.
    const off = await loadAllWork(db.client as never, ORG, '2026-11-16', '2026-11-22', { visits: false, appointments: false, timeZone: NY })
    expect(off.items).toEqual([])
  })
})

describe('timed tasks', () => {
  test('Today, the record bell and the morning bell say the time', async () => {
    const db = make()
    const r = await createReminder(db.client as never, ORG, actor, { assigneeId: EVAN, dueOn: TODAY, body: 'Call Pat', customerId: C1, dueTime: '14:00', durationMinutes: 60 }, NOW)
    expect(r).toMatchObject({ ok: true, reminder: { dueTime: '14:00', durationMinutes: 60 } })
    expect(db.tables.reminders[0]).toMatchObject({ due_time: '14:00', duration_minutes: 60 })
    expect((db.tables.notifications as Array<{ body: string }>)[0].body).toBe('Due today at 2:00 PM: Call Pat')
    const q = await loadRemindersQueue(db.client as never, ORG, { id: EVAN }, 'mine', NOW)
    expect(q.items[0].detail).toBe(`Today · ${formatDateWeekday(TODAY)} · 2:00 PM (1 h) · from Sarah`)
  })

  test('All work respects the private rule: office does not see a private task, the assignee does', async () => {
    const db = make()
    db.tables.reminders.push({ id: id(60), org_id: ORG, assignee_user_id: EVAN, created_by: SARAH, body: 'Secret', due_on: TODAY, due_time: '09:00', done_at: null, customer_id: C1, is_private: true, visible_user_ids: null })
    const boss = await loadAllWork(db.client as never, ORG, '2026-11-16', '2026-11-22', { visits: false, appointments: false, timeZone: NY, tasks: { viewerId: BOSS, seesAll: true } })
    expect(boss.items).toEqual([])
    const evan = await loadAllWork(db.client as never, ORG, '2026-11-16', '2026-11-22', { visits: false, appointments: false, timeZone: NY, tasks: { viewerId: EVAN, seesAll: false } })
    expect(evan.items.map((i) => [i.title, i.subtitle])).toEqual([['Secret', 'Task · Private · Evan']])
  })
})

describe('DST (company wall clock → instant)', () => {
  test('March: 9:00 is 14:00Z the day before the change and 13:00Z on it', () => {
    expect(taskWindow('2026-03-07', '09:00', 30, NY).start.toISOString()).toBe('2026-03-07T14:00:00.000Z')
    expect(taskWindow('2026-03-08', '09:00', 30, NY).start.toISOString()).toBe('2026-03-08T13:00:00.000Z')
    // A one-hour task starting 1:30 AM on spring-forward day lasts one real hour.
    const w = taskWindow('2026-03-08', '01:30', 60, NY)
    expect(w.end.getTime() - w.start.getTime()).toBe(60 * 60_000)
  })
  test('November: 9:00 is 13:00Z the day before the change and 14:00Z on it; the length is elapsed time', () => {
    expect(taskWindow('2026-10-31', '09:00', null, NY).start.toISOString()).toBe('2026-10-31T13:00:00.000Z')
    const on = taskWindow('2026-11-01', '09:00', null, NY)
    expect(on.start.toISOString()).toBe('2026-11-01T14:00:00.000Z')
    expect(on.end.toISOString()).toBe('2026-11-01T14:30:00.000Z') // default 30 min
    const w = taskWindow('2026-11-01', '01:30', 60, NY)
    expect(w.end.getTime() - w.start.getTime()).toBe(60 * 60_000)
  })
  test('another company zone is honoured', () => {
    expect(taskWindow('2026-11-20', '09:00', 30, 'America/Denver').start.toISOString()).toBe('2026-11-20T16:00:00.000Z')
  })
})

describe('assignee calendar sync (reuses getCalendarClient)', () => {
  test('event: "Task: text" at the company time; private = "Private task" with no text', () => {
    const e = buildTaskEvent({ body: 'Call Pat', isPrivate: false, dueOn: '2026-11-20', dueTime: '14:00', durationMinutes: 60 }, NY)
    expect(e).toEqual({ summary: 'Task: Call Pat', start: { dateTime: '2026-11-20T19:00:00.000Z', timeZone: NY }, end: { dateTime: '2026-11-20T20:00:00.000Z', timeZone: NY }, reminders: { useDefault: true } })
    const p = buildTaskEvent({ body: 'Secret raise', isPrivate: true, dueOn: '2026-11-20', dueTime: '14:00', durationMinutes: null }, NY)
    expect(p.summary).toBe('Private task')
    expect(JSON.stringify(p)).not.toContain('Secret')
  })

  test('create writes to the ASSIGNEE\'s calendar; done removes it; reopen puts it back; private renames it', async () => {
    const db = make()
    connected.add(EVAN)
    const r = await createReminder(db.client as never, ORG, actor, { assigneeId: EVAN, dueOn: TODAY, body: 'Call Pat', customerId: C1, dueTime: '14:00' }, NOW)
    if (!r.ok) throw new Error('create failed')
    expect(getCalendarClient).toHaveBeenCalledWith(expect.anything(), EVAN)
    expect(calendar.createEvent).toHaveBeenCalledTimes(1)
    expect(calendar.createEvent.mock.calls[0][0]).toMatchObject({ summary: 'Task: Call Pat' })
    expect(db.tables.reminders[0]).toMatchObject({ calendar_event_id: 'ev1', calendar_event_user_id: EVAN })

    await setReminderPrivacy(db.client as never, ORG, { id: SARAH, seesAll: false, mayPrivate: true }, r.reminder.id, { isPrivate: true })
    expect(calendar.updateEvent).toHaveBeenCalledWith('ev1', expect.objectContaining({ summary: 'Private task' }), 'primary', 'none')

    await setReminderDone(db.client as never, ORG, { id: EVAN, seesAll: false }, r.reminder.id, true)
    expect(calendar.deleteEvent).toHaveBeenCalledWith('ev1', 'primary', 'none')
    expect(db.tables.reminders[0]).toMatchObject({ calendar_event_id: null, calendar_event_user_id: null })

    await setReminderDone(db.client as never, ORG, { id: EVAN, seesAll: false }, r.reminder.id, false)
    expect(calendar.createEvent).toHaveBeenCalledTimes(2)
    expect((db.tables.reminders[0] as { calendar_event_id: string }).calendar_event_id).toBe('ev2')
  })

  test('no calendar connected = nothing written; a gone event is replaced; a real failure keeps the id and never doubles', async () => {
    const db = make()
    const r = await createReminder(db.client as never, ORG, actor, { assigneeId: EVAN, dueOn: TODAY, body: 'X', customerId: C1, dueTime: '10:00' }, NOW)
    if (!r.ok) throw new Error('create failed')
    expect(calendar.createEvent).not.toHaveBeenCalled()
    connected.add(EVAN)
    Object.assign(db.tables.reminders[0], { calendar_event_id: 'old', calendar_event_user_id: EVAN })
    calendar.updateEvent.mockRejectedValueOnce(new CalendarApiError('gone', 404))
    expect(await syncReminderCalendar(db.client as never, ORG, r.reminder.id)).toBe('created')
    expect((db.tables.reminders[0] as { calendar_event_id: string }).calendar_event_id).toMatch(/^ev/)
    calendar.updateEvent.mockRejectedValueOnce(new CalendarApiError('boom', 500))
    const before = calendar.createEvent.mock.calls.length
    expect(await syncReminderCalendar(db.client as never, ORG, r.reminder.id)).toBe('failed')
    expect(calendar.createEvent.mock.calls.length).toBe(before)
  })
})

describe('review fixes', () => {
  test('M1: a Done that lands while the event is being created leaves no event on the finished task', async () => {
    const db = make()
    connected.add(EVAN)
    db.tables.reminders.push({ id: id(70), org_id: ORG, assignee_user_id: EVAN, created_by: SARAH, body: 'Race', due_on: TODAY, due_time: '10:00', done_at: null, customer_id: C1 })
    calendar.createEvent.mockImplementationOnce(async (e: Record<string, unknown>) => {
      Object.assign(db.tables.reminders[0], { done_at: '2026-11-20T15:00:00Z' })
      return { ...e, id: 'evRace' }
    })
    expect(await syncReminderCalendar(db.client as never, ORG, id(70))).toBe('none')
    expect(calendar.deleteEvent).toHaveBeenCalledWith('evRace', 'primary', 'none')
    expect((db.tables.reminders[0] as { calendar_event_id?: string | null }).calendar_event_id ?? null).toBeNull()
  })

  test('M2: a failed token refresh keeps the event id (no orphan); only a removed connection forgets it', async () => {
    const db = make()
    refreshBroken.add(EVAN)
    db.tables.reminders.push({ id: id(71), org_id: ORG, assignee_user_id: EVAN, created_by: SARAH, body: 'Kept', due_on: TODAY, due_time: '10:00', done_at: '2026-11-20T15:00:00Z', customer_id: C1, calendar_event_id: 'evKeep', calendar_event_user_id: EVAN })
    expect(await syncReminderCalendar(db.client as never, ORG, id(71))).toBe('failed')
    expect(db.tables.reminders[0]).toMatchObject({ calendar_event_id: 'evKeep' })
    refreshBroken.clear()
    expect(await syncReminderCalendar(db.client as never, ORG, id(71))).toBe('deleted')
    expect(db.tables.reminders[0]).toMatchObject({ calendar_event_id: null })
  })

  test('M3: a slow calendar does not hold the save; the task is already saved', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
    try {
      const db = make()
      connected.add(EVAN)
      calendar.createEvent.mockImplementationOnce(() => new Promise(() => undefined))
      const p = createReminder(db.client as never, ORG, actor, { assigneeId: EVAN, dueOn: TODAY, body: 'Slow', customerId: C1, dueTime: '11:00' }, NOW)
      for (let i = 0; i < 50 && calendar.createEvent.mock.calls.length === 0; i++) await new Promise((r) => setImmediate(r))
      jest.advanceTimersByTime(4000)
      expect(await p).toMatchObject({ ok: true })
      expect(db.tables.reminders).toHaveLength(1)
    } finally {
      jest.useRealTimers()
    }
  })

  test('a time the clock skips (spring forward) is refused; the fall-back hour is fine', async () => {
    const db = make()
    const spring = new Date('2026-03-07T15:00:00Z')
    expect(await createReminder(db.client as never, ORG, actor, { assigneeId: EVAN, dueOn: '2026-03-08', body: 'Gap', customerId: C1, dueTime: '02:30' }, spring)).toMatchObject({ ok: false, status: 400 })
    expect(await createReminder(db.client as never, ORG, actor, { assigneeId: EVAN, dueOn: '2026-03-08', body: 'Fine', customerId: C1, dueTime: '03:30' }, spring)).toMatchObject({ ok: true })
    const fall = new Date('2026-10-31T15:00:00Z')
    expect(await createReminder(db.client as never, ORG, actor, { assigneeId: EVAN, dueOn: '2026-11-01', body: 'Twice', customerId: C1, dueTime: '01:30' }, fall)).toMatchObject({ ok: true })
  })
})

describe('before migration 202612190060', () => {
  test('reads fall back to untimed, saving a time is a 409, untimed saves fine, the composer gets no time fields', async () => {
    const db = make()
    db.tables.reminders.push({ id: id(80), org_id: ORG, assignee_user_id: EVAN, created_by: SARAH, body: 'Old', due_on: TODAY, done_at: null, customer_id: C1 })
    const realFrom = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    const missing = { code: '42703', message: 'column reminders.due_time does not exist' }
    const missingQ: Record<string, unknown> = {}
    for (const k of ['or', 'is', 'eq', 'gte', 'lte', 'order', 'limit', 'maybeSingle']) missingQ[k] = () => missingQ
    ;(missingQ as { then: unknown }).then = (res: (v: unknown) => unknown) => res({ data: null, error: missing })
    ;(db.client as { from: unknown }).from = (table: string) => {
      const q = (realFrom as (t: string) => unknown)(table) as Record<string, (...a: unknown[]) => unknown>
      if (table !== 'reminders') return q
      return {
        ...q,
        select: (cols: string) => (/due_time|calendar_event/.test(cols) ? missingQ : q.select(cols)),
        insert: (row: Record<string, unknown>) => ('due_time' in row ? { select: () => ({ single: () => Promise.resolve({ data: null, error: { ...missing, code: 'PGRST204' } }) }) } : q.insert(row)),
      }
    }
    expect((await listReminders(db.client as never, ORG, { viewerId: BOSS, all: true })).map((x) => [x.body, x.dueTime])).toEqual([['Old', null]])
    expect(await reminderTimesReady(db.client as never, ORG)).toBe(false)
    expect(await createReminder(db.client as never, ORG, actor, { assigneeId: EVAN, dueOn: TODAY, body: 'T', customerId: C1, dueTime: '09:00' }, NOW)).toMatchObject({ ok: false, status: 409 })
    expect(await createReminder(db.client as never, ORG, actor, { assigneeId: EVAN, dueOn: TODAY, body: 'U', customerId: C1 }, NOW)).toMatchObject({ ok: true })
    expect(await setReminderDone(db.client as never, ORG, { id: EVAN, seesAll: false }, id(80), true)).toEqual({ ok: true })
    expect(getCalendarClient).not.toHaveBeenCalled()
  })
})

describe('print', () => {
  test('filter parsing and ranges (this week = Monday..Sunday)', () => {
    expect(parsePrintFilter({})).toEqual({ who: 'mine', personId: null, when: 'open' })
    expect(parsePrintFilter({ who: 'all', when: 'week' })).toEqual({ who: 'all', personId: null, when: 'week' })
    expect(parsePrintFilter({ who: EVAN, when: 'nope' })).toEqual({ who: 'person', personId: EVAN, when: 'open' })
    expect(parsePrintFilter({ who: 'x;drop' }).who).toBe('mine')
    expect(printRange('week', '2026-11-20')).toEqual({ from: '2026-11-16', to: '2026-11-22' })
    expect(printRange('overdue', '2026-11-20')).toEqual({ to: '2026-11-19' })
  })

  test('rows follow the read rule; the record is named only for someone who may open it', async () => {
    const db = make()
    db.tables.reminders.push(
      { id: id(90), org_id: ORG, assignee_user_id: EVAN, created_by: SARAH, body: 'Job thing', due_on: TODAY, due_time: '15:00', duration_minutes: 30, done_at: null, job_id: J1 },
      { id: id(91), org_id: ORG, assignee_user_id: EVAN, created_by: SARAH, body: 'Any time', due_on: TODAY, done_at: null, job_id: J1 },
      { id: id(92), org_id: ORG, assignee_user_id: EVAN, created_by: SARAH, body: 'Secret', due_on: TODAY, done_at: null, job_id: J1, is_private: true },
      { id: id(93), org_id: ORG, assignee_user_id: TOM, created_by: TOM, body: 'Not mine', due_on: TODAY, done_at: null, job_id: J1 }
    )
    const owner = await loadPrintableTasks(db.client as never, ORG, { id: BOSS, seesAll: true, thread: viewer({ userId: BOSS }) }, { who: 'person', personId: EVAN, when: 'today' }, TODAY)
    expect(owner.rows.map((r) => [r.body, r.dueTime, r.about])).toEqual([['Any time', null, 'Job 26-0040 · Pat Lee · 12 Oak St'], ['Job thing', '15:00', 'Job 26-0040 · Pat Lee · 12 Oak St']])
    // Evan without the job board: his own tasks (private included), no job details.
    const evan = await loadPrintableTasks(db.client as never, ORG, { id: EVAN, seesAll: false, thread: viewer({ userId: EVAN, ownerLike: false, jobBoard: false }) }, { who: 'mine', personId: null, when: 'open' }, TODAY)
    expect(evan.rows.map((r) => [r.body, r.about])).toEqual([['Any time', null], ['Secret', null], ['Job thing', null]])
  })
})
