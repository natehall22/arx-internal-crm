import type { CalendarClient, CalendarEvent, FreeBusySlot } from '@/lib/calendar/provider'
import { CHECKUP_OVERLAP_FLAG, availableSlots, bookingDays, daySlots, slotIsBusy, zonedInstant } from '@/lib/checkup-booking'
import { loadCheckups, scheduleCheckup } from '@/lib/checkups'
import { DEFAULT_BOOKING_RULES, parseBookingRules, parseCheckupPatch, readCheckupSettings, type BookingRules } from '@/lib/checkups-settings'
import { googleClient } from '@/lib/calendar/google-provider'
import {
  bookFromLink,
  issueCheckupBookingLink,
  loadBookingPageState,
  loadBookingSlots,
  resolveCheckupBookingLink,
  type SelfBookingDeps,
} from '@/lib/checkup-self-booking'
import { hashLinkToken } from '@/lib/online-payments/links'
import { isPublicPath } from '@/lib/public-paths'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const TZ = 'America/New_York'
const ORG = 'org1'
const OTHER = 'org2'
const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
// Wednesday Dec 9 2026, 10:00 AM Eastern.
const NOW = new Date('2026-12-09T15:00:00Z')
const rules = (over: Partial<BookingRules> = {}): BookingRules => ({ ...DEFAULT_BOOKING_RULES, days: [...DEFAULT_BOOKING_RULES.days], ...over })

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

// ---------------------------------------------------------------------------------------------------------------------
// Pure slot rules
// ---------------------------------------------------------------------------------------------------------------------

describe('booking hours (defaults)', () => {
  it('defaults: Mon–Fri, 9:30 to 5:00, 30-minute visits, 30 minutes either side, from tomorrow, 45 days out', () => {
    expect(readCheckupSettings({}).booking).toEqual({ days: [1, 2, 3, 4, 5], start: '09:30', end: '17:00', slotMinutes: 30, bufferMinutes: 30, noticeDays: 1, horizonDays: 45, linkDays: 90 })
  })

  it('never offers a weekend with the defaults, starts tomorrow and stops 45 days out', () => {
    const days = bookingDays(rules(), '2026-12-09')
    expect(days[0]).toBe('2026-12-10')
    expect(days[days.length - 1] <= '2027-01-23').toBe(true)
    for (const d of days) expect([0, 6]).not.toContain(new Date(`${d}T12:00:00Z`).getUTCDay())
    expect(days).not.toContain('2026-12-12')
    expect(days).not.toContain('2026-12-13')
    expect(days).not.toContain('2026-12-09')
  })

  it('slots run 9:30 … 4:30 and the last one ENDS by 5:00', () => {
    const s = daySlots(rules(), '2026-12-10', TZ)
    expect(s[0]).toMatchObject({ start: '09:30', end: '10:00' })
    expect(s[s.length - 1]).toMatchObject({ start: '16:30', end: '17:00' })
    expect(s).toHaveLength(15)
    // 60-minute visits on the hour grid from 9:30: the last one is 3:30–4:30 (4:30–5:30 would end late).
    const long = daySlots(rules({ slotMinutes: 60 }), '2026-12-10', TZ)
    expect(long[long.length - 1]).toMatchObject({ start: '15:30', end: '16:30' })
    // Hours that fit exactly: 9:00–5:00 with 60 minutes ends at 5:00.
    const exact = daySlots(rules({ slotMinutes: 60, start: '09:00' }), '2026-12-10', TZ)
    expect(exact[exact.length - 1]).toMatchObject({ start: '16:00', end: '17:00' })
  })

  it('keeps the buffer before and after anything busy (shared buffer rule)', () => {
    // Busy 11:00–12:00 local on Thu Dec 10.
    const busy = [{ start: zonedInstant('2026-12-10', '11:00', TZ).toISOString(), end: zonedInstant('2026-12-10', '12:00', TZ).toISOString() }]
    const day = availableSlots({ rules: rules(), timeZone: TZ, now: NOW, busy }).find((d) => d.date === '2026-12-10')
    const starts = day?.slots.map((x) => x.start) ?? []
    expect(starts).toContain('10:00') // ends 10:30, 30 min before the busy block
    expect(starts).not.toContain('10:30') // ends right at 11:00: no gap
    expect(starts).not.toContain('11:30')
    expect(starts).not.toContain('12:00') // starts right as it ends
    expect(starts).toContain('12:30')
    // No buffer: back to back is fine.
    const tight = availableSlots({ rules: rules({ bufferMinutes: 0 }), timeZone: TZ, now: NOW, busy }).find((d) => d.date === '2026-12-10')
    expect(tight?.slots.map((x) => x.start)).toEqual(expect.arrayContaining(['10:30', '12:00']))
  })

  it('a booked checkup claims its own buffer after it', () => {
    const slot = { startsAt: zonedInstant('2026-12-10', '10:00', TZ).toISOString(), endsAt: zonedInstant('2026-12-10', '10:30', TZ).toISOString() }
    const before = { start: zonedInstant('2026-12-10', '09:00', TZ).toISOString(), end: zonedInstant('2026-12-10', '09:45', TZ).toISOString() }
    expect(slotIsBusy(slot, [before], 0)).toBe(false)
    expect(slotIsBusy(slot, [{ ...before, bufferAfterMinutes: 30 }], 0)).toBe(true)
  })

  it('minimum notice: tomorrow by default; "later today" offers only times that have not started', () => {
    const def = availableSlots({ rules: rules(), timeZone: TZ, now: NOW, busy: [] })
    expect(def[0].date).toBe('2026-12-10')
    const sameDay = availableSlots({ rules: rules({ noticeDays: 0 }), timeZone: TZ, now: NOW, busy: [] })
    expect(sameDay[0].date).toBe('2026-12-09')
    expect(sameDay[0].slots[0].start).toBe('10:30') // 10:00 has started (now = 10:00 AM)
    // Same day still leaves the buffer before the visit: at 10:10 the 10:30 slot is only 20 minutes away.
    const at1010 = availableSlots({ rules: rules({ noticeDays: 0 }), timeZone: TZ, now: new Date('2026-12-09T15:10:00Z'), busy: [] })
    expect(at1010[0].slots[0].start).toBe('11:00')
  })

  it('evening on the company clock is still "today" (company zone, not UTC)', () => {
    // 11 PM Eastern Wed = 04:00Z Thursday. Tomorrow (company) is Thursday, not Friday.
    const late = new Date('2026-12-10T04:00:00Z')
    expect(availableSlots({ rules: rules(), timeZone: TZ, now: late, busy: [] })[0].date).toBe('2026-12-10')
  })
})

