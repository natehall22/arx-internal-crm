import {
  assignOutcomeMessage,
  busyDatesInRange,
  canMoveTo,
  crewLoad,
  dispatchCards,
  dispatchColumns,
  dispatchDay,
  tradeHoursOn,
  UNASSIGNED,
  type ScheduledTradeRow,
} from '@/lib/dispatch'
import { moveRequests } from '@/lib/dispatch-week'
import { addDaysYmd } from '@/lib/service-plans'
import { scheduleViewFor } from '@/lib/schedule-view'

const ZONE = 'America/New_York'
const trade = (o: Partial<ScheduledTradeRow> = {}): ScheduledTradeRow => ({ id: 't1', job_id: 'j1', job_number: '26-0001', trade: 'roofing', customer_name: 'A', address_text: '1 Elm', scheduled_date: '2027-03-13', scheduled_time_start: null, install_days: 1, assigned_sub_id: 'c1', status: 'scheduled', ...o })
const cards = (o: { day?: string; today?: string; scheduled?: ScheduledTradeRow[] } = {}) =>
  dispatchCards({ day: o.day ?? '2027-03-13', today: o.today ?? '2027-03-13', scheduled: o.scheduled ?? [trade()], queue: [{ id: 'q1', job_id: 'j2', job_number: '26-0002', trade: 'gutters', customer_name: 'B', address_text: '2 Oak', lot_label: 'Pafford · Lot 22', job_status: 'sold' }], visits: [], tradeLabel: (s) => s })
const crews = [{ id: 'c1', name: 'One' }, { id: 'c2', name: 'Two' }]

describe('dispatch capacity', () => {
  it('counts hours by the part of the booking that falls on the day', () => {
    expect(tradeHoursOn('2027-03-13', 0.5, '2027-03-13')).toBe(4)
    expect(tradeHoursOn('2027-03-13', 1.5, '2027-03-13')).toBe(8)
    expect(tradeHoursOn('2027-03-13', 1.5, '2027-03-14')).toBe(4)
    expect(tradeHoursOn('2027-03-13', 2, '2027-03-14')).toBe(8)
    expect(tradeHoursOn('2027-03-13', 1, '2027-03-14')).toBe(0)
    expect(tradeHoursOn('2027-03-13', null, '2027-03-13')).toBe(8)
  })
  it('says free, over, and never counts unset hours as free time for certain', () => {
    expect(crewLoad([4])).toMatchObject({ planned: 4, over: 0, freeLabel: '4h free', pct: 50 })
    expect(crewLoad([8, 4])).toMatchObject({ over: 4, freeLabel: '4h over', pct: 100 })
    expect(crewLoad([4, null])).toMatchObject({ unknown: 1, freeLabel: 'up to 4h free', label: '4h planned · 1 with no hours' })
    expect(crewLoad([])).toMatchObject({ planned: 0, freeLabel: '8h free' })
  })
})

describe('dispatch day in the company time zone, across DST', () => {
  it.each([
    // March: New York goes to UTC-4 on 2027-03-14.
    ['2027-03-14T04:59:00Z', '2027-03-13'],
    ['2027-03-14T05:00:00Z', '2027-03-14'],
    ['2027-03-15T03:59:00Z', '2027-03-14'],
    ['2027-03-15T04:00:00Z', '2027-03-15'],
    // November: back to UTC-5 on 2027-11-07.
    ['2027-11-07T03:59:00Z', '2027-11-06'],
    ['2027-11-08T04:59:00Z', '2027-11-07'],
    ['2027-11-08T05:00:00Z', '2027-11-08'],
  ])('%s is %s', (at, day) => expect(dispatchDay(null, new Date(at), ZONE)).toBe(day))
  it('keeps a real asked day, ignores junk, and steps one calendar day over both changes', () => {
    const now = new Date('2027-03-14T12:00:00Z')
    expect(dispatchDay('2027-11-07', now, ZONE)).toBe('2027-11-07')
    expect(dispatchDay('2027-02-31', now, ZONE)).toBe('2027-03-14')
    expect(dispatchDay('nope', now, ZONE)).toBe('2027-03-14')
    expect([addDaysYmd('2027-03-13', 1), addDaysYmd('2027-03-14', 1), addDaysYmd('2027-11-07', 1), addDaysYmd('2027-11-07', -1)]).toEqual(['2027-03-14', '2027-03-15', '2027-11-08', '2027-11-06'])
    expect(tradeHoursOn('2027-03-13', 2, '2027-03-14')).toBe(8)
  })
  it('opens from the Day tab', () => expect([scheduleViewFor(false, 'day'), scheduleViewFor(true, 'day')]).toEqual(['day', 'day']))
})

