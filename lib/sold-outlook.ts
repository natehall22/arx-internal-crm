/**
 * Where a period is likely to finish, from what the company has SOLD before. Pure and client-safe; the ONE projection of sold
 * dollars (Reports -> Forecast and Settings -> Goals both read it).
 *
 * The rule: sold so far + the rest of the period at the pace of the last 90 days, with a range = what 8 of 10 past stretches of
 * that many days brought in. In the last week of a period the middle past stretch is used in place of the pace: over a few days
 * most stretches bring nothing and one big sale would set the average.
 *
 * Why not the door -> set -> sit -> sale engine (lib/goals-forecast.ts): it was tested against every month of 2026 for the original company, as if
 * it were the 10th and the 20th. Its misses were about the same size and nearly always too LOW, because it sees neither signed
 * change orders nor sales that never had an inspection logged. The rates it learns are still what "what would it take" is built on.
 *
 * Days are company calendar days (YYYY-MM-DD), so a clock change cannot move a sale.
 */
import { addDaysYmd, daysBetweenYmd } from '@/lib/payroll-week-schedule'

/** One `rpt_sales` row. `sale` = false for a signed change order: it adds dollars, never a sale. */
export type SoldRow = { day: string; amount: number; sale: boolean }

export const PACE_DAYS = 90
/** Fewer days of sales than this, or fewer sales, and there is no guess at all. */
export const MIN_HISTORY_DAYS = 60
export const MIN_SALES = 5
/** Past stretches (start days) a range must rest on. */
const MIN_STRETCHES = 30
const MAX_HISTORY_DAYS = 730
const LAST_DAYS = 7

export type SoldOutlook = {
  soFar: number
  /** Whole days after today. 0 = today is the last one. */
  daysLeft: number
  /** null = not enough past to say. */
  likely: number | null
  low: number | null
  high: number | null
  /** The most any past stretch of this many days brought in. */
  bestStretch: number | null
  /** Sold a day over the last 90 days (or since the first sale). */
  pacePerDay: number
  paceDays: number
  why: 'few_sales' | 'short_history' | 'too_far' | null
}

const at = (sorted: number[], share: number) => {
  const i = (sorted.length - 1) * share
  const lo = Math.floor(i)
  return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo)
}

/** Totals of every past stretch of `len` days inside [from, to], smallest first. */
function stretches(byDay: Map<string, number>, from: string, to: string, len: number): number[] {
  const days = daysBetweenYmd(from, to) + 1
  if (len < 1 || days < len) return []
  const sums = [0]
  for (let i = 0; i < days; i++) sums.push(sums[i] + (byDay.get(addDaysYmd(from, i)) ?? 0))
  const out: number[] = []
  for (let i = len; i <= days; i++) out.push(sums[i] - sums[i - len])
  return out.sort((a, b) => a - b)
}

/** `dayDone` = today is over (the look-back test stands at the end of a day); live, the rest of today still counts as time left. */
export function soldOutlook(rows: readonly SoldRow[], p: { start: string; end: string; today: string; dayDone?: boolean }): SoldOutlook {
  const known = rows.filter((r) => r.day <= p.today)
  const soFar = known.reduce((t, r) => (r.day >= p.start && r.day <= p.end ? t + r.amount : t), 0)
  const daysLeft = Math.max(0, daysBetweenYmd(p.today, p.end))
  const first = known.reduce<string | null>((m, r) => (m === null || r.day < m ? r.day : m), null)
  const oldest = addDaysYmd(p.today, 1 - MAX_HISTORY_DAYS)
  const from = first && first > oldest ? first : oldest
  const history = first ? daysBetweenYmd(from, p.today) + 1 : 0
  const byDay = new Map<string, number>()
  for (const r of known) if (r.day >= from) byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.amount)

  const paceDays = Math.min(PACE_DAYS, Math.max(1, history))
  const paceFrom = addDaysYmd(p.today, 1 - paceDays)
  const pacePerDay = Array.from(byDay).reduce((t, [d, v]) => (d >= paceFrom ? t + v : t), 0) / paceDays
  const base = { soFar, daysLeft, pacePerDay, paceDays }
  const none = (why: SoldOutlook['why'], bestStretch: number | null = null): SoldOutlook => ({ ...base, likely: null, low: null, high: null, bestStretch, why })

  const left = p.today > p.end ? 0 : daysLeft + (p.dayDone ? 0 : 1)
  if (left === 0) return { ...base, likely: soFar, low: soFar, high: soFar, bestStretch: 0, why: null }
  const past = history ? stretches(byDay, from, p.today, left) : []
  const best = past.length ? past[past.length - 1] : null
  if (known.filter((r) => r.sale && r.day >= from).length < MIN_SALES) return none('few_sales', best)
  if (history < MIN_HISTORY_DAYS) return none('short_history', best)
  if (past.length < MIN_STRETCHES) return none('too_far', best)
  const low = at(past, 0.1)
  const high = at(past, 0.9)
  const add = left <= LAST_DAYS ? at(past, 0.5) : pacePerDay * left
  return { ...base, likely: soFar + Math.min(high, Math.max(low, add)), low: soFar + low, high: soFar + high, bestStretch: best, why: null }
}

export type LookBack = { day: number; months: number; averageMiss: number; insideRange: number }

/** The same rule run on the company's own finished months as if it were the `day`th: how far off it was. */
export function lookBack(rows: readonly SoldRow[], today: string, day: number): LookBack | null {
  const misses: number[] = []
  let inside = 0
  const first = rows.reduce<string | null>((m, r) => (m === null || r.day < m ? r.day : m), null)
  if (!first) return null
  let end = addDaysYmd(`${today.slice(0, 7)}-01`, -1)
  for (let i = 0; i < 12 && end > first; i++, end = addDaysYmd(`${end.slice(0, 7)}-01`, -1)) {
    const month = end.slice(0, 7)
    const o = soldOutlook(rows, { start: `${month}-01`, end, today: `${month}-${String(day).padStart(2, '0')}`, dayDone: true })
    if (o.likely === null || o.low === null || o.high === null) continue
    const finish = rows.reduce((t, r) => (r.day.slice(0, 7) === month ? t + r.amount : t), 0)
    misses.push(Math.abs(o.likely - finish))
    if (finish >= Math.floor(o.low) && finish <= Math.ceil(o.high)) inside++
  }
  return misses.length ? { day, months: misses.length, averageMiss: misses.reduce((a, b) => a + b, 0) / misses.length, insideRange: inside } : null
}