describe('booking hours across daylight saving (March + November)', () => {
  it('March: 9:30 AM stays 9:30 AM local on both sides of spring forward', () => {
    expect(daySlots(rules(), '2026-03-06', TZ)[0].startsAt).toBe('2026-03-06T14:30:00.000Z') // EST
    expect(daySlots(rules(), '2026-03-09', TZ)[0].startsAt).toBe('2026-03-09T13:30:00.000Z') // EDT
  })

  it('November: 9:30 AM stays 9:30 AM local on both sides of fall back', () => {
    expect(daySlots(rules(), '2026-10-30', TZ)[0].startsAt).toBe('2026-10-30T13:30:00.000Z') // EDT
    expect(daySlots(rules(), '2026-11-02', TZ)[0].startsAt).toBe('2026-11-02T14:30:00.000Z') // EST
  })

  it('a busy block read in UTC blocks the right local time after the change', () => {
    const now = new Date('2026-03-06T15:00:00Z')
    const busy = [{ start: '2026-03-09T13:30:00Z', end: '2026-03-09T14:00:00Z' }] // 9:30–10:00 EDT
    const mon = availableSlots({ rules: rules({ bufferMinutes: 0 }), timeZone: TZ, now, busy }).find((d) => d.date === '2026-03-09')
    expect(mon?.slots[0].start).toBe('10:00')
    const nowNov = new Date('2026-10-30T15:00:00Z')
    const busyNov = [{ start: '2026-11-02T14:30:00Z', end: '2026-11-02T15:00:00Z' }] // 9:30–10:00 EST
    const monNov = availableSlots({ rules: rules({ bufferMinutes: 0 }), timeZone: TZ, now: nowNov, busy: busyNov }).find((d) => d.date === '2026-11-02')
    expect(monNov?.slots[0].start).toBe('10:00')
  })

  it('a wall-clock time the zone skips is never offered', () => {
    const s = daySlots(rules({ start: '01:00', end: '04:00' }), '2026-03-08', TZ).map((x) => x.start)
    expect(s).not.toContain('02:00')
    expect(s).not.toContain('02:30')
    expect(s).toContain('03:00')
  })
})

