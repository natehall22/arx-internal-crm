/** The Forecast and Coaching Export files: their words and numbers. */
import { sitRate } from '@/lib/coaching-trend'
import { coachingPersonSheet, coachingTeamSheet, forecastSheet } from '@/lib/reporting/screen-sheets'

it('forecast: every pipeline row, and no sentence that says one of them is left out of the total', () => {
  const s = forecastSheet({ periodLabel: 'Q4 2026', totalForecast: 6500, totalLocked: 1000, periodGoal: 9000 }, [
    ['Retail', [{ stage: 'Signed', count: 1, expectedRevenue: 1000, probability: 95, locked: true }, { stage: 'Quoted', count: 2, expectedRevenue: 2000, probability: 35 }]],
    ['Insurance', [{ stage: 'ACV received', count: 1, expectedRevenue: 500, probability: 95, lockedRevenue: 200 }]],
    ['Commercial', [{ stage: 'Quoted', count: 1, expectedRevenue: 3000, probability: 35 }]],
  ], 'Oak Services')
  expect(s.rows).toEqual([
    ['Retail', 'Signed', 1, 1000, 'Counts in full'],
    ['Retail', 'Quoted', 2, 2000, 'Counts as 35% likely'],
    ['Insurance', 'ACV received', 1, 500, 'Money received counts in full, the rest 95% likely'],
    ['Commercial', 'Quoted', 1, 3000, 'Counts as 35% likely'],
  ])
  // The rows add up to the total, commercial included (the route adds it), and the one note says only the totals.
  expect(s.rows.reduce((t, r) => t + Number(r[3]), 0)).toBe(6500)
  expect(s.notes).toEqual(['Total forecast: $6,500. Locked (confirmed): $1,000. Goal: $9,000.'])
})

it('coaching: rates as the screen works them out, and the team row from the group totals, not the rows added', () => {
  const totals = { sets: 10, booked: 8, sits: 6, sales: 3 }
  const team = coachingTeamSheet([{ name: 'A', totals, trend: 'up' }, { name: 'B', totals, trend: 'flat' }], { totals: { sets: 15, booked: 12, sits: 9, sales: 4 }, trend: 'down' }, { title: 'Team Coaching', company: 'Oak', dates: '3 months' }, sitRate)
  expect(team.rows).toEqual([['A', 10, 6, 3, 75, 50, 'Up'], ['B', 10, 6, 3, 75, 50, 'Steady']])
  expect(team.totals).toEqual(['Team', 15, 9, 4, 75, 44, 'Down'])
  const one = coachingPersonSheet({ name: 'A', totals, buckets: [{ label: 'Oct', sets: 0, booked: 0, sits: 0, sales: 0 }] }, { company: 'Oak' }, sitRate)
  expect(one.rows).toEqual([['Oct', 0, 0, 0, null, null]])
  expect(one.totals).toEqual(['Total', 10, 6, 3, 75, 50])
})
