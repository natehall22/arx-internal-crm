import { formatInTimeZone } from 'date-fns-tz'

import type { StatTile } from '@/components/ui/stat-tiles'
import { ADJUSTER_MEETING_APPOINTMENT_TYPE } from '@/lib/adjuster-meeting'
import { addDaysYmd, ymdInZone } from '@/lib/service-plans'
import { inWindow, type TickerWindows } from '@/lib/ticker-windows'

/**
 * The Appointments ("Estimate visits" / "Inspections") ticker. ONE set of rules, read by the stats route (the numbers) and by the
 * list (so a tile and the view it opens always hold the same rows):
 *  - on the calendar = booked this whole week (Sun-Sat), anything but cancelled, against the whole week before
 *  - done / lost (no-show or cancelled) = week so far, against the same weekdays last week (never a half week against a whole one)
 *  - needs feedback = still "scheduled" in the past (nobody recorded how it went); a point in time, so no change line
 * Insurance calls and adjuster meetings never take the inspection feedback form, so they are never "needs feedback".
 */
export type ApptRow = { status: string; scheduled_for: string; appointment_type?: string | null }

/** How many rows one list slice holds (the list API's limit). The Needs feedback tile never claims more than the list can show: past this it reads "100+". */
export const APPT_LIST_CAP = 100

export const NO_FEEDBACK_TYPES = new Set(['insurance_call', ADJUSTER_MEETING_APPOINTMENT_TYPE])

/** The list's day heading, on the company's own calendar: "Today · Thu, Dec 24" (with the year when it isn't this one). */
export function dayHeading(iso: string, now: Date, zone: string): string {
  const at = new Date(iso)
  const day = ymdInZone(at, zone)
  const today = ymdInZone(now, zone)
  const near = day === today ? 'Today · ' : day === addDaysYmd(today, 1) ? 'Tomorrow · ' : day === addDaysYmd(today, -1) ? 'Yesterday · ' : ''
  return `${near}${formatInTimeZone(at, zone, day.slice(0, 4) === today.slice(0, 4) ? 'EEE, MMM d' : 'EEE, MMM d, yyyy')}`
}

export type ApptOutcome = 'done' | 'lost' | ''
export const outcomeOf = (status: string): ApptOutcome => (status === 'completed' ? 'done' : status === 'no_show' || status === 'cancelled' ? 'lost' : '')

/** Which tile window a row falls in: 'week' (booked this whole week, not cancelled) or 'sofar' (inside the week so far) — a row can be in both; the list asks one question at a time. */
export function inWeek(a: ApptRow, w: Pick<TickerWindows, 'weekStart' | 'weekEnd'>): boolean {
  return a.status !== 'cancelled' && inWindow(a.scheduled_for, w.weekStart, w.weekEnd)
}
export function inSoFar(a: ApptRow, w: Pick<TickerWindows, 'weekStart' | 'soFarEnd'>): boolean {
  return inWindow(a.scheduled_for, w.weekStart, w.soFarEnd)
}

export function needsFeedback(a: ApptRow, now: number): boolean {
  return a.status === 'scheduled' && Date.parse(a.scheduled_for) < now && !NO_FEEDBACK_TYPES.has(String(a.appointment_type))
}

export type ApptStats = {
  thisWeek: number
  lastWeek: number
  done: number
  donePrev: number
  lost: number
  lostPrev: number
  /** null = could not be counted. */
  needsFeedback: number | null
  needsFeedbackCapped: boolean
}

/** `windowRows` = every visible appointment booked from the start of last week to the end of this week. */
export function computeApptStats(windowRows: readonly ApptRow[], w: TickerWindows, feedback: { count: number; capped: boolean } | null): ApptStats {
  let thisWeek = 0, lastWeek = 0, done = 0, donePrev = 0, lost = 0, lostPrev = 0
  for (const a of windowRows) {
    if (a.status !== 'cancelled') {
      if (inWindow(a.scheduled_for, w.weekStart, w.weekEnd)) thisWeek++
      else if (inWindow(a.scheduled_for, w.prevWeekStart, w.weekStart)) lastWeek++
    }
    const o = outcomeOf(a.status)
    if (o === 'done') {
      if (inWindow(a.scheduled_for, w.weekStart, w.soFarEnd)) done++
      else if (inWindow(a.scheduled_for, w.prevWeekStart, w.prevSoFarEnd)) donePrev++
    } else if (o === 'lost') {
      if (inWindow(a.scheduled_for, w.weekStart, w.soFarEnd)) lost++
      else if (inWindow(a.scheduled_for, w.prevWeekStart, w.prevSoFarEnd)) lostPrev++
    }
  }
  return { thisWeek, lastWeek, done, donePrev, lost, lostPrev, needsFeedback: feedback ? feedback.count : null, needsFeedbackCapped: !!feedback?.capped }
}

/**
 * `visit` = the company's word for it ("Estimate visit" / "Inspection"). `stats` null = could not load: dashes, never zeros.
 * Needs feedback comes first: it is the one that asks for work. The tiles filter the list they sit on; "last week" is a line
 * of words, left out when `narrowed` (the numbers are then about the searched rows only).
 */
export function appointmentTiles(stats: ApptStats | null, visit: string, narrowed = false): StatTile[] {
  const n = (v: number | undefined) => (stats ? v ?? null : null)
  const before = (v: number | undefined) => (narrowed ? 'with your filters' : stats && v !== undefined ? `${v.toLocaleString('en-US')} last week` : undefined)
  return [
    { key: 'feedback', label: 'Needs feedback', value: stats && stats.needsFeedback !== null ? `${stats.needsFeedback.toLocaleString('en-US')}${stats.needsFeedbackCapped ? '+' : ''}` : null, hint: narrowed ? 'with your filters' : 'no outcome logged', tone: stats && (stats.needsFeedback ?? 0) > 0 ? 'warn' : undefined },
    { key: 'week', label: `${visit}s this week`, shortLabel: 'This week', value: n(stats?.thisWeek), hint: before(stats?.lastWeek) },
    { key: 'done', label: 'Done this week', value: n(stats?.done), hint: before(stats?.donePrev) },
    { key: 'lost', label: 'No-shows & cancelled', shortLabel: 'No-shows', value: n(stats?.lost), hint: before(stats?.lostPrev) },
  ]
}

/** The list views a tile opens (?view=): only these ids; anything else is ignored. */
export const APPT_VIEW_PARAM = { week: 'sys:week', needs_feedback: 'sys:needs_feedback', done: 'sys:done_week', lost: 'sys:lost_week', upcoming: 'sys:upcoming', past: 'sys:past', all: 'sys:all' } as const
export function apptViewFromParam(v: string | null | undefined): string | undefined {
  return v && Object.prototype.hasOwnProperty.call(APPT_VIEW_PARAM, v) ? APPT_VIEW_PARAM[v as keyof typeof APPT_VIEW_PARAM] : undefined
}
