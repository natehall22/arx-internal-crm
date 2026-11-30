/**
 * "Not ready — roll" (pure, client-safe). One tap pushes any scheduled work (a service visit or a trade work order) to the
 * crew's next working day, with an optional reason. The writes live in lib/work-order-roll.ts (which calls the EXISTING move
 * writers); the counter and the move log in lib/work-order-moves-db.ts.
 *
 * Working days are Mon–Fri (the one definition, `isWorkday` in lib/job-schedule.ts). The company has no holiday list or
 * per-crew work week yet, so a holiday counts as a working day. Dates are bare 'YYYY-MM-DD' (org time zone) — date-only math,
 * so a daylight-saving change cannot shift a roll.
 */
import { addWorkdays, isWorkday, nextWorkdayOnOrAfter } from '@/lib/job-schedule'
import { calendarDaySpan } from '@/lib/job-trades'
import { addDaysYmd } from '@/lib/service-plans'

export const ROLL_REASONS = ['site_not_ready', 'weather', 'builder_asked', 'other'] as const
export type RollReason = (typeof ROLL_REASONS)[number]

export const ROLL_REASON_LABELS: Record<RollReason, string> = {
  site_not_ready: 'Site not ready',
  weather: 'Weather',
  builder_asked: 'Builder asked',
  other: 'Other',
}

/**
 * 'roll' = the one-tap button, 'shift' = the bulk rain move, 'move' = any other date change, 'auto_roll' = the nightly carry-over
 * of unstarted work (lib/schedule-nightly-db.ts). Only 'roll' is counted as "Rolled N×" (a builder "not ready" roll); 'auto_roll'
 * is logged and shown in the move history, never counted.
 */
export type MoveKind = 'roll' | 'shift' | 'move' | 'auto_roll'

/** The moves "Rolled N×" counts. The ONE place that says so (loadWorkOrderRollCounts filters on it). */
export const COUNTED_ROLL_KIND: MoveKind = 'roll'

/** The nightly carry-over lands on the first working day on or after today (never tomorrow when today is a workday: it was due earlier). */
export function autoRollTargetDay(today: string): string {
  return nextWorkdayOnOrAfter(today)
}

/**
 * The nightly carry-over lands a JOB's crew on the next working day AFTER today — never today, so a sub is not surprised the same
 * morning (visits keep `autoRollTargetDay`).
 */
export function autoRollTradeTargetDay(today: string): string {
  return rollTargetDay(today, today)
}

/** Job states whose crew work the nightly run may move (an allow-list: complete, collected, cancelled, on hold and anything new never move). */
export const AUTO_ROLL_JOB_STATUSES = ['sold', 'materials', 'scheduled', 'in_progress'] as const
export function jobAllowsAutoRoll(job: { status: string | null; cancelled_at?: string | null }): boolean {
  return !job.cancelled_at && (AUTO_ROLL_JOB_STATUSES as readonly string[]).includes(job.status ?? '')
}

/**
 * Auto-roll moves a piece of work AT MOST ONCE until a person acts on it: an 'auto_roll' move with no later person move means
 * "already carried over once" — it stays put and is listed for the office ("mark done or move it").
 */
export function autoRollSpent(autoAt: string | null | undefined, personAt: string | null | undefined): boolean {
  return !!autoAt && !(personAt && personAt > autoAt)
}

export function isRollReason(v: unknown): v is RollReason {
  return typeof v === 'string' && (ROLL_REASONS as readonly string[]).includes(v)
}

/** A request body's reason: absent / empty = none, a known key = that, anything else = an error. */
export function parseRollReason(v: unknown): RollReason | null | { error: string } {
  if (v === undefined || v === null || v === '') return null
  return isRollReason(v) ? v : { error: 'Pick one of the reasons' }
}

/**
 * The day a roll lands on: the next working day AFTER the later of the scheduled day and today (work still sitting on a day
 * that already passed rolls forward from today, never into the past).
 */
export function rollTargetDay(scheduled: string, today: string): string {
  const base = scheduled > today ? scheduled : today
  // A workday rolls to the next workday; a weekend day to the coming Monday.
  return isWorkday(base) ? addWorkdays(base, 1) : nextWorkdayOnOrAfter(base)
}

/** "Rolled 3×" for the job page / crew row; null when never rolled. */
export function rolledLabel(count: number | null | undefined): string | null {
  const n = Math.max(0, Math.floor(Number(count) || 0))
  return n > 0 ? `Rolled ${n}×` : null
}

export type MoveHistoryEntry = {
  id: string
  from: string | null
  to: string | null
  reason: RollReason | null
  kind: MoveKind
  by: string | null
  at: string
}

/**
 * May this trade work order be rolled now? Scheduled, with a day, and not a multi-day crew already past its first day
 * (rolling the START of a crew that is on day 2+ would move work already done).
 */
export function canRollTrade(t: { status: string; scheduled_date: string | null; install_days: unknown }, today: string): boolean {
  if (t.status !== 'scheduled' || !t.scheduled_date) return false
  return !(calendarDaySpan(t.install_days) > 1 && t.scheduled_date < today)
}

/** The last calendar day a trade work order is booked on (a 1½ / 2 day crew spans two consecutive dates; the invite does the same). */
export function tradeLastDay(t: { scheduled_date: string; install_days: unknown }): string {
  return addDaysYmd(t.scheduled_date, calendarDaySpan(t.install_days) - 1)
}

/**
 * May the NIGHTLY carry-over move this trade? Scheduled, with a day, and its LAST day has passed (so a multi-day crew is never
 * moved in the middle of its work). The length is kept by the writer.
 */
export function canAutoRollTrade(t: { status: string; scheduled_date: string | null; install_days: unknown }, today: string): boolean {
  if (t.status !== 'scheduled' || !t.scheduled_date) return false
  return tradeLastDay({ scheduled_date: t.scheduled_date, install_days: t.install_days }) < today
}
