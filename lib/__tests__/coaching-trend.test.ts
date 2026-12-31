import { chartRows, coachingSeries, type CoachingData } from '../coaching-trend'

const buckets = [
  { label: 'Oct', start: new Date('2026-10-01T04:00:00Z'), end: new Date('2026-11-01T03:59:59Z') },
  { label: 'Nov', start: new Date('2026-11-01T04:00:00Z'), end: new Date('2026-12-01T04:59:59Z') },
]
const at = '2026-11-10T15:00:00Z'
const appt = (id: string, canvasser: string | null, closer: string | null, status = 'completed') => ({ id, canvasser_user_id: canvasser, closer_user_id: closer, created_at: at, appointment_type: 'inspection', status })
const credit = (setter: string | null, owner: string | null) => ({ setter_user_id: setter, owner_user_id: owner, at })

const setter = { id: 'set', setter: true }
const closer = { id: 'close', setter: false }
const other = { id: 'other', setter: false }

// One door: set by the setter for the closer, sat, sold. Plus one the office booked for the closer, sat.
const data: CoachingData = {
  appts: [appt('a1', 'set', 'close'), appt('a2', null, 'close'), appt('a3', 'set', 'close', 'cancelled')],
  sits: [credit('set', 'close'), credit(null, 'close')],
  sales: [credit('set', 'close')],
}

describe('Team Coaching counts', () => {
  it('gives each rep their own credit', () => {
    expect(coachingSeries([setter], data, buckets).totals).toEqual({ sets: 1, booked: 1, sits: 1, sales: 1 })
  })

  it('counts for a closer with no sets of their own the inspections booked for them', () => {
    const t = coachingSeries([closer], data, buckets).totals
    expect(t).toEqual({ sets: 0, booked: 2, sits: 2, sales: 1 })
  })

  it('counts each inspection, sit and sale once for a setter and closer together', () => {
    const team = coachingSeries([setter, closer], data, buckets)
    expect(team.totals).toEqual({ sets: 1, booked: 2, sits: 2, sales: 1 })
    expect(team.buckets.map((b) => b.sales)).toEqual([0, 1])
  })

  it('work set by someone who left still counts: for the team it was booked for, and always for the company', () => {
    // 'gone' is on nobody's list any more.
    const left: CoachingData = { appts: [appt('b1', 'gone', 'close'), appt('b2', 'gone', 'elsewhere'), appt('b3', 'set', 'close')], sits: [credit('gone', 'close'), credit('gone', 'elsewhere')], sales: [credit('gone', 'elsewhere')] }
    const booked = (group?: 'person' | 'team' | 'whole') => coachingSeries([setter, closer], left, buckets, group).totals.booked
    expect([booked('team'), booked('whole')]).toEqual([2, 3])
    expect(coachingSeries([setter, closer], left, buckets, 'whole').totals).toMatchObject({ sits: 2, sales: 1 })
    expect(coachingSeries([closer], left, buckets).totals).toMatchObject({ sets: 0, booked: 2, sits: 1 })
  })

  it('keeps a region to its own people', () => {
    expect(coachingSeries([other], data, buckets).totals).toEqual({ sets: 0, booked: 0, sits: 0, sales: 0 })
    // The setter's region sees the sale even though the closer sits in another one.
    expect(coachingSeries([setter, other], data, buckets).totals.sales).toBe(1)
  })
})

it('the chart line ends at the last full month; this month is its own dot, said to be so far', () => {
  const b = (label: string, sales: number, more = {}) => ({ label, sets: 0, booked: 4, sits: 2, sales, ...more })
  expect(chartRows([b('Nov 26', 3), b('Dec 26', 1, { soFar: true })])).toEqual([{ label: 'Nov 26', sets: 0, booked: 4, sits: 2, sales: 3 }, { label: 'Dec 26 so far', setsSoFar: 0, bookedSoFar: 4, sitsSoFar: 2, salesSoFar: 1 }])
  expect(chartRows([b('Oct 26', 3)])[0]).toHaveProperty('sales', 3)
})
