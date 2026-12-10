/**
 * Customer checkup schedule (client-safe). Stored as top-level `orgs.settings` keys, written only by
 * PATCH /api/admin/settings `type: 'checkups'` (admins / owners) through `mergeOrgSettings` (the old generic
 * `type: 'settings'` save is gone, 2026-11-13). The schedule logic itself is lib/checkups.ts.
 *
 * Default (Nathan, 2026-11-09): inspections 6 and 12 months after install, then a call/text every 12 months.
 * OFF unless an org turns it on.
 */
import { canEditJobCatchUpSettings } from '@/lib/job-catch-up-settings'

export const CHECKUPS_ENABLED_KEY = 'checkups_enabled'
export const CHECKUPS_INSPECTION_MONTHS_KEY = 'checkups_inspection_months'
export const CHECKUPS_TOUCH_EVERY_MONTHS_KEY = 'checkups_touch_every_months'
export const CHECKUPS_ASSIGNEE_KEY = 'checkups_assignee_user_id'
/** Customer self-booking hours (2026-12-10, Nathan): one key, an object, read by `readBookingRules`. */
export const CHECKUPS_BOOKING_KEY = 'checkups_booking'
export const CHECKUPS_SETTINGS_KEYS: readonly string[] = [
  CHECKUPS_ENABLED_KEY,
  CHECKUPS_INSPECTION_MONTHS_KEY,
  CHECKUPS_TOUCH_EVERY_MONTHS_KEY,
  CHECKUPS_ASSIGNEE_KEY,
  CHECKUPS_BOOKING_KEY,
]

export const DEFAULT_INSPECTION_MONTHS: readonly number[] = [6, 12]
export const DEFAULT_TOUCH_EVERY_MONTHS = 12
export const MAX_MONTH_OFFSET = 600
/** A checkup row is created this many days before it is due, so it can be booked ahead. */
export const CHECKUP_LEAD_DAYS = 30

export type CheckupSettings = {
  enabled: boolean
  inspectionMonths: number[]
  /** 0 = no calls/texts after the last inspection. */
  touchEveryMonths: number
  assigneeUserId: string | null
  /** When a customer may book an inspection from their emailed link. */
  booking: BookingRules
}

/**
 * Customer self-booking hours (orgs.settings.checkups_booking). Times are wall-clock in the company's time zone.
 * days: weekdays offered (0 = Sunday … 6 = Saturday). The last slot must END by `end`. `bufferMinutes` is free time kept
 * before AND after every slot (drive time). `noticeDays`: 0 = later today, 1 = tomorrow onward. `horizonDays`: last day offered
 * is today + this.
 */
export type BookingRules = {
  days: number[]
  start: string
  end: string
  slotMinutes: number
  bufferMinutes: number
  noticeDays: number
  horizonDays: number
  /** How long an emailed booking link keeps working after it was made. */
  linkDays: number
}

export const DEFAULT_BOOKING_RULES: Readonly<BookingRules> = Object.freeze({
  days: [1, 2, 3, 4, 5],
  start: '09:30',
  end: '17:00',
  slotMinutes: 30,
  bufferMinutes: 30,
  noticeDays: 1,
  horizonDays: 45,
  linkDays: 90,
})

export const BOOKING_SLOT_MINUTES = [15, 30, 45, 60, 90, 120] as const
export const BOOKING_BUFFER_MAX = 120
export const BOOKING_NOTICE_MAX = 14
/** Google free/busy is read for the whole window at once; keep it well inside what one request can carry. */
export const BOOKING_HORIZON_MAX = 60
export const BOOKING_LINK_DAYS_RANGE = { min: 7, max: 365 } as const

const HM = /^([01]\d|2[0-3]):([0-5]\d)$/

