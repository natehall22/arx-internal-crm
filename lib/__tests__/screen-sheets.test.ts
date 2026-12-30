/** The Coaching Export files: their words and numbers. */
import { sitRate } from '@/lib/coaching-trend'
import { coachingPersonSheet, coachingTeamSheet } from '@/lib/reporting/screen-sheets'

it('coaching: rates as the screen works them out, and the team row from the group totals, not the rows added', () => {
  const totals = { sets: 10, booked: 8, sits: 6, sales: 3 }
  const team = coachingTeamSheet([{ name: 'A', totals, trend: 'up', close: { rate: 0.19 } }, { name: 'B', totals, trend: 'flat' }], { totals: { sets: 15, booked: 12, sits: 9, sales: 4 }, trend: 'down', close: { rate: 0.21 } }, { title: 'Team Coaching', company: 'Oak', dates: '3 months' }, sitRate)
  expect(team.rows).toEqual([['A', 10, 6, 3, 75, 19, 'Up'], ['B', 10, 6, 3, 75, null, 'Steady']])
  expect(team.totals).toEqual(['Team', 15, 9, 4, 75, 21, 'Down'])
  const one = coachingPersonSheet({ name: 'A', totals, close: { rate: 0.19 }, buckets: [{ label: 'Oct', sets: 0, booked: 0, sits: 0, sales: 0 }] }, { company: 'Oak' }, sitRate)
  expect([team.notes, one.notes]).toEqual([['Close rate looks back up to a year, not just the dates above.'], ['Close rate looks back up to a year, not just the dates above.']])
  expect(one.rows).toEqual([['Oct', 0, 0, 0, null, null]])
  expect(one.totals).toEqual(['Total', 10, 6, 3, 75, 19])
})
