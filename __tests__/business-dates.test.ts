/** Off-by-one-day bugs (2026-12-23): business "today" and date-only values on the company's calendar, incl. both DST changes. */
import { formatDate } from '@/lib/format'
import { formatContractDate, noticeOfCancellation } from '@/lib/contracts/terms'
import { addDaysYmd } from '@/lib/service-plans'
import { DEFAULT_TIMEZONE, parseDateValue, todayYmd, ymdOfLocalDate } from '@/lib/timezone'

const brand = { legalName: 'Co LLC', addressLines: ['1 Main St'] }

describe('business dates', () => {
  test.each([
    ['late evening in winter', '2026-12-24T04:30:00Z', '2026-12-23'],
    ['evening before the March change', '2026-03-08T04:30:00Z', '2026-03-07'],
    ['evening of the March change', '2026-03-09T03:30:00Z', '2026-03-08'],
    ['evening before the November change', '2026-11-01T03:30:00Z', '2026-10-31'],
    ['evening of the November change', '2026-11-02T04:30:00Z', '2026-11-01'],
  ])('today is the Eastern day: %s', (_n, instant, day) => {
    expect(todayYmd('America/New_York', new Date(instant))).toBe(day)
    expect(formatContractDate(instant)).toBe(formatContractDate(day))
  })

  test.each(['2026-03-07', '2026-03-08', '2026-10-31', '2026-11-01', '2026-12-24'])('a date-only %s stays that day', (ymd) => {
    expect(ymdOfLocalDate(parseDateValue(ymd))).toBe(ymd)
    expect(formatDate(ymd)).toContain(String(Number(ymd.slice(8))))
  })

  test('the reschedule day list steps one calendar day across both changes', () => {
    expect([1, 2].map((n) => addDaysYmd('2026-03-07', n))).toEqual(['2026-03-08', '2026-03-09'])
    expect([1, 2].map((n) => addDaysYmd('2026-10-31', n))).toEqual(['2026-11-01', '2026-11-02'])
  })

  test('contract completion date does not print a day early', () => {
    expect(formatContractDate('2026-12-24')).toBe('December 24, 2026')
    expect(formatContractDate(undefined)).toBe('')
  })

  test.each([
    // signed (UTC instant), transaction date, third business day after it
    ['2026-12-19T01:30:00Z', 'December 18, 2026', 'December 23, 2026'], // Friday 8:30pm Eastern
    ['2026-03-07T01:30:00Z', 'March 6, 2026', 'March 11, 2026'], // Friday evening before the change
    ['2026-10-31T00:30:00Z', 'October 30, 2026', 'November 4, 2026'], // Friday evening before the change
  ])('cancellation notice counts from the company day of signing (%s)', (at, signed, deadline) => {
    const n = noticeOfCancellation(at, brand, DEFAULT_TIMEZONE)
    expect([n.transactionDate, n.deadline]).toEqual([signed, deadline])
  })
})
