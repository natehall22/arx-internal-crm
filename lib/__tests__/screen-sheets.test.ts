/** The Coaching Export files: their words and numbers. */
import { coachingPersonSheet, coachingTeamSheet } from '@/lib/reporting/screen-sheets'

const totals = { sets: 10, booked: 8, sits: 6, sales: 3 }
const NOTE = ['Close rate looks back up to a year, not just the dates above.']
const head = { title: 'Team Coaching', company: 'Oak', dates: '3 months' }
it('coaching: closers by what was booked for them, setters with no close rate; the team row from the group totals', () => {
  const team = coachingTeamSheet([{ name: 'S', totals: { ...totals, booked: 10 }, close: { rate: 0.5 }, setter: true, workOn: { label: 'Sets that happen' } }, { name: 'A', totals, close: { rate: 0.19 }, workOn: { label: 'Close rate' } }, { name: 'B', totals }], { totals: { sets: 15, booked: 12, sits: 9, sales: 4 }, close: { rate: 0.21 } }, head)
  expect(team.columns.map((c) => c.label)).toEqual(['Name', 'Work', 'Booked or set', 'Sits', 'Sales', 'Close rate, sits that sign', 'Work on'])
  expect(team.rows).toEqual([['A', 'Closer', 8, 6, 3, 19, 'Close rate'], ['B', 'Closer', 8, 6, 3, null, ''], ['S', 'Setter', 10, 6, 3, null, 'Sets that happen']])
  expect(team.totals).toEqual(['Team', '', 12, 9, 4, 21, ''])
  expect(team.notes).toEqual(NOTE)
})
it('one person: a closer\'s and a setter\'s periods', () => {
  const buckets = [{ label: 'Oct', sets: 2, booked: 1, sits: 0, sales: 0 }]
  const one = coachingPersonSheet({ name: 'A', totals, close: { rate: 0.19 }, buckets }, { company: 'Oak' })
  expect([one.rows, one.totals, one.notes]).toEqual([[['Oct', 1, 0, 0, null]], ['Total', 8, 6, 3, 19], NOTE])
  const setter = coachingPersonSheet({ name: 'S', totals, close: { rate: 0.19 }, setter: true, buckets }, { company: 'Oak' })
  expect([setter.columns.map((c) => c.label), setter.rows, setter.totals]).toEqual([['Period', 'Set', 'Sits', 'Sales'], [['Oct', 2, 0, 0]], ['Total', 10, 6, 3]])
})
it('a company that sells by quote: quotes sent and approved, never sets or sits', () => {
  const team = coachingTeamSheet([{ name: 'A', totals, quotes: 7, close: { rate: 0.4 } }], { totals, quotes: 9, close: { rate: 0.3 } }, head)
  expect([team.columns.map((c) => c.label), team.rows, team.totals]).toEqual([['Name', 'Work', 'Quotes sent', 'Sales', 'Approved', 'Work on'], [['A', 'Sales', 7, 3, 40, '']], ['Team', '', 9, 3, 30, '']])
  const one = coachingPersonSheet({ name: 'A', totals, quotes: 7, close: { rate: 0.4 }, buckets: [{ label: 'Oct', ...totals, quotes: 4 }] }, { company: 'Oak' })
  expect([one.columns.map((c) => c.label), one.rows, one.totals]).toEqual([['Period', 'Quotes sent', 'Sales', 'Approved'], [['Oct', 4, 3, null]], ['Total', 7, 3, 40]])
})
it('a month that is not over says so in the file', () => {
  expect(coachingPersonSheet({ name: 'A', totals, buckets: [{ label: 'Dec 26', ...totals, soFar: true }] }, { company: 'Oak' }).rows[0][0]).toBe('Dec 26 so far')
})
