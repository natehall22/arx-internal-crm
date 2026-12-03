import type { CalendarClient, CalendarEvent } from '@/lib/calendar/provider'
import { CalendarApiError } from '@/lib/calendar/provider'
import { checkupEventText, parseBookingWindow, wallClockExists, windowLabel } from '@/lib/checkup-booking'
import { applyCheckupAction, scheduleCheckup, type ScheduleDeps } from '@/lib/checkups'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const TZ = 'America/New_York'
const NOW = new Date('2026-12-03T15:00:00Z')
const ORG = 'org1'
const OTHER_ORG = 'org2'

type Cal = ReturnType<typeof fakeCalendar>
function fakeCalendar(opts: { failCreate?: boolean } = {}) {
  const events = new Map<string, CalendarEvent>()
  const state = { failCreate: !!opts.failCreate, updateGone: false, n: 0 }
  const create = jest.fn(async (e: CalendarEvent, _cal?: string, _send?: string) => {
    await Promise.resolve() // let a second tap interleave, like a real network call
    if (state.failCreate) throw new Error('Google Calendar create failed (500)')
    const id = `evtaaa${++state.n}`
    events.set(id, { ...e, id })
    return { ...e, id }
  })
  const update = jest.fn(async (id: string, e: Partial<CalendarEvent>, _cal?: string, _send?: string) => {
    await Promise.resolve()
    if (state.updateGone || !events.has(id)) throw new CalendarApiError('gone', 404)
    events.set(id, { ...(events.get(id) as CalendarEvent), ...e })
    return { ...(events.get(id) as CalendarEvent) }
  })
  const del = jest.fn(async (id: string, _cal?: string, _send?: string) => {
    await Promise.resolve()
    events.delete(id)
  })
  const client = { provider: 'google', accessToken: 't', createEvent: create, updateEvent: update, deleteEvent: del } as unknown as CalendarClient
  return { client, events, create, update, del, state }
}

function seed(extra: Record<string, Array<Record<string, unknown>>> = {}) {
  return createFakeDb({
    orgs: [{ id: ORG, timezone: TZ }],
    users: [
      { id: 'u1', org_id: ORG, full_name: 'Ivan Inspector', active: true, role: 'operations' },
      { id: 'u2', org_id: ORG, full_name: 'Ida Inspector', active: true, role: 'operations' },
      { id: 'ux', org_id: OTHER_ORG, full_name: 'Outsider', active: true, role: 'admin' },
    ],
    production_jobs: [{ id: 'job1', org_id: ORG, job_number: '26-0030', address_text: '12 Oak St, Concord NC 28025' }],
    customers: [
      { id: 'c1', org_id: ORG, name: 'Pat Customer', phone: '7045550100', email: 'pat@example.com' },
      { id: 'cx', org_id: OTHER_ORG, name: 'Secret Neighbor', phone: '9995550000', email: 'secret@example.com' },
    ],
    job_checkups: [
      {
        id: 'ck1', org_id: ORG, production_job_id: 'job1', customer_id: 'c1', kind: 'inspection', month_offset: 6, status: 'due', booked_for: null,
        assigned_user_id: 'u1', updated_at: '2026-12-01T00:00:00.000Z', booked_start: null, booked_end: null, booked_user_id: null, calendar_event_id: null,
        calendar_id: null, calendar_owner_user_id: null, calendar_guest_invited: false, calendar_error: null, calendar_lease_at: null,
      },
      {
        id: 'ck-other', org_id: OTHER_ORG, production_job_id: 'job-x', customer_id: 'cx', kind: 'inspection', month_offset: 6, status: 'due', booked_for: null,
        assigned_user_id: 'ux', updated_at: '2026-12-01T00:00:00.000Z', calendar_event_id: null, calendar_lease_at: null,
      },
    ],
    ...extra,
  })
}

function deps(cals: { u1?: Cal; u2?: Cal; install?: Cal }, over: Partial<ScheduleDeps> = {}): ScheduleDeps {
  return {
    timeZone: TZ,
    now: NOW,
    getClient: async (_a, userId) => (userId === 'u1' ? cals.u1?.client : userId === 'u2' ? cals.u2?.client : undefined) ?? null,
    resolveInstall: async () => ({ client: cals.install?.client ?? null, calendarId: 'install-cal' }),
    ...over,
  }
}

