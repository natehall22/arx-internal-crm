/** @jest-environment node */
const pushes: Array<{ user: string; title: string; body: string }> = []
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: (user: string, title: string, body: string) => pushes.push({ user, title, body }) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { fakeServicePlanRpc } from '@/lib/test-helpers/fake-service-plan-rpc'
import { applyVisitAction, createOneOffVisit, loadVisits, VISIT_TIME_FIELD } from '@/lib/service-plans-db'
import { parseVisitAction, visitPatch } from '@/lib/service-plans'
const visitPatchOf = (date: string) => visitPatch({ status: 'scheduled', scheduled_date: '2026-11-10' }, { action: 'move', date }, { userId: null, subId: null }, new Date())
import { cleanVisitTime, readVisitTime, visitWindowInstants, visitWindowLabel, visitWindowOver, visitWindowPhrase, EMERGENCY_NOT_READY } from '@/lib/visit-window'
import { loadVisitTimes } from '@/lib/visit-window-db'
import { dispatchCards, dispatchColumns, UNASSIGNED } from '@/lib/dispatch'
import { sortTray } from '@/lib/dispatch-week'
import { cardTimeText } from '@/components/schedule/schedule-kit'
import { renderOnTheWay, renderVisitReminder } from '@/lib/customer-messages'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { crewLinesFor, mergeLines } from '@/lib/schedule-crew-alerts'

const TZ = 'America/New_York'
const ORG = 'org-a'
const OTHER = 'org-b'
// Tuesday 2026-11-10, 10:00 in New York (EST).
const NOW = new Date('2026-11-10T15:00:00Z')
const TODAY = '2026-11-10'

