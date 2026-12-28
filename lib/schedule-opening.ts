/**
 * Which week Week and Visits open on (docs/rules/scheduling.md "The week a schedule opens on"). Both ask these functions, so the two
 * agree. Client-safe and calendar days only: `today` is the company's day, already worked out in its time zone.
 */
import { cardsByDay, hoursOnDay, weekStartOf } from '@/lib/dispatch-week'
import { calendarDaySpan } from '@/lib/job-trades'
import type { ScheduleData } from '@/lib/schedule-load'
import { addDaysYmd } from '@/lib/service-plans'

/** The parameters by which a link points at a place of its own: a day, a week, a list, an open record or a marked row. */
const PLACE_PARAMS = ['day', 'from', 'focus', 'open', 'at'] as const

export function linkNamesItsPlace(params: { get: (name: string) => string | null } | null | undefined): boolean {
  return Boolean(params && PLACE_PARAMS.some((p) => params.get(p)))
}

/** Today is the last day of the company's week, so the week may be opened on the coming one (the only time there is a read to do). */
export const isWeeksLastDay = (today: string, weekStartDay: number): boolean => today === addDaysYmd(weekStartOf(today, weekStartDay), 6)

/**
 * The first day of the coming week, when this week is over: today is its last day and nobody is working. `data` is the read of the
 * week holding today. Null = stay: someone is working, or the read could not show that nobody is (visits missing or cut off).
 */
export function comingWeekStart(today: string, weekStartDay: number, data: ScheduleData, dayHours?: number): string | null {
  if (!isWeeksLastDay(today, weekStartDay) || data.visitsFailed || data.moreVisits) return null
  const cards = Array.from(cardsByDay({ days: [today], today, scheduled: data.scheduled, visits: data.visits, tradeLabel: (s) => s, dayHours }).values()).flat()
  const working = cards.some((c) => c.start !== null && today >= c.start && today < addDaysYmd(c.start, c.kind === 'trade' ? calendarDaySpan(c.installDays) : 1) && hoursOnDay(c, today, dayHours) !== 0)
  return working ? null : addDaysYmd(weekStartOf(today, weekStartDay), 7)
}

/**
 * The address of the week on screen, so that reload and Back return to it. The week holding today is named by today (a phone opens
 * there). A tile's list (`focus`) keeps naming its week with `from`.
 */
export function weekSearch(search: string, start: string, today: string): string {
  const q = new URLSearchParams(search)
  if (q.get('focus')) {
    q.set('from', start)
    q.delete('day')
  } else {
    q.delete('from')
    q.set('day', today >= start && today <= addDaysYmd(start, 6) ? today : start)
  }
  // A marked row belongs to the week it was on.
  q.delete('at')
  q.delete('fix')
  q.delete('why')
  return q.toString()
}
