import { dispatchCards, dispatchDay, UNASSIGNED, type DayVisitRow, type DispatchCard, type ScheduledTradeRow } from '@/lib/dispatch'
import {
  barsFor,
  bestFit,
  suggestFit,
  cardsByDay,
  cellLoad,
  createMoveGate,
  dayTone,
  dropPreview,
  dropRefusal,
  monthDrop,
  groupTray,
  monthWeeks,
  moveRequests,
  newStartFor,
  runBatch,
  runRequests,
  shiftMonth,
  stateOf,
  townOf,
  trayCards,
  undoRequests,
  waitingTag,
  weekDays,
  weekRows,
  weekStartOf,
  type MoveRequest,
  type PostResult,
  wrongTradeNote,
} from '@/lib/dispatch-week'
import { scheduleViewFor } from '@/lib/schedule-view'

const ZONE = 'America/New_York'
const crews = [{ id: 'c1', name: 'One' }, { id: 'c2', name: 'Two' }]
const trade = (o: Partial<ScheduledTradeRow> = {}): ScheduledTradeRow => ({ id: 't1', job_id: 'j1', job_number: '26-0001', trade: 'grading', customer_name: 'DR Horton', address_text: '1 Elm, Concord NC 28025', scheduled_date: '2027-03-15', scheduled_time_start: null, install_days: 1, assigned_sub_id: 'c1', status: 'scheduled', ...o })
const visit = (o: Partial<DayVisitRow> = {}): DayVisitRow => ({ id: 'v1', workOrderNumber: 'V-1', planName: 'Mowing', stepLabel: null, step: 'service', status: 'scheduled', scheduledDate: '2027-03-15', customerName: 'Pat', address: '3 Pine, Kannapolis NC', subId: 'c1', subName: 'One', userId: null, userName: null, estimatedHours: 3, ...o })
const week = weekDays('2027-03-15')
const byDayOf = (scheduled: ScheduledTradeRow[], visits: DayVisitRow[] = [], days = week) => cardsByDay({ days, today: '2027-03-15', scheduled, visits, tradeLabel: (s) => (s === 'grading' ? 'Grading' : s) })
const card = (scheduled: ScheduledTradeRow[], key: string, visits: DayVisitRow[] = []) => Array.from(byDayOf(scheduled, visits).values()).flat().find((c) => c.key === key) as DispatchCard
const on = (byDay: Map<string, DispatchCard[]>) => (day: string, crew: string) => (byDay.get(day) ?? []).filter((c) => c.column === crew)

describe('company week and month, across DST', () => {
  it('starts the week on the company day, on both sides of the March and November changes', () => {
    // March: New York springs forward on Sun 2027-03-14; November: falls back Sun 2027-11-07.
    expect(weekStartOf('2027-03-14', 1)).toBe('2027-03-08')
    expect(weekStartOf('2027-03-15', 1)).toBe('2027-03-15')
    expect(weekStartOf('2027-03-14', 0)).toBe('2027-03-14')
    expect(weekDays('2027-03-08')).toEqual(['2027-03-08', '2027-03-09', '2027-03-10', '2027-03-11', '2027-03-12', '2027-03-13', '2027-03-14'])
    expect(weekDays('2027-11-01')[6]).toBe('2027-11-07')
    expect(weekStartOf('2027-11-08', 4)).toBe('2027-11-04')
  })
  it('today is the company zone day (late evening UTC is still yesterday there), so the today column never jumps', () => {
    expect(dispatchDay(null, new Date('2027-03-15T03:30:00Z'), ZONE)).toBe('2027-03-14')
    expect(dispatchDay(null, new Date('2027-11-08T04:30:00Z'), ZONE)).toBe('2027-11-07')
    expect(dispatchDay(null, new Date('2027-11-08T05:00:00Z'), ZONE)).toBe('2027-11-08')
  })
  it('a month is whole weeks from the company week start, never more than six', () => {
    const m = monthWeeks('2027-03-20', 1)
    expect(m[0][0]).toBe('2027-03-01')
    expect(m[m.length - 1][6] >= '2027-03-31').toBe(true)
    expect(monthWeeks('2027-11-10', 0)[0][0]).toBe('2027-10-31')
    expect(shiftMonth('2027-01-31', 1)).toBe('2027-02-01')
    expect(shiftMonth('2027-01-15', -1)).toBe('2026-12-01')
  })
  it('capacity counts on calendar days across the change (a 2-day crew on Sat-Sun of the March change is 8h each day)', () => {
    const days = weekDays('2027-03-08')
    const b = byDayOf([trade({ scheduled_date: '2027-03-13', install_days: 2 })], [], days)
    expect(cellLoad(on(b)('2027-03-13', 'c1'), '2027-03-13').planned).toBe(8)
    expect(cellLoad(on(b)('2027-03-14', 'c1'), '2027-03-14').planned).toBe(8)
    const nov = byDayOf([trade({ scheduled_date: '2027-11-06', install_days: 1.5 })], [], weekDays('2027-11-01'))
    expect(cellLoad(on(nov)('2027-11-07', 'c1'), '2027-11-07').planned).toBe(4)
  })
  it('Week and Month open from their tabs (old links still work)', () => {
    expect([scheduleViewFor(true, 'week'), scheduleViewFor(false, 'board'), scheduleViewFor(true, 'month'), scheduleViewFor(false, 'calendar')]).toEqual(['board', 'board', 'calendar', 'calendar'])
  })
})