describe('arrival window rules (company clock, DST-safe)', () => {
  it('both times or neither; start and end differ (an earlier end = overnight)', () => {
    expect(cleanVisitTime({}, TODAY, TZ, NOW)).toEqual({ ok: true, value: { arriveStart: null, arriveEnd: null, emergency: false } })
    expect(cleanVisitTime({ start: '', end: '', emergency: true }, TODAY, TZ, NOW)).toEqual({ ok: true, value: { arriveStart: null, arriveEnd: null, emergency: true } })
    expect(cleanVisitTime({ start: '11:00' }, TODAY, TZ, NOW).ok).toBe(false)
    expect(cleanVisitTime({ start: '13:00', end: '13:00' }, TODAY, TZ, NOW).ok).toBe(false)
    expect(cleanVisitTime({ start: '22:00', end: '02:00' }, TODAY, TZ, NOW)).toEqual({ ok: true, value: { arriveStart: '22:00', arriveEnd: '02:00', emergency: false } })
    expect(cleanVisitTime({ start: '25:00', end: '26:00' }, TODAY, TZ, NOW).ok).toBe(false)
    expect(cleanVisitTime({ start: '11:00:00', end: '13:00' }, TODAY, TZ, NOW)).toEqual({ ok: true, value: { arriveStart: '11:00', arriveEnd: '13:00', emergency: false } })
  })
  it('March: a wall-clock time the zone skips is refused; 8–10 AM is 12:00–14:00 UTC (EDT)', () => {
    // 2027-03-14: clocks go 2:00 → 3:00 AM in New York.
    expect(cleanVisitTime({ start: '02:30', end: '04:00' }, '2027-03-14', TZ, NOW)).toMatchObject({ ok: false, error: expect.stringContaining('clocks change') })
    expect(cleanVisitTime({ start: '08:00', end: '10:00' }, '2027-03-14', TZ, NOW).ok).toBe(true)
    const i = visitWindowInstants({ arriveStart: '08:00', arriveEnd: '10:00' }, '2027-03-14', TZ)!
    expect([i.start.toISOString(), i.end.toISOString()]).toEqual(['2027-03-14T12:00:00.000Z', '2027-03-14T14:00:00.000Z'])
    // The day before (still EST): the same wall clock is an hour later in UTC.
    expect(visitWindowInstants({ arriveStart: '08:00', arriveEnd: '10:00' }, '2027-03-13', TZ)!.start.toISOString()).toBe('2027-03-13T13:00:00.000Z')
  })
  it('November: 8–10 AM is 13:00–15:00 UTC (EST); the repeated 1 AM hour is allowed', () => {
    const i = visitWindowInstants({ arriveStart: '08:00', arriveEnd: '10:00' }, '2026-11-01', TZ)!
    expect([i.start.toISOString(), i.end.toISOString()]).toEqual(['2026-11-01T13:00:00.000Z', '2026-11-01T15:00:00.000Z'])
    expect(visitWindowInstants({ arriveStart: '08:00', arriveEnd: '10:00' }, '2026-10-31', TZ)!.start.toISOString()).toBe('2026-10-31T12:00:00.000Z')
    expect(cleanVisitTime({ start: '01:15', end: '01:45' }, '2026-11-01', TZ, new Date('2026-10-31T12:00:00Z')).ok).toBe(true)
  })
  it('a changed window on today that is already over (company clock) is refused; an unchanged one is kept', () => {
    // 10:00 AM EST: 8–9 is over, 9–11 is not. (Read as UTC, 9–11 would look over: 14:00–16:00Z vs 15:00Z — it is not.)
    expect(cleanVisitTime({ start: '08:00', end: '09:00' }, TODAY, TZ, NOW)).toMatchObject({ ok: false, error: expect.stringContaining('already over') })
    expect(cleanVisitTime({ start: '09:00', end: '11:00' }, TODAY, TZ, NOW).ok).toBe(true)
    expect(cleanVisitTime({ start: '08:00', end: '09:00', emergency: true }, TODAY, TZ, NOW, { arriveStart: '08:00', arriveEnd: '09:00', emergency: false }).ok).toBe(true)
    expect(cleanVisitTime({ start: '08:00', end: '09:00' }, '2026-11-11', TZ, NOW).ok).toBe(true)
  })
  it('people read it as the company clock says it; a stored time column reads back the same', () => {
    expect(visitWindowLabel({ arriveStart: '08:00', arriveEnd: '10:30' })).toBe('8:00 AM – 10:30 AM')
    expect(visitWindowPhrase({ arriveStart: '13:00', arriveEnd: '15:00' })).toBe('between 1:00 PM and 3:00 PM')
    expect(visitWindowLabel({ arriveStart: null, arriveEnd: null })).toBe('')
    expect(readVisitTime({ scheduled_time_start: '08:00:00', scheduled_time_end: '10:00:00', emergency: true })).toEqual({ arriveStart: '08:00', arriveEnd: '10:00', emergency: true })
    expect(readVisitTime({ scheduled_time_start: '08:00:00', scheduled_time_end: null, emergency: null })).toEqual({ arriveStart: null, arriveEnd: null, emergency: false })
  })
  it('overnight: ends the next day in company time, across both DST changes; a skipped 2:30 AM end is refused', () => {
    const t = { arriveStart: '22:00', arriveEnd: '02:00' }
    expect(visitWindowLabel(t)).toBe('10:00 PM – 2:00 AM (next day)')
    // Oct 31 → Nov 1 2026 (fall back at 2 AM): 10 PM EDT = 02:00Z; 2 AM EST = 07:00Z (five real hours).
    const nov = visitWindowInstants(t, '2026-10-31', TZ)!
    expect([nov.start.toISOString(), nov.end.toISOString()]).toEqual(['2026-11-01T02:00:00.000Z', '2026-11-01T07:00:00.000Z'])
    // Mar 13 → 14 2027 (spring forward): 2:30 AM does not exist on the 14th; 3:30 AM does (EDT, 07:30Z).
    expect(cleanVisitTime({ start: '22:00', end: '02:30' }, '2027-03-13', TZ, NOW).ok).toBe(false)
    expect(visitWindowInstants({ arriveStart: '22:00', arriveEnd: '03:30' }, '2027-03-13', TZ)!.end.toISOString()).toBe('2027-03-14T07:30:00.000Z')
    // Still ahead at 1 AM the next morning, over at 2:01 AM.
    expect(visitWindowOver(t, TODAY, TZ, new Date('2026-11-11T06:00:00Z'))).toBe(false)
    expect(visitWindowOver(t, TODAY, TZ, new Date('2026-11-11T07:01:00Z'))).toBe(true)
    // Booked at 11 PM tonight it is not "already over".
    expect(cleanVisitTime({ start: '22:00', end: '02:00' }, TODAY, TZ, new Date('2026-11-11T04:00:00Z')).ok).toBe(true)
  })
  it('the action parses; the crew route never accepts it (only done / skip)', () => {
    expect(parseVisitAction({ action: 'time', arriveStart: '08:00', arriveEnd: '10:00', emergency: true })).toEqual({ action: 'time', arriveStart: '08:00', arriveEnd: '10:00', emergency: true })
    expect(parseVisitAction({ action: 'time', emergency: 'yes' })).toEqual({ error: expect.any(String) })
  })
})

