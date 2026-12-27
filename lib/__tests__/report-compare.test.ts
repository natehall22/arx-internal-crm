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

it('month ends: a whole month takes the same days before it, never past a shorter month', () => {
  expect(days({ preset: 'custom', start: '2026-09-01', end: '2026-09-30' }, '2026-12-26T12:00:00Z')).toEqual(['2026-08-01', '2026-08-30'])
  expect(days({ preset: 'custom', start: '2026-03-01', end: '2026-03-31' }, '2026-12-26T12:00:00Z')).toEqual(['2026-02-01', '2026-02-28'])
  expect(days({ preset: 'custom', start: '2026-03-01', end: '2026-03-31' }, '2026-03-30T12:00:00Z')).toEqual(['2026-02-01', '2026-02-28'])
  expect(days({ preset: 'custom', start: '2027-01-01', end: '2027-01-31' }, '2027-01-31T12:00:00Z')).toEqual(['2026-12-01', '2026-12-31'])
})

it('quarter ends: 90 days take the 90 days before, a quarter takes as many days as it has', () => {
  expect(days({ preset: '90d' }, '2026-12-31T23:00:00Z', { dataset: 'revenue', metric: { kind: 'sum', column: 'billed' } })).toEqual(['2026-07-03', '2026-10-01'])
  const p = earlierPeriod(spec({ date: { preset: '90d' } }), new Date('2026-09-30T12:00:00Z'))!
  expect(p.bounds).toEqual({ start: '2026-04-03T12:00:00.000Z', end: '2026-07-02T11:59:59.999Z' })
  expect(days({ preset: 'custom', start: '2026-10-01', end: '2026-12-31' }, '2027-01-05T12:00:00Z')).toEqual(['2026-07-01', '2026-09-30'])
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
