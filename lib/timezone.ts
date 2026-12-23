/**
 * Timezone utilities for consistent date/time display across the app.
 * Default timezone is America/New_York (Eastern Time).
 */

import { fromZonedTime } from 'date-fns-tz'

export const DEFAULT_TIMEZONE = 'America/New_York'

/**
 * The instant of a company-local wall-clock time (DST-correct: 09:30 stays 09:30 on both sides of a change). THE one copy
 * (moved from lib/checkup-booking.ts, which re-exports it). Client-safe.
 */
export function zonedInstant(ymd: string, hm: string, timeZone: string): Date {
  return fromZonedTime(`${ymd}T${hm}:00`, timeZone)
}

/**
 * Format a date string or Date object to display time in the specified timezone.
 * @param dateInput - ISO date string or Date object (typically UTC from database)
 * @param timezone - IANA timezone string (defaults to America/New_York)
 * @returns Formatted time string (e.g., "9:00 AM")
 */
export function formatTimeInTimezone(
  dateInput: string | Date,
  timezone: string = DEFAULT_TIMEZONE
): string {
  const date = typeof dateInput === 'string' ? new Date(dateInput) : dateInput
  
  return date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: timezone,
  })
}

/**
 * Format a date string or Date object to display date in the specified timezone.
 * Returns "Today", "Tomorrow", or formatted date.
 * @param dateInput - ISO date string or Date object (typically UTC from database)
 * @param timezone - IANA timezone string (defaults to America/New_York)
 * @returns Formatted date string
 */
export function formatDateInTimezone(
  dateInput: string | Date,
  timezone: string = DEFAULT_TIMEZONE
): string {
  const date = typeof dateInput === 'string' ? new Date(dateInput) : dateInput
  
  // Get today and tomorrow in the target timezone
  const now = new Date()
  const todayStr = now.toLocaleDateString('en-US', { timeZone: timezone })
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000)
  const tomorrowStr = tomorrow.toLocaleDateString('en-US', { timeZone: timezone })
  
  const dateStr = date.toLocaleDateString('en-US', { timeZone: timezone })
  
  if (dateStr === todayStr) return 'Today'
  if (dateStr === tomorrowStr) return 'Tomorrow'
  
  return date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: timezone,
  })
}

/**
 * Format a date string or Date object to display full date and time.
 * @param dateInput - ISO date string or Date object
 * @param timezone - IANA timezone string (defaults to America/New_York)
 * @returns Formatted date and time string (e.g., "Thu, Feb 19 at 9:00 AM")
 */
export function formatDateTimeInTimezone(
  dateInput: string | Date,
  timezone: string = DEFAULT_TIMEZONE
): string {
  const date = typeof dateInput === 'string' ? new Date(dateInput) : dateInput
  
  const dateFormatted = date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: timezone,
  })
  
  const timeFormatted = date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: timezone,
  })
  
  return `${dateFormatted} at ${timeFormatted}`
}

/**
 * Get the current date/time in a specific timezone as a formatted string.
 * @param timezone - IANA timezone string (defaults to America/New_York)
 * @returns Current time in the timezone
 */
export function getCurrentTimeInTimezone(timezone: string = DEFAULT_TIMEZONE): Date {
  // This returns a Date object, but operations should use timezone-aware formatting
  return new Date()
}

/**
 * Parse a local time string (e.g., "2026-02-17T09:00") and convert to UTC ISO string.
 * Assumes the input is in the specified timezone.
 * @param localTimeStr - Local time string in format "YYYY-MM-DDTHH:MM"
 * @param timezone - IANA timezone string the input is in (defaults to America/New_York)
 * @returns UTC ISO string for database storage
 */