function seed(extra: Record<string, Array<Record<string, unknown>>> = {}) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: DEFAULT_TIMEZONE, settings: {} }],
      customers: [{ id: 'c1', org_id: ORG, name: 'Pat' }],
      properties: [{ id: 'p1', org_id: ORG, customer_id: 'c1', address_text: '1 Oak St', active: true }],
      org_trades: [{ org_id: ORG, slug: 'plumbing', label: 'Plumbing', sort: 1, active: true, match_keywords: [] }],
      sub_contractors: [{ id: 's1', org_id: ORG, company_name: 'Mike Jones', active: true }],
      crew_members: [{ org_id: ORG, sub_id: 's1', user_id: 'mike', is_lead: true }],
      users: [{ id: 'u1', org_id: ORG, full_name: 'Office', active: true }],
      service_plans: [],
      work_orders: [],
      photos: [],
      notifications: [],
      service_plan_templates: [],
      service_plan_changes: [],
      service_visit_charges: [],
      ...extra,
    },
    { rpc: fakeServicePlanRpc }
  )
}
const book = (db: ReturnType<typeof seed>, extra: Record<string, unknown>, key = 'key-12345678') =>
  createOneOffVisit(db.client, ORG, 'u1', 'c1', { property_id: 'p1', trade: 'plumbing', date: TODAY, sub_id: 's1', idempotency_key: key, ...extra }, NOW)
const visit = (db: ReturnType<typeof seed>) => (db.tables.work_orders as Array<Record<string, unknown>>)[0]

/** The same client, but the `emergency` column is not there yet (migration not applied): selects or writes naming it fail 42703. */
function beforeMigration(db: ReturnType<typeof seed>) {
  const real = db.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }
  const fail = { data: null, error: { code: '42703', message: 'column work_orders.emergency does not exist' } }
  const failing = (): Record<string, unknown> => new Proxy({}, { get: (_t, k) => (k === 'then' ? (f: (v: unknown) => unknown) => Promise.resolve(f(fail)) : () => failing()) })
  return {
    ...(db.client as object),
    from: (t: string) => {
      const q = real.from(t)
      return new Proxy(q, {
        get: (target, k) => {
          if (t === 'work_orders' && (k === 'select' || k === 'update')) return (arg: unknown, ...rest: unknown[]) => (JSON.stringify(arg ?? '').includes('emergency') ? failing() : (target[k as string] as (...a: unknown[]) => unknown)(arg, ...rest))
          return target[k as string]
        },
      })
    },
  } as never
}

