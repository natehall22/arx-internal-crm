/**
 * "Not ready — roll" (pure, client-safe). One tap pushes any scheduled work (a service visit or a trade work order) to the
 * crew's next working day, with an optional reason. The writes live in lib/work-order-roll.ts (which calls the EXISTING move
 * writers); the counter and the move log in lib/work-order-moves-db.ts.
 *
 * A roll lands on a working day: Mon–Fri (the one definition, `isWorkday` in lib/job-schedule.ts) and not a company holiday
 * (`companyHolidays`, lib/company-holidays.ts, the company's own list). There is no per-crew work week yet.
 * Holidays, the late-crew roll, "a later move counts" and the Undo rule all need the company's `lateRolls` switch
 * (lib/org-features.ts, off by default). `holidays` null = the switch is off: Mon–Fri only. Dates are bare 'YYYY-MM-DD' (org time zone) — date-only math,
 * so a daylight-saving change cannot shift a roll.
 */
import { companyHolidays, type CompanyHolidaySettings } from '@/lib/company-holidays'
import { nextWorkdayOnOrAfter } from '@/lib/job-schedule'
import { INSTALL_DAY_OPTIONS, calendarDaySpan, installDaysOrDefault, type InstallDays } from '@/lib/job-trades'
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

/** The first day on or after `ymd` that is neither a weekend nor a company holiday. */
function companyWorkdayOnOrAfter(ymd: string, holidays: CompanyHolidaySettings | null): string {
  let day = nextWorkdayOnOrAfter(ymd)
  if (!holidays) return day
  // Looked up a month ahead, so next year's New Year observed on 31 December is in the list too.
  while (companyHolidays(holidays, day, addDaysYmd(day, 31))[day]) day = nextWorkdayOnOrAfter(addDaysYmd(day, 1))
  return day
}

/** The nightly carry-over lands on the first working day on or after today (never tomorrow when today is a workday: it was due earlier). */
export function autoRollTargetDay(today: string, holidays: CompanyHolidaySettings | null): string {
  return companyWorkdayOnOrAfter(today, holidays)
}

/**
 * The nightly carry-over lands a JOB's crew on the next working day AFTER today — never today, so a sub is not surprised the same
 * morning (visits keep `autoRollTargetDay`).
 */
export function autoRollTradeTargetDay(today: string, holidays: CompanyHolidaySettings | null): string {
  return rollTargetDay(today, today, holidays)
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
export function rollTargetDay(scheduled: string, today: string, holidays: CompanyHolidaySettings | null): string {
  return companyWorkdayOnOrAfter(addDaysYmd(scheduled > today ? scheduled : today, 1), holidays)
}

/** "Rolled 3×" for the job page / crew row; null when never rolled. */
export function rolledLabel(count: number | null | undefined): string | null {
  const n = Math.max(0, Math.floor(Number(count) || 0))
  return n > 0 ? `Rolled ${n}×` : null
}

/**
 * THE rule for what a person's date change counts as (the Change window, a drag, the Move sheet, the AI: every move that is not a
 * Roll tap, a rain shift or the nightly run). Moving unfinished work LATER once its day has come, to today or after, is a roll;
 * changing a future day, moving it earlier, or correcting one past day to another is a plain move. Only job crews, only where
 * rolls are on, and never an Undo (`moveCountsAsRoll`, lib/install-schedule-assign.ts).
 */
export function personMoveKind(from: string, to: string, today: string): 'roll' | 'move' {
  return from <= today && to > from && to >= today ? 'roll' : 'move'
}

/** The roll filter of a list (work orders, Projects): one set of buckets. */
export const ROLLED_FILTER_OPTIONS = [
  { value: 'none', label: 'Never rolled' },
  { value: 'few', label: 'Rolled 1–2×' },
  { value: 'many', label: 'Rolled 3+×' },
]
export const rolledBucket = (count: number | null | undefined): 'none' | 'few' | 'many' => ((count ?? 0) >= 3 ? 'many' : (count ?? 0) > 0 ? 'few' : 'none')

export type MoveHistoryEntry = {
  /** The company's day the move was made. */
  day?: string
  /** The crew's trade, when the list covers a whole job. */
  trade?: string
  id: string
  /** One of the rolls "Rolled N×" adds up (not an Undone one). */
  counted?: boolean
  from: string | null
  to: string | null
  reason: RollReason | null
  kind: MoveKind
  by: string | null
  at: string
}

type CrewDays = { status: string; scheduled_date: string | null; install_days: unknown }

/**
 * May a person roll this trade work order now? Scheduled, with a day, and not a multi-day crew in the MIDDLE of its days (rolling
 * its start would move work already done). One whose last day has passed can be rolled, saying how many days are left.
 */
export function canRollTrade(t: CrewDays, today: string): boolean {
  if (t.status !== 'scheduled' || !t.scheduled_date) return false
  const midway = calendarDaySpan(t.install_days) > 1 && t.scheduled_date < today && !needsDaysLeft(t, today)
  return !midway
}

/** A crew of more than one day whose LAST day has passed: rolling its full length again is wrong, so a roll must say the days left. */
export function needsDaysLeft(t: { scheduled_date: string | null; install_days: unknown }, today: string): boolean {
  return !!t.scheduled_date && calendarDaySpan(t.install_days) > 1 && tradeLastDay({ scheduled_date: t.scheduled_date, install_days: t.install_days }) < today
}

/** The days-left answers: the scheduler's own lengths, never more than the crew was booked for. */
export function daysLeftOptions(installDays: unknown): InstallDays[] {
  return INSTALL_DAY_OPTIONS.filter((d) => d <= installDaysOrDefault(installDays))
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
