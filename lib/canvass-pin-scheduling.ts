/**
 * Pure helpers for booking an inspection from a canvass pin (LeadModal): the default "Assign To",
 * the one-tap "Next open times", and "what is still missing". Client-safe, no I/O.
 * Business days and times are in the closer's / company zone the API reports, never the phone clock.
 */

export type PinAssigneeOption = { id: string }

/** Remembered default per rep + company (localStorage; no migration). */
export function pinDefaultAssigneeKey(orgId: string | null | undefined, userId: string | null | undefined): string | null {
  if (!orgId || !userId) return null
  return `capitol:pin-default-assignee:${orgId}:${userId}`
}

/** Rep's saved default (if still in the list) → the first team → empty. Values are `team:<id>` or a closer id. */
export function pickDefaultAssignee(input: {
  saved?: string | null
  teams: PinAssigneeOption[]
  users: PinAssigneeOption[]
}): string {
  const saved = (input.saved ?? '').trim()
  if (saved) {
    if (saved.startsWith('team:')) {
      if (input.teams.some((t) => `team:${t.id}` === saved)) return saved
    } else if (input.users.some((u) => u.id === saved)) {
      return saved
    }
  }
  if (input.teams.length > 0) return `team:${input.teams[0].id}`
  return ''
}

/** YYYY-MM-DD plus n days (pure calendar math, no time zone or DST involved). */
export function addDaysYmd(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

export function quickDayLabel(ymd: string, todayYmd: string): string {
  if (ymd === todayYmd) return 'Today'
  if (ymd === addDaysYmd(todayYmd, 1)) return 'Tomorrow'
  const [y, m, d] = ymd.split('-').map(Number)
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)))
}

export type QuickDay = { ymd: string; slots: Array<{ time: string; display: string; available: boolean }> }
export type QuickTime = { ymd: string; time: string; display: string; label: string }

/** Open times on one day must be at least this far apart, so chips are not 4:00 and 4:15. */
export const QUICK_TIME_MIN_GAP_MS = 2 * 60 * 60 * 1000

/** Up to `max` open times, at most `perDay` per day (each >= 2 hours after the last), in day order. `todayYmd` is today in the closer's zone. */
export function buildQuickTimes(days: QuickDay[], todayYmd: string, max = 6, perDay = 2): QuickTime[] {
  const out: QuickTime[] = []
  for (const day of days) {
    let taken = 0
    let lastMs: number | null = null
    for (const s of day.slots) {
      if (out.length >= max || taken >= perDay) break
      if (!s.available) continue
      const ms = Date.parse(s.time)
      if (lastMs != null && Number.isFinite(ms) && ms - lastMs < QUICK_TIME_MIN_GAP_MS) continue
      out.push({ ymd: day.ymd, time: s.time, display: s.display, label: `${quickDayLabel(day.ymd, todayYmd)} ${s.display}` })
      taken++
      if (Number.isFinite(ms)) lastMs = ms
    }
    if (out.length >= max) break
  }
  return out
}

export type PinBookingField = 'closer' | 'time' | 'first_name' | 'last_name' | 'phone' | 'address'

const MISSING_TEXT: Record<PinBookingField, string> = {
  closer: 'Pick who it goes to',
  time: 'Pick a time',
  first_name: 'Add the first name',
  last_name: 'Add the last name',
  phone: 'Add the phone number',
  address: 'Add the address',
}

/** Everything still missing for a booking, in the order the rep should fix it. */
export function missingBookingFields(v: {
  closer?: string | null
  time?: string | null
  first_name?: string | null
  last_name?: string | null
  phone?: string | null
  address?: string | null
}): Array<{ field: PinBookingField; message: string }> {
  const checks: Array<[PinBookingField, string | null | undefined]> = [
    ['closer', v.closer],
    ['time', v.time],
    ['first_name', v.first_name],
    ['last_name', v.last_name],
    ['phone', v.phone],
    ['address', v.address],
  ]
  return checks.filter(([, val]) => !(val ?? '').trim()).map(([field]) => ({ field, message: MISSING_TEXT[field] }))
}