describe('booking and editing a visit time (applyVisitAction "time", the one writer)', () => {
  beforeEach(() => (pushes.length = 0))

  it('no window = exactly the old visit: nothing new written, no alert, any time on read', async () => {
    const db = seed()
    const r = await book(db, {})
    expect(r).toMatchObject({ ok: true })
    expect(visit(db).scheduled_time_start ?? null).toBeNull()
    expect(visit(db)).not.toHaveProperty('emergency')
    expect(db.tables.service_plan_changes.filter((c) => (c.changes as Array<{ field: string }>)?.[0]?.field === VISIT_TIME_FIELD)).toHaveLength(0)
    expect(pushes).toHaveLength(0)
    const [v] = await loadVisits(db.client, ORG, { from: TODAY, to: TODAY, accessNotes: false })
    expect(v).toMatchObject({ arriveStart: null, arriveEnd: null, emergency: false })
  })

  it('a window saves as company wall clock, shows the same on read, and is in the plan history', async () => {
    const db = seed()
    expect(await book(db, { arrive_start: '11:00', arrive_end: '13:00' })).toMatchObject({ ok: true })
    expect(visit(db)).toMatchObject({ scheduled_time_start: '11:00', scheduled_time_end: '13:00', emergency: false })
    const [v] = await loadVisits(db.client, ORG, { from: TODAY, to: TODAY, accessNotes: false })
    expect(visitWindowLabel(v)).toBe('11:00 AM – 1:00 PM')
    expect(db.tables.service_plan_changes.at(-1)).toMatchObject({ action: 'updated', changed_by: 'u1', changes: [{ field: VISIT_TIME_FIELD, label: `Arrival for the ${TODAY} visit`, old: 'Any time', new: '11:00 AM – 1:00 PM' }] })
    expect(pushes).toHaveLength(0) // not an emergency: booking alone tells nobody (as before)
  })

  it('an emergency booked for today alerts the crew lead once; the double tap (same key) and a repeat save send nothing more', async () => {
    const db = seed()
    const a = await book(db, { emergency: true })
    expect(a).toMatchObject({ ok: true })
    expect(pushes).toEqual([{ user: 'mike', title: 'Schedule change', body: 'Emergency: 1 Oak St today' }])
    expect(await book(db, { emergency: true })).toEqual(a) // double tap / retry: same visit, no second alert
    const id = visit(db).id as string
    expect(await applyVisitAction(db.client, ORG, id, { action: 'time', arriveStart: null, arriveEnd: null, emergency: true }, { userId: 'u1', subId: null }, { now: NOW })).toEqual({ ok: true })
    expect(pushes).toHaveLength(1)
    expect(db.tables.notifications).toHaveLength(1)
    expect(db.tables.notifications[0]).toMatchObject({ recipient_user_id: 'mike', type: 'crew_schedule_moved', link_url: '/crew/day/me.s1' })
    expect(db.tables.work_orders).toHaveLength(1)
  })

  it('an emergency for another day (or with no crew) alerts nobody', async () => {
    const db = seed()
    await createOneOffVisit(db.client, ORG, 'u1', 'c1', { property_id: 'p1', trade: 'plumbing', date: '2026-11-11', sub_id: 's1', idempotency_key: 'key-tomorrow1', emergency: true }, NOW)
    await createOneOffVisit(db.client, ORG, 'u1', 'c1', { property_id: 'p1', trade: 'plumbing', date: TODAY, idempotency_key: 'key-nocrew01', emergency: true }, NOW)
    expect(db.tables.work_orders.map((w) => w.emergency)).toEqual([true, true])
    expect(pushes).toHaveLength(0)
  })

  it('a window that is already over today, or a skipped DST time, is refused before anything is made', async () => {
    const db = seed()
    expect(await book(db, { arrive_start: '08:00', arrive_end: '09:00' })).toMatchObject({ ok: false, status: 400 })
    expect(db.tables.work_orders).toHaveLength(0)
    expect(db.tables.service_plans).toHaveLength(0)
  })

  it('another company cannot read or set the time of this visit', async () => {
    const db = seed()
    await book(db, { arrive_start: '11:00', arrive_end: '13:00' })
    const id = visit(db).id as string
    expect(await applyVisitAction(db.client, OTHER, id, { action: 'time', arriveStart: '14:00', arriveEnd: '15:00', emergency: true }, { userId: 'intruder', subId: null }, { now: NOW })).toMatchObject({ ok: false, status: 404 })
    expect(visit(db)).toMatchObject({ scheduled_time_start: '11:00', scheduled_time_end: '13:00', emergency: false })
    expect((await loadVisitTimes(db.client, OTHER, [id])).by.size).toBe(0)
    expect(pushes).toHaveLength(0)
  })

  it('only a scheduled visit takes a time', async () => {
    const db = seed()
    await book(db, {})
    visit(db).status = 'completed'
    expect(await applyVisitAction(db.client, ORG, visit(db).id as string, { action: 'time', arriveStart: '11:00', arriveEnd: '12:00', emergency: false }, { userId: 'u1', subId: null }, { now: NOW })).toMatchObject({ ok: false, status: 400 })
  })

  it('before the Emergency migration: windows read and save (existing columns), Emergency is refused and makes nothing', async () => {
    const db = seed()
    await book(db, {})
    const pre = beforeMigration(db)
    const id = visit(db).id as string
    expect(await loadVisitTimes(pre, ORG, [id])).toMatchObject({ emergencyReady: false })
    expect(await applyVisitAction(pre, ORG, id, { action: 'time', arriveStart: '11:00', arriveEnd: '12:00', emergency: true }, { userId: 'u1', subId: null }, { now: NOW })).toEqual({ ok: false, status: 503, error: EMERGENCY_NOT_READY })
    expect(await applyVisitAction(pre, ORG, id, { action: 'time', arriveStart: '11:00', arriveEnd: '12:00', emergency: false }, { userId: 'u1', subId: null }, { now: NOW })).toEqual({ ok: true })
    expect(visit(db)).toMatchObject({ scheduled_time_start: '11:00', scheduled_time_end: '12:00' })
    expect(visit(db)).not.toHaveProperty('emergency')
    expect((await loadVisitTimes(pre, ORG, [id])).by.get(id)).toEqual({ arriveStart: '11:00', arriveEnd: '12:00', emergency: false })
    expect(await createOneOffVisit(pre, ORG, 'u1', 'c1', { property_id: 'p1', trade: 'plumbing', date: TODAY, idempotency_key: 'key-premigr1', emergency: true }, NOW)).toEqual({ ok: false, status: 503, error: EMERGENCY_NOT_READY })
    expect(db.tables.work_orders).toHaveLength(1)
    expect(await createOneOffVisit(pre, ORG, 'u1', 'c1', { property_id: 'p1', trade: 'plumbing', date: TODAY, idempotency_key: 'key-premigr2', arrive_start: '14:00', arrive_end: '16:00' }, NOW)).toMatchObject({ ok: true })
  })

  it('a time promised for one day is not promised for another: any day change clears the window (Emergency stays)', async () => {
    const db = seed()
    await book(db, { arrive_start: '11:00', arrive_end: '13:00', emergency: true }, 'key-moveclr1')
    const id = visit(db).id as string
    expect(await applyVisitAction(db.client, ORG, id, { action: 'move', date: '2026-11-12' }, { userId: 'u1', subId: null }, { now: NOW })).toEqual({ ok: true })
    expect(visit(db)).toMatchObject({ scheduled_date: '2026-11-12', scheduled_time_start: null, scheduled_time_end: null, emergency: true })
    const [v] = await loadVisits(db.client, ORG, { from: '2026-11-12', to: '2026-11-12', accessNotes: false })
    expect(v).toMatchObject({ arriveStart: null, arriveEnd: null, emergency: true })
    // The board says "Set a time" for it.
    const [card] = dispatchCards({ day: '2026-11-12', today: TODAY, scheduled: [], queue: [], visits: [v], tradeLabel: (x) => x })
    expect(card).toMatchObject({ time: null, needsTime: true })
    // An ordinary visit: "Set a time" only once it was moved or rolled; never for a visit that just has no window.
    const plain = { id: 'x', workOrderNumber: null, planName: 'Mow', stepLabel: null, step: 'service', status: 'scheduled', scheduledDate: TODAY, customerName: null, address: 'a', subId: null, subName: null, userId: null, userName: null }
    expect(dispatchCards({ day: TODAY, today: TODAY, scheduled: [], queue: [], visits: [plain], tradeLabel: (x) => x })[0]).not.toHaveProperty('needsTime')
    expect(dispatchCards({ day: TODAY, today: TODAY, scheduled: [], queue: [], visits: [{ ...plain, rolls: 1 }], tradeLabel: (x) => x })[0]).toMatchObject({ needsTime: true })
  })

  it('the rain-day shift (bulk) clears windows too, through the same patch', () => {
    expect(parseVisitAction({ action: 'move', date: '2026-11-12' })).toEqual({ action: 'move', date: '2026-11-12' })
    expect(visitPatchOf('2026-11-12')).toMatchObject({ scheduled_date: '2026-11-12', scheduled_time_start: null, scheduled_time_end: null })
  })
})

