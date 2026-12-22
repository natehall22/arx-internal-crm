/** @jest-environment node */
// Today's trend line (2026-12-22): "▲ 12% vs Nov 1–21" compares this month (or week) so far with the SAME span one period
// earlier, through the time-zone database (right on both clock-change days).
import { previousSpan } from '@/lib/dashboard-cards-server'
import { computeStatChange } from '@/lib/stat-change'

const NY = 'America/New_York'

describe('previousSpan', () => {
  it('month so far → the same days of last month, to the same time of day (instants for timestamp views)', () => {
    // Dec 21, 2:00 PM in New York → Nov 1 00:00 EDT .. Nov 21 2:00 PM EST
    const s = previousSpan(new Date('2026-12-21T19:00:00Z'), NY, 'sales', 'month')
    expect(s).toEqual({ start: '2026-11-01T04:00:00.000Z', end: '2026-11-21T19:00:00.000Z', vs: 'vs Nov 1–21' })
  })
  it('a day-dated view gets days', () => {
    // rpt_revenue is dated by day.
    expect(previousSpan(new Date('2026-12-21T19:00:00Z'), NY, 'revenue', 'month')).toEqual({ start: '2026-11-01', end: '2026-11-21', vs: 'vs Nov 1–21' })
  })
  it('past the end of a shorter month, all of last month counts', () => {
    const s = previousSpan(new Date('2026-03-30T16:00:00Z'), NY, 'sales', 'month')
    expect(s.vs).toBe('vs Feb 1–28')
    expect(s.end).toBe(new Date(Date.parse('2026-03-01T05:00:00.000Z') - 1).toISOString())
  })
  it('right across the March clock change (Mar 10 noon EDT → Feb 10 noon EST)', () => {
    const s = previousSpan(new Date('2026-03-10T16:00:00Z'), NY, 'sales', 'month')
    expect(s).toEqual({ start: '2026-02-01T05:00:00.000Z', end: '2026-02-10T17:00:00.000Z', vs: 'vs Feb 1–10' })
  })
  it('right across the November clock change (Nov 3 noon EST → Oct 3 noon EDT)', () => {
    const s = previousSpan(new Date('2026-11-03T17:00:00Z'), NY, 'sales', 'month')
    expect(s).toEqual({ start: '2026-10-01T04:00:00.000Z', end: '2026-10-03T16:00:00.000Z', vs: 'vs Oct 1–3' })
  })
  it('a week so far → the same days and time last week; the 1st of a month says one day', () => {
    const w = previousSpan(new Date('2026-12-22T15:00:00Z'), NY, 'sales', 'week') // Tue Dec 22 10 AM; week from Sun Dec 20
    expect(w).toEqual({ start: '2026-12-13T05:00:00.000Z', end: '2026-12-15T15:00:00.000Z', vs: 'vs same days last week' })
    expect(previousSpan(new Date('2026-12-01T15:00:00Z'), NY, 'revenue', 'month').vs).toBe('vs Nov 1')
  })
  it('the line itself is the one change rule (stat-change)', () => {
    expect(computeStatChange(124580, 111232, { vs: 'vs Nov 1–21' })?.text).toBe('12% vs Nov 1–21')
  })
})