describe('week rows and bars', () => {
  it('a 2-day crew is ONE bar across both days; overlapping work gets a second lane; work with no crew is only in the No crew yet row', () => {
    const b = byDayOf([trade({ install_days: 2 }), trade({ id: 't2', scheduled_date: '2027-03-16' })], [visit({ subId: null, subName: null, id: 'v9' })])
    const rows = weekRows(crews, week, b)
    expect(rows.map((r) => r.id)).toEqual(['c1', 'c2'])
    const one = rows[0]
    expect(one.bars.map((x) => [x.card.key, x.col, x.span, x.lane])).toEqual([['wo:t1', 0, 2, 0], ['wo:t2', 1, 1, 1]])
    expect(one.lanes).toBe(2)
    const lane = weekRows(crews, week, b, true)[0]
    expect([lane.id, lane.name, lane.droppable, lane.bars.map((x) => x.card.key)]).toEqual([UNASSIGNED, 'No crew yet', true, ['visit:v9']])
  })
  it('a bar that runs past the week is marked, and a crew no longer listed still gets its row', () => {
    const b = byDayOf([trade({ scheduled_date: '2027-03-21', install_days: 2 }), trade({ id: 't3', assigned_sub_id: 'gone' })])
    const rows = weekRows(crews, week, b)
    expect(rows[0].bars[0]).toMatchObject({ col: 6, span: 1, clippedEnd: true, clippedStart: false })
    expect(rows[2]).toMatchObject({ id: 'gone', droppable: false })
    expect(barsFor(week.slice(1), [[rows[0].bars[0].card]]).bars[0].clippedStart).toBe(false)
  })
})