/** Pure: a stored / sent booking object → rules, or why not. Missing fields take the defaults. */
export function parseBookingRules(v: unknown): BookingRules | { error: string } {
  if (v == null) return { ...DEFAULT_BOOKING_RULES, days: [...DEFAULT_BOOKING_RULES.days] }
  if (typeof v !== 'object' || Array.isArray(v)) return { error: 'Booking hours are not readable' }
  const b = v as Record<string, unknown>
  const d = DEFAULT_BOOKING_RULES
  const days = b.days === undefined ? [...d.days] : b.days
  if (!Array.isArray(days) || days.length === 0 || days.length > 7 || !days.every((x) => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 6)) return { error: 'Pick at least one booking day' }
  const start = b.start === undefined ? d.start : b.start
  const end = b.end === undefined ? d.end : b.end
  if (typeof start !== 'string' || !HM.test(start) || typeof end !== 'string' || !HM.test(end)) return { error: 'Booking hours: pick a start and end time' }
  const slotMinutes = b.slotMinutes === undefined ? d.slotMinutes : b.slotMinutes
  if (!(BOOKING_SLOT_MINUTES as readonly unknown[]).includes(slotMinutes)) return { error: 'Visit length: pick one from the list' }
  const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5))
  if (toMin(end) - toMin(start) < (slotMinutes as number)) return { error: 'Booking hours must fit at least one visit' }
  const int = (x: unknown, dflt: number, min: number, max: number) => {
    const n = x === undefined ? dflt : x
    return Number.isInteger(n) && (n as number) >= min && (n as number) <= max ? (n as number) : null
  }
  const bufferMinutes = int(b.bufferMinutes, d.bufferMinutes, 0, BOOKING_BUFFER_MAX)
  if (bufferMinutes == null) return { error: `Time between visits: 0 to ${BOOKING_BUFFER_MAX} minutes` }
  const noticeDays = int(b.noticeDays, d.noticeDays, 0, BOOKING_NOTICE_MAX)
  if (noticeDays == null) return { error: `Earliest booking: 0 to ${BOOKING_NOTICE_MAX} days ahead` }
  const horizonDays = int(b.horizonDays, d.horizonDays, 1, BOOKING_HORIZON_MAX)
  if (horizonDays == null || horizonDays < noticeDays) return { error: `How far out: ${Math.max(1, noticeDays)} to ${BOOKING_HORIZON_MAX} days` }
  const linkDays = int(b.linkDays, d.linkDays, BOOKING_LINK_DAYS_RANGE.min, BOOKING_LINK_DAYS_RANGE.max)
  if (linkDays == null) return { error: `Booking links work for ${BOOKING_LINK_DAYS_RANGE.min} to ${BOOKING_LINK_DAYS_RANGE.max} days` }
  return {
    days: Array.from(new Set(days as number[])).sort((a, c) => a - c),
    start,
    end,
    slotMinutes: slotMinutes as number,
    bufferMinutes,
    noticeDays,
    horizonDays,
    linkDays,
  }
}

/** Stored rules, never throwing: an unreadable stored value falls back to the defaults. */
export function readBookingRules(v: unknown): BookingRules {
  const r = parseBookingRules(v)
  return 'error' in r ? { ...DEFAULT_BOOKING_RULES, days: [...DEFAULT_BOOKING_RULES.days] } : r
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Limits for the inspection months and the call/text cadence (the Settings card reads these too). */
export const INSPECTION_MONTH_RANGE = { min: 1, max: 120 } as const
export const MAX_INSPECTIONS = 4
export const TOUCH_EVERY_MAX_MONTHS = 60

/** 1–4 distinct whole months from 1 to 120, ascending; anything else → null. */
export function parseInspectionMonths(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length > MAX_INSPECTIONS) return null
  const out: number[] = []
  for (const x of v) {
    const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN
    if (!Number.isInteger(n) || n < INSPECTION_MONTH_RANGE.min || n > INSPECTION_MONTH_RANGE.max) return null
    if (!out.includes(n)) out.push(n)
  }
  return out.sort((a, b) => a - b)
}

export function parseTouchEveryMonths(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isInteger(n) || n < 0 || n > TOUCH_EVERY_MAX_MONTHS) return null
  return n
}

export function readCheckupSettings(settings: unknown): CheckupSettings {
  const s = settings && typeof settings === 'object' && !Array.isArray(settings) ? (settings as Record<string, unknown>) : {}
  const assignee = s[CHECKUPS_ASSIGNEE_KEY]
  return {
    enabled: s[CHECKUPS_ENABLED_KEY] === true,
    inspectionMonths: parseInspectionMonths(s[CHECKUPS_INSPECTION_MONTHS_KEY]) ?? [...DEFAULT_INSPECTION_MONTHS],
    touchEveryMonths: parseTouchEveryMonths(s[CHECKUPS_TOUCH_EVERY_MONTHS_KEY]) ?? DEFAULT_TOUCH_EVERY_MONTHS,
    assigneeUserId: typeof assignee === 'string' && UUID_RE.test(assignee) ? assignee : null,
    booking: readBookingRules(s[CHECKUPS_BOOKING_KEY]),
  }
}

