import { getDateRangeForTimeFrame, getPreviousEqualWeekRange } from '@/lib/date-ranges'

const TZ = 'America/New_York'
const at = (iso: string) => { jest.useFakeTimers().setSystemTime(new Date(iso)) }
afterEach(() => jest.useRealTimers())
const iso = (r: { start: Date; end: Date }) => [r.start.toISOString(), r.end.toISOString()]

describe('vs-last-week window is wall-clock, including across clock changes', () => {
  it('an ordinary week: Sunday 00:00 through the end of the same weekday, one week earlier', () => {
    at('2026-01-14T17:00:00Z') // Wed Jan 14, noon EST
    expect(iso(getDateRangeForTimeFrame('week', TZ))).toEqual(['2026-01-11T05:00:00.000Z', '2026-01-15T05:00:00.000Z'])
    expect(iso(getPreviousEqualWeekRange(TZ))).toEqual(['2026-01-04T05:00:00.000Z', '2026-01-08T05:00:00.000Z'])
  })

  it('March: the week after the spring-forward (Mar 8 2026) still ends at the end of the same weekday', () => {
    at('2026-03-18T16:00:00Z') // Wed Mar 18 noon EDT; this week started Sun Mar 15 00:00 EDT
    const prev = getPreviousEqualWeekRange(TZ)
    // last week = Sun Mar 8 00:00 EST (05:00Z) .. Thu Mar 12 00:00 EDT (04:00Z): the end of the same weekday, one hour short of 4 x 24 h
    expect(iso(prev)).toEqual(['2026-03-08T05:00:00.000Z', '2026-03-12T04:00:00.000Z'])
    expect(prev.end.getTime() - prev.start.getTime()).toBe(95 * 3600 * 1000) // 4 calendar days, one of them 23 h
  })

  it('the clock-change week itself (spring): last week is whole calendar days before it', () => {
    at('2026-03-11T16:00:00Z') // Wed Mar 11 noon EDT; this week started Sun Mar 8 00:00 EST
    expect(iso(getPreviousEqualWeekRange(TZ))).toEqual(['2026-03-01T05:00:00.000Z', '2026-03-05T05:00:00.000Z'])
  })

  it('November: the week after the fall-back (Nov 1 2026) and the change week itself', () => {
    at('2026-11-11T17:00:00Z') // Wed Nov 11 noon EST; this week started Sun Nov 8 00:00 EST
    const prev = getPreviousEqualWeekRange(TZ)
    // last week = Sun Nov 1 00:00 EDT (04:00Z) .. end of Wed Nov 4 EST (Thu 00:00 EST = 05:00Z)
    expect(iso(prev)).toEqual(['2026-11-01T04:00:00.000Z', '2026-11-05T05:00:00.000Z'])
    expect(prev.end.getTime() - prev.start.getTime()).toBe(97 * 3600 * 1000) // 4 calendar days, one of them 25 h
    at('2026-11-04T17:00:00Z') // Wed Nov 4 noon EST; this week started Sun Nov 1 00:00 EDT
    expect(iso(getPreviousEqualWeekRange(TZ))).toEqual(['2026-10-25T04:00:00.000Z', '2026-10-29T04:00:00.000Z'])
  })
})
