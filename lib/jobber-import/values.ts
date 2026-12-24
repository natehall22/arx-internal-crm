/**
 * Move from Jobber — reading the values in Jobber's CSV cells. Pure and client-safe.
 * Money "$1,234.50" / "(5.00)"; dates in the account's own order (Jobber prints day/month or month/day depending on the
 * account's settings — a real export read "18/03/2025"); multi-value cells "+13135550101;7345550142"; line items
 * "Weekly mowing (1, $45.00), Edging (2, $20.00)" (Jobber: "with quantity and total price in parentheses").
 */

/** "$1,234.50" → 123450; "(5.00)" / "-$5" → -500; blank → null; unreadable → NaN (caller reports it). */
export function moneyCents(raw: string | null | undefined): number | null {
  const s = (raw ?? '').trim()
  if (!s || s === '-' || s === '—') return null
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /^\$\s*-/.test(s)
  const digits = s.replace(/[()$,\s]/g, '').replace(/^-/, '').replace(/^[A-Z]{3}/i, '')
  if (!/^\d+(\.\d+)?$/.test(digits)) return NaN
  const cents = Math.round(Number(digits) * 100)
  return neg ? -cents : cents
}

export function numberValue(raw: string | null | undefined): number | null {
  const s = (raw ?? '').replace(/[,%\s]/g, '')
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : NaN
}

export function yesNo(raw: string | null | undefined): boolean | null {
  const s = (raw ?? '').trim().toLowerCase()
  if (!s) return null
  if (['true', 'yes', 'y', '1', 'x', 'active'].includes(s)) return true
  if (['false', 'no', 'n', '0', 'inactive', 'archived'].includes(s)) return false
  return null
}

export type DateOrder = 'mdy' | 'dmy'

const NUMERIC_DATE = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})(?:[ T].*)?$/
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 }

/**
 * Which order the numeric dates in these cells use. A first part above 12 proves day/month; a second part above 12
 * proves month/day. `ambiguous: true` = nothing proved it (every day ≤ 12): we read month/day, and the Check screen says so.
 */
export function detectDateOrder(values: Iterable<string>): { order: DateOrder; ambiguous: boolean; conflicting: boolean } {
  let dmy = false
  let mdy = false
  for (const v of Array.from(values)) {
    const m = NUMERIC_DATE.exec((v ?? '').trim())
    if (!m) continue
    if (Number(m[1]) > 12) dmy = true
    if (Number(m[2]) > 12) mdy = true
  }
  if (dmy && !mdy) return { order: 'dmy', ambiguous: false, conflicting: false }
  if (mdy && !dmy) return { order: 'mdy', ambiguous: false, conflicting: false }
  return { order: 'mdy', ambiguous: !dmy && !mdy, conflicting: dmy && mdy }
}