/** Same people who set job catch-up: admins (admin/owner role) and owners. */
export const canEditCheckupSettings = canEditJobCatchUpSettings

/** A save from the Settings card → the keys to merge, or why not. The assignee is checked against the org by the route. */
export function parseCheckupPatch(body: unknown): { set: Record<string, unknown> } | { error: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const set: Record<string, unknown> = {}
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') return { error: 'enabled must be true or false' }
    set[CHECKUPS_ENABLED_KEY] = b.enabled
  }
  if (b.inspectionMonths !== undefined) {
    const months = parseInspectionMonths(b.inspectionMonths)
    if (!months || months.length === 0) return { error: 'Inspections: 1 to 4 different months, each from 1 to 120' }
    set[CHECKUPS_INSPECTION_MONTHS_KEY] = months
  }
  if (b.touchEveryMonths !== undefined) {
    const n = parseTouchEveryMonths(b.touchEveryMonths)
    if (n == null) return { error: 'Calls/texts: every 0 to 60 months (0 = none)' }
    set[CHECKUPS_TOUCH_EVERY_MONTHS_KEY] = n
  }
  if (b.assigneeUserId !== undefined) {
    if (b.assigneeUserId !== null && !(typeof b.assigneeUserId === 'string' && UUID_RE.test(b.assigneeUserId))) {
      return { error: 'Pick a person to assign checkups to' }
    }
    set[CHECKUPS_ASSIGNEE_KEY] = b.assigneeUserId
  }
  if (b.booking !== undefined) {
    if (b.booking === null || typeof b.booking !== 'object') return { error: 'Booking hours are not readable' }
    const rules = parseBookingRules(b.booking)
    if ('error' in rules) return { error: rules.error }
    set[CHECKUPS_BOOKING_KEY] = rules
  }
  if (Object.keys(set).length === 0) return { error: 'Nothing to save' }
  return { set }
}

/** Months after install at which a checkup falls due, up to `throughMonths`. Inspections first, then touches. */
export function checkupOffsets(s: Pick<CheckupSettings, 'inspectionMonths' | 'touchEveryMonths'>, throughMonths: number): Array<{ month: number; kind: 'inspection' | 'touch' }> {
  const out: Array<{ month: number; kind: 'inspection' | 'touch' }> = []
  for (const m of s.inspectionMonths) if (m <= throughMonths) out.push({ month: m, kind: 'inspection' })
  if (s.touchEveryMonths > 0) {
    const start = s.inspectionMonths.length ? s.inspectionMonths[s.inspectionMonths.length - 1] : 0
    for (let m = start + s.touchEveryMonths; m <= Math.min(throughMonths, MAX_MONTH_OFFSET); m += s.touchEveryMonths) {
      out.push({ month: m, kind: 'touch' })
    }
  }
  return out
}

/** `ymd` + whole months, clamped to the month's last day (Aug 31 + 6 → Feb 28/29). */
export function addMonthsYmd(ymd: string, months: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const total = y * 12 + (m - 1) + months
  const ny = Math.floor(total / 12)
  const nm = (total % 12) + 1
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate()
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`
}

/** Whole months from `fromYmd` to `toYmd` (floor; negative if `to` is earlier). */
export function monthsBetweenYmd(fromYmd: string, toYmd: string): number {
  const [fy, fm, fd] = fromYmd.split('-').map(Number)
  const [ty, tm, td] = toYmd.split('-').map(Number)
  let n = (ty - fy) * 12 + (tm - fm)
  if (td < fd) n -= 1
  return n
}

export const CHECKUP_KIND_LABELS = { inspection: 'Inspection', touch: 'Call / text' } as const

export function checkupLabel(row: { kind: 'inspection' | 'touch'; month_offset: number }): string {
  const when = row.month_offset % 12 === 0 ? `${row.month_offset / 12}-year` : `${row.month_offset}-month`
  return `${when} ${row.kind === 'inspection' ? 'inspection' : 'check-in call'}`
}