const book = (over: Record<string, unknown> = {}) => ({ mode: 'book' as const, date: '2026-12-09', startTime: '09:00', endTime: '11:00', userId: 'u1', ...over })
beforeEach(() => {
  // Calendar failures are logged on purpose; keep the test output readable.
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

const row = (db: ReturnType<typeof seed>, id = 'ck1') => db.tables.job_checkups.find((r) => r.id === id) as Record<string, unknown>

describe('book a checkup', () => {
  it('saves the window + person and puts ONE event on the inspector calendar with job, customer, address and phone — no money', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    const res = await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', deps({ u1 }))
    expect(res).toEqual({ ok: true, booking: 'booked', calendar: 'synced', warning: null })
    expect(row(db)).toMatchObject({ status: 'booked', booked_for: '2026-12-09', booked_start: '09:00', booked_end: '11:00', booked_user_id: 'u1', calendar_event_id: 'evtaaa1', calendar_id: 'primary', calendar_owner_user_id: 'u1', calendar_error: null, calendar_lease_at: null })
    const [event, calendarId, sendUpdates] = u1.create.mock.calls[0]
    expect(calendarId).toBe('primary')
    expect(sendUpdates).toBe('none')
    expect(event.summary).toContain('6-month inspection')
    expect(event.description).toContain('Job: 26-0030')
    expect(event.description).toContain('Customer: Pat Customer')
    expect(event.description).toContain('Address: 12 Oak St')
    expect(event.description).toContain('Phone: 7045550100')
    expect(`${event.summary} ${event.description}`).not.toMatch(/\$|balance|price|paid/i)
    expect(event.start).toEqual({ dateTime: '2026-12-09T09:00:00', timeZone: TZ })
    expect(event.end).toEqual({ dateTime: '2026-12-09T11:00:00', timeZone: TZ })
    expect(event.attendees).toBeUndefined() // the customer is NOT invited by default
    // It is a checkup booking, never a scheduled appointment.
    expect(db.writes.filter((w) => w.table === 'scheduled_appointments')).toHaveLength(0)
  })

  it('defaults the person to the checkup assignee', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    await scheduleCheckup(db.client, ORG, 'ck1', book({ userId: undefined }), null, deps({ u1 }))
    expect(row(db)).toMatchObject({ booked_user_id: 'u1' })
    expect(u1.create).toHaveBeenCalledTimes(1)
  })

  it('invites the customer only when asked', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    await scheduleCheckup(db.client, ORG, 'ck1', book({ inviteCustomer: true }), 'u9', deps({ u1 }))
    const [event, , sendUpdates] = u1.create.mock.calls[0]
    expect(event.attendees).toEqual([{ email: 'pat@example.com' }])
    expect(sendUpdates).toBe('all')
    expect(row(db)).toMatchObject({ calendar_guest_invited: true })
  })

  it('a double tap is one booking and one event (back to back)', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    const d = deps({ u1 })
    await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)
    const again = await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)
    expect(again).toMatchObject({ ok: true, booking: 'unchanged', calendar: 'synced' })
    expect(u1.create).toHaveBeenCalledTimes(1)
    expect(u1.update).not.toHaveBeenCalled()
    expect(u1.events.size).toBe(1)
  })

  it('two taps at the same moment still make one event', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    const d = deps({ u1 })
    const [a, b] = await Promise.all([scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d), scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)])
    expect(a.ok && b.ok).toBe(true)
    expect(u1.create).toHaveBeenCalledTimes(1)
    expect(u1.events.size).toBe(1)
    expect(row(db)).toMatchObject({ calendar_event_id: 'evtaaa1', calendar_lease_at: null })
  })

  it('only inspections are booked; closed ones are refused', async () => {
    const db = seed()
    db.tables.job_checkups[0].kind = 'touch'
    const u1 = fakeCalendar()
    expect(await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', deps({ u1 }))).toMatchObject({ ok: false, status: 400 })
    db.tables.job_checkups[0].kind = 'inspection'
    db.tables.job_checkups[0].status = 'declined'
    expect(await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', deps({ u1 }))).toMatchObject({ ok: false, status: 400 })
    expect(u1.create).not.toHaveBeenCalled()
  })
})

