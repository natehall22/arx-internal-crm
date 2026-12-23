/**
 * The door-sale cancel-by date (FTC Cooling-Off Rule, 16 CFR Part 429). Pure, client-safe, ONE copy.
 *
 * 16 CFR 429.0(c): "Business day. Any calendar day except Sunday or any federal holiday (e.g., New Year's Day, Presidents' Day,
 * Martin Luther King's Birthday, Memorial Day, Independence Day, Labor Day, Columbus Day, Veterans' Day, Thanksgiving Day and
 * Christmas Day)." (checked against eCFR, 2026-12-21). SATURDAY IS A BUSINESS DAY under the rule.
 * 16 CFR 429.1(a): the buyer "may cancel this transaction at any time prior to midnight of the third business day after the date
 * of this transaction" — so day 1 is the first business day AFTER the transaction day.
 *
 * "Any federal holiday" = the legal public holidays of 5 U.S.C. 6103(a), which today also include Juneteenth (June 19, added
 * 2021). When a holiday falls on a Saturday it is observed on the Friday before, on a Sunday the Monday after (5 U.S.C. 6103(b),
 * E.O. 11582). We treat BOTH the calendar date and the observed date as non-business days: that can only give the buyer more
 * time, never less, so the printed deadline is never earlier than the rule allows.
 *
 * Dates are plain calendar days (YYYY-MM-DD). The transaction day comes from the company's time zone (`ymdInZone`), never the
 * phone or the server clock's zone.
 */

const pad = (n: number) => String(n).padStart(2, '0')
const ymdOf = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`

function dowOf(y: number, m: number, d: number): number {
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

/** The n-th given weekday (0 = Sunday) of a month; n = -1 = the last one. */
function nthWeekday(y: number, m: number, weekday: number, n: number): string {
  if (n > 0) {
    const first = dowOf(y, m, 1)
    return ymdOf(y, m, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7)
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const last = dowOf(y, m, lastDay)
  return ymdOf(y, m, lastDay - ((last - weekday + 7) % 7))
}

function shiftYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + days))
  return ymdOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate())
}

/** The legal public holidays of 5 U.S.C. 6103(a) for one year, named, on their calendar date (`key` stays the same every year). */
/** `fixed` = a set calendar date (moves to its observed weekday when it falls on a weekend); the others are a weekday rule. */
export function federalHolidayList(year: number): Array<{ key: string; name: string; date: string; fixed: boolean }> {
  return [
    { key: 'new_year', name: "New Year's Day", date: ymdOf(year, 1, 1), fixed: true },
    { key: 'mlk', name: 'Martin Luther King Jr. Day', date: nthWeekday(year, 1, 1, 3), fixed: false }, // third Monday of January
    { key: 'presidents', name: "Presidents' Day", date: nthWeekday(year, 2, 1, 3), fixed: false }, // third Monday of February
    { key: 'memorial', name: 'Memorial Day', date: nthWeekday(year, 5, 1, -1), fixed: false }, // last Monday of May
    { key: 'juneteenth', name: 'Juneteenth', date: ymdOf(year, 6, 19), fixed: true },
    { key: 'independence', name: 'Independence Day', date: ymdOf(year, 7, 4), fixed: true },
    { key: 'labor', name: 'Labor Day', date: nthWeekday(year, 9, 1, 1), fixed: false }, // first Monday of September
    { key: 'columbus', name: 'Columbus Day', date: nthWeekday(year, 10, 1, 2), fixed: false }, // second Monday of October
    { key: 'veterans', name: 'Veterans Day', date: ymdOf(year, 11, 11), fixed: true },
    { key: 'thanksgiving', name: 'Thanksgiving Day', date: nthWeekday(year, 11, 4, 4), fixed: false }, // fourth Thursday of November
    { key: 'christmas', name: 'Christmas Day', date: ymdOf(year, 12, 25), fixed: true },
  ]
}

/** A fixed-date holiday's observed day when it falls on a weekend (Sat → Fri before, Sun → Mon after), else null. */
export function observedDay(date: string): string | null {
  const [y, m, d] = date.split('-').map(Number)
  const dow = dowOf(y, m, d)
  return dow === 6 ? shiftYmd(date, -1) : dow === 0 ? shiftYmd(date, 1) : null
}

/** Pure: the federal holidays of one year (5 U.S.C. 6103(a)), each with its observed day when it falls on a weekend. */
export function federalHolidays(year: number): Set<string> {
  const out = new Set<string>()
  for (const h of federalHolidayList(year)) {
    out.add(h.date)
    const obs = h.fixed ? observedDay(h.date) : null
    if (obs) out.add(obs)
  }
  return out
}

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** Pure: is this calendar day a business day under 16 CFR 429.0(c)? (Every day but Sunday and federal holidays.) */
export function isCancelBusinessDay(ymd: string): boolean {
  const m = YMD_RE.exec(ymd)
  if (!m) throw new Error(`not a calendar day: ${ymd}`)
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (dowOf(y, mo, d) === 0) return false
  // A Dec 31 can be the observed New Year's Day of the NEXT year (Jan 1 on a Saturday).
  return !federalHolidays(y).has(ymd) && !federalHolidays(y + 1).has(ymd)
}

/** The number of business days the buyer has (16 CFR 429.1(a): "the third business day"). */
export const DOOR_SALE_CANCEL_BUSINESS_DAYS = 3

/** Pure: the last day the buyer may cancel (until midnight of it): the third business day after the transaction day. */
export function cancelByYmd(transactionYmd: string, businessDays: number = DOOR_SALE_CANCEL_BUSINESS_DAYS): string {
  if (!YMD_RE.test(transactionYmd)) throw new Error(`not a calendar day: ${transactionYmd}`)
  let day = transactionYmd
  let counted = 0
  while (counted < businessDays) {
    day = shiftYmd(day, 1)
    if (isCancelBusinessDay(day)) counted++
  }
  return day
}

/** "Tuesday, December 22, 2026" for a calendar day (no zone shift: the day is a plain date). THE one copy (soft wash `washDayLabel` is this). */
export function longDayLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d, 12)))
}
