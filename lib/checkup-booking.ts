/**
 * Checkup booking rules — pure and client-safe (no database, no calendar). The ONE writer, `scheduleCheckup` in
 * lib/checkups.ts, and the booking sheet both read these. Times are local wall-clock times in the COMPANY's time zone
 * (`orgs.timezone`); they are stored that way and handed to the calendar with the zone, so a DST change never moves
 * a booked visit.
 */
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'

import type { BookingRules } from '@/lib/checkups-settings'
import { hasBufferedConflict, type BusyInterval } from '@/lib/scheduling-buffer'
import { addDaysYmd, weekdayOfYmd, ymdInZone } from '@/lib/service-plans'

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/
const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/

/** 'HH:MM' from a form value or a database `time` ('HH:MM:SS'); null when it is not a time. */
export function normalizeHm(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = v.trim().match(HM_RE)
  return m ? `${m[1]}:${m[2]}` : null
}

export function isYmd(v: unknown): v is string {
  return typeof v === 'string' && YMD_RE.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v
}

/** False for a wall-clock time the zone skips (2:30 AM on the spring-forward day). An ambiguous fall-back time is fine. */
export function wallClockExists(ymd: string, hm: string, timeZone: string): boolean {
  const utc = fromZonedTime(`${ymd}T${hm}:00`, timeZone)
  return formatInTimeZone(utc, timeZone, 'yyyy-MM-dd HH:mm') === `${ymd} ${hm}`
}

export type BookingWindow = { date: string; start: string; end: string }

/** A booking request's date + window, or a plain-words reason it cannot be used. */
export function parseBookingWindow(input: { date?: unknown; startTime?: unknown; endTime?: unknown }, timeZone: string): BookingWindow | { error: string } {
  if (!isYmd(input.date)) return { error: 'Pick a date' }
  const start = normalizeHm(input.startTime)
  const end = normalizeHm(input.endTime)
  if (!start || !end) return { error: 'Pick a start and end time' }
  if (end <= start) return { error: 'The end time must be after the start time' }
  if (!wallClockExists(input.date, start, timeZone) || !wallClockExists(input.date, end, timeZone)) {
    return { error: 'That time does not exist on that day (the clocks change). Pick another time.' }
  }
  return { date: input.date, start, end }
}

/** "9:00 AM" from 'HH:MM' (or a database time). */
export function hmLabel(v: string | null | undefined): string {
  const hm = normalizeHm(v ?? null)
  if (!hm) return ''
  const [h, m] = hm.split(':').map(Number)
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/** "9:00 AM – 11:00 AM", or '' when there is no window. */
export function windowLabel(start: string | null | undefined, end: string | null | undefined): string {
  const a = hmLabel(start)
  const b = hmLabel(end)
  return a && b ? `${a} – ${b}` : a
}

/** The company's zone as people say it (for example "Central Time"), from the zone itself — never a hand-written map. */
export function timeZoneLabel(timeZone: string, at: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longGeneric' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? ''
  } catch {
    return ''
  }
}

export type CheckupEventFacts = {
  label: string
  jobNumber: string | null
  customerName: string | null
  address: string | null
  phone: string | null
  inspectorName: string | null
}

/**
 * What goes on the calendar event: job number, customer name, address, phone. Never a price, balance or note.
 */
export function checkupEventText(f: CheckupEventFacts): { summary: string; description: string; location?: string } {
  const who = f.customerName?.trim() || 'Customer'
  const summary = `${f.label} · ${who}${f.jobNumber ? ` · Job ${f.jobNumber}` : ''}`
  const lines = [
    f.jobNumber ? `Job: ${f.jobNumber}` : null,
    `Customer: ${who}`,
    f.address ? `Address: ${f.address}` : null,
    f.phone ? `Phone: ${f.phone}` : null,
    f.inspectorName ? `Inspector: ${f.inspectorName}` : null,
  ].filter((x): x is string => !!x)
  return { summary, description: lines.join('\n'), ...(f.address ? { location: f.address } : {}) }
}

// ---------------------------------------------------------------------------------------------------------------------
// Customer self-booking: which times a customer may pick (2026-12-10, Nathan). Pure. The busy list comes from the server
// (lib/checkup-self-booking.ts): the inspector's calendar free/busy, their other booked checkups and their appointments.
// ---------------------------------------------------------------------------------------------------------------------

/** One offered time: the company-local day and window, plus its instants. */
export type BookingSlot = { date: string; start: string; end: string; startsAt: string; endsAt: string }

/** A busy block; `bufferAfterMinutes` = the gap the block itself claims after it (another booked checkup claims the buffer). */
export type SlotBusy = BusyInterval