describe('reschedule and cancel', () => {
  it('reschedule updates the SAME event', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    const d = deps({ u1 })
    await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)
    const res = await scheduleCheckup(db.client, ORG, 'ck1', book({ date: '2026-12-11', startTime: '13:00', endTime: '14:30' }), 'u9', d)
    expect(res).toMatchObject({ ok: true, booking: 'booked', calendar: 'synced' })
    expect(u1.create).toHaveBeenCalledTimes(1)
    expect(u1.update).toHaveBeenCalledTimes(1)
    expect(u1.update.mock.calls[0][0]).toBe('evtaaa1')
    expect(u1.events.size).toBe(1)
    expect(u1.events.get('evtaaa1')?.start).toEqual({ dateTime: '2026-12-11T13:00:00', timeZone: TZ })
    expect(row(db)).toMatchObject({ booked_for: '2026-12-11', booked_start: '13:00', booked_end: '14:30', calendar_event_id: 'evtaaa1' })
  })

  it('moving to another inspector deletes the old event and creates one on their calendar', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    const u2 = fakeCalendar()
    const d = deps({ u1, u2 })
    await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)
    await scheduleCheckup(db.client, ORG, 'ck1', book({ userId: 'u2' }), 'u9', d)
    expect(u1.del).toHaveBeenCalledTimes(1)
    expect(u1.events.size).toBe(0)
    expect(u2.create).toHaveBeenCalledTimes(1)
    expect(row(db)).toMatchObject({ booked_user_id: 'u2', calendar_owner_user_id: 'u2', calendar_event_id: 'evtaaa1' })
  })

  it('an event deleted by hand is recreated, not an error', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    const d = deps({ u1 })
    await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)
    u1.events.clear()
    const res = await scheduleCheckup(db.client, ORG, 'ck1', book({ date: '2026-12-10' }), 'u9', d)
    expect(res).toMatchObject({ ok: true, calendar: 'synced' })
    expect(u1.create).toHaveBeenCalledTimes(2)
    expect(row(db)).toMatchObject({ calendar_event_id: 'evtaaa2' })
  })

  it('cancel deletes the event, clears the booking and goes back to due; a second cancel does nothing', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    const d = deps({ u1 })
    await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)
    const res = await scheduleCheckup(db.client, ORG, 'ck1', { mode: 'cancel' }, 'u9', d)
    expect(res).toMatchObject({ ok: true, booking: 'cancelled', calendar: 'removed' })
    expect(u1.events.size).toBe(0)
    expect(row(db)).toMatchObject({ status: 'due', booked_for: null, booked_start: null, booked_user_id: null, calendar_event_id: null, calendar_error: null })
    const again = await scheduleCheckup(db.client, ORG, 'ck1', { mode: 'cancel' }, 'u9', d)
    expect(again).toMatchObject({ ok: true, booking: 'unchanged' })
    expect(u1.del).toHaveBeenCalledTimes(1)
  })

  it('closing a booked checkup as declined takes the event off the calendar', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    const d = deps({ u1 })
    await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)
    const res = await applyCheckupAction(db.client, ORG, 'ck1', { action: 'decline' }, 'u9', NOW, d)
    expect(res.ok).toBe(true)
    expect(u1.events.size).toBe(0)
    expect(row(db)).toMatchObject({ status: 'declined', calendar_event_id: null })
  })
})

