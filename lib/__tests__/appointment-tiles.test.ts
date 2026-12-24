import { APPT_LIST_CAP, appointmentTiles, apptViewFromParam, computeApptStats, dayHeading, needsFeedback, type ApptRow } from '@/lib/appointment-tiles'
import type { TickerWindows } from '@/lib/ticker-windows'

const W: TickerWindows = {
  weekStart: '2026-01-11T05:00:00.000Z',
  soFarEnd: '2026-01-15T05:00:00.000Z',
  weekEnd: '2026-01-18T05:00:00.000Z',
  prevWeekStart: '2026-01-04T05:00:00.000Z',
  prevSoFarEnd: '2026-01-08T05:00:00.000Z',
}
const row = (status: string, scheduled_for: string, appointment_type: string | null = 'inspection'): ApptRow => ({ status, scheduled_for, appointment_type })

describe('computeApptStats', () => {
  const rows = [
    row('scheduled', '2026-01-16T15:00:00Z'), // this week, later
    row('completed', '2026-01-12T15:00:00Z'), // this week, done
    row('no_show', '2026-01-13T15:00:00Z'), // this week, lost
    row('cancelled', '2026-01-13T16:00:00Z'), // lost, not on the calendar
    row('completed', '2026-01-05T15:00:00Z'), // last week so far, done
    row('completed', '2026-01-09T15:00:00Z'), // last week AFTER the same weekdays: calendar only
  ]
  it('counts the calendar by the whole week and outcomes by the week so far', () => {
    const s = computeApptStats(rows, W, { count: 3, capped: true })
    expect(s).toMatchObject({ thisWeek: 3, lastWeek: 2, done: 1, donePrev: 1, lost: 2, lostPrev: 0, needsFeedback: 3, needsFeedbackCapped: true })
  })
  it('keeps a failed feedback count as null', () => {
    expect(computeApptStats([], W, null).needsFeedback).toBeNull()
  })
})

describe('needs feedback cap', () => {
  it('the list slice is 100 and a capped count reads 100+', () => {
    expect(APPT_LIST_CAP).toBe(100)
    const t = appointmentTiles(computeApptStats([], W, { count: APPT_LIST_CAP, capped: true }), 'visit')
    expect(t.find((x) => x.label === 'Needs feedback')?.value).toBe('100+')
    const u = appointmentTiles(computeApptStats([], W, { count: 7, capped: false }), 'visit')
    expect(u.find((x) => x.label === 'Needs feedback')?.value).toBe('7')
  })
})

describe('needsFeedback', () => {
  const now = Date.parse('2026-01-14T17:00:00Z')
  it('only past, still-scheduled visits that take the feedback form', () => {
    expect(needsFeedback(row('scheduled', '2026-01-13T10:00:00Z'), now)).toBe(true)
    expect(needsFeedback(row('scheduled', '2026-01-15T10:00:00Z'), now)).toBe(false)
    expect(needsFeedback(row('completed', '2026-01-13T10:00:00Z'), now)).toBe(false)
    expect(needsFeedback(row('scheduled', '2026-01-13T10:00:00Z', 'insurance_call'), now)).toBe(false)
  })
})

describe('appointmentTiles', () => {
  it('four tiles, needs feedback first, in the company word', () => {
    const t = appointmentTiles({ thisWeek: 5, lastWeek: 4, done: 2, donePrev: 3, lost: 1, lostPrev: 0, needsFeedback: 2, needsFeedbackCapped: false }, 'Estimate visit')
    expect(t.map((x) => x.label)).toEqual(['Needs feedback', 'Estimate visits this week', 'Done this week', 'No-shows & cancelled'])
    expect(t.map((x) => x.hint)).toEqual(['no outcome logged', '4 last week', '3 last week', '0 last week'])
    expect(t[0].tone).toBe('warn')
  })
  it('shows dashes, never zeros, when nothing loaded', () => {
    const t = appointmentTiles(null, 'Inspection')
    expect(t.every((x) => x.value === null)).toBe(true)
  })
  it('marks a capped count with a plus', () => {
    const t = appointmentTiles({ thisWeek: 0, lastWeek: 0, done: 0, donePrev: 0, lost: 0, lostPrev: 0, needsFeedback: 500, needsFeedbackCapped: true }, 'Inspection')
    expect(t[0].value).toBe('500+')
  })
})

describe('apptViewFromParam', () => {
  it('maps known ids and ignores the rest', () => {
    expect(apptViewFromParam('week')).toBe('sys:week')
    expect(apptViewFromParam('toString')).toBeUndefined()
    expect(apptViewFromParam(null)).toBeUndefined()
  })
})

describe('dayHeading', () => {
  // 02:30 UTC on Dec 25 is still Christmas Eve evening in both US zones, but Christmas Day in London.
  const at = '2026-12-25T02:30:00Z'
  const now = new Date('2026-12-24T17:00:00Z')

  it("names the day on the company's own calendar", () => {
    expect(dayHeading(at, now, 'America/Chicago')).toBe('Today · Thu, Dec 24')
    expect(dayHeading(at, now, 'Europe/London')).toBe('Tomorrow · Fri, Dec 25')
    // 04:30 UTC: already the 25th in New York, still the 24th in Los Angeles.
    expect(dayHeading('2026-12-25T06:30:00Z', now, 'America/New_York')).toBe('Tomorrow · Fri, Dec 25')
    expect(dayHeading('2026-12-25T06:30:00Z', now, 'America/Los_Angeles')).toBe('Today · Thu, Dec 24')
  })

  it('keeps the right day across the March and November clock changes', () => {
    expect(dayHeading('2027-03-15T03:30:00Z', new Date('2027-03-14T12:00:00Z'), 'America/New_York')).toBe('Today · Sun, Mar 14')
    expect(dayHeading('2026-11-02T04:30:00Z', new Date('2026-11-01T12:00:00Z'), 'America/New_York')).toBe('Today · Sun, Nov 1')
  })

  it('adds the year only when it is not this one', () => {
    expect(dayHeading('2027-01-08T15:00:00Z', now, 'America/New_York')).toBe('Fri, Jan 8, 2027')
  })
})
