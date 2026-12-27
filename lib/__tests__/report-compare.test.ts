import { earlierPeriod } from '@/lib/reporting/compare'
import type { ReportSpec } from '@/lib/reporting/report-spec'

const spec = (over: Partial<ReportSpec> = {}): ReportSpec => ({ dataset: 'sales', mode: 'summary', groupBy: 'closer', metric: { kind: 'sum', column: 'amount' }, date: { preset: '30d' }, filters: [], ...over })
const days = (date: ReportSpec['date'], now: string, over: Partial<ReportSpec> = {}) => {
  const p = earlierPeriod(spec({ date, ...over }), new Date(now))
  return p ? [p.from, p.to] : null
}

it('a running month compares with the same days of the month before', () => {
  const dec = { preset: 'custom' as const, start: '2026-12-01', end: '2026-12-31' }
  expect(days(dec, '2026-12-26T12:00:00Z')).toEqual(['2026-11-01', '2026-11-26'])
})

const month = (start: string, end: string, now = '2027-06-15T12:00:00Z') => {
  const p = earlierPeriod(spec({ date: { preset: 'custom', start, end } }), new Date(now))!
  return [p.from, p.to, p.name]
}

it('a whole month compares with the whole month before, at 28, 29, 30 and 31 days', () => {
  expect(month('2026-09-01', '2026-09-30', '2026-12-26T12:00:00Z')).toEqual(['2026-08-01', '2026-08-31', 'Aug'])
  expect(month('2026-10-01', '2026-10-31', '2026-12-26T12:00:00Z')).toEqual(['2026-09-01', '2026-09-30', 'Sep'])
  expect(month('2027-02-01', '2027-02-28')).toEqual(['2027-01-01', '2027-01-31', 'Jan'])
  expect(month('2027-03-01', '2027-03-31')).toEqual(['2027-02-01', '2027-02-28', 'Feb'])
  expect(month('2028-02-01', '2028-02-29', '2028-06-15T12:00:00Z')).toEqual(['2028-01-01', '2028-01-31', 'Jan'])
  expect(month('2028-03-01', '2028-03-31', '2028-06-15T12:00:00Z')).toEqual(['2028-02-01', '2028-02-29', 'Feb'])
  expect(month('2027-01-01', '2027-01-31')).toEqual(['2026-12-01', '2026-12-31', 'Dec 2026'])
})

it('a running month stops at the end of a shorter month before it', () => {
  expect(month('2027-03-01', '2027-03-31', '2027-03-30T12:00:00Z')).toEqual(['2027-02-01', '2027-02-28', 'Feb 1 to 28'])
  expect(month('2028-03-01', '2028-03-31', '2028-03-30T12:00:00Z')).toEqual(['2028-02-01', '2028-02-29', 'Feb 1 to 29'])
  expect(month('2027-04-01', '2027-04-30', '2027-04-29T12:00:00Z')).toEqual(['2027-03-01', '2027-03-29', 'Mar 1 to 29'])
  // Its last day is the whole month.
  expect(month('2027-04-01', '2027-04-30', '2027-04-30T12:00:00Z')).toEqual(['2027-03-01', '2027-03-31', 'Mar'])
})

it('quarters and years: whole against whole, running against the same days', () => {
  expect(month('2026-07-01', '2026-09-30', '2026-12-26T12:00:00Z')).toEqual(['2026-04-01', '2026-06-30', 'Q2'])
  expect(month('2027-01-01', '2027-03-31')).toEqual(['2026-10-01', '2026-12-31', 'Q4 2026'])
  expect(month('2026-10-01', '2026-12-31', '2026-11-30T12:00:00Z')).toEqual(['2026-07-01', '2026-08-30', 'Jul 1 to Aug 30'])
  expect(month('2026-01-01', '2026-12-31')).toEqual(['2025-01-01', '2025-12-31', '2025'])
  expect(month('2028-01-01', '2028-12-31', '2028-02-29T12:00:00Z')).toEqual(['2027-01-01', '2027-02-28', 'Jan 1 to Feb 28, 2027'])
})

it('rolling days take the same number of days before', () => {
  expect(days({ preset: '90d' }, '2026-12-31T23:00:00Z', { dataset: 'revenue', metric: { kind: 'sum', column: 'billed' } })).toEqual(['2026-07-03', '2026-10-01'])
  const p = earlierPeriod(spec({ date: { preset: '90d' } }), new Date('2026-09-30T12:00:00Z'))!
  expect(p.bounds).toEqual({ start: '2026-04-03T12:00:00.000Z', end: '2026-07-02T11:59:59.999Z' })
  expect(earlierPeriod(spec({ date: { preset: '90d' } }), new Date('2026-12-31T12:00:00Z'))!.name).toBe('prior 90 days')
})

it('year ends: this year so far against the same days of last year, leap day included', () => {
  expect(days({ preset: 'ytd' }, '2026-12-31T12:00:00Z')).toEqual(['2025-01-01', '2025-12-31'])
  expect(days({ preset: 'ytd' }, '2027-01-01T12:00:00Z')).toEqual(['2026-01-01', '2026-01-01'])
  expect(days({ preset: 'ytd' }, '2028-02-29T12:00:00Z')).toEqual(['2027-01-01', '2027-02-28'])
  expect(days({ preset: '30d' }, '2027-01-10T12:00:00Z')).toEqual(['2026-11-11', '2026-12-11'])
})

it('a running week compares with the same weekdays of last week', () => {
  expect(days({ preset: 'custom', start: '2026-12-21', end: '2026-12-27' }, '2026-12-23T12:00:00Z')).toEqual(['2026-12-14', '2026-12-16'])
})

it('nothing to compare: all time, balances as they stand, lists, rates', () => {
  expect(days({ preset: 'all' }, '2026-12-26T12:00:00Z')).toBeNull()
  expect(days({ preset: '30d' }, '2026-12-26T12:00:00Z', { dataset: 'jobs', groupBy: 'aging_bucket', metric: { kind: 'sum', column: 'balance_due' } })).toBeNull()
  expect(days({ preset: '30d' }, '2026-12-26T12:00:00Z', { dataset: 'jobs', metric: { kind: 'count' }, filters: [{ column: 'balance_due', op: 'gt', value: 0 }] })).toBeNull()
  expect(days({ preset: '30d' }, '2026-12-26T12:00:00Z', { mode: 'rows' })).toBeNull()
  expect(days({ preset: '30d' }, '2026-12-26T12:00:00Z', { metric: { kind: 'rate', column: 'is_self_generated' } })).toBeNull()
})
