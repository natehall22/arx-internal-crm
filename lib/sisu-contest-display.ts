/** How a contest reads on screen (client-safe; no rules or counts here). */
import { formatInTimeZone } from 'date-fns-tz'

export type ContestPhase = 'upcoming' | 'live' | 'ended' | 'settled' | 'cancelled'

export const CONTEST_PHASE_WORDS: Record<ContestPhase, string> = { upcoming: 'Coming up', live: 'Live', ended: 'Ended, counting', settled: 'Final', cancelled: 'Cancelled' }

/** The server's phase, moved on by the clock: a page left open past the end never says both "Live" and "Ended". */
export function phaseNow(phase: ContestPhase, startsAt: string, endsAt: string, now = Date.now()): ContestPhase {
  if (phase === 'cancelled' || phase === 'settled') return phase
  if (now >= Date.parse(endsAt)) return 'ended'
  return now >= Date.parse(startsAt) ? 'live' : 'upcoming'
}

/** "Fri, Dec 18, 4 to 7 PM" for one day; "Dec 7 to Jan 3" for whole days (a midnight end means the day before). */
export function contestWhen(startsAt: string, endsAt: string, timeZone: string): string {
  const start = new Date(startsAt)
  const end = new Date(endsAt)
  const at = (d: Date, f: string) => formatInTimeZone(d, timeZone, f)
  const midnight = (d: Date) => at(d, 'HH:mm') === '00:00'
  const last = midnight(end) ? new Date(end.getTime() - 60_000) : end
  if (midnight(start) && midnight(end)) {
    const from = at(start, 'MMM d')
    const to = at(last, 'MMM d')
    return from === to ? at(start, 'EEE, MMM d') : `${from} to ${to}`
  }
  const time = (d: Date, meridiem = true) => at(d, `${at(d, 'mm') === '00' ? 'h' : 'h:mm'}${meridiem ? ' a' : ''}`)
  if (at(start, 'yyyy-MM-dd') === at(last, 'yyyy-MM-dd')) {
    return `${at(start, 'EEE, MMM d')}, ${time(start, at(start, 'a') !== at(end, 'a'))} to ${time(end)}`
  }
  return `${at(start, 'EEE, MMM d')}, ${time(start)} to ${at(end, 'EEE, MMM d')}, ${time(end)}`
}
