/** @jest-environment node */
import { dispatchCards, UNASSIGNED, type DispatchCard } from '@/lib/dispatch'
import { monthDrop, moveRequests, undoRequests } from '@/lib/dispatch-week'

const DAY = '2027-03-17'
const crews = [{ id: 'c1', name: 'A' }, { id: 'c2', name: 'B' }]
const row = { id: 't1', job_id: 'j1', job_number: '1', trade: 'roofing', customer_name: 'Bill', address_text: '1 Elm', lot_label: null, scheduled_date: '2027-03-15', scheduled_time_start: null, install_days: 1, assigned_sub_id: 'c1', status: 'scheduled' }
const cardsFrom = (scheduled: unknown[], queue: unknown[] = [], on = '2027-03-15'): DispatchCard[] => dispatchCards({ day: on, today: '2027-03-15', scheduled: scheduled as never, queue: queue as never, visits: [], tradeLabel: () => 'Roofing' })
const waiting = (id: string, days = 1) => cardsFrom([], [{ id, job_id: id, job_number: id, trade: 'roofing', customer_name: 'W', address_text: '2 Oak', lot_label: null, install_days: days }])[0]

const drop = (cards: DispatchCard[], fit: string[], booked: Record<string, DispatchCard[]> = {}) =>
  monthDrop(cards, DAY, null, { crews, matches: (_c, crew) => fit.includes(crew.id), today: '2027-03-15', dayHours: 8, cellCardsOn: (_d, crew) => booked[crew] ?? [] })
const busyCard = (id: string, crew: string) => cardsFrom([{ ...row, id, job_id: id, assigned_sub_id: crew, scheduled_date: DAY }], [], DAY)[0]

describe('Month drop picks the crew (never fails the drop)', () => {
  it('exactly one crew fits the trade and has room: it is assigned', () => {
    expect(drop([waiting('w')], ['c2'])[0]).toMatchObject({ target: { day: DAY, crew: 'c2' }, auto: true })
  })
  it('several fit: the one with the most free hours that day', () => {
    expect(drop([waiting('w')], ['c1', 'c2'], { c1: [busyCard('x', 'c1')] })[0].target.crew).toBe('c2')
  })
  it('none fits, or nobody has room: the day with no crew', () => {
    expect(drop([waiting('w')], [])[0]).toMatchObject({ target: { day: DAY, crew: null }, auto: false })
    const full = drop([waiting('w')], ['c1'], { c1: [busyCard('x', 'c1')] })[0]
    expect(full.target.crew).toBeNull()
    expect(moveRequests(full.card, full.target)[0].body).toMatchObject({ subId: null, scheduledDate: DAY, expect: { scheduledDate: null } })
  })
  it('two dropped together do not both take the last free crew-day', () => {
    expect(drop([waiting('a'), waiting('b')], ['c1']).map((i) => i.target.crew)).toEqual(['c1', null])
  })
})

describe('a scheduled card keeps its crew; Undo puts back day and crew', () => {
  const card = cardsFrom([row])[0]
  it('moving to another day keeps the crew, with no capacity check in the write', () => {
    const [item] = monthDrop([card], DAY, '2027-03-15', { crews, matches: () => false, today: '2027-03-15', cellCardsOn: () => [] })
    expect(moveRequests(item.card, item.target)).toEqual([{ url: '/api/ops/install-schedule/assign', body: { workOrderId: 't1', subId: 'c1', scheduledDate: DAY, expect: { scheduledDate: '2027-03-15', subId: 'c1' } } }])
  })
  it('a new crew and day undo together, only while still where the move left it', () => {
    const target = { fromDay: '2027-03-15', day: DAY, crew: 'c2' }
    expect(undoRequests(card, moveRequests(card, target), target)[0].body).toMatchObject({ subId: 'c1', scheduledDate: '2027-03-15', expect: { scheduledDate: DAY, subId: 'c2' } })
  })
  it('a drop from the tray undoes to no day', () => {
    const w = waiting('w')
    const target = { fromDay: null, day: DAY, crew: 'c2' }
    expect(undoRequests(w, moveRequests(w, target), target)).toEqual([{ url: '/api/ops/install-schedule/unassign', body: { workOrderId: 'w', expect: { scheduledDate: DAY, subId: 'c2' } } }])
    expect(w.column).toBe(UNASSIGNED)
  })
})