describe('dispatch columns and moves', () => {
  it('puts the queue under Not assigned and keeps work of a crew that is no longer listed', () => {
    const cols = dispatchColumns(crews, cards({ scheduled: [trade(), trade({ id: 't2', assigned_sub_id: 'gone' })] }))
    expect(cols.map((c) => [c.name, c.cards.length, c.droppable])).toEqual([['One', 1, true], ['Two', 0, true], ['Inactive crew', 1, false], ['No crew yet', 1, false]])
    expect(cols[3].cards[0]).toMatchObject({ where: 'Pafford · Lot 22', column: UNASSIGNED, status: 'Sold', start: null })
  })
  it('a reassignment sends only the crew (the trade keeps its day); a queued job gets the day and one day of length', () => {
    const [scheduled, queued] = [cards().find((c) => c.id === 't1')!, cards().find((c) => c.id === 'q1')!]
    expect(moveRequests(scheduled, { fromDay: '2027-03-13', day: '2027-03-13', crew: 'c2' })).toEqual([{ url: '/api/ops/install-schedule/assign', body: { workOrderId: 't1', subId: 'c2', expect: { scheduledDate: '2027-03-13', subId: 'c1' } } }])
    expect(moveRequests(queued, { fromDay: null, day: '2027-03-13', crew: 'c2' })[0].body).toEqual({ workOrderId: 'q1', subId: 'c2', scheduledDate: '2027-03-13', installDays: 1, expect: { scheduledDate: null } })
  })
  it('lists a crew’s day in the saved stop order, the order its phone page and sheet use; unnumbered work follows by time', () => {
    const visit = (id: string, address: string, routePosition: number | null, arriveStart: string | null = null) => ({ id, workOrderNumber: null, planName: 'Mowing', stepLabel: null, step: 'service', status: 'scheduled', scheduledDate: '2027-03-13', customerName: id, address, subId: 'c1', subName: 'One', userId: null, userName: null, routePosition, arriveStart, arriveEnd: arriveStart ? '18:00' : null })
    const day = dispatchCards({ day: '2027-03-13', today: '2027-03-13', scheduled: [trade()], queue: [], tradeLabel: (s) => s, visits: [visit('early', '9 Zed', 2, '07:00'), visit('first', '1 Ash', 1, '15:00'), visit('loose', '9 Oak', null)] })
    expect(day.map((c) => c.id)).toEqual(['first', 'early', 't1', 'loose'])
  })
  it('a visit uses the visit route with the assign action', () => {
    const [v] = dispatchCards({ day: '2027-03-13', today: '2027-03-13', scheduled: [], queue: [], tradeLabel: (s) => s, visits: [{ id: 'v1', workOrderNumber: null, planName: 'Mowing', stepLabel: null, step: 'service', status: 'scheduled', scheduledDate: '2027-03-13', customerName: 'C', address: '3 Pine', subId: null, subName: null, userId: null, userName: null }] })
    expect(v).toMatchObject({ column: UNASSIGNED, hours: null, locked: null })
    expect(moveRequests(v, { fromDay: '2027-03-13', day: '2027-03-13', crew: 'c1' })).toEqual([{ url: '/api/ops/visits/v1', body: { action: 'assign', subId: 'c1', expect: { date: '2027-03-13', subId: null } } }])
  })
  it('refuses a same-crew drop, started or finished work, and queueing onto a past day', () => {
    const [c] = cards()
    expect(canMoveTo(cards().find((x) => x.id === 't1')!, 'c1', crews)).toBe(false)
    expect(canMoveTo(cards().find((x) => x.id === 't1')!, 'c2', crews)).toBe(true)
    expect(c).toBeDefined()
    for (const status of ['in_progress', 'completed']) expect(canMoveTo(cards({ scheduled: [trade({ status })] }).find((x) => x.id === 't1')!, 'c2', crews)).toBe(false)
    expect(cards({ today: '2027-03-14' }).find((x) => x.id === 'q1')!.locked).toBeTruthy()
  })
  it('words the invite outcome and finds busy days', () => {
    expect(assignOutcomeMessage({ calendar: 'synced', subNotified: true }, 'One').tone).toBe('success')
    expect(assignOutcomeMessage({ calendar: 'no_token' }, 'One').tone).toBe('warning')
    expect(busyDatesInRange(new Set(['2027-03-14']), '2027-03-13', 2)).toEqual(['2027-03-14'])
    expect(busyDatesInRange(new Set(['2027-03-14']), '2027-03-13', 1)).toEqual([])
  })
})

describe('company crew day', () => {
  it('keeps install_days as a share of the day, and free / over follow it', () => {
    expect(tradeHoursOn('2027-03-13', 0.5, '2027-03-13', 10)).toBe(5)
    expect(tradeHoursOn('2027-03-13', 1.5, '2027-03-14', 10)).toBe(5)
    expect(crewLoad([10], 10)).toMatchObject({ over: 0, freeLabel: 'Full', pct: 100 })
    expect(crewLoad([8], 6)).toMatchObject({ freeLabel: '2h over' })
  })
})

describe('Day / Week / Month open on the company today (orgTodayYmd)', () => {
  it.each([
    ['2027-03-14T04:59:00Z', '2027-03-13'],
    ['2027-03-14T05:00:00Z', '2027-03-14'],
    ['2027-11-07T03:59:00Z', '2027-11-06'],
    ['2027-11-08T05:00:00Z', '2027-11-08'],
    ['2026-12-24T04:30:00Z', '2026-12-23'],
  ])('no ?day at %s opens on %s', async (at, day) => {
    const { orgTodayYmd } = await import('@/lib/project-tools/org-today')
    const admin = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { timezone: 'America/New_York' }, error: null }) }) }) }) }
    expect(await orgTodayYmd(admin as never, 'org-1', new Date(at))).toBe(day)
  })
})
