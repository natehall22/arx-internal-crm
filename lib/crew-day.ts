/**
 * "Crew day (hours)": how long one crew's working day is, per company (`orgs.settings.scheduling.crewDayHours`, default 8). Pure.
 * Used ONLY for the Schedule's planned / free / over figures (Day, Week, Month): a booking's `install_days` stays a share of this day.
 * Calendar events, pay and billing never read it. Written by PUT /api/admin/crew-day (owners).
 */
import { HALF_DAY_HOURS } from '@/lib/job-trades'

export const DEFAULT_CREW_DAY_HOURS = HALF_DAY_HOURS * 2

/** A usable value (1–24, to the half hour), else null. */
export function parseCrewDayHours(v: unknown): number | null {
  return typeof v === 'number' && v >= 1 && v <= 24 && Number.isInteger(v * 2) ? v : null
}

/** From `orgs.settings.scheduling`; nothing (or nonsense) stored = the default. */
export function readCrewDayHours(scheduling: unknown): number {
  return parseCrewDayHours((scheduling as { crewDayHours?: unknown } | null | undefined)?.crewDayHours) ?? DEFAULT_CREW_DAY_HOURS
}

/** The day the Schedule's week starts on (0 = Sunday … 6 = Saturday), per company (`orgs.settings.scheduling.weekStartDay`, default Monday). */
export const DEFAULT_SCHEDULE_WEEK_START = 1

export function parseWeekStartDay(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 6 ? v : null
}

export function readWeekStartDay(scheduling: unknown): number {
  return parseWeekStartDay((scheduling as { weekStartDay?: unknown } | null | undefined)?.weekStartDay) ?? DEFAULT_SCHEDULE_WEEK_START
}