function ymd(y: number, m: number, d: number): string | null {
  if (y < 100) y += y >= 70 ? 1900 : 2000
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return null
  if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** A Jobber date cell → "YYYY-MM-DD" (a calendar day, no zone), or null when blank / unreadable. */
export function parseDate(raw: string | null | undefined, order: DateOrder): string | null {
  const s = (raw ?? '').trim()
  if (!s) return null
  let m = ISO_DATE.exec(s)
  if (m) return ymd(+m[1], +m[2], +m[3])
  m = NUMERIC_DATE.exec(s)
  if (m) return order === 'dmy' ? ymd(+m[3], +m[2], +m[1]) : ymd(+m[3], +m[1], +m[2])
  // "Jan 5, 2025" / "January 5 2025" / "5 Jan 2025"
  const words = s.replace(/,/g, ' ').split(/\s+/)
  const mon = words.findIndex((w) => MONTHS[w.slice(0, 4).toLowerCase().replace(/\.$/, '')] || MONTHS[w.slice(0, 3).toLowerCase()])
  if (mon >= 0) {
    const month = MONTHS[words[mon].slice(0, 3).toLowerCase()]
    const nums = words.filter((w, i) => i !== mon && /^\d{1,4}$/.test(w)).map(Number)
    const year = nums.find((n) => n > 31)
    const day = nums.find((n) => n >= 1 && n <= 31)
    if (year && day) return ymd(year, month, day)
  }
  return null
}

/** Split a multi-value cell ("a@x.com, b@y.com" / "+1313…;734…" / one per line). */
export function splitMulti(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(/[;,\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function isEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)
}

/** Last 10 digits of a phone (the CRM's identity rule); null if fewer than 10 digits. */
export function phoneDigits(raw: string | null | undefined): string | null {
  const d = (raw ?? '').replace(/\D/g, '')
  return d.length >= 10 ? d.slice(-10) : null
}

/** Lower-case US state name → postal code. */
export const STATES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE',
  florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY',
  louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS',
  missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM',
  'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA',
  'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY', 'district of columbia': 'DC',
}

/** "Florida" → "FL"; "fl" → "FL"; anything else kept as typed (Canadian provinces, blanks). */
export function stateCode(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim()
  if (!s) return null
  if (/^[a-z]{2}$/i.test(s)) return s.toUpperCase()
  return STATES[s.toLowerCase()] ?? s
}

export type LineItem = { name: string; qty: number; totalCents: number }

/**
 * "Weekly mowing (1, $45.00), Edging (2, $20.00)" → items. Jobber documents the shape ("quantity and total price in
 * parentheses") but not the separator, so ", " / ";" / new lines between items all work. null = the cell is not in that
 * shape (the caller keeps the text as one line with the record's total instead of guessing).
 */
export function parseLineItems(raw: string | null | undefined): LineItem[] | null {
  const s = (raw ?? '').trim()
  if (!s) return []
  // One item at a time from the front of what is left (no sticky regex: the build targets ES5).
  const one = /^\s*(.+?)\s*\(\s*(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\$?\s*-?[\d,]*\.?\d+)\s*\)\s*(?:[,;\n]|$)/
  const items: LineItem[] = []
  let at = 0
  while (at < s.length) {
    const m = one.exec(s.slice(at))
    if (!m) break
    const cents = moneyCents(m[3])
    if (cents === null || Number.isNaN(cents)) return null
    items.push({ name: m[1].replace(/^[,;\s]+/, '').trim().slice(0, 500), qty: Number(m[2]), totalCents: cents })
    at += m[0].length
  }
  if (!items.length || at < s.length) return null
  return items
}

/** J-ID "103432539_110583912" → client "103432539", property "110583912". */
export function splitJid(raw: string | null | undefined): { client: string | null; property: string | null } {
  const s = (raw ?? '').trim()
  if (!s) return { client: null, property: null }
  const [c, p] = s.split('_', 2)
  return { client: c?.trim() || null, property: p?.trim() || null }
}

/** For matching people by name across Jobber's reports: lower case, letters and digits only. */
export function nameKey(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * A "pays automatically" cell → yes / no / unknown. Only this flag is kept, never the text (a "Payment method on file"
 * cell can read "Visa ending 4242"). Customers re-enter cards on Stripe's page; nothing card-like is ever imported.
 */
export function autopayFlag(raw: string | null | undefined): boolean | null {
  const yn = yesNo(raw)
  if (yn !== null) return yn
  const s = (raw ?? '').trim().toLowerCase()
  if (!s) return null
  if (/\b(none|no card|no cards|not set|not enabled|not on file|no payment method|no payment methods|no method|not saved|not added|not active|inactive|removed|off|disabled|n\/a|na)\b|^-+$/.test(s)) return false
  if (/\b(card|visa|mastercard|master card|amex|american express|discover|bank|ach|on file|enabled|on|auto)\b/.test(s)) return true
  return null
}

/** Luhn check on a digit string. */
function luhn(d: string): boolean {
  let sum = 0
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i])
    if (i % 2 === 1) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
  }
  return sum % 10 === 0
}