describe('calendar trouble never loses the booking', () => {
  it('a calendar failure still saves the booking and says "not on calendar"; the same call again retries only the calendar', async () => {
    const db = seed()
    const u1 = fakeCalendar({ failCreate: true })
    const d = deps({ u1 })
    const res = await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)
    expect(res).toMatchObject({ ok: true, booking: 'booked', calendar: 'not_on_calendar' })
    expect((res as { warning: string }).warning).toMatch(/not on the calendar/i)
    expect(row(db)).toMatchObject({ status: 'booked', booked_for: '2026-12-09', calendar_event_id: null, calendar_lease_at: null })
    expect(String(row(db).calendar_error)).toMatch(/calendar/i)

    u1.state.failCreate = false
    const retry = await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)
    expect(retry).toMatchObject({ ok: true, booking: 'unchanged', calendar: 'synced' })
    expect(u1.events.size).toBe(1)
    expect(row(db)).toMatchObject({ calendar_event_id: 'evtaaa1', calendar_error: null })
  })

  it('no calendar for the person and no company account: booked, with a visible reason', async () => {
    const db = seed()
    const res = await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', deps({}))
    expect(res).toMatchObject({ ok: true, calendar: 'not_on_calendar' })
    expect(String(row(db).calendar_error)).toContain('Ivan Inspector')
    expect(row(db)).toMatchObject({ status: 'booked' })
  })

  it('falls back to the company install-scheduling account and its calendar', async () => {
    const db = seed()
    const install = fakeCalendar()
    const d = deps({ install })
    const res = await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)
    expect(res).toMatchObject({ ok: true, calendar: 'synced' })
    expect(install.create.mock.calls[0][1]).toBe('install-cal')
    expect(row(db)).toMatchObject({ calendar_owner_user_id: null, calendar_id: 'install-cal' })
    // cancel finds the same account again
    await scheduleCheckup(db.client, ORG, 'ck1', { mode: 'cancel' }, 'u9', d)
    expect(install.events.size).toBe(0)
  })

  it('a failed delete on cancel keeps the id and says so', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    const d = deps({ u1 })
    await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', d)
    u1.del.mockRejectedValueOnce(new Error('boom'))
    const res = await scheduleCheckup(db.client, ORG, 'ck1', { mode: 'cancel' }, 'u9', d)
    expect(res).toMatchObject({ ok: true, booking: 'cancelled', calendar: 'not_on_calendar' })
    expect(row(db)).toMatchObject({ status: 'due', calendar_event_id: 'evtaaa1' })
  })
})

describe('daylight saving time', () => {
  it('sends wall-clock times with the company zone, so a booking never shifts across the change', async () => {
    for (const [date, start, end] of [['2027-03-14', '09:00', '10:30'], ['2027-11-07', '09:00', '10:30'], ['2027-11-07', '01:30', '02:30']] as const) {
      const db = seed()
      const u1 = fakeCalendar()
      const res = await scheduleCheckup(db.client, ORG, 'ck1', book({ date, startTime: start, endTime: end }), 'u9', deps({ u1 }))
      expect(res).toMatchObject({ ok: true, calendar: 'synced' })
      const ev = u1.create.mock.calls[0][0]
      expect(ev.start).toEqual({ dateTime: `${date}T${start}:00`, timeZone: TZ })
      expect(ev.end).toEqual({ dateTime: `${date}T${end}:00`, timeZone: TZ })
      expect(row(db)).toMatchObject({ booked_start: start, booked_end: end })
    }
  })

  it('refuses a time the clocks skip (2:30 AM on the spring-forward day) and writes nothing', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    const res = await scheduleCheckup(db.client, ORG, 'ck1', book({ date: '2027-03-14', startTime: '02:30', endTime: '03:30' }), 'u9', deps({ u1 }))
    expect(res).toMatchObject({ ok: false, status: 400 })
    expect(row(db)).toMatchObject({ status: 'due', booked_for: null })
    expect(u1.create).not.toHaveBeenCalled()
  })

  it('the pure rules', () => {
    expect(wallClockExists('2027-03-14', '02:30', TZ)).toBe(false)
    expect(wallClockExists('2027-03-14', '03:00', TZ)).toBe(true)
    expect(wallClockExists('2027-11-07', '01:30', TZ)).toBe(true) // happens twice: fine
    expect(parseBookingWindow({ date: '2026-12-09', startTime: '11:00', endTime: '09:00' }, TZ)).toEqual({ error: expect.stringMatching(/after/) })
    expect(parseBookingWindow({ date: '2026-02-30', startTime: '09:00', endTime: '10:00' }, TZ)).toEqual({ error: 'Pick a date' })
    expect(windowLabel('09:00:00', '13:30')).toBe('9:00 AM – 1:30 PM')
    expect(windowLabel('00:15', '12:00')).toBe('12:15 AM – 12:00 PM')
  })
})