describe('drop preview against the company crew day', () => {
  it('says how much room is left, or "Over by 2h" before letting go', () => {
    const b = byDayOf([trade({ id: 't2', install_days: 0.5, scheduled_time_start: '07:00' })], [visit({ estimatedHours: 6, subId: 'c2' })])
    const v = card([], 'visit:v1', [visit({ estimatedHours: 6, subId: 'c2' })])
    expect(dropPreview(v, { fromDay: '2027-03-15', day: '2027-03-15', crew: 'c1' }, on(b), crews, '2027-03-15')).toEqual({ ok: true, over: 2, text: 'Over by 2h' })
    const t = trayCards([{ id: 'q', job_id: 'j', job_number: '26-9', trade: 'grading', customer_name: 'B', address_text: null, job_status: 'sold' }], '2027-03-15', (s) => s)[0]
    expect(dropPreview(v, { fromDay: '2027-03-15', day: '2027-03-16', crew: 'c1' }, on(b), crews, '2027-03-15').text).toBe('Fits · 2h spare')
    expect(dropPreview(t, { fromDay: null, day: '2027-03-16', crew: 'c1' }, on(b), crews, '2027-03-15', 10).text).toBe('Fits · fills day')
    expect(dropPreview(t, { fromDay: null, day: '2027-03-15', crew: 'c2' }, on(b), crews, '2027-03-15', 10).text).toBe('Over by 6h')
  })
  it('uses the worst day of a multi-day job and never counts the card twice in its own cell', () => {
    const b = byDayOf([trade({ install_days: 2 }), trade({ id: 'x', assigned_sub_id: 'c2', scheduled_date: '2027-03-17', install_days: 1 })])
    const t = card([trade({ install_days: 2 })], 'wo:t1')
    expect(dropPreview(t, { fromDay: '2027-03-15', day: '2027-03-16', crew: 'c2' }, on(b), crews, '2027-03-15').text).toBe('Over by 8h')
    expect(dropPreview(t, { fromDay: '2027-03-15', day: '2027-03-16', crew: 'c1' }, on(b), crews, '2027-03-15').text).toBe('Fits · fills day')
  })
  it('refuses the past, a non-crew, locked work, and calls the same place "Already here"', () => {
    const t = card([trade()], 'wo:t1')
    expect(dropRefusal(t, { fromDay: '2027-03-15', day: '2027-03-14', crew: 'c1' }, crews, '2027-03-15')).toBe('That day has passed')
    expect(dropRefusal(t, { fromDay: '2027-03-15', day: '2027-03-16', crew: UNASSIGNED }, crews, '2027-03-15')).toBe('Pick a crew')
    expect(dropPreview(t, { fromDay: '2027-03-15', day: '2027-03-15', crew: 'c1' }, () => [], crews, '2027-03-15').text).toBe('Already here')
    const started = card([trade({ status: 'in_progress' })], 'wo:t1')
    expect(dropRefusal(started, { fromDay: '2027-03-15', day: '2027-03-16', crew: 'c2' }, crews, '2027-03-15')).toMatch(/started/)
  })
  it('grabbing day 2 of a 2-day job keeps its offset', () => {
    const t = card([trade({ install_days: 2 })], 'wo:t1')
    expect(newStartFor(t, { fromDay: '2027-03-16', day: '2027-03-19', crew: 'c1' })).toBe('2027-03-18')
  })
})