/**
 * Card networks by leading digits (IIN) and allowed lengths. A number must start like a real card AND pass Luhn, so a
 * phone, ZIP or invoice number almost never qualifies.
 */
function cardBrandLengths(d: string): number[] {
  const n2 = Number(d.slice(0, 2))
  const n3 = Number(d.slice(0, 3))
  const n4 = Number(d.slice(0, 4))
  const all = [13, 14, 15, 16, 17, 18, 19]
  if ([5018, 5020, 5038, 5893, 6304, 6759, 6761, 6762, 6763].includes(n4)) return all // Maestro
  if (d[0] === '4') return [13, 16, 19] // Visa
  if ((n2 >= 51 && n2 <= 55) || (n4 >= 2221 && n4 <= 2720)) return [16] // Mastercard
  if (n2 === 34 || n2 === 37) return [15] // American Express
  if (n4 === 6011 || n2 === 65 || (n3 >= 644 && n3 <= 649)) return [16, 17, 18, 19] // Discover
  if (n2 === 62) return [16, 17, 18, 19] // UnionPay
  if ((n3 >= 300 && n3 <= 305) || n2 === 36 || n2 === 38) return [14] // Diners
  if (n4 >= 3528 && n4 <= 3589) return [16, 17, 18, 19] // JCB
  return []
}

/** The ways cards are written inside longer text: 4-4-4-4(-3), 4-6-5 (Amex), 4-6-4 (Diners), or one unbroken run. */
function cardLayout(groups: string[]): boolean {
  if (groups.length === 1) return true
  const sizes = groups.map((g) => g.length)
  const fours = sizes.slice(0, -1).every((x) => x === 4) && sizes[sizes.length - 1] >= 1 && sizes[sizes.length - 1] <= 4
  return (fours && groups.length >= 4) || sizes.join('-') === '4-6-5' || sizes.join('-') === '4-6-4'
}

/** A phone number sits anywhere in this run of digit groups (3-3-4, 1-3-3-4, or 10–11 digits written together) — the run is no card. */
function phoneShaped(groups: string[]): boolean {
  const sizes = groups.map((g) => g.length)
  for (let i = 0; i < sizes.length; i++) {
    if (sizes[i] === 10 || sizes[i] === 11) return groups.length > 1
    if (sizes[i] === 3 && sizes[i + 1] === 3 && sizes[i + 2] === 4) return true
  }
  return false
}

const isCard = (d: string) => d.length >= 13 && d.length <= 19 && cardBrandLengths(d).includes(d.length) && luhn(d)

/**
 * A payment card number somewhere in the text: 13–19 digits written as one run or in card groups ("4242 4242 4242 4242",
 * "3782-822463-10005") that start like a real card network and pass the Luhn check. Two phone numbers side by side,
 * a phone + gate code, ZIPs and invoice numbers don't. Such values are never imported.
 */
export function looksLikeCardNumber(raw: string | null | undefined): boolean {
  // A run = digit groups joined by spaces, dots or dashes; anything else (letters, "/", ",", "(") ends it.
  for (const run of (raw ?? '').split(/[^\d .-]+/)) {
    const parts = run.split(/[ .-]+/).filter(Boolean)
    if (!parts.length) continue
    // The whole run, however it is grouped ("4242.4242 42424242", "6759-6498-2643-8453"), unless a phone sits anywhere in it.
    if (!phoneShaped(parts) && isCard(parts.join(''))) return true
    // Inside a longer run (a card followed by its expiry digits): only card-style groupings.
    for (let i = 0; i < parts.length; i++) {
      for (let j = i; j < parts.length; j++) {
        const d = parts.slice(i, j + 1).join('')
        if (d.length > 19) break
        if (d.length >= 13 && cardLayout(parts.slice(i, j + 1)) && isCard(d)) return true
      }
    }
  }
  return false
}
