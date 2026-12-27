/**
 * "Up or down?": the earlier period a report's total is compared with. Only the DATES are worked out here; the number comes from
 * the same runner (runReport with `bounds`) under the same viewer, filters and permissions.
 */
import { dayText, rangeText } from '@/components/reports/format'
import { addMonthsYmd } from '@/lib/checkups-settings'
import { addDaysYmd, ymdInZone } from '@/lib/payroll-week-schedule'
import { DATASETS } from '@/lib/reporting/catalog'
import type { ReportSpec } from '@/lib/reporting/report-spec'

export type EarlierPeriod = {
  bounds: { start: string; end: string }
  /** The earlier calendar days, for the words beside the number. */
  from: string
  to: string
  /** How people say that period: "Aug", "Q2", "2025", "prior 30 days", or the days ("Nov 1 to 26"). */
  name: string
}

/** What is owed or how old it is TODAY: an earlier date range would not say what was owed back then. */
const AS_OF_COLUMNS = new Set(['balance_due', 'days_since_sale', 'days_overdue', 'carrier_outstanding', 'homeowner_outstanding', 'days_in_stage'])

/**
 * These views date a row by a plain calendar day too (the catalog does not flag them, and the dashboard reads that flag): without
 * the day rule, the day "n days ago" would be counted in both periods.
 */
const PLAIN_DATE = new Set(['jobs', 'payments', 'invoices', 'job_costs', 'payroll_lines'])

/** Money still coming in or still being costed on a job: an older job has had longer, so the two periods are not alike. */
const STILL_MOVING = new Set(['collected', 'profit_before_commission', 'profit_so_far', 'cost_total'])

const daysFrom = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000)

/** null = nothing to compare with (all time, a balance as it stands today, a list, a rate or an average). */
export function earlierPeriod(spec: ReportSpec, now = new Date()): EarlierPeriod | null {
  if (spec.mode !== 'summary' || (spec.metric.kind !== 'sum' && spec.metric.kind !== 'count')) return null
  if (spec.groupBy === 'aging_bucket') return null
  if (spec.metric.kind === 'sum' && AS_OF_COLUMNS.has(spec.metric.column)) return null
  if (spec.filters.some((f) => AS_OF_COLUMNS.has(f.column))) return null

  if (spec.dataset === 'jobs' && spec.metric.kind === 'sum' && STILL_MOVING.has(spec.metric.column)) return null

  const isDay = !!DATASETS[spec.dataset].dateColumnIsDay || PLAIN_DATE.has(spec.dataset)
  const today = ymdInZone(now, 'UTC')
  const days = (from: string, to: string, name = rangeText(from, to, now)): EarlierPeriod => ({
    bounds: isDay ? { start: from, end: to } : { start: `${from}T00:00:00.000Z`, end: `${to}T23:59:59.999Z` },
    from,
    to,
    name,
  })
  /** "Aug", "Q2" or "2025", with the year only when it is not this one. */
  const calendar = (from: string, months: number) => {
    const year = from.slice(0, 4)
    if (months === 12) return year
    const word = months === 3 ? `Q${(Number(from.slice(5, 7)) + 2) / 3}` : dayText(from).split(' ')[0]
    return year === today.slice(0, 4) ? word : `${word} ${year}`
  }

  const { preset, start, end } = spec.date
  if (preset === '7d' || preset === '30d' || preset === '90d') {
    const n = Number(preset.slice(0, -1))
    // A day-dated view reads today and the n days before it (n + 1 days); a timestamped one reads the last n x 24 hours.
    if (isDay) return days(addDaysYmd(today, -2 * n - 1), addDaysYmd(today, -n - 1), `prior ${n} days`)
    const at = (back: number) => new Date(now.getTime() - back * 86400000)
    const last = new Date(at(n).getTime() - 1)
    return { bounds: { start: at(2 * n).toISOString(), end: last.toISOString() }, from: ymdInZone(at(2 * n), 'UTC'), to: ymdInZone(last, 'UTC'), name: `prior ${n} days` }
  }
  if (preset === 'ytd') {
    const year = Number(today.slice(0, 4))
    return days(`${year - 1}-01-01`, addMonthsYmd(today, -12), today.endsWith('-12-31') ? String(year - 1) : undefined)
  }
  if (preset !== 'custom' || !start || start > today) return null
  // A period still running is compared over the days it has had so far.
  const to = !end || end > today ? today : end
  // A calendar month, quarter or year: the whole one before it; while still running, the same days of the one before
  // (addMonthsYmd stops at a shorter month's last day).
  for (const months of [1, 3, 12]) {
    if (!start.endsWith('-01') || (Number(start.slice(5, 7)) - 1) % months !== 0 || end !== addDaysYmd(addMonthsYmd(start, months), -1)) continue
    const before = addMonthsYmd(start, -months)
    return to === end ? days(before, addDaysYmd(start, -1), calendar(before, months)) : days(before, addMonthsYmd(to, -months))
  }
  // One week: the same weekdays of the week before.
  if (end && daysFrom(start, end) === 6) return days(addDaysYmd(start, -7), addDaysYmd(to, -7))
  const length = daysFrom(start, to) + 1
  return days(addDaysYmd(start, -length), addDaysYmd(start, -1))
}