describe('booking hours settings', () => {
  it('saves a valid set and refuses bad ones', () => {
    const ok = parseCheckupPatch({ booking: { days: [2, 4], start: '08:00', end: '12:00', slotMinutes: 60, bufferMinutes: 15, noticeDays: 2, horizonDays: 30 } })
    expect('set' in ok && readCheckupSettings(ok.set).booking).toEqual({ days: [2, 4], start: '08:00', end: '12:00', slotMinutes: 60, bufferMinutes: 15, noticeDays: 2, horizonDays: 30, linkDays: 90 })
    expect('error' in parseBookingRules({ linkDays: 2 })).toBe(true)
    expect(parseCheckupPatch({ booking: { days: [] } })).toEqual({ error: 'Pick at least one booking day' })
    expect('error' in parseBookingRules({ start: '16:50', end: '17:00' })).toBe(true)
    expect('error' in parseBookingRules({ slotMinutes: 7 })).toBe(true)
    expect('error' in parseBookingRules({ horizonDays: 365 })).toBe(true)
    // An unreadable stored value falls back to the defaults (never throws on a page load).
    expect(readCheckupSettings({ checkups_booking: { days: 'weekends' } }).booking).toEqual(rules())
  })

  it('the booking page path is public; staff pages are not', () => {
    expect(isPublicPath('/book/abc')).toBe(true)
    expect(isPublicPath('/ops/checkups')).toBe(false)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// Links + booking against a fake database
// ---------------------------------------------------------------------------------------------------------------------

type Cal = ReturnType<typeof fakeCalendar>
function fakeCalendar(opts: { busy?: FreeBusySlot[]; failBusy?: boolean; failCreate?: boolean } = {}) {
  const state = { busy: opts.busy ?? [], failBusy: !!opts.failBusy, failCreate: !!opts.failCreate, n: 0 }
  const events = new Map<string, CalendarEvent>()
  const create = jest.fn(async (e: CalendarEvent) => {
    await Promise.resolve()
    if (state.failCreate) throw new Error('create failed')
    const id = `evtaaa${++state.n}`
    events.set(id, { ...e, id })
    return { ...e, id }
  })
  const del = jest.fn(async (id: string) => {
    events.delete(id)
  })
  const getFreeBusy = jest.fn(async () => {
    if (state.failBusy) throw new Error('freebusy 500')
    return state.busy
  })
  // Only the STRICT read exists on this fake: the feature must never call the forgiving getFreeBusy.
  const client = { provider: 'google', accessToken: 't', getFreeBusyStrict: getFreeBusy, createEvent: create, updateEvent: jest.fn(async (id: string, e: CalendarEvent) => ({ ...e, id })), deleteEvent: del } as unknown as CalendarClient
  return { client, state, events, create, del, getFreeBusy }
}

const ck = (id: string, over: Record<string, unknown> = {}) => ({
  id, org_id: ORG, production_job_id: 'job1', customer_id: 'c1', kind: 'inspection', month_offset: 6, status: 'due', booked_for: null,
  assigned_user_id: U1, updated_at: '2026-12-01T00:00:00.000Z', booked_start: null, booked_end: null, booked_user_id: null, calendar_event_id: null,
  calendar_id: null, calendar_owner_user_id: null, calendar_guest_invited: false, calendar_error: null, calendar_lease_at: null,
  booking_token_hash: null, booking_link_created_at: null, booking_link_expires_at: null, customer_booked_at: null, updated_by: 'someone', ...over,
})

function seed(extra: Record<string, Array<Record<string, unknown>>> = {}, settings: Record<string, unknown> = {}, dbOpts: Parameters<typeof createFakeDb>[1] = {}) {
  return createFakeDb({
    orgs: [
      { id: ORG, timezone: TZ, settings: { checkups_enabled: true, checkups_assignee_user_id: U1, ...settings } },
      { id: OTHER, timezone: TZ, settings: { checkups_enabled: true, checkups_assignee_user_id: U2 } },
    ],
    users: [
      { id: U1, org_id: ORG, full_name: 'Ivan Inspector', active: true, role: 'operations' },
      { id: U2, org_id: OTHER, full_name: 'Other Co', active: true, role: 'operations' },
    ],
    production_jobs: [
      { id: 'job1', org_id: ORG, job_number: '26-0030', address_text: '12 Oak St, Concord NC 28025' },
      { id: 'job2', org_id: ORG, job_number: '26-0031', address_text: '9 Elm St' },
    ],
    customers: [{ id: 'c1', org_id: ORG, name: 'Pat Customer', phone: '7045550100', email: 'pat@example.com' }],
    job_checkups: [ck('ck1'), ck('ck2', { production_job_id: 'job2' }), ck('ck-other', { org_id: OTHER, assigned_user_id: U2 }), ck('ck-touch', { kind: 'touch', month_offset: 24 })],
    scheduled_appointments: [],
    ...extra,
  }, dbOpts)
}

type Deps = SelfBookingDeps & { sleep?: (ms: number) => Promise<void> }
const deps = (cal: Cal | null, over: Partial<Deps> = {}): Deps => ({
  now: NOW,
  sleep: () => new Promise((r) => setTimeout(r, 5)),
  timeZone: TZ,
  getClient: async (_a, userId) => (userId === U1 && cal ? cal.client : null),
  appUrl: async (orgId) => `https://${orgId}.example.test`,
  ...over,
})
const row = (db: ReturnType<typeof seed>, id = 'ck1') => db.tables.job_checkups.find((r) => r.id === id) as Record<string, unknown>

async function linkFor(db: ReturnType<typeof seed>, id = 'ck1', d: SelfBookingDeps = deps(null)) {
  const res = await issueCheckupBookingLink(db.client, ORG, id, U1, { ...d, rotate: true })
  if (!res.ok) throw new Error(res.error)
  const token = res.url.split('/book/')[1]
  return { token, url: res.url, link: (await resolveCheckupBookingLink(db.client, token, d.now)) as NonNullable<Awaited<ReturnType<typeof resolveCheckupBookingLink>>> }
}

describe('booking links', () => {
  it('issue: the company address + /book/<token>; only the hash is stored', async () => {
    const db = seed()
    const { token, url, link } = await linkFor(db)
    expect(url).toBe(`https://${ORG}.example.test/book/${token}`)
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(row(db).booking_token_hash).toBe(hashLinkToken(token))
    expect(JSON.stringify(db.tables.job_checkups)).not.toContain(token)
    expect(link).toMatchObject({ id: 'ck1', org_id: ORG })
    // A link copy is not a booking change: updated_at (the booking's compare-and-set version) is untouched.
    expect(row(db).updated_at).toBe('2026-12-01T00:00:00.000Z')
    expect(row(db).booking_link_created_by).toBe(U1)
  })

  it('a link that still works is not replaced unless asked (rotate): then the old link stops working', async () => {
    const db = seed()
    const first = await linkFor(db)
    const again = await issueCheckupBookingLink(db.client, ORG, 'ck1', U1, deps(null))
    expect(again).toMatchObject({ ok: false, status: 409, code: 'live_link', createdAt: NOW.toISOString() })
    expect(await resolveCheckupBookingLink(db.client, first.token, NOW)).toMatchObject({ id: 'ck1' }) // still works
    const second = await linkFor(db)
    expect(await resolveCheckupBookingLink(db.client, first.token, NOW)).toBeNull()
    expect(await resolveCheckupBookingLink(db.client, second.token, NOW)).toMatchObject({ id: 'ck1' })
    // An expired link is replaced without asking.
    const later = new Date(NOW.getTime() + 91 * 86_400_000)
    expect(await issueCheckupBookingLink(db.client, ORG, 'ck1', U1, deps(null, { now: later }))).toMatchObject({ ok: true })
  })

  it('verify: junk, unknown and old tokens are refused', async () => {
    const db = seed()
    const { token } = await linkFor(db)
    expect(await resolveCheckupBookingLink(db.client, 'short', NOW)).toBeNull()
    expect(await resolveCheckupBookingLink(db.client, 'x'.repeat(43), NOW)).toBeNull()
    expect(await resolveCheckupBookingLink(db.client, token, new Date(NOW.getTime() + 90 * 86_400_000 + 1000))).toBeNull()
    expect(await resolveCheckupBookingLink(db.client, token, new Date(NOW.getTime() + 89 * 86_400_000))).toMatchObject({ id: 'ck1' })
  })

  it('link lifetime is the company setting AT ISSUE TIME: raising it later never revives an old link', async () => {
    const db = seed({}, { checkups_booking: { linkDays: 14 } })
    const { token } = await linkFor(db)
    expect(row(db).booking_link_expires_at).toBe(new Date(NOW.getTime() + 14 * 86_400_000).toISOString())
    expect(await resolveCheckupBookingLink(db.client, token, new Date(NOW.getTime() + 13 * 86_400_000))).toMatchObject({ id: 'ck1' })
    expect(await resolveCheckupBookingLink(db.client, token, new Date(NOW.getTime() + 14 * 86_400_000 + 1000))).toBeNull()
    ;(db.tables.orgs.find((o) => o.id === ORG) as { settings: Record<string, unknown> }).settings.checkups_booking = { linkDays: 90 }
    expect(await resolveCheckupBookingLink(db.client, token, new Date(NOW.getTime() + 20 * 86_400_000))).toBeNull()
    // A row with no stored end (should not exist) is not a working link.
    row(db).booking_link_expires_at = null
    expect(await resolveCheckupBookingLink(db.client, token, NOW)).toBeNull()
  })

  it('two issuers at once: the write is conditional on the hash read, so the second one does not replace the first', async () => {
    let interfere = false
    const db = seed({}, {}, {
      onSelect: (table, rows) => {
        // Another issuer writes its link between our read and our write (once).
        if (table === 'job_checkups' && interfere && rows.length === 1 && rows[0].id === 'ck1') {
          interfere = false
          Object.assign(rows[0], { booking_token_hash: 'f'.repeat(64), booking_link_created_at: '2026-12-09T14:59:00.000Z', booking_link_expires_at: '2027-03-01T00:00:00.000Z' })
        }
      },
    })
    interfere = true
    const res = await issueCheckupBookingLink(db.client, ORG, 'ck1', U1, deps(null))
    expect(res).toMatchObject({ ok: false, status: 409, code: 'live_link', createdAt: '2026-12-09T14:59:00.000Z' })
    expect(row(db).booking_token_hash).toBe('f'.repeat(64)) // theirs stands
  })

  it('only an open inspection of THIS company gets a link', async () => {
    const db = seed({ job_checkups: [ck('ck-done', { status: 'done', result: 'green' }), ck('ck-touch', { kind: 'touch' }), ck('ck-other', { org_id: OTHER })] })
    expect(await issueCheckupBookingLink(db.client, ORG, 'ck-done', U1, deps(null))).toMatchObject({ ok: false, status: 400 })
    expect(await issueCheckupBookingLink(db.client, ORG, 'ck-touch', U1, deps(null))).toMatchObject({ ok: false, status: 400 })
    expect(await issueCheckupBookingLink(db.client, ORG, 'ck-other', U1, deps(null))).toMatchObject({ ok: false, status: 404 })
    expect(db.tables.job_checkups.every((r) => r.booking_token_hash == null)).toBe(true)
  })
})

describe('customer page', () => {
  it('open: the title and the home address only — no job number, notes or names', async () => {
    const db = seed()
    const { link } = await linkFor(db)
    const st = await loadBookingPageState(db.client, link)
    expect(st).toEqual({ state: 'open', address: '12 Oak St, Concord NC 28025', title: '6-month inspection' })
    expect(JSON.stringify(st)).not.toMatch(/26-0030|Ivan|Pat/)
  })

  it('done / declined: nothing to book; checkups switched off or no link: not active', async () => {
    const db = seed()
    const { link } = await linkFor(db)
    row(db).status = 'declined'
    expect(await loadBookingPageState(db.client, link)).toMatchObject({ state: 'closed' })
    expect(await loadBookingPageState(db.client, null)).toEqual({ state: 'inactive' })
    const off = seed({}, { checkups_enabled: false })
    const l2 = await linkFor(off)
    expect(await loadBookingPageState(off.client, l2.link)).toEqual({ state: 'inactive' })
  })

  it('slots: free/busy of the assignee is read and busy times are left out', async () => {
    const db = seed()
    const busyStart = zonedInstant('2026-12-10', '09:00', TZ).toISOString()
    const cal = fakeCalendar({ busy: [{ start: busyStart, end: zonedInstant('2026-12-10', '12:00', TZ).toISOString() }] })
    const { link } = await linkFor(db)
    const res = await loadBookingSlots(db.client, link, deps(cal))
    if (!res.ok) throw new Error('expected slots')
    expect(cal.getFreeBusy).toHaveBeenCalledTimes(1)
    const thu = res.days.find((d) => d.date === '2026-12-10')
    expect(thu?.slots[0].start).toBe('12:30')
    expect(res.days.some((d) => d.date === '2026-12-12')).toBe(false)
  })

  it('other booked checkups and appointments of the inspector are busy too', async () => {
    const db = seed({
      job_checkups: [ck('ck1'), ck('ck-b', { status: 'booked', booked_for: '2026-12-10', booked_start: '10:00:00', booked_end: '11:00:00', booked_user_id: U1 })],
      scheduled_appointments: [{ id: 'a1', org_id: ORG, closer_user_id: U1, status: 'scheduled', scheduled_for: zonedInstant('2026-12-10', '14:00', TZ).toISOString(), duration_minutes: 60, buffer_after_minutes: null }],
    })
    const { link } = await linkFor(db)
    const res = await loadBookingSlots(db.client, link, deps(fakeCalendar()))
    if (!res.ok) throw new Error('expected slots')
    const starts = res.days.find((d) => d.date === '2026-12-10')?.slots.map((s) => s.start) ?? []
    // checkup 10:00–11:00 (+30 its own buffer), appointment 2:00–3:00 (no buffer of its own, our 30 around each slot)
    expect(starts).toEqual(['11:30', '12:00', '12:30', '13:00', '15:30', '16:00', '16:30'])
  })

  it('fails closed: no calendar, an unreadable calendar or no assignee → unavailable, never unchecked times', async () => {
    const db = seed()
    const { link } = await linkFor(db)
    expect(await loadBookingSlots(db.client, link, deps(null))).toEqual({ ok: false, reason: 'unavailable' })
    expect(await loadBookingSlots(db.client, link, deps(fakeCalendar({ failBusy: true })))).toEqual({ ok: false, reason: 'unavailable' })
    const none = seed({}, { checkups_assignee_user_id: null })
    const l2 = await linkFor(none)
    expect(await loadBookingSlots(none.client, l2.link, deps(fakeCalendar()))).toEqual({ ok: false, reason: 'unavailable' })
  })
})

describe('booking from the link', () => {
  it('books through the one writer onto the inspector’s OWN calendar, as a customer action', async () => {
    const db = seed()
    const cal = fakeCalendar()
    const { link } = await linkFor(db)
    const res = await bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(cal))
    expect(res).toEqual({ ok: true, booked: { date: '2026-12-10', start: '10:00', end: '10:30' }, already: false })
    expect(row(db)).toMatchObject({ status: 'booked', booked_for: '2026-12-10', booked_start: '10:00', booked_end: '10:30', booked_user_id: U1, updated_by: null, customer_booked_at: NOW.toISOString(), calendar_owner_user_id: U1, calendar_id: 'primary', calendar_error: null })
    expect(cal.create).toHaveBeenCalledTimes(1)
    const [event] = cal.create.mock.calls[0] as [CalendarEvent]
    // checkupEventText: customer name, address, phone (and job number for staff) — never price or notes.
    expect(event.description).toContain('Customer: Pat Customer')
    expect(event.description).toContain('Address: 12 Oak St')
    expect(event.description).toContain('Phone: 7045550100')
    expect(`${event.summary} ${event.description}`).not.toMatch(/\$|price|balance|notes?:/i)
    expect(event.attendees).toBeUndefined()
    expect(event.start).toEqual({ dateTime: '2026-12-10T10:00:00', timeZone: TZ })
    expect(db.writes.filter((w) => w.table === 'scheduled_appointments')).toHaveLength(0)
  })

  it('the inspector’s calendar cannot be opened → refuses, nothing saved, the company calendar is never used', async () => {
    const db = seed()
    const { link } = await linkFor(db)
    const res = await bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(null))
    expect(res).toEqual({ ok: false, reason: 'unavailable' })
    expect(row(db)).toMatchObject({ status: 'due', booked_for: null })
  })

  it('the inspector’s calendar refuses the event → the booking is undone and the page refuses', async () => {
    const db = seed()
    const cal = fakeCalendar({ failCreate: true })
    const { link } = await linkFor(db)
    expect(await bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(cal))).toEqual({ ok: false, reason: 'unavailable' })
    expect(row(db)).toMatchObject({ status: 'due', booked_for: null, booked_start: null, booked_user_id: null, customer_booked_at: null })
  })

  it('ownCalendarOnly: scheduleCheckup never falls back to the install / company calendar', async () => {
    const db = seed()
    const install = fakeCalendar()
    const res = await scheduleCheckup(db.client, ORG, 'ck1', { mode: 'book', date: '2026-12-10', startTime: '10:00', endTime: '10:30', userId: U1 }, null, {
      now: NOW,
      timeZone: TZ,
      ownCalendarOnly: true,
      getClient: async () => null,
      resolveInstall: async () => ({ client: install.client, calendarId: 'install-cal' }),
    })
    expect(res).toMatchObject({ ok: true, calendar: 'not_on_calendar' })
    expect(install.create).not.toHaveBeenCalled()
    // Without the option (staff booking) the old fallback is unchanged.
    const db2 = seed()
    await scheduleCheckup(db2.client, ORG, 'ck1', { mode: 'book', date: '2026-12-10', startTime: '10:00', endTime: '10:30', userId: U1 }, null, {
      now: NOW, timeZone: TZ, getClient: async () => null, resolveInstall: async () => ({ client: install.client, calendarId: 'install-cal' }),
    })
    expect(install.create).toHaveBeenCalledTimes(1)
  })

  it('race: the time was taken between viewing and submitting → "taken", nothing booked', async () => {
    const db = seed()
    const cal = fakeCalendar()
    const { link } = await linkFor(db)
    const view = await loadBookingSlots(db.client, link, deps(cal))
    expect(view.ok && view.days[0].slots.some((s) => s.start === '10:00')).toBe(true)
    cal.state.busy = [{ start: zonedInstant('2026-12-10', '10:00', TZ).toISOString(), end: zonedInstant('2026-12-10', '11:00', TZ).toISOString() }]
    expect(await bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(cal))).toEqual({ ok: false, reason: 'taken' })
    expect(row(db).status).toBe('due')
    expect(cal.create).not.toHaveBeenCalled()
  })

  it('race: two customers submit the same time at once → never both booked (both may be asked to pick again)', async () => {
    for (const [na, nb] of [[NOW, new Date(NOW.getTime() + 1)], [new Date(NOW.getTime() + 1), NOW]]) {
      const db = seed()
      const cal = fakeCalendar()
      const a = await linkFor(db, 'ck1')
      const b = await linkFor(db, 'ck2')
      const [ra, rb] = await Promise.all([
        bookFromLink(db.client, a.link, { date: '2026-12-10', start: '10:00' }, deps(cal, { now: na })),
        bookFromLink(db.client, b.link, { date: '2026-12-10', start: '10:00' }, deps(cal, { now: nb })),
      ])
      const booked = db.tables.job_checkups.filter((r) => r.status === 'booked')
      expect(booked.length).toBeLessThanOrEqual(1)
      expect([ra, rb].filter((r) => r.ok)).toHaveLength(booked.length)
      for (const r of [ra, rb]) if (!r.ok) expect(r).toEqual({ ok: false, reason: 'taken' })
      expect(cal.events.size).toBe(booked.length)
    }
  })

  it('race: the request that STARTED earlier but commits later still yields (symmetric, not by start time)', async () => {
    const db = seed()
    const cal = fakeCalendar()
    const { link } = await linkFor(db, 'ck1')
    const realCreate = cal.create.getMockImplementation() as (e: CalendarEvent) => Promise<CalendarEvent & { id: string }>
    // ck1's request started at NOW; ck2's started LATER but committed first (its stamp is later than ck1's).
    cal.create.mockImplementationOnce(async (e: CalendarEvent) => {
      Object.assign(row(db, 'ck2'), { status: 'booked', booked_for: '2026-12-10', booked_start: '10:00', booked_end: '10:30', booked_user_id: U1, updated_at: new Date(NOW.getTime() + 5000).toISOString() })
      return realCreate(e)
    })
    expect(await bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(cal))).toEqual({ ok: false, reason: 'taken' })
    expect(row(db, 'ck1')).toMatchObject({ status: 'due', booked_for: null })
  })

  it('an undo that fails leaves the booking standing and the customer is told the truth (booked)', async () => {
    const db = seed()
    const cal = fakeCalendar()
    const { link } = await linkFor(db, 'ck1')
    const realCreate = cal.create.getMockImplementation() as (e: CalendarEvent) => Promise<CalendarEvent & { id: string }>
    cal.create.mockImplementationOnce(async (e: CalendarEvent) => {
      Object.assign(row(db, 'ck2'), { status: 'booked', booked_for: '2026-12-10', booked_start: '10:00', booked_end: '10:30', booked_user_id: U1 })
      return realCreate(e)
    })
    // Every cancel loses its compare-and-set (someone keeps changing the row): the writer answers 409, it does not throw.
    const cancels: unknown[] = []
    const schedule: typeof scheduleCheckup = async (...args) => {
      if (args[3].mode === 'cancel') {
        cancels.push(args[3])
        return { ok: false, status: 409, error: 'Someone just changed this checkup — refresh and try again' }
      }
      return scheduleCheckup(...args)
    }
    const res = await bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, { ...deps(cal), schedule })
    expect(res).toEqual({ ok: true, booked: { date: '2026-12-10', start: '10:00', end: '10:30' }, already: false })
    // Flagged where the office sees it (Jobs → Checkups, on the booked visit).
    expect(row(db, 'ck1')).toMatchObject({ status: 'booked', customer_booked_at: NOW.toISOString(), calendar_error: CHECKUP_OVERLAP_FLAG })
    expect(cancels).toHaveLength(2) // tried, then retried once
    const view = (await loadCheckups(db.client, ORG, { open: true })).find((c) => c.id === 'ck1')
    expect(view).toMatchObject({ calendar_error: CHECKUP_OVERLAP_FLAG, onCalendar: true })
    // A staff reschedule (the next booking change) clears it.
    await scheduleCheckup(db.client, ORG, 'ck1', { mode: 'book', date: '2026-12-11', startTime: '10:00', endTime: '10:30', userId: U1 }, U1, { now: NOW, timeZone: TZ, getClient: async () => cal.client })
    expect(row(db, 'ck1').calendar_error).toBeNull()
  })

  it('a checkup booked to nobody but assigned to the inspector still holds their time', async () => {
    const db = seed({ job_checkups: [ck('ck1'), ck('ck-old', { status: 'booked', booked_for: '2026-12-10', booked_start: '10:00', booked_end: '10:30', booked_user_id: null, assigned_user_id: U1 })] })
    const { link } = await linkFor(db)
    const res = await loadBookingSlots(db.client, link, deps(fakeCalendar()))
    if (!res.ok) throw new Error('expected slots')
    const starts = res.days.find((d) => d.date === '2026-12-10')?.slots.map((x) => x.start) ?? []
    expect(starts).not.toContain('10:00')
    expect(starts).not.toContain('10:30')
    expect(await bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(fakeCalendar()))).toEqual({ ok: false, reason: 'taken' })
  })

  it('post-check: another customer’s booking for an overlapping time committed in between → the later one undoes itself', async () => {
    const db = seed()
    const cal = fakeCalendar()
    const { link } = await linkFor(db, 'ck1')
    const realCreate = cal.create.getMockImplementation() as (e: CalendarEvent) => Promise<CalendarEvent & { id: string }>
    // ck2 commits a 10:00 booking (earlier version stamp) after ck1's checks passed, while ck1's event is being written.
    cal.create.mockImplementationOnce(async (e: CalendarEvent) => {
      Object.assign(row(db, 'ck2'), { status: 'booked', booked_for: '2026-12-10', booked_start: '10:00', booked_end: '10:30', booked_user_id: U1, updated_at: '2026-12-09T14:00:00.000Z' })
      return realCreate(e) as Promise<CalendarEvent & { id: string }>
    })
    expect(await bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(cal))).toEqual({ ok: false, reason: 'taken' })
    expect(row(db, 'ck1')).toMatchObject({ status: 'due', booked_for: null, calendar_event_id: null })
    expect(cal.del).toHaveBeenCalledTimes(1) // its event came back off the calendar
  })

  it('double tap / retry of the same time: one booking, one event; later a different time shows the booked one', async () => {
    const db = seed()
    const cal = fakeCalendar()
    const { link } = await linkFor(db)
    const [r1, r2] = await Promise.all([
      bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(cal)),
      bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(cal)),
    ])
    expect(r1.ok && r2.ok).toBe(true)
    expect(cal.create).toHaveBeenCalledTimes(1)
    const r3 = await bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(cal))
    expect(r3).toEqual({ ok: true, booked: { date: '2026-12-10', start: '10:00', end: '10:30' }, already: true })
    const other = await bookFromLink(db.client, link, { date: '2026-12-11', start: '11:00' }, deps(cal))
    expect(other).toEqual({ ok: false, reason: 'already_booked', booked: { date: '2026-12-10', start: '10:00', end: '10:30' } })
    expect(row(db)).toMatchObject({ booked_for: '2026-12-10', booked_start: '10:00' })
    expect(await loadBookingPageState(db.client, link)).toMatchObject({ state: 'booked', booked: { date: '2026-12-10', start: '10:00', end: '10:30' } })
  })

  it('double tap while the first tap’s calendar write fails: neither tap is told "booked"', async () => {
    const db = seed()
    const cal = fakeCalendar({ failCreate: true })
    const { link } = await linkFor(db)
    const [r1, r2] = await Promise.all([
      bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(cal)),
      bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(cal)),
    ])
    expect(r1.ok).toBe(false)
    expect(r2.ok).toBe(false)
    expect(row(db)).toMatchObject({ status: 'due', booked_for: null })
  })

  it('refuses a time the page could not offer: weekend, off the grid, too soon, past the horizon, after hours', async () => {
    const db = seed()
    const cal = fakeCalendar()
    const { link } = await linkFor(db)
    for (const pick of [
      { date: '2026-12-12', start: '10:00' }, // Saturday
      { date: '2026-12-10', start: '10:15' }, // not on the 30-minute grid
      { date: '2026-12-09', start: '15:00' }, // today (notice: tomorrow onward)
      { date: '2027-03-01', start: '10:00' }, // past 45 days
      { date: '2026-12-10', start: '16:45' }, // would end after 5:00
      { date: 'garbage', start: 42 },
    ]) {
      expect(await bookFromLink(db.client, link, pick, deps(cal))).toEqual({ ok: false, reason: 'bad_time' })
    }
    expect(row(db).status).toBe('due')
  })

  it('a closed checkup cannot be booked', async () => {
    const db = seed()
    const { link } = await linkFor(db)
    row(db).status = 'done'
    expect(await bookFromLink(db.client, link, { date: '2026-12-10', start: '10:00' }, deps(fakeCalendar()))).toEqual({ ok: false, reason: 'closed' })
  })
})

