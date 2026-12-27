import { filterText, groupText, sentence, timeKeys } from '@/components/reports/format'
import { templateByKey } from '@/lib/reporting/templates'

it('renames the sold-job balance without moving its id', () => {
  expect(templateByKey('ar-aging')?.title).toBe('Balance on sold jobs, by age')
})

it('writes groups, filters and labels in plain words', () => {
  expect(groupText('2026-09', '@month')).toBe('Sep 2026')
  expect(groupText('(none)', 'closer')).toBe('Not set')
  expect(sentence('Total Sale amount')).toBe('Total sale amount')
  expect(filterText({ column: 'balance_due', op: 'gt', value: 0 }, { key: 'balance_due', label: 'Balance due', type: 'money' })).toBe('Balance due over $0.00')
  expect(filterText({ column: 'completed_at', op: 'gte', value: '2000-01-01' }, { key: 'completed_at', label: 'Completed', type: 'date' })).toBe('Has a completed date')
})

it('fills the empty months and weeks of a time chart', () => {
  expect(timeKeys(['2026-11', '2027-02'], '@month')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02'])
  expect(timeKeys(['2026-10-26', '2026-11-09', 'No date'], '@week')).toEqual(['2026-10-26', '2026-11-02', '2026-11-09', 'No date'])
})
