/**
 * The one place money, dates and times are formatted. Everything renders in the org timezone
 * (CALENDAR_BUSINESS_TZ) so a phone set to another zone shows the same day as the office.
 * Replaces the per-file formatCurrency / formatDate / toLocaleDateString copies (CLAUDE.md Known Redundancy #6).
 */
import { formatInTimeZone } from 'date-fns-tz'

import { CALENDAR_BUSINESS_TZ } from '@/lib/calendar-business-tz'

const MONEY = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const MONEY_WHOLE = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const NUMBER = new Intl.NumberFormat('en-US')
const UNIT_PRICE = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })

type Maybe<T> = T | null | undefined
export const EMPTY = '—'

function num(v: Maybe<number | string>): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

/** $1,234.56 — negatives as -$1,234.56. Empty/invalid → "—". */
export function formatMoney(v: Maybe<number | string>, opts?: { whole?: boolean }): string {
  const n = num(v)
  if (n == null) return EMPTY
  return (opts?.whole ? MONEY_WHOLE : MONEY).format(n)
}

/** A price per unit, which can be under a cent: $0.045 stays $0.045, $3.5 is $3.50. */
export function formatUnitPrice(v: Maybe<number | string>): string {
  const n = num(v)
  return n == null ? EMPTY : UNIT_PRICE.format(n)
}

/** A price-book price as shown: a percentage item reads "3%", never "$3.00". Display only. */
export function formatItemPrice(v: Maybe<number | string>, unit: string | null | undefined): string {
  if (unit !== 'percent') return formatUnitPrice(v)
  const n = num(v)
  return n == null ? EMPTY : `${n}%`
}

/** Money stored as integer cents. */
export function formatCents(cents: Maybe<number | string>): string {
  const n = num(cents)
  return n == null ? EMPTY : MONEY.format(n / 100)
}

export function formatNumber(v: Maybe<number | string>): string {
  const n = num(v)
  return n == null ? EMPTY : NUMBER.format(n)
}

export function formatPercent(v: Maybe<number | string>, digits = 0): string {
  const n = num(v)
  return n == null ? EMPTY : `${n.toFixed(digits)}%`
}

/** A bare `yyyy-MM-dd` is a calendar day, not an instant: pin it to noon so no zone can shift it. */
function toDate(v: Maybe<string | Date>): Date | null {
  if (!v) return null
  const d = v instanceof Date ? v : new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T12:00:00Z` : v)
  return Number.isNaN(d.getTime()) ? null : d
}

function inTz(v: Maybe<string | Date>, pattern: string, bareDay = false, zone: string = CALENDAR_BUSINESS_TZ): string {
  const d = toDate(v)
  if (!d) return EMPTY
  // Calendar days (no time) must not be zone-shifted.
  const tz = bareDay && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? 'UTC' : zone
  return formatInTimeZone(d, tz, pattern)
}

/** Oct 22, 2026 */
export const formatDate = (v: Maybe<string | Date>) => inTz(v, 'MMM d, yyyy', true)
/** October 22, 2026 (contracts and change orders) */
export const formatDateLong = (v: Maybe<string | Date>) => inTz(v, 'MMMM d, yyyy', true)
/** Oct 22 */
export const formatDateShort = (v: Maybe<string | Date>) => inTz(v, 'MMM d', true)
/** "Oct 22"; with the year when it is not this year in company time ("Dec 12, 2025"). */
export const formatDateShortYear = (v: Maybe<string | Date>) => (inTz(v, 'yyyy', true) === inTz(new Date(), 'yyyy') ? formatDateShort(v) : formatDate(v))
/** Screen words only: any yyyy-MM-dd inside a sentence reads as formatDateShortYear does. */
export const formatDatesInText = (text: string) => text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (d) => (formatDateShort(d) === EMPTY ? d : formatDateShortYear(d)))
/** Thu, Oct 22 */
export const formatDateWeekday = (v: Maybe<string | Date>) => inTz(v, 'EEE, MMM d', true)
/** A job's date on a card: "Mon, Dec 21"; in another year than `today` (yyyy-MM-dd), "Dec 21, 2027". */
export const formatDateDue = (v: Maybe<string>, today: string) => (v?.slice(0, 4) === today?.slice(0, 4) ? formatDateWeekday(v) : formatDate(v))
/** $1,234 · cents only when there are some. */
export const formatPrice = (v: Maybe<number | string>) => formatMoney(v, { whole: Number(v) % 1 === 0 })
/** 3:30 PM */
export const formatTime = (v: Maybe<string | Date>) => inTz(v, 'h:mm a')
/** Oct 22, 2026, 3:30 PM in the company's zone (client screens: `useOrgTimeZone()`). Required, so no caller falls back to Eastern unnoticed. */
export const formatDateTimeYear = (v: Maybe<string | Date>, timeZone: string) => inTz(v, 'MMM d, yyyy, h:mm a', false, timeZone)
/** Oct 22, 3:30 PM */
export const formatDateTime = (v: Maybe<string | Date>) => inTz(v, 'MMM d, h:mm a')

/** "(704) 555-0142" for 10/11-digit US numbers; anything else is returned as typed. */
export function formatPhone(v: Maybe<string>): string {
  if (!v) return EMPTY
  const d = v.replace(/\D/g, '')
  const t = d.length === 11 && d.startsWith('1') ? d.slice(1) : d
  return t.length === 10 ? `(${t.slice(0, 3)}) ${t.slice(3, 6)}-${t.slice(6)}` : v
}

/** "704-555-0142" for 10/11-digit US numbers (contract letterheads); anything else is returned as typed. */
export function formatPhoneDashed(v: Maybe<string>): string {
  if (!v) return EMPTY
  const d = v.replace(/\D/g, '')
  const t = d.length === 11 && d.startsWith('1') ? d.slice(1) : d
  return t.length === 10 ? `${t.slice(0, 3)}-${t.slice(3, 6)}-${t.slice(6)}` : v
}

/** "tel:+17049038092" for a dialable US number; null when there is nothing to dial. */
export function telHref(v: Maybe<string>): string | null {
  if (!v) return null
  const d = v.replace(/\D/g, '')
  if (d.length === 10) return `tel:+1${d}`
  if (d.length === 11 && d.startsWith('1')) return `tel:+${d}`
  return null
}

/** Stand-in addresses typed when a customer has no email; they are never a real contact or an identity match. The ONE list. */
export const PLACEHOLDER_IDENTITY_EMAILS: ReadonlySet<string> = new Set(['none@none.com', 'noemail@noemail.com', 'noemail@example.com'])

export function isPlaceholderEmail(v: Maybe<string>): boolean {
  return PLACEHOLDER_IDENTITY_EMAILS.has((v ?? '').trim().toLowerCase())
}

/** "mailto:name@example.com" for a plausible address (one @, a dot in the domain, no spaces); null otherwise (also the placeholder addresses). */
export function mailtoHref(v: Maybe<string>): string | null {
  const e = v?.trim()
  if (!e || isPlaceholderEmail(e) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return null
  return `mailto:${e}`
}

/** Rewrites any US phone number inside a sentence as "(704) 903-8092" (search subtitles built in SQL carry the raw digits). */
export function formatPhonesInText(text: string): string {
  return text.replace(/(^|\D)(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/g, '$1($2) $3-$4')
}
