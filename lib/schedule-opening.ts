/**
 * Which week Week and Visits open on (docs/rules/scheduling.md "The week a schedule opens on"). Both ask these functions, so the two
 * agree. Client-safe and calendar days only: `today` is the company's day, already worked out in its time zone.
 */
import { cardsByDay, hoursOnDay, weekStartOf } from '@/lib/dispatch-week'
import { calendarDaySpan } from '@/lib/job-trades'
import type { ScheduleData } from '@/lib/schedule-load'
import { addDaysYmd } from '@/lib/service-plans'

/** The parameters by which a link points at a place of its own: a day, a week, a list, an open record or a marked row. */
const PLACE_PARAMS = ['day', 'week', 'from', 'focus', 'open', 'at'] as const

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

/** A YYYY-MM-DD parameter, or null. */
export const ymdParam = (v: string | null | undefined): string | null => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) ? v : null)

/** The day the address asks Week for: a week the person moved to (`week`, "this" = whichever is current), else a link's `day`. */
export function addressedDay(params: { get: (name: string) => string | null } | null | undefined, today: string): string | null {
  if (params?.get('week') === 'this') return today
  return ymdParam(params?.get('week')) ?? ymdParam(params?.get('day'))
}

/**
 * The address after the person moves to another week by hand, so that reload and Back return to it. An address is opened on later
 * days, so it never saves a date to mean "now": the current week has none, or `week=this` on its last day (where an address with
 * nothing would open the coming week). `day` and `from` belong to links, and are dropped: tapping the same link again is then a move.
 */
export function weekSearch(search: string, start: string, today: string, weekStartDay: number): string {
  const q = new URLSearchParams(search)
  // A tile's address without a view is a Visits address; it stays one once its date is gone.
  if ((q.get('from') || q.get('focus')) && !q.get('view')) q.set('view', 'visits')
  // A marked row belongs to the week it was on.
  for (const name of ['day', 'week', 'from', 'at', 'fix', 'why']) q.delete(name)
  if (start !== weekStartOf(today, weekStartDay)) q.set('week', start)
  else if (isWeeksLastDay(today, weekStartDay)) q.set('week', 'this')
  return q.toString()
}
