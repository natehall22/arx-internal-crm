import { greetingForHour } from '@/lib/daily-welcome'

/**
 * Today's hero line (2026-12-22): "MONDAY, DEC 21" and "Good afternoon, Evan." in the COMPANY's time zone (never the server's or
 * the phone's clock). Pure.
 */
export function todayGreeting(now: Date, timeZone: string, fullName: string | null | undefined): { dateLabel: string; greeting: string } {
  const hour = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone }).format(now))
  const hello = greetingForHour(hour) // the same words as the daily pop-up
  const first = (fullName ?? '').trim().split(/\s+/)[0]
  const dateLabel = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone }).format(now)
  return { dateLabel, greeting: first ? `${hello}, ${first}.` : `${hello}.` }
}
