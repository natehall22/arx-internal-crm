/** The Coaching Export files: their words and numbers. */
import { coachingPersonSheet, coachingTeamSheet } from '@/lib/reporting/screen-sheets'

it('coaching: the team row from the group totals, not the rows added; no trend and no sit rate', () => {
  const totals = { sets: 10, booked: 8, sits: 6, sales: 3 }
  const team = coachingTeamSheet([{ name: 'A', totals, close: { rate: 0.19 } }, { name: 'B', totals }], { totals: { sets: 15, booked: 12, sits: 9, sales: 4 }, close: { rate: 0.21 } }, { title: 'Team Coaching', company: 'Oak', dates: '3 months' })
  expect(team.columns.map((c) => c.label)).toEqual(['Rep', 'Sets', 'Sits', 'Sales', 'Close rate, sits that sign'])
  expect(team.rows).toEqual([['A', 10, 6, 3, 19], ['B', 10, 6, 3, null]])
  expect(team.totals).toEqual(['Team', 15, 9, 4, 21])
  const one = coachingPersonSheet({ name: 'A', totals, close: { rate: 0.19 }, buckets: [{ label: 'Oct', sets: 0, booked: 0, sits: 0, sales: 0 }] }, { company: 'Oak' })
  expect([team.notes, one.notes]).toEqual([['Close rate looks back up to a year, not just the dates above.'], ['Close rate looks back up to a year, not just the dates above.']])
  expect(one.rows).toEqual([['Oct', 0, 0, 0, null]])
  expect(one.totals).toEqual(['Total', 10, 6, 3, 19])
})