describe('crew lead lines for an Emergency', () => {
  it('flagged with no move: today only; a moved emergency says so; flagging never reads as an undo', () => {
    expect(Array.from(crewLinesFor({ workOrderId: 'w', fromCrew: 'a', fromDay: TODAY, toCrew: 'a', toDay: TODAY, emergency: true }, '1 Oak', TODAY))).toEqual([['a', 'Emergency: 1 Oak today']])
    expect(crewLinesFor({ workOrderId: 'w', fromCrew: 'a', fromDay: '2026-11-11', toCrew: 'a', toDay: '2026-11-11', emergency: true }, '1 Oak', TODAY).size).toBe(0)
    expect(crewLinesFor({ workOrderId: 'w', fromCrew: 'a', fromDay: TODAY, toCrew: 'a', toDay: TODAY }, '1 Oak', TODAY).size).toBe(0)
    expect(Array.from(crewLinesFor({ workOrderId: 'w', fromCrew: null, fromDay: TODAY, toCrew: 'b', toDay: TODAY, emergency: true }, '1 Oak', TODAY))).toEqual([['b', 'Emergency: 1 Oak added for today']])
    const lines = mergeLines({}, { workOrderId: 'w', fromCrew: 'a', fromDay: TODAY, toCrew: 'a', toDay: TODAY, emergency: true }, 'Emergency: 1 Oak today')
    expect(Object.values(lines).map((l) => l.line)).toEqual(['Emergency: 1 Oak today'])
  })
})

