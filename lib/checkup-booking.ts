/**
 * Checkup booking rules — pure and client-safe (no database, no calendar). The ONE writer, `scheduleCheckup` in
 * lib/checkups.ts, and the booking sheet both read these. Times are local wall-clock times in the COMPANY's time zone
 * (`orgs.timezone`); they are stored that way and handed to the calendar with the zone, so a DST change never moves
 * a booked visit.
 */
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'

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