describe('strict Google free/busy (only this feature uses it)', () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
  })
  // The test environment has no Response class: a minimal fetch answer.
  const answer = (body: unknown, status: number) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) })
  function googleFetch(freeBusy: unknown, opts: { listStatus?: number; items?: unknown[] } = {}) {
    const calls: string[] = []
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const u = String(url)
      calls.push(u)
      if (u.includes('/calendarList')) {
        return answer({ items: opts.items ?? [{ id: 'nathan@example.test', primary: true, accessRole: 'owner' }, { id: 'jobs@group', accessRole: 'owner' }, { id: 'shared@other', accessRole: 'reader' }] }, opts.listStatus ?? 200)
      }
      return answer(freeBusy, 200)
    }) as unknown as typeof fetch
    return calls
  }
  const slotsWith = async () => {
    const db = seed()
    const { link } = await linkFor(db)
    return loadBookingSlots(db.client, link, deps(null, { getClient: async () => googleClient('tok') }))
  }

  it('a 200 answer with errors on the primary calendar → no times offered', async () => {
    // (the clean answer gives times: see the last case — so these refusals are the error, not the harness)
    googleFetch({ calendars: { 'nathan@example.test': { busy: [], errors: [{ domain: 'global', reason: 'backendError' }] }, 'jobs@group': { busy: [] } } })
    expect(await slotsWith()).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('a calendar missing from the answer → no times offered', async () => {
    googleFetch({ calendars: { 'nathan@example.test': { busy: [] } } })
    expect(await slotsWith()).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('an answer keyed by the "primary" alias instead of the real id is missing, so refused (never read as free)', async () => {
    googleFetch({ calendars: { primary: { busy: [] }, 'jobs@group': { busy: [] } } })
    expect(await slotsWith()).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('a calendar list with no primary entry → refused', async () => {
    googleFetch({ calendars: { 'jobs@group': { busy: [] } } }, { items: [{ id: 'jobs@group', accessRole: 'owner' }] })
    expect(await slotsWith()).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('the calendar list cannot be read → no times offered (no silent fall back to primary)', async () => {
    googleFetch({ calendars: { primary: { busy: [] } } }, { listStatus: 500 })
    expect(await slotsWith()).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('more than 50 own calendars → refused, not read partly', async () => {
    googleFetch({ calendars: {} }, { items: [{ id: 'nathan@example.test', primary: true, accessRole: 'owner' }, ...Array.from({ length: 60 }, (_, i) => ({ id: `c${i}@group`, accessRole: 'owner' }))] })
    expect(await slotsWith()).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('reads primary + owned calendars only, and their busy times count', async () => {
    const calls = googleFetch({ calendars: { 'nathan@example.test': { busy: [{ start: zonedInstant('2026-12-10', '09:00', TZ).toISOString(), end: zonedInstant('2026-12-10', '17:00', TZ).toISOString() }] }, 'jobs@group': { busy: [] } } })
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined)
    const res = await slotsWith()
    if (!res.ok) throw new Error('expected slots')
    expect(res.days.some((d) => d.date === '2026-12-10')).toBe(false) // all day busy
    expect(res.days.length).toBeGreaterThan(0)
    expect(calls.find((u) => u.includes('/calendarList'))).toContain('minAccessRole=owner')
    // Asked by the real ids (the primary entry is the account address), the reader-only shared calendar left out.
    const fb = (global.fetch as jest.Mock).mock.calls.find((c) => String(c[0]).endsWith('/freeBusy'))
    expect(JSON.parse((fb?.[1] as { body: string }).body).items).toEqual([{ id: 'nathan@example.test' }, { id: 'jobs@group' }])
    expect(log).not.toHaveBeenCalled() // busy times are never written to the log on customer traffic
  })
})
