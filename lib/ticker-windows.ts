import { addDays } from 'date-fns'
import { fromZonedTime, toZonedTime } from 'date-fns-tz'

import { getDateRangeForTimeFrame, getPreviousEqualWeekRange } from '@/lib/date-ranges'
import { addDaysYmd, daysBetweenYmd, ymdInZone } from '@/lib/service-plans'

/**
 * The windows every ticker row (components/ui/stat-tiles.tsx) counts over, in ONE place, on the company's calendar:
 *  - week so far  = Sunday 00:00 .. the end of today   (the same window Today's tiles use)
 *  - last week so far = the same wall-clock window one week earlier (`getPreviousEqualWeekRange`)
 *  - this whole week  = Sunday 00:00 .. next Sunday 00:00, and the whole week before it
 * Whole-week windows are for counts of things BOOKED for the week (they include days still to come); the so-far windows are for
 * things that already happened (done, no-show, sent), so mid-week the number is never compared with a finished week.
 * Instants are ISO strings (sent to the browser as-is; the browser never works out a business day from its own clock).
 */
export type TickerWindows = {
  weekStart: string
  /** End of today: the "so far" end. */
  soFarEnd: string
  /** Next Sunday 00:00: the end of the whole week. */
  weekEnd: string
  prevWeekStart: string
  /** The same weekday-end one week earlier. */
  prevSoFarEnd: string
}

export function tickerWindows(timezone: string): TickerWindows {
  const cur = getDateRangeForTimeFrame('week', timezone)
  const prev = getPreviousEqualWeekRange(timezone)
  const weekEnd = fromZonedTime(addDays(toZonedTime(cur.start, timezone), 7), timezone)
  return {
    weekStart: cur.start.toISOString(),
    soFarEnd: cur.end.toISOString(),
    weekEnd: weekEnd.toISOString(),
    prevWeekStart: prev.start.toISOString(),
    prevSoFarEnd: prev.end.toISOString(),
  }
}

/** True when `iso` falls in [start, end). A missing / unreadable time is never inside a window. */
export function inWindow(iso: string | null | undefined, start: string, end: string): boolean {
  if (!iso) return false
  const t = Date.parse(iso)
  return Number.isFinite(t) && t >= Date.parse(start) && t < Date.parse(end)
}

/**
 * Month-so-far windows for lists keyed by a calendar DAY (a sale date), as bare YYYY-MM-DD on the company calendar:
 * this month from the 1st through today, against the same number of days into last month (never past its last day).
 */
export type TickerMonthDays = { monthStart: string; today: string; prevStart: string; prevEnd: string }

export function tickerMonthDays(timezone: string, now: Date = new Date()): TickerMonthDays {
  const today = ymdInZone(now, timezone)
  const [y, m, d] = today.split('-').map(Number)
  const two = (n: number) => String(n).padStart(2, '0')
  const monthStart = `${y}-${two(m)}-01`
  const prevStart = m === 1 ? `${y - 1}-12-01` : `${y}-${two(m - 1)}-01`
  const prevLength = daysBetweenYmd(prevStart, monthStart)
  return { monthStart, today, prevStart, prevEnd: addDaysYmd(prevStart, Math.min(d, prevLength) - 1) }
}