const pad2 = (n: number) => String(n).padStart(2, '0')
const hmOf = (minutes: number) => `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`
const minutesOf = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5))

/** The instant of a company-local wall-clock time (DST-correct: 09:30 stays 09:30 on both sides of a change). */
export function zonedInstant(ymd: string, hm: string, timeZone: string): Date {
  return fromZonedTime(`${ymd}T${hm}:00`, timeZone)
}

/** The days a customer may be offered, before busy times: allowed weekdays from today + notice through today + horizon. */
export function bookingDays(rules: Pick<BookingRules, 'days' | 'noticeDays' | 'horizonDays'>, today: string): string[] {
  const out: string[] = []
  for (let i = rules.noticeDays; i <= rules.horizonDays; i++) {
    const d = addDaysYmd(today, i)
    if (rules.days.includes(weekdayOfYmd(d))) out.push(d)
  }
  return out
}

/** Every slot on one day by the hours alone (no busy check): start, start + length, … while the visit ENDS by the end time. */
export function daySlots(rules: Pick<BookingRules, 'start' | 'end' | 'slotMinutes'>, ymd: string, timeZone: string): BookingSlot[] {
  const out: BookingSlot[] = []
  const last = minutesOf(rules.end)
  for (let m = minutesOf(rules.start); m + rules.slotMinutes <= last; m += rules.slotMinutes) {
    const start = hmOf(m)
    const end = hmOf(m + rules.slotMinutes)
    // A wall-clock time the zone skips (spring forward at 2 AM) is never offered.
    if (!wallClockExists(ymd, start, timeZone) || !wallClockExists(ymd, end, timeZone)) continue
    out.push({ date: ymd, start, end, startsAt: zonedInstant(ymd, start, timeZone).toISOString(), endsAt: zonedInstant(ymd, end, timeZone).toISOString() })
  }
  return out
}

/** True when the slot, with the buffer before and after it, touches a busy block (the shared rule, lib/scheduling-buffer). */
export function slotIsBusy(slot: Pick<BookingSlot, 'startsAt' | 'endsAt'>, busy: readonly SlotBusy[], bufferMinutes: number): boolean {
  const s = new Date(slot.startsAt)
  const e = new Date(slot.endsAt)
  return busy.some((b) => hasBufferedConflict(s, e, new Date(b.start), new Date(b.end), bufferMinutes, bufferMinutes, { before: 0, after: b.bufferAfterMinutes ?? 0 }))
}

/** Far enough ahead to book: it has not started, and the inspector gets the buffer before it even on a same-day booking. */
export function slotStartsInTime(slot: Pick<BookingSlot, 'startsAt'>, now: Date, bufferMinutes: number): boolean {
  const at = Date.parse(slot.startsAt)
  return at > now.getTime() && at >= now.getTime() + bufferMinutes * 60_000
}

/**
 * The times a customer may pick, grouped by day (days with nothing free are left out). `now` is the real clock: with no
 * notice, a slot that already started today is not offered.
 */
export function availableSlots(input: { rules: BookingRules; timeZone: string; now: Date; busy: readonly SlotBusy[] }): Array<{ date: string; slots: BookingSlot[] }> {
  const { rules, timeZone, now, busy } = input
  const today = ymdInZone(now, timeZone)
  const out: Array<{ date: string; slots: BookingSlot[] }> = []
  for (const d of bookingDays(rules, today)) {
    const slots = daySlots(rules, d, timeZone).filter((s) => slotStartsInTime(s, now, rules.bufferMinutes) && !slotIsBusy(s, busy, rules.bufferMinutes))
    if (slots.length) out.push({ date: d, slots })
  }
  return out
}

/** The UTC window to read busy times for: the first offered day's start minus the buffer, to the last day's end plus it. */
export function busyWindow(rules: BookingRules, days: readonly string[], timeZone: string): { from: Date; to: Date } | null {
  if (days.length === 0) return null
  const pad = rules.bufferMinutes * 60_000
  return {
    from: new Date(zonedInstant(days[0], rules.start, timeZone).getTime() - pad),
    to: new Date(zonedInstant(days[days.length - 1], rules.end, timeZone).getTime() + pad),
  }
}

/** "Tuesday, Jan 6" in plain words, from a company-local day. */
export function dayLabel(ymd: string): string {
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${ymd}T12:00:00Z`))
}

/** Staff-visible flag on a customer self-booking that overlaps another booking and could not be taken back. */
export const CHECKUP_OVERLAP_FLAG = 'Overlaps another customer booking — check it'