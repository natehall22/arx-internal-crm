/**
 * A service visit's arrival window and Emergency flag (Service trades phase 1, 2026-12-22) — pure and client-safe.
 * The window lives in the work order's EXISTING `scheduled_time_start` / `scheduled_time_end` (`time` columns, the same pair install
 * trades use), as LOCAL wall-clock times in the company's time zone on the day the visit sits on, so a DST change never moves
 * "8:00 – 10:00 AM". An end earlier than the start is an overnight window that ends the NEXT day (an emergency call 10 PM – 2 AM).
 * The only instant math (is it over?) goes through `zonedInstant` (lib/timezone.ts). A time promised for one day is not promised for
 * another: every day change clears it (visitPatch 'move'). A visit with no window and no flag behaves exactly as before.
 */
import { normalizeHm, wallClockExists, windowLabel } from '@/lib/checkup-booking'
import { addDaysYmd } from '@/lib/service-plans'
import { zonedInstant } from '@/lib/timezone'

export type VisitTime = { arriveStart: string | null; arriveEnd: string | null; emergency: boolean }

export const NO_VISIT_TIME: VisitTime = { arriveStart: null, arriveEnd: null, emergency: false }

/** Said when Emergency is asked for before its database update (migration 202612220210) is in. */
export const EMERGENCY_NOT_READY = 'Emergency needs a database update first (migration 202612220210). Nothing was saved.'

/** A stored row → the visit's time. Anything unreadable = no window; only `true` is an emergency. */
export function readVisitTime(r: { scheduled_time_start?: unknown; scheduled_time_end?: unknown; emergency?: unknown } | null | undefined): VisitTime {
  const a = normalizeHm(r?.scheduled_time_start ?? null)
  const b = normalizeHm(r?.scheduled_time_end ?? null)
  const ok = !!a && !!b && a !== b
  return { arriveStart: ok ? a : null, arriveEnd: ok ? b : null, emergency: r?.emergency === true }
}

export function sameVisitTime(a: VisitTime, b: VisitTime): boolean {
  return a.arriveStart === b.arriveStart && a.arriveEnd === b.arriveEnd && a.emergency === b.emergency
}

/** Does the request carry a window or the flag? */
export function asksForVisitTime(raw: { start?: unknown; end?: unknown; emergency?: unknown }): boolean {
  const filled = (v: unknown) => typeof v === 'string' && v.trim() !== ''
  return filled(raw.start) || filled(raw.end) || raw.emergency === true
}

/** True when the window runs past midnight (the end is on the next day). */
export function isOvernight(t: Pick<VisitTime, 'arriveStart' | 'arriveEnd'>): boolean {
  return !!t.arriveStart && !!t.arriveEnd && t.arriveEnd < t.arriveStart
}

/** The window as real instants for a visit on `day` (DST-correct; an overnight end is on the next day). Null with no window. */
export function visitWindowInstants(t: Pick<VisitTime, 'arriveStart' | 'arriveEnd'>, day: string, timeZone: string): { start: Date; end: Date } | null {
  if (!t.arriveStart || !t.arriveEnd) return null
  return { start: zonedInstant(day, t.arriveStart, timeZone), end: zonedInstant(isOvernight(t) ? addDaysYmd(day, 1) : day, t.arriveEnd, timeZone) }
}

/** Is the window already over at `now`? (No window = never.) */
export function visitWindowOver(t: Pick<VisitTime, 'arriveStart' | 'arriveEnd'>, day: string, timeZone: string, now: Date): boolean {
  const i = visitWindowInstants(t, day, timeZone)
  return !!i && i.end.getTime() <= now.getTime()
}

/**
 * Clean a window + flag for a visit on `day` (company calendar day), or say why not. Both times or neither; start and end differ
 * (end before start = overnight, ends the next day); never a wall-clock time the zone skips (2:30 AM on the spring-forward day).
 * When the window CHANGES (`previous` differs), it must not already be over (`now`). Pure.
 */
export function cleanVisitTime(
  raw: { start?: unknown; end?: unknown; emergency?: unknown },
  day: string,
  timeZone: string,
  now: Date,
  previous: VisitTime = NO_VISIT_TIME
): { ok: true; value: VisitTime } | { ok: false; error: string } {
  const blank = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '')
  const emergency = raw.emergency === true
  if (blank(raw.start) && blank(raw.end)) return { ok: true, value: { arriveStart: null, arriveEnd: null, emergency } }
  const start = normalizeHm(raw.start)
  const end = normalizeHm(raw.end)
  if (!start || !end) return { ok: false, error: 'Pick both arrival times, or leave both empty' }
  if (end === start) return { ok: false, error: 'The arrival window must end at a different time than it starts' }
  const t = { arriveStart: start, arriveEnd: end }
  const endDay = isOvernight(t) ? addDaysYmd(day, 1) : day
  if (!wallClockExists(day, start, timeZone) || !wallClockExists(endDay, end, timeZone)) {
    return { ok: false, error: 'That time does not exist on that day (the clocks change). Pick another time.' }
  }
  const changed = start !== previous.arriveStart || end !== previous.arriveEnd
  if (changed && visitWindowOver(t, day, timeZone, now)) return { ok: false, error: 'That arrival window is already over. Pick a later time.' }
  return { ok: true, value: { ...t, emergency } }
}

/** "8:00 AM – 10:00 AM", "10:00 PM – 2:00 AM (next day)", or '' with no window (for people: crew page, messages, history). */
export function visitWindowLabel(t: Pick<VisitTime, 'arriveStart' | 'arriveEnd'> | null | undefined): string {
  if (!t?.arriveStart || !t.arriveEnd) return ''
  return `${windowLabel(t.arriveStart, t.arriveEnd)}${isOvernight(t) ? ' (next day)' : ''}`
}

/** "between 8:00 AM and 10:00 AM" for a sentence, or '' with no window. */
export function visitWindowPhrase(t: Pick<VisitTime, 'arriveStart' | 'arriveEnd'> | null | undefined): string {
  const label = visitWindowLabel(t)
  return label ? `between ${label.replace(' – ', ' and ')}` : ''
}

/** One plan-history value: "8:00 AM – 10:00 AM · Emergency", "Any time". */
export function visitTimeHistoryText(t: VisitTime): string {
  return [visitWindowLabel(t) || 'Any time', t.emergency ? 'Emergency' : null].filter(Boolean).join(' · ')
}