describe('company scope', () => {
  it('another company checkup is not found and touches no calendar', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    expect(await scheduleCheckup(db.client, ORG, 'ck-other', book(), 'u9', deps({ u1 }))).toMatchObject({ ok: false, status: 404 })
    expect(await scheduleCheckup(db.client, ORG, 'ck-other', { mode: 'cancel' }, 'u9', deps({ u1 }))).toMatchObject({ ok: false, status: 404 })
    expect(u1.create).not.toHaveBeenCalled()
    expect(row(db, 'ck-other')).toMatchObject({ status: 'due' })
  })

  it('an inspector from another company is refused', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    expect(await scheduleCheckup(db.client, ORG, 'ck1', book({ userId: 'ux' }), 'u9', deps({ u1 }))).toMatchObject({ ok: false, status: 400 })
    expect(row(db)).toMatchObject({ status: 'due' })
  })

  it('event text never reads another company’s customer', async () => {
    const db = seed()
    db.tables.job_checkups[0].customer_id = 'cx' // a bad link must not leak the other company's customer
    const u1 = fakeCalendar()
    await scheduleCheckup(db.client, ORG, 'ck1', book(), 'u9', deps({ u1 }))
    const ev = u1.create.mock.calls[0][0]
    expect(`${ev.summary} ${ev.description}`).not.toMatch(/Secret Neighbor|9995550000/)
  })

  it('event text helper carries no money and tolerates blanks', () => {
    const t = checkupEventText({ label: '12-month inspection', jobNumber: null, customerName: null, address: null, phone: null, inspectorName: null })
    expect(t.summary).toBe('12-month inspection · Customer')
    expect(t.location).toBeUndefined()
  })
})

describe('before the migration is applied', () => {
  function brokenDb() {
    const db = seed()
    const failing = (code: string) => {
      const p: unknown = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? (res: (v: unknown) => unknown) => res({ data: null, error: { code, message: 'column job_checkups.calendar_event_id does not exist' } }) : () => p) })
      return p
    }
    const client = {
      from(table: string) {
        const b = (db.client as never as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }).from(table)
        if (table !== 'job_checkups') return b
        const sel = b.select.bind(b)
        const upd = b.update.bind(b)
        b.select = (cols: unknown, ...rest: unknown[]) => (/calendar_|booked_start/.test(String(cols)) ? failing('42703') : sel(cols, ...rest))
        b.update = (patch: unknown) => (Object.keys(patch as object).some((k) => /^(calendar_|booked_start|booked_end|booked_user_id)/.test(k)) ? failing('PGRST204') : upd(patch))
        return b
      },
      rpc: (db.client as never as { rpc: unknown }).rpc,
    }
    return { db, client: client as never }
  }

  it('the booking date still saves, no event is made, and the person is told why', async () => {
    const { db, client } = brokenDb()
    const u1 = fakeCalendar()
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const res = await scheduleCheckup(client, ORG, 'ck1', book(), 'u9', deps({ u1 }))
    expect(res).toMatchObject({ ok: true, booking: 'booked', calendar: 'unavailable' })
    expect((res as { warning: string }).warning).toMatch(/database update/)
    expect(row(db)).toMatchObject({ status: 'booked', booked_for: '2026-12-09' })
    expect(u1.create).not.toHaveBeenCalled()
    const cancel = await scheduleCheckup(client, ORG, 'ck1', { mode: 'cancel' }, 'u9', deps({ u1 }))
    expect(cancel).toMatchObject({ ok: true, booking: 'cancelled' })
    expect(row(db)).toMatchObject({ status: 'due', booked_for: null })
    warn.mockRestore()
  })
})

describe('a database error during the calendar step', () => {
  it('still answers ok: the booking is saved', async () => {
    const db = seed()
    const u1 = fakeCalendar()
    // The lease claim (the first calendar-side write) blows up.
    const client = {
      from(table: string) {
        const b = (db.client as never as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }).from(table)
        if (table !== 'job_checkups') return b
        const upd = b.update.bind(b)
        b.update = (patch: unknown) => {
          if ('calendar_lease_at' in (patch as object)) throw new Error('db blip')
          return upd(patch)
        }
        return b
      },
      rpc: (db.client as never as { rpc: unknown }).rpc,
    }
    const res = await scheduleCheckup(client as never, ORG, 'ck1', book(), 'u9', deps({ u1 }))
    expect(res).toMatchObject({ ok: true, booking: 'booked', calendar: 'not_on_calendar' })
    expect(row(db)).toMatchObject({ status: 'booked', booked_for: '2026-12-09' })
  })
})
