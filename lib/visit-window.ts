/**
 * A service visit's arrival window and Emergency flag (Service trades phase 1, 2026-12-22) — pure and client-safe.
 * The window is two LOCAL wall-clock times in the company's time zone on the day the visit sits on (stored as `time` columns,
 * migration 202612220210), so a DST change never moves "8:00 – 10:00 AM". The only instant math (is the window already over
 * today?) goes through `zonedInstant` (lib/timezone.ts). Time words reuse the checkup booking's helpers (one copy).
 * A visit with no window and no flag behaves exactly as before.
 */
import { normalizeHm, wallClockExists, windowLabel } from '@/lib/checkup-booking'
import { zonedInstant } from '@/lib/timezone'

export type VisitTime = { arriveStart: string | null; arriveEnd: string | null; emergency: boolean }

export const NO_VISIT_TIME: VisitTime = { arriveStart: null, arriveEnd: null, emergency: false }

/** Said when the database update is not in yet: the fields are hidden and a save is refused. */
export const VISIT_TIMES_NOT_READY = 'Arrival times and Emergency need a database update first (migration 202612220210). Nothing was saved.'

/** A stored row (or a request body) → the visit's time. Anything unreadable = no window; only `true` is an emergency. */
export function readVisitTime(r: { arrive_start?: unknown; arrive_end?: unknown; emergency?: unknown } | null | undefined): VisitTime {
  const a = normalizeHm(r?.arrive_start ?? null)
  const b = normalizeHm(r?.arrive_end ?? null)
  return { arriveStart: a && b ? a : null, arriveEnd: a && b ? b : null, emergency: r?.emergency === true }
}

export function sameVisitTime(a: VisitTime, b: VisitTime): boolean {
  return a.arriveStart === b.arriveStart && a.arriveEnd === b.arriveEnd && a.emergency === b.emergency
}

/** Does the request carry any of the new fields (so the database update must be in)? */
export function asksForVisitTime(raw: { start?: unknown; end?: unknown; emergency?: unknown }): boolean {
  const filled = (v: unknown) => typeof v === 'string' && v.trim() !== ''
  return filled(raw.start) || filled(raw.end) || raw.emergency === true
}

/**
 * Clean a window + flag for a visit on `day` (company calendar day), or say why not. Both times or neither; the end after the
 * start; never a wall-clock time the zone skips (2:30 AM on the spring-forward day). When the window CHANGES (`previous` differs)
 * on today's visit, it must not already be over (`now`, in the company zone). Pure.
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
  if (end <= start) return { ok: false, error: 'The arrival window must end after it starts' }
  if (!wallClockExists(day, start, timeZone) || !wallClockExists(day, end, timeZone)) {
    return { ok: false, error: 'That time does not exist on that day (the clocks change). Pick another time.' }
  }
  const changed = start !== previous.arriveStart || end !== previous.arriveEnd
  if (changed && visitWindowInstants({ arriveStart: start, arriveEnd: end }, day, timeZone)!.end.getTime() <= now.getTime()) return { ok: false, error: 'That arrival window is already over. Pick a later time.' }
  return { ok: true, value: { arriveStart: start, arriveEnd: end, emergency } }
}

/** "8:00 AM – 10:00 AM", or '' with no window (for people: crew page, messages, history). */
export function visitWindowLabel(t: Pick<VisitTime, 'arriveStart' | 'arriveEnd'> | null | undefined): string {
  return t?.arriveStart && t.arriveEnd ? windowLabel(t.arriveStart, t.arriveEnd) : ''
}

/** "between 8:00 AM and 10:00 AM" for a sentence, or '' with no window. */
export function visitWindowPhrase(t: Pick<VisitTime, 'arriveStart' | 'arriveEnd'> | null | undefined): string {
  const label = visitWindowLabel(t)
  return label ? `between ${label.replace(' – ', ' and ')}` : ''
}

/** The window as real instants on `day` (DST-correct), e.g. for "is it over yet". Null with no window. */
export function visitWindowInstants(t: Pick<VisitTime, 'arriveStart' | 'arriveEnd'>, day: string, timeZone: string): { start: Date; end: Date } | null {
  if (!t.arriveStart || !t.arriveEnd) return null
  return { start: zonedInstant(day, t.arriveStart, timeZone), end: zonedInstant(day, t.arriveEnd, timeZone) }
}

/** One plan-history value: "8:00 AM – 10:00 AM · Emergency", "Any time". */
export function visitTimeHistoryText(t: VisitTime): string {
  return [visitWindowLabel(t) || 'Any time', t.emergency ? 'Emergency' : null].filter(Boolean).join(' · ')
}