describe('boards and messages', () => {
  const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, workOrderNumber: null, planName: 'Leak', stepLabel: null, step: 'service', status: 'scheduled', scheduledDate: TODAY, customerName: 'Pat', address: `${id} Oak`, subId: null, subName: null, userId: null, userName: null, ...extra })
  it('cards carry the window and the flag; Emergency leads Not assigned (Day columns and the tray)', () => {
    const cards = dispatchCards({ day: TODAY, today: TODAY, scheduled: [], queue: [], visits: [row('1'), row('2', { emergency: true, arriveStart: '11:00', arriveEnd: '13:00' }), row('3')], tradeLabel: (s) => s })
    const two = cards.find((c) => c.id === '2')!
    expect(two).toMatchObject({ time: '11:00', timeEnd: '13:00', emergency: true })
    expect(cardTimeText({ time: '22:00', timeEnd: '02:00' })).toBe('10pm–2am (next day)')
    expect(cardTimeText(two)).toBe('11am–1pm')
    expect(cards.find((c) => c.id === '1')).toMatchObject({ time: null })
    expect(cards.find((c) => c.id === '1')).not.toHaveProperty('emergency')
    const waiting = dispatchColumns([], cards).find((c) => c.id === UNASSIGNED)!
    expect(waiting.cards[0].id).toBe('2')
    const tray = sortTray(cards.map((card) => ({ card, soldAt: null, trade: '' })), 'town')
    expect(tray[0].card.id).toBe('2')
  })
  it('the reminder and "on the way" say the visit’s own window; without one they read as before', () => {
    const ctx = { company: { name: 'Co', phone: null, email: null, address: null, website: null, logoUrl: null } as never, customerName: 'Pat', unsubscribeUrl: null }
    const withWindow = renderVisitReminder(ctx, { today: TODAY, day: '2026-11-11', visits: [{ address: '1 Oak', what: 'Leak', arrive: { arriveStart: '08:00', arriveEnd: '10:00' } }], window: 'between 8 AM and 5 PM', note: '' })
    expect(withWindow.sms).toContain('tomorrow between 8:00 AM and 10:00 AM.')
    expect(withWindow.sms).not.toContain('5 PM')
    const plain = renderVisitReminder(ctx, { today: TODAY, day: '2026-11-11', visits: [{ address: '1 Oak', what: 'Leak' }], window: 'between 8 AM and 5 PM', note: '' })
    expect(plain.sms).toContain('tomorrow between 8 AM and 5 PM.')
    // Mixed day (one stop with a window, one without): per-stop rows only, never the company-wide text that could contradict them.
    const mixed = renderVisitReminder(ctx, { today: TODAY, day: '2026-11-11', visits: [{ address: '1 Oak', what: 'Leak', arrive: { arriveStart: '08:00', arriveEnd: '10:00' } }, { address: '2 Elm', what: 'Drain' }], window: 'between 8 AM and 5 PM', note: '' })
    expect(mixed.sms).toBe('Co: We’ll be at your properties tomorrow.')
    expect(mixed.text).toContain('8:00 AM – 10:00 AM')
    expect(mixed.text).not.toContain('5 PM')
    const twoWindows = renderVisitReminder(ctx, { today: TODAY, day: '2026-11-11', visits: [{ address: '1 Oak', what: 'Leak', arrive: { arriveStart: '08:00', arriveEnd: '10:00' } }, { address: '2 Elm', what: 'Drain', arrive: { arriveStart: '13:00', arriveEnd: '15:00' } }], window: 'between 8 AM and 5 PM', note: '' })
    expect(twoWindows.text).toContain('1:00 PM – 3:00 PM')
    expect(twoWindows.text).not.toContain('5 PM')
    expect(renderOnTheWay(ctx, { address: '1 Oak', what: 'Leak', arrive: { arriveStart: '13:00', arriveEnd: '15:00' } }).sms).toContain('Arrival window: 1:00 PM – 3:00 PM.')
    expect(renderOnTheWay(ctx, { address: '1 Oak', what: 'Leak' }).sms).toBe('Co: Our crew is on the way to 1 Oak.')
  })
})
