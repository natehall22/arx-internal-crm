/**
 * "Up or down?": the earlier period a report's total is compared with. Only the DATES are worked out here; the number comes from
 * the same runner (runReport with `bounds`) under the same viewer, filters and permissions.
 */
import { addMonthsYmd } from '@/lib/checkups-settings'
import { addDaysYmd, ymdInZone } from '@/lib/payroll-week-schedule'
import { DATASETS } from '@/lib/reporting/catalog'
import type { ReportSpec } from '@/lib/reporting/report-spec'

export type EarlierPeriod = {
  bounds: { start: string; end: string }
  /** The earlier calendar days, for the words beside the number. */
  from: string
  to: string
}

/** What is owed or how old it is TODAY: an earlier date range would not say what was owed back then. */
const AS_OF_COLUMNS = new Set(['balance_due', 'days_since_sale', 'days_overdue', 'carrier_outstanding', 'homeowner_outstanding', 'days_in_stage'])

const daysFrom = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000)

/** null = nothing to compare with (all time, a balance as it stands today, a list, a rate or an average). */
export function earlierPeriod(spec: ReportSpec, now = new Date()): EarlierPeriod | null {
  if (spec.mode !== 'summary' || (spec.metric.kind !== 'sum' && spec.metric.kind !== 'count')) return null
  if (spec.groupBy === 'aging_bucket') return null
  if (spec.metric.kind === 'sum' && AS_OF_COLUMNS.has(spec.metric.column)) return null
  if (spec.filters.some((f) => AS_OF_COLUMNS.has(f.column))) return null

  const isDay = !!DATASETS[spec.dataset].dateColumnIsDay
  const today = ymdInZone(now, 'UTC')
  const days = (from: string, to: string): EarlierPeriod => ({
    bounds: isDay ? { start: from, end: to } : { start: `${from}T00:00:00.000Z`, end: `${to}T23:59:59.999Z` },
    from,
    to,
  })

  const { preset, start, end } = spec.date
  if (preset === '7d' || preset === '30d' || preset === '90d') {
    const n = Number(preset.slice(0, -1))
    // A day-dated view reads today and the n days before it (n + 1 days); a timestamped one reads the last n x 24 hours.
    if (isDay) return days(addDaysYmd(today, -2 * n - 1), addDaysYmd(today, -n - 1))
    const at = (back: number) => new Date(now.getTime() - back * 86400000)
    const last = new Date(at(n).getTime() - 1)
    return { bounds: { start: at(2 * n).toISOString(), end: last.toISOString() }, from: ymdInZone(at(2 * n), 'UTC'), to: ymdInZone(last, 'UTC') }
  }
  if (preset === 'ytd') {
    const year = Number(today.slice(0, 4))
    return days(`${year - 1}-01-01`, addMonthsYmd(today, -12))
  }
  if (preset !== 'custom' || !start || start > today) return null
  // A period still running is compared over the days it has had so far.
  const to = !end || end > today ? today : end
  const monthEnd = addDaysYmd(addMonthsYmd(`${start.slice(0, 7)}-01`, 1), -1)
  // One calendar month (whole or running): the same days of the month before.
  if (start.endsWith('-01') && end === monthEnd) return days(addMonthsYmd(start, -1), addMonthsYmd(to, -1))
  // One week: the same weekdays of the week before.
  if (end && daysFrom(start, end) === 6) return days(addDaysYmd(start, -7), addDaysYmd(to, -7))
  const length = daysFrom(start, to) + 1
  return days(addDaysYmd(start, -length), addDaysYmd(start, -1))
}
