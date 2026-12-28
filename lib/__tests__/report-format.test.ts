import { currentPeriodKey, filterText, fmtShort, groupText, periodDays, sentence, timeKeys } from '@/components/reports/format'
import { templateByKey } from '@/lib/reporting/templates'

const NY = { timeZone: 'America/New_York', weekStartDay: 1 }

it('renames the sold-job balance without moving its id', () => {
  expect(templateByKey('ar-aging')?.title).toBe('Balance on sold jobs, by age')
})

it('writes groups, filters and labels in plain words', () => {
  expect(groupText('2026-09', '@month')).toBe('Sep 2026')
  expect(groupText('(none)', 'closer')).toBe('Not set')
  expect(sentence('Total Sale amount')).toBe('Total sale amount')
  expect(sentence('Total Total cost')).toBe('Total cost')
  expect(filterText({ column: 'balance_due', op: 'gt', value: 0 }, { key: 'balance_due', label: 'Balance due', type: 'money' })).toBe('Balance due over $0.00')
  expect(filterText({ column: 'completed_at', op: 'gte', value: '2000-01-01' }, { key: 'completed_at', label: 'Completed', type: 'date' })).toBe('Has a completed date')
})

it('fills the empty months and weeks of a time chart', () => {
  expect(timeKeys(['2026-11', '2027-02'], '@month')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02'])
  expect(timeKeys(['2026-10-26', '2026-11-09', 'No date'], '@week')).toEqual(['2026-10-26', '2026-11-02', '2026-11-09', 'No date'])
})

it('a month or week opens as its own days, trimmed to the report period', () => {
  const open = { start: null, end: null }
  expect(periodDays('2026-10', '@month', open)).toEqual({ start: '2026-10-01', end: '2026-10-31' })
  expect(periodDays('2026-12', '@month', open)).toEqual({ start: '2026-12-01', end: '2026-12-31' })
  expect(periodDays('2026-09-28', '@week', open)).toEqual({ start: '2026-09-28', end: '2026-10-04' })
  expect(periodDays('2026-10', '@month', { start: '2026-10-09', end: '2026-10-20' })).toEqual({ start: '2026-10-09', end: '2026-10-20' })
})

it('knows the month and week still running, and drops cents from headline money only', () => {
  expect(currentPeriodKey('@month', NY, new Date('2026-12-26T10:00:00Z'))).toBe('2026-12')
  expect(currentPeriodKey('@week', NY, new Date('2026-12-27T10:00:00Z'))).toBe('2026-12-21')
  expect(fmtShort(323446.4, 'money')).toBe('$323,446')
  expect(fmtShort(2.5, 'number')).toBe('2.5')
})
