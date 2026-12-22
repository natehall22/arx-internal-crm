/**
 * The ONE set of date ranges Today's panels offer (2026-12-22): Today, Week (the company's Sunday–Saturday, like every dashboard
 * week), Month, Quarter (calendar) and Year (calendar). Financial performance offers Week…Year, the Operations pulse Today…Year.
 * Days are the company's calendar days (bare YYYY-MM-DD from `ymdInZone`), so a clock change cannot move a day. Pure, client-safe.
 */
import { addDaysYmd } from '@/lib/service-plans'

export const TODAY_RANGES = ['today', 'week', 'month', 'quarter', 'year'] as const
export type TodayRange = (typeof TODAY_RANGES)[number]
export const TODAY_RANGE_LABEL: Record<TodayRange, string> = { today: 'Today', week: 'Week', month: 'Month', quarter: 'Quarter', year: 'Year' }
export const isTodayRange = (v: unknown): v is TodayRange => typeof v === 'string' && (TODAY_RANGES as readonly string[]).includes(v)

export type DaySpan = { start: string; end: string }

/** Days in a 'YYYY-MM' month. */
export const daysInMonth = (ym: string): number => Number(addDaysYmd(`${addDaysYmd(`${ym}-28`, 4).slice(0, 7)}-01`, -1).slice(8, 10))
const monthEnd = (ym: string) => `${ym}-${String(daysInMonth(ym)).padStart(2, '0')}`

/** The span of `range` holding company day `today` (inclusive). */
export function rangeSpan(range: TodayRange, today: string): DaySpan {
  const y = today.slice(0, 4)
  if (range === 'today') return { start: today, end: today }
  if (range === 'week') {
    const start = addDaysYmd(today, -new Date(`${today}T00:00:00Z`).getUTCDay())
    return { start, end: addDaysYmd(start, 6) }
  }
  if (range === 'month') return { start: `${today.slice(0, 7)}-01`, end: monthEnd(today.slice(0, 7)) }
  if (range === 'quarter') {
    const q = Math.floor((Number(today.slice(5, 7)) - 1) / 3)
    return { start: `${y}-${String(q * 3 + 1).padStart(2, '0')}-01`, end: monthEnd(`${y}-${String(q * 3 + 3).padStart(2, '0')}`) }
  }
  return { start: `${y}-01-01`, end: `${y}-12-31` }
}

/** The smallest span covering every one of `spans`. */
export function unionSpan(spans: readonly DaySpan[]): DaySpan {
  return { start: spans.reduce((a, s) => (s.start < a ? s.start : a), spans[0].start), end: spans.reduce((a, s) => (s.end > a ? s.end : a), spans[0].end) }
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayLabel = (ymd: string) => `${MON[Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8, 10))}`
/** "Dec 1 – Dec 31"; one day = "Dec 22". */
export function spanLabel(span: DaySpan): string {
  return span.start === span.end ? dayLabel(span.start) : `${dayLabel(span.start)} – ${dayLabel(span.end)}`
}
