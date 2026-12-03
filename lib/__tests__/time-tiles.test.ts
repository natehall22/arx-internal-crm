import { needsLook, notInPayroll, timeMatches, timeShowFromParam, timeTiles, type TimePerson } from '@/lib/time-tiles'

const p = (o: Partial<TimePerson> = {}): TimePerson => ({ paidSeconds: 3600 * 8, payrollHours: 8, regularHours: 8, overtimeHours: 0, warnings: [], ...o })
const people = [p(), p({ warnings: [{ code: 'needs_review' }] }), p({ warnings: [{ code: 'overtime' }] }), p({ payrollHours: 6 }), p({ payrollHours: null }), p({ payrollHours: null, paidSeconds: 0 })]

it('needs a look = the list\'s own flag or payroll disagreeing; an overtime note alone is not', () => {
  expect(people.filter(needsLook).length).toBe(2)
  expect(people.filter(notInPayroll).length).toBe(1)
})
it('tiles and the list focus count the same people; hours are time, not dollars, with no change line', () => {
  const t = timeTiles(people)
  expect(t[2].value).toBe(people.filter((x) => timeMatches(x, 'look')).length)
  expect(t[3].value).toBe(people.filter((x) => timeMatches(x, 'nopayroll')).length)
  expect(t[0].value).toBe('40 h')
  expect(t.every((x) => x.compare === undefined)).toBe(true)
  expect(JSON.stringify(t)).not.toMatch(/\$/)
})
it('dashes when not loaded; show ids allow-listed', () => {
  expect(timeTiles(null).every((x) => x.value === null)).toBe(true)
  expect(timeShowFromParam('look')).toBe('look')
  expect(timeShowFromParam('x')).toBeNull()
})

describe('time tiles week label', () => {
  it('says the week on screen, and keeps "this pay week" as the default', () => {
    expect(timeTiles([], '/admin/time', 'Nov 24 – Nov 30').find((t) => t.key === 'hours')?.hint).toBe('Nov 24 – Nov 30')
    expect(timeTiles([]).find((t) => t.key === 'hours')?.hint).toBe('this pay week')
  })
})
