/**
 * Task (reminder) times — pure and client-safe. A task may carry an optional start (`due_time`, wall-clock 'HH:MM' on `due_on`
 * in the COMPANY's time zone) and a length. No time = an unscheduled task (any time that day), exactly as before times existed.
 * Instants come from `zonedInstant` (lib/timezone.ts), so 9:00 stays 9:00 on both sides of a DST change.
 */
import { formatHourMinute, zonedInstant } from '@/lib/timezone'

/** The lengths the composer offers (minutes). */
export const TASK_DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240] as const
/** A timed task with no length takes this long on a calendar. */
export const TASK_DEFAULT_MINUTES = 30
export const TASK_MIN_MINUTES = 5
export const TASK_MAX_MINUTES = 1440

const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)(:\d{2})?$/

/** 'HH:MM' (seconds dropped) for a valid time; null for nothing; 'bad' for anything else. */
export function parseDueTime(v: unknown): string | null | 'bad' {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string') return 'bad'
  const m = v.trim().match(HM_RE)
  return m ? `${m[1]}:${m[2]}` : 'bad'
}

/** Whole minutes 5..1440; null for nothing; 'bad' for anything else. */
export function parseDuration(v: unknown): number | null | 'bad' {
  if (v === undefined || v === null || v === '') return null
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isInteger(n) || n < TASK_MIN_MINUTES || n > TASK_MAX_MINUTES) return 'bad'
  return n
}

/** A stored `time` column ('14:00:00') as 'HH:MM', or null. */
export function normalizeDueTime(v: unknown): string | null {
  const t = parseDueTime(v)
  return t === 'bad' ? null : t
}

/** '2:00 PM'. */
export function dueTimeLabel(hm: string): string {
  return formatHourMinute(Number(hm.slice(0, 2)), Number(hm.slice(3, 5)))
}

/** '30 min', '1 h', '1 h 30 min'. */
export function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ')
}

/** '2:00 PM' or '2:00 PM (1 h)'; '' for an unscheduled task. */
export function taskTimeLabel(dueTime: string | null | undefined, durationMinutes?: number | null): string {
  if (!dueTime) return ''
  return `${dueTimeLabel(dueTime)}${durationMinutes ? ` (${durationLabel(durationMinutes)})` : ''}`
}

/** The real start and end of a timed task. The length is elapsed time (a 1 h task across the fall-back hour still lasts 1 h). */
export function taskWindow(dueOn: string, dueTime: string, durationMinutes: number | null | undefined, timeZone: string): { start: Date; end: Date } {
  const start = zonedInstant(dueOn, dueTime, timeZone)
  return { start, end: new Date(start.getTime() + (durationMinutes || TASK_DEFAULT_MINUTES) * 60_000) }
}