export function localTimeToUTC(
  localTimeStr: string,
  timezone: string = DEFAULT_TIMEZONE
): string {
  // Parse the local time components
  const [datePart, timePart] = localTimeStr.split('T')
  const [year, month, day] = datePart.split('-').map(Number)
  const [hour, minute] = (timePart || '00:00').split(':').map(Number)
  
  // Create a date string that includes the timezone
  // Format: "Feb 17, 2026 09:00:00" then parse with timezone
  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`
  
  // Use Intl to get the offset for this timezone at this date
  const tempDate = new Date(dateStr + 'Z') // Treat as UTC temporarily
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
  
  // Get timezone offset by comparing UTC to local
  // This is a simplified approach - for production, consider using a library like date-fns-tz
  const parts = formatter.formatToParts(tempDate)
  const getPart = (type: string) => parts.find(p => p.type === type)?.value || '0'
  
  // For Eastern Time, offset is typically -5 (EST) or -4 (EDT)
  // We'll use a simple calculation based on typical offsets
  const now = new Date()
  const jan = new Date(now.getFullYear(), 0, 1)
  const jul = new Date(now.getFullYear(), 6, 1)
  const stdOffset = Math.max(jan.getTimezoneOffset(), jul.getTimezoneOffset())
  
  // Check if we're in DST for the target date
  const targetDate = new Date(year, month - 1, day)
  const isDST = targetDate.getTimezoneOffset() < stdOffset
  
  // Eastern Time offsets
  const offsetHours = timezone === 'America/New_York' ? (isDST ? 4 : 5) : 5
  
  // Create UTC date by adding the offset
  const utcDate = new Date(Date.UTC(year, month - 1, day, hour + offsetHours, minute, 0))
  
  return utcDate.toISOString()
}

/**
 * Format time for display with AM/PM, handling both 12 and 24 hour formats.
 * @param hour - Hour (0-23)
 * @param minute - Minute (0-59)
 * @returns Formatted time string (e.g., "9:00 AM")
 */
export function formatHourMinute(hour: number, minute: number): string {
  const ampm = hour >= 12 ? 'PM' : 'AM'
  const displayHour = hour % 12 || 12
  const displayMinute = String(minute).padStart(2, '0')
  return `${displayHour}:${displayMinute} ${ampm}`
}

/** A valid IANA zone from `orgs.timezone`, else the app default. A bad value must never crash a run. Client-safe. */
export function orgTimeZone(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return DEFAULT_TIMEZONE
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: raw.trim() })
    return raw.trim()
  } catch {
    return DEFAULT_TIMEZONE
  }
}

/**
 * A zone for people to read, never the raw id. Display only: stored values stay IANA ids.
 * The platform's own generic name; a zone with no name of its own (UTC) or an invalid one reads as the id's last part
 * (its city). Client-safe.
 */
export function timeZoneLabel(zone: string | null | undefined): string {
  const z = (zone ?? '').trim()
  if (!z) return ''
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'longGeneric' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')
    if (part?.value && !/^GMT[+-]?/.test(part.value)) return part.value
  } catch {
    /* not a zone: fall through to the city */
  }
  return (z.split('/').pop() ?? z).replace(/_/g, ' ')
}

/** The calendar date (YYYY-MM-DD) of an instant in a zone. THE one copy (KR-66: payroll and service plans re-export it). Client-safe. */
export function ymdInZone(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
}

/**
 * TODAY as a business date (YYYY-MM-DD) on the company's clock. Never `new Date().toISOString().slice(0, 10)`: that is the UTC day,
 * which is already tomorrow every evening in the US. Server code with an org id uses `orgTodayYmd` (lib/project-tools/org-today.ts);
 * a client screen passes `useOrgTimeZone()`. The zone is required: no silent Eastern default. Client-safe. Guarded by __tests__/business-dates-guard.test.ts.
 */
export function todayYmd(timeZone: string, now: Date = new Date()): string {
  return ymdInZone(now, timeZone)
}

/**
 * A stored value as a Date on the right calendar day. A date-only `YYYY-MM-DD` is LOCAL noon (`new Date('2026-12-24')` is UTC
 * midnight, which reads as the 23rd in the US); anything else is an instant and parses as usual. To PRINT one, use lib/format.
 */
export function parseDateValue(v: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T12:00:00` : v)
}

/** YYYY-MM-DD of a Date built from calendar parts (`new Date(y, m, d)`, a picker's local day). Not for instants: use ymdInZone. */
export function ymdOfLocalDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The hour (0–23) of an instant in a zone. DST-safe (Intl). THE one copy (moved from lib/customer-messages.ts, which re-exports it). Client-safe. */
export function hourInZone(now: Date, timeZone: string): number {
  const h = Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now))
  return h === 24 ? 0 : h
}