describe('one writer per thing, and Undo through the same writer', () => {
  it('a trade dropped on another day AND crew is ONE assign with both', () => {
    const t = card([trade()], 'wo:t1')
    expect(moveRequests(t, { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c2' })).toEqual([{ url: '/api/ops/install-schedule/assign', body: { workOrderId: 't1', subId: 'c2', scheduledDate: '2027-03-17', expect: { scheduledDate: '2027-03-15', subId: 'c1' } } }])
    expect(moveRequests(t, { fromDay: '2027-03-15', day: '2027-03-15', crew: 'c1' })).toEqual([])
  })
  it('a visit uses applyVisitAction: move for the day, assign for the crew; the month keeps the crew', () => {
    const v = card([], 'visit:v1', [visit()])
    expect(moveRequests(v, { fromDay: '2027-03-15', day: '2027-03-18', crew: 'c2' })).toEqual([
      { url: '/api/ops/visits/v1', body: { action: 'move', date: '2027-03-18', expect: { date: '2027-03-15', subId: 'c1' } } },
      { url: '/api/ops/visits/v1', body: { action: 'assign', subId: 'c2', expect: { date: '2027-03-18', subId: 'c1' } } },
    ])
    expect(moveRequests(v, { fromDay: '2027-03-15', day: '2027-03-18', crew: null })).toEqual([{ url: '/api/ops/visits/v1', body: { action: 'move', date: '2027-03-18', expect: { date: '2027-03-15', subId: 'c1' } } }])
    const t = card([trade({ install_days: 2 })], 'wo:t1')
    expect(moveRequests(t, { fromDay: '2027-03-16', day: '2027-03-19', crew: null })[0].body).toEqual({ workOrderId: 't1', subId: 'c1', scheduledDate: '2027-03-18', expect: { scheduledDate: '2027-03-15', subId: 'c1' } })
  })
  it('undo puts back exactly what landed, and only while it is still where the move left it (expect)', () => {
    const t = card([trade({ install_days: 1.5 })], 'wo:t1')
    const tt = { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c2' }
    expect(undoRequests(t, moveRequests(t, tt), tt)).toEqual([{ url: '/api/ops/install-schedule/assign', body: { workOrderId: 't1', subId: 'c1', scheduledDate: '2027-03-15', installDays: 1.5, expect: { scheduledDate: '2027-03-17', subId: 'c2' } } }])
    const q = trayCards([{ id: 'q', job_id: 'j', job_number: '26-9', trade: 'grading', customer_name: 'B', address_text: null, job_status: 'sold' }], '2027-03-15', (s) => s)[0]
    const qt = { fromDay: null, day: '2027-03-16', crew: 'c1' }
    expect(undoRequests(q, moveRequests(q, qt), qt)).toEqual([{ url: '/api/ops/install-schedule/unassign', body: { workOrderId: 'q', expect: { scheduledDate: '2027-03-16', subId: 'c1' } } }])
    // Dated, no crew (Not assigned): back to no crew on its OWN day, never to no day.
    const dated = card([trade({ id: 't7', assigned_sub_id: null })], 'wo:t7')
    expect(dated.column).toBe(UNASSIGNED)
    const dt = { fromDay: '2027-03-15', day: '2027-03-17', crew: 'c1' }
    expect(undoRequests(dated, moveRequests(dated, dt), dt)).toEqual([{ url: '/api/ops/install-schedule/unassign', body: { workOrderId: 't7', keepDate: true, scheduledDate: '2027-03-15', status: 'scheduled', expect: { scheduledDate: '2027-03-17', subId: 'c1' } } }])
    // A dated crewless trade that was still 'pending' goes back to 'pending' (the writer's default).
    const pend = card([trade({ id: 't8', assigned_sub_id: null, status: 'pending' })], 'wo:t8')
    expect(undoRequests(pend, moveRequests(pend, dt), dt)[0].body).toEqual({ workOrderId: 't8', keepDate: true, scheduledDate: '2027-03-15', expect: { scheduledDate: '2027-03-17', subId: 'c1' } })
    const v = card([], 'visit:v1', [visit({ subId: null, subName: null })])
    const vt = { fromDay: '2027-03-15', day: '2027-03-18', crew: 'c2' }
    const both = moveRequests(v, vt)
    expect(undoRequests(v, both, vt)).toEqual([
      { url: '/api/ops/visits/v1', body: { action: 'assign', subId: null, expect: { date: '2027-03-18', subId: 'c2' } } },
      { url: '/api/ops/visits/v1', body: { action: 'move', date: '2027-03-15', expect: { date: '2027-03-18', subId: null } } },
    ])
    // Only the day landed (the crew change was refused): undo moves the day back, expecting the old crew.
    expect(undoRequests(v, both.slice(0, 1), vt)).toEqual([{ url: '/api/ops/visits/v1', body: { action: 'move', date: '2027-03-15', expect: { date: '2027-03-18', subId: null } } }])
  })
  it('sends in order and stops at the first refusal; a batch reports what landed so one undo reverts it', async () => {
    const sent: MoveRequest[] = []
    const post = async (r: MoveRequest): Promise<PostResult> => (sent.push(r), r.body.action === 'assign' ? { ok: false, status: 409, body: { error: 'Someone just changed this visit' } } : { ok: true, status: 200, body: {} })
    const v = card([], 'visit:v1', [visit()])
    const r = await runRequests(moveRequests(v, { fromDay: '2027-03-15', day: '2027-03-18', crew: 'c2' }), post)
    expect(r.applied).toHaveLength(1)
    expect(r.error).toBe('Someone just changed this visit')
    const t = card([trade()], 'wo:t1')
    const batch = await runBatch([{ card: t, reqs: moveRequests(t, { fromDay: '2027-03-15', day: '2027-03-16', crew: 'c2' }) }, { card: v, reqs: moveRequests(v, { fromDay: '2027-03-15', day: '2027-03-16', crew: 'c2' }) }], post)
    expect(batch.done.map((d) => d.applied.length)).toEqual([1, 1])
    expect(batch.error).toBeTruthy()
  })
  it('a double drop or retry while the first is out writes once', async () => {
    const gate = createMoveGate()
    let writes = 0
    let release: () => void = () => undefined
    const first = gate.run('wo:t1', () => new Promise<void>((res) => { writes++; release = res }))
    expect(await gate.run('wo:t1', async () => void writes++)).toBeNull()
    release()
    await first
    expect(writes).toBe(1)
    await gate.run('wo:t1', async () => void writes++)
    expect(writes).toBe(2)
  })
})

describe('Not assigned tray', () => {
  const q = (id: string, trade: string, lot: string | null = null, address: string | null = null) => ({ id, job_id: `j${id}`, job_number: `26-${id}`, trade, customer_name: 'DR Horton', address_text: address, lot_label: lot?.split(' · ').reverse().join(' · ') ?? null, community: lot?.split(' · ')[0] ?? null, lot: lot?.split('Lot ')[1] ?? null, job_status: 'sold' })
  it('best fit = soonest day, then most room, among crews whose services match; unknown hours never count as free', () => {
    const tray = trayCards([q('1', 'grading')], '2027-03-15', (s) => s)[0]
    const b = byDayOf([trade({ assigned_sub_id: 'c1' }), trade({ id: 't9', assigned_sub_id: 'c2', install_days: 0.5 })], [visit({ id: 'vx', subId: 'c3', estimatedHours: null })])
    const all = [{ id: 'c1', name: 'One', services: ['Grading'] }, { id: 'c2', name: 'Two', services: ['Grading'] }, { id: 'c3', name: 'Three', services: [] }, { id: 'c4', name: 'Sod', services: ['Sod'] }]
    const matches = (c: { services?: readonly string[] | null }) => !c.services?.length || c.services.includes('Grading')
    expect(bestFit({ card: tray, crews: all, matches, days: week, today: '2027-03-15', cellCardsOn: on(b), dayHours: 8 })).toEqual({ crew: 'c1', crewName: 'One', day: '2027-03-16', free: 8 })
    expect(bestFit({ card: tray, crews: all.slice(0, 2), matches, days: ['2027-03-15'], today: '2027-03-15', cellCardsOn: on(b) })).toBeNull()
    expect(bestFit({ card: tray, crews: all, matches, days: week, today: '2027-03-20', cellCardsOn: on(b) })?.day).toBe('2027-03-20')
  })
  it('groups lots by builder › development or by town, and tags work waiting a week', () => {
    const items = [
      { card: trayCards([q('1', 'grading', 'Golden · Lot 18')], '2027-03-15', (s) => s)[0], builder: 'DR Horton', development: 'Golden' },
      { card: trayCards([q('2', 'grading', null, '12 Elm St, Concord NC 28025')], '2027-03-15', (s) => s)[0], builder: null, development: null },
    ]
    expect(groupTray(items, 'builder').map((g) => g.label)).toEqual(['DR Horton › Golden', 'Other'])
    expect(groupTray(items, 'town').map((g) => g.label)).toEqual(['Concord', 'Other'])
    expect([townOf('12 Elm St, Concord NC 28025'), townOf('1 Main, Mount Pleasant, SC'), townOf('no comma')]).toEqual(['Concord', 'Mount Pleasant', null])
    expect([waitingTag(6), waitingTag(9), waitingTag(null)]).toEqual([null, 'Waiting 9 days', null])
  })
})

describe('addresses with a spelled-out state', () => {
  it('keeps the town and reads the state', () => {
    for (const address of [
      '40219 Harbor Blvd, Apartment 14B, Huntersville, North Carolina 28078',
      '1 Main St, Huntersville, North Carolina',
      '1 Main St, Huntersville North Carolina 28078',
      '1 Main St, Huntersville, North Carolina, 28078',
      '1 Main St, Huntersville, NC 28078, USA',
    ]) expect([townOf(address), stateOf(address)]).toEqual(['Huntersville', 'NC'])
    expect([townOf('5 Oak Rd, Beckley, West Virginia 25801'), stateOf('5 Oak Rd, Beckley, West Virginia 25801')]).toEqual(['Beckley', 'WV'])
    // A town named like a state is still a town.
    expect([townOf('1 Main St, Washington'), townOf('9 Bay Ct, Virginia Beach, VA'), townOf('2 Elm, Port Washington, NY 11050')]).toEqual(['Washington', 'Virginia Beach', 'Port Washington'])
  })
})

describe('month day dot', () => {
  it('fits (a full day too), over (any crew over its day)', () => {
    const one = byDayOf([trade()]).get('2027-03-15') ?? []
    expect(dayTone(one, '2027-03-15', ['c1', 'c2']).tone).toBe('fits')
    const near = byDayOf([trade(), trade({ id: 't2', assigned_sub_id: 'c2', install_days: 0.5 })], [visit({ subId: 'c2', estimatedHours: 3 })]).get('2027-03-15') ?? []
    expect(dayTone(near, '2027-03-15', ['c1', 'c2'])).toMatchObject({ tone: 'fits', planned: 15, capacity: 16 })
    const over = byDayOf([trade()], [visit({ estimatedHours: 1 })]).get('2027-03-15') ?? []
    // One crew over while the day total is half full: the tone says so and counts the crews.
    expect(dayTone(over, '2027-03-15', ['c1', 'c2'])).toMatchObject({ tone: 'over', crewsOver: 1 })
    expect(dayTone([], '2027-03-15', ['c1']).tone).toBe('empty')
    expect(dispatchCards).toBeDefined()
  })
})

describe('Let the customer know (drafted, never sent)', () => {
  it('one notice per homeowner whose day changed; lots, visits and crew-only moves get none', async () => {
    const { customerNotices, customerNoticeText } = await import('@/lib/dispatch-week')
    const home = card([trade({ lot_label: null, customer_name: 'Bill Cox', address_text: '1 Elm', trade: 'roofing' })], 'wo:t1')
    const lotCard = card([trade({ id: 't5', lot_label: 'Golden · Lot 18' })], 'wo:t5')
    const v = card([], 'visit:v1', [visit()])
    const n = customerNotices([
      { card: home, target: { fromDay: '2027-03-15', day: '2027-03-18', crew: 'c2' } },
      { card: home, target: { fromDay: '2027-03-15', day: '2027-03-18', crew: 'c2' } },
      { card: lotCard, target: { fromDay: '2027-03-15', day: '2027-03-18', crew: null } },
      { card: v, target: { fromDay: '2027-03-15', day: '2027-03-18', crew: null } },
    ])
    expect(n).toEqual([{ jobId: 'j1', customerName: 'Bill Cox', firstName: 'Bill', trade: 'roofing', day: '2027-03-18', moved: true }])
    expect(customerNoticeText(n[0], 'ARX Capitol Demo')).toBe('Hi Bill, your roofing work moved to Thursday, Mar 18. Reply here with any questions. – ARX Capitol Demo')
    expect(customerNotices([{ card: home, target: { fromDay: '2027-03-15', day: '2027-03-15', crew: 'c2' } }])).toEqual([])
  })
})

describe('crew suggestions: Monday to Friday, some Saturdays, never Sunday', () => {
  const MON = '2027-03-15'
  const FRI = '2027-03-19'
  const SAT = '2027-03-20'
  const SUN = '2027-03-21'
  const days = [MON, '2027-03-16', '2027-03-17', '2027-03-18', FRI, SAT, SUN]
  const waiting = trayCards([{ id: 'q', job_id: 'jq', job_number: '9', trade: 'grading', customer_name: 'Pat', address_text: null, job_status: 'sold' }], MON, (s) => s)[0]
  const crews = [{ id: 'c1', name: 'One' }]
  /** Each listed day already holds `share` of a crew day. */
  const booked = (list: string[], share: 0.5 | 1 = 1) => (day: string, crew: string): DispatchCard[] => (list.includes(day) ? [{ ...waiting, key: `b:${day}`, column: crew, start: day, installDays: share }] : [])
  const ask = (o: Partial<Parameters<typeof suggestFit>[0]> = {}) => suggestFit({ card: waiting, crews, matches: () => true, days, today: MON, cellCardsOn: () => [], dayHours: 8, ...o })
  const weekdays = days.slice(0, 5)

  it('a weekday wins over an emptier Saturday', () => {
    expect(ask({ card: { ...waiting, installDays: 0.5 }, cellCardsOn: booked(weekdays, 0.5) })).toMatchObject({ day: MON, free: 4 })
    expect(ask({ today: FRI })).toEqual({ crew: 'c1', crewName: 'One', day: FRI, free: 8 })
  })
  it('Saturday is offered only when the weekdays are full, past or holidays, and says which', () => {
    expect(ask({ cellCardsOn: booked(weekdays) })).toEqual({ crew: 'c1', crewName: 'One', day: SAT, free: 8, ask: 'full' })
    expect(ask({ today: SAT })).toMatchObject({ day: SAT, ask: 'none' })
    expect(ask({ holidays: Object.fromEntries(weekdays.map((d) => [d, 'Break'])) })).toMatchObject({ day: SAT, ask: 'none' })
    // A holiday is never suggested, weekday or Saturday.
    expect(ask({ holidays: { [MON]: 'Founders Day' } })?.day).toBe('2027-03-16')
    expect(ask({ cellCardsOn: booked(weekdays), holidays: { [SAT]: 'Founders Day' } })).toBeNull()
  })
  it('one Saturday on screen (Day view): offered only once its weekdays are behind us', () => {
    expect(ask({ days: [SAT] })).toBeNull()
    expect(ask({ days: [SAT], today: SAT })).toMatchObject({ day: SAT, ask: 'none' })
  })
  it('Sunday is never suggested', () => {
    expect(ask({ days: [SUN], today: SUN })).toBeNull()
    expect(ask({ cellCardsOn: booked([...weekdays, SAT]) })).toBeNull()
  })
  it('a busy calendar is skipped, Saturday included; a drop on that day by hand still books with no crew', () => {
    expect(ask({ busy: (_c, d) => d === MON })?.day).toBe('2027-03-16')
    expect(ask({ cellCardsOn: booked(weekdays), busy: (_c, d) => d === SAT })).toBeNull()
    // The wrong trade stays out on a Saturday too.
    expect(ask({ cellCardsOn: booked(weekdays), matches: () => false })).toBeNull()
    const [drop] = monthDrop([waiting], SUN, null, { crews, matches: () => true, busy: () => true, today: MON, dayHours: 8, cellCardsOn: () => [] })
    expect(drop.target).toEqual({ fromDay: null, day: SUN, crew: null })
  })

  describe('a two-day job: every date it works is tested', () => {
    const two = { ...waiting, installDays: 2 as const }
    const long = (o: Partial<Parameters<typeof suggestFit>[0]> = {}) => ask({ card: two, ...o })
    it('starting Friday it works Saturday: a question, only when no weekday-only start fits', () => {
      expect(long()).toEqual({ crew: 'c1', crewName: 'One', day: MON, free: 8 })
      expect(long({ today: FRI })).toMatchObject({ day: FRI, ask: 'none' })
      expect(long({ cellCardsOn: booked(weekdays.slice(0, 4)) })).toMatchObject({ day: FRI, ask: 'full' })
    })
    it('starting Saturday it would work Sunday: never', () => {
      expect(long({ today: SAT })).toBeNull()
      expect(long({ days: [SAT, SUN], today: SAT })).toBeNull()
    })
    it('Monday with Tuesday busy, full or a holiday is not suggested', () => {
      expect(long({ busy: (_c, d) => d === '2027-03-16' })?.day).toBe('2027-03-17')
      expect(long({ cellCardsOn: booked(['2027-03-16']) })?.day).toBe('2027-03-17')
      expect(long({ holidays: { '2027-03-16': 'Break' } })?.day).toBe('2027-03-17')
    })
    it('a second date that is not on screen was never read, so no suggestion', () => {
      expect(long({ days: [MON] })).toBeNull()
    })
    it('a Month drop by hand still books, and picks no crew that is busy on the second day', () => {
      const [drop] = monthDrop([two], MON, null, { crews, matches: () => true, busy: (_c, d) => d === '2027-03-16', today: MON, dayHours: 8, cellCardsOn: () => [] })
      expect(drop.target).toEqual({ fromDay: null, day: MON, crew: null })
    })
  })
})

it('a visit warns about a crew that does not do its trade, as a job does', () => {
  const card = byDayOf([], [visit({ trade: 'lawn' })]).get('2027-03-15')![0]
  const trades = [{ slug: 'lawn', label: 'Lawn care' }, { slug: 'landscaping', label: 'Landscaping' }]
  expect(wrongTradeNote(card, { id: 'c2', name: 'Land Crew', services: ['landscaping'] }, trades)).toBe('Land Crew isn’t listed for Lawn care')
  expect(wrongTradeNote(card, { id: 'c1', name: 'Green', services: ['lawn'] }, trades)).toBeNull()
  expect(wrongTradeNote(card, { id: 'c3', name: 'Any', services: [] }, trades)).toBeNull()
})
