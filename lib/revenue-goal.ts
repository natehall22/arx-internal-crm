/**
 * The company's sold goal for a month, quarter or year: the ONE rule, read by Reports -> Forecast and Settings -> Goals. Pure.
 *
 * ONE store: `org_monthly_goals`, one row a month (it also holds the door, set, sit and sales targets). The numbers saved on the old
 * Forecast page (`orgs.settings.revenue_goals`) are still read where a month has no row, and never written again. A quarter or a year
 * is its months added up, unless some month has no goal of its own and an older quarter / year number was saved.
 */
import { addGoalMonths } from '@/lib/goals-period'
import { addDaysYmd } from '@/lib/payroll-week-schedule'

export type PeriodKey = 'month' | 'quarter' | 'year'
export type SavedGoals = Partial<Record<PeriodKey, unknown>>
/** Where a goal comes from: that month's own row, the older number, or months added up. */
export type Goal = { dollars: number; from: 'month' | 'saved' | 'added_up'; /** Added up with the older monthly number standing in for months that have none. */ filled?: number } | null

export const readSavedGoals = (settings: unknown): SavedGoals => ((settings as { revenue_goals?: SavedGoals } | null | undefined)?.revenue_goals ?? {})
export const goalDollars = (v: unknown): number | null => (v !== null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null)

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const monthName = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`
export const lastDayOf = (month: string) => addDaysYmd(`${addGoalMonths(month, 1)}-01`, -1)

export type PeriodSpan = { start: string; end: string; label: string; months: string[] }
export function periodSpan(period: PeriodKey, today: string): PeriodSpan {
  const y = today.slice(0, 4)
  const m = Number(today.slice(5, 7))
  const first = period === 'month' ? m : period === 'year' ? 1 : Math.floor((m - 1) / 3) * 3 + 1
  const count = period === 'month' ? 1 : period === 'quarter' ? 3 : 12
  const months = Array.from({ length: count }, (_, i) => `${y}-${String(first + i).padStart(2, '0')}`)
  return { start: `${months[0]}-01`, end: lastDayOf(months[count - 1]), months, label: period === 'month' ? monthName(months[0]) : period === 'year' ? y : `Q${(first + 2) / 3} ${y}` }
}

export function goalFor(period: PeriodKey, months: readonly string[], byMonth: ReadonlyMap<string, number>, saved: SavedGoals): Goal {
  const standing = goalDollars(saved.month)
  if (period === 'month') {
    const own = byMonth.get(months[0])
    return own ? { dollars: own, from: 'month' } : standing === null ? null : { dollars: standing, from: 'saved' }
  }
  const older = goalDollars(saved[period])
  if (older !== null && !months.every((m) => byMonth.has(m))) return { dollars: older, from: 'saved' }
  const each = months.map((m) => byMonth.get(m) ?? standing)
  return each.some((v) => v === null) ? null : { dollars: each.reduce<number>((t, v) => t + (v ?? 0), 0), from: 'added_up', ...(standing !== null && !months.every((m) => byMonth.has(m)) ? { filled: standing } : {}) }
}
