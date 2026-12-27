/**
 * Annual membership packages (pure, client-safe). A package is NOT a second plan system: it is a service plan template whose
 * `included_services` list says what the member gets — { service, how many a year, which months } — billed as one flat
 * monthly price (billing basis per_month) for a term. A plan copies the list at sale, like seasons and steps.
 *
 * Schedule rule (ONE place, used by planVisitDates, the editor's month preview and the crew's visit label):
 *   - a service's N per year are spread evenly over its ticked months (cumulative rounding, so the months sum to exactly N);
 *   - inside a month they land on the plan's visit weekday, spread across that month's weekday dates;
 *   - a date with several services due is ONE visit (one stop, one checklist listing them): the visit key stays
 *     (plan, planned date, 'service'), so nothing about visit storage, idempotency or billing changes.
 * Pure calendar arithmetic on the date's own year/month — daylight saving cannot move anything. Deterministic for any window.
 */

export type IncludedService = {
  /** Stable id inside the list (slug of the name; kept when the name is edited). */
  key: string
  /** What the crew and the member see: a price-book item's name or a typed name. */
  name: string
  /** The price-book item it was picked from (a label only — package price is flat; no price is read from it). */
  item_id: string | null
  /** How many visits a calendar year (1–48). */
  per_year: number
  /** Months it may happen in, 1 = Jan … 12 = Dec, sorted, at least one. */
  months: number[]
  /**
   * A PLAN's copy only (never on a template): the day this entry starts (inclusive) / stops (exclusive). "Change package" ends the
   * old entries at the effective month and adds the new package's entries from it, so visits before that day keep what they were.
   */
  from?: string
  until?: string
}

export const MAX_INCLUDED_SERVICES = 30
export const MAX_PER_YEAR = 48
export const DEFAULT_TERM_MONTHS = 12
export const MAX_TERM_MONTHS = 60
/** A month always has at least 4 of any weekday, so this is the most one service can do in a month. */
const MIN_WEEKDAYS_PER_MONTH = 4

export const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** Quick picks in the "Add service" sheet. */
export const MONTH_QUICK_PICKS: ReadonlyArray<{ label: string; months: number[] }> = [
  { label: 'Mar–Nov', months: [3, 4, 5, 6, 7, 8, 9, 10, 11] },
  { label: 'Year-round', months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
  { label: 'Nov–Feb', months: [1, 2, 11, 12] },
  { label: 'Spring / fall', months: [3, 4, 5, 9, 10, 11] },
]

type R<T> = { ok: true; value: T } | { ok: false; error: string }

/** "Mar–Nov", "Nov–Feb", "Year-round", "Jan, Mar" — the months in plain words (a wrapped run reads from its start). */
export function monthsLabel(months: readonly number[]): string {
  const m = Array.from(new Set(months)).filter((x) => x >= 1 && x <= 12).sort((a, b) => a - b)
  if (m.length === 0) return 'No months'
  if (m.length === 12) return 'Year-round'
  // One run (possibly wrapping the new year)?
  const set = new Set(m)
  const starts = m.filter((x) => !set.has(x === 1 ? 12 : x - 1))
  if (starts.length === 1) {
    const s = starts[0]
    const e = m.find((x) => !set.has(x === 12 ? 1 : x + 1)) as number
    return m.length === 1 ? MONTH_NAMES[s - 1] : `${MONTH_NAMES[s - 1]}–${MONTH_NAMES[e - 1]}`
  }
  return m.map((x) => MONTH_NAMES[x - 1]).join(', ')
}

function slug(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30)
  return /^[a-z]/.test(s) ? s : `s_${s}`.slice(0, 32)
}

/** Pure: a request body's list → clean services, or why not. Blank = none. Keys are kept when sent, else made from the name. */
export function cleanIncludedServices(raw: unknown, allowRange = false): R<IncludedService[]> {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: [] }
  if (!Array.isArray(raw)) return { ok: false, error: 'Included services must be a list' }
  // The cap counts the entries IN FORCE (no stop day). A plan's copy also keeps entries already stopped (until a change is behind
  // today, then they are pruned on the next write), under a generous hard ceiling so the column can never grow without end.
  const inForce = allowRange ? raw.filter((r) => !(r && typeof r === 'object' && typeof (r as Record<string, unknown>).until === 'string' && (r as Record<string, unknown>).until)).length : raw.length
  if (inForce > MAX_INCLUDED_SERVICES) return { ok: false, error: `At most ${MAX_INCLUDED_SERVICES} included services` }
  if (raw.length > MAX_INCLUDED_SERVICES * 4) return { ok: false, error: 'Too many earlier package entries on this plan' }
  const out: IncludedService[] = []
  const keys = new Set<string>()
  for (const r of raw) {
    const o = r && typeof r === 'object' ? (r as Record<string, unknown>) : {}
    const name = typeof o.name === 'string' ? o.name.replace(/\s+/g, ' ').trim().slice(0, 80) : ''
    if (!name) return { ok: false, error: 'Give each included service a name' }
    const n = typeof o.per_year === 'number' ? o.per_year : Number(o.per_year)
    if (!Number.isInteger(n) || n < 1 || n > MAX_PER_YEAR) return { ok: false, error: `${name}: how many a year is 1 to ${MAX_PER_YEAR}` }
    const monthsIn = Array.isArray(o.months) ? o.months : []
    const months = Array.from(new Set(monthsIn.map((x) => Number(x)))).sort((a, b) => a - b)
    if (months.length === 0 || months.some((x) => !Number.isInteger(x) || x < 1 || x > 12)) return { ok: false, error: `${name}: check at least one month` }
    if (n > MIN_WEEKDAYS_PER_MONTH * months.length) return { ok: false, error: `${name}: ${n} a year does not fit in ${months.length} month${months.length === 1 ? '' : 's'} (one visit a week at most)` }
    let key = typeof o.key === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(o.key) ? o.key : slug(name)
    for (let i = 2; keys.has(key); i++) key = `${slug(name).slice(0, 34)}_${i}`
    keys.add(key)
    const itemId = typeof o.item_id === 'string' && o.item_id ? o.item_id.slice(0, 64) : null
    const entry: IncludedService = { key, name, item_id: itemId, per_year: n, months }
    if (allowRange) {
      const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined)
      if (day(o.from)) entry.from = day(o.from)
      if (day(o.until)) entry.until = day(o.until)
    }
    out.push(entry)
  }
  return { ok: true, value: out }
}

/**
 * Reads what the database holds, with the SAME rule as a write (`cleanIncludedServices`, ranges allowed). Never throws and never
 * turns a stored list that fails the rule into "no services": that is `null` (callers treat it as unreadable and fail closed).
 * Nothing / empty = [].
 */
export function readIncludedServices(raw: unknown): IncludedService[] | null {
  if (raw === null || raw === undefined) return []
  const r = cleanIncludedServices(raw, true)
  return r.ok ? r.value : null
}

/** How many of a service fall in calendar month `month` (1–12): even spread by cumulative rounding; 0 outside its months. */
export function serviceCountInMonth(s: Pick<IncludedService, 'per_year' | 'months'>, month: number): number {
  const i = s.months.indexOf(month)
  if (i < 0) return 0
  const k = s.months.length
  return Math.round((s.per_year * (i + 1)) / k) - Math.round((s.per_year * i) / k)
}

const DAY_MS = 86_400_000
const utc = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)), 12)

/** Day-of-month numbers of every `weekday` in a month (always 4 or 5 of them). */
function weekdayDays(year: number, month: number, weekday: number): number[] {
  const first = new Date(Date.UTC(year, month - 1, 1, 12)).getUTCDay()
  const daysIn = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const out: number[] = []
  for (let d = 1 + ((weekday - first + 7) % 7); d <= daysIn; d += 7) out.push(d)
  return out
}

/** Which of w weekday slots carry c visits: spread evenly (0-based indexes, c ≤ w). */
function pickSlots(w: number, c: number): number[] {
  const n = Math.min(c, w)
  const out: number[] = []
  for (let j = 0; j < n; j++) out.push(Math.floor(((2 * j + 1) * w) / (2 * n)))
  return out
}

/** An entry applies on a day unless it starts later or already stopped (plans changed to another package). */
export function activeOn(s: Pick<IncludedService, 'from' | 'until'>, ymd: string): boolean {
  return (!s.from || ymd >= s.from) && (!s.until || ymd < s.until)
}

/** The entries in force on a day: what a plan's card and the editor show. */
export function includedInForce(list: readonly IncludedService[], ymd: string): IncludedService[] {
  return list.filter((s) => activeOn(s, ymd))
}

/**
 * "Change package" on a sold plan: the old package's entries stop at `effectiveDay` (the 1st of the effective month), the new
 * package's start there. Entries that stopped on/before `today` are dropped; ones that stop later stay. A second change before the first took
 * effect is refused by the caller. Pure.
 */
export function switchIncluded(current: readonly IncludedService[], next: readonly IncludedService[], effectiveDay: string, today = ''): IncludedService[] {
  // Entries that stopped on/before today can never apply to a visit that is still to be made: pruned on write.
  const kept = current.filter((s) => !(s.until && s.until <= today)).map((s) => (s.until && s.until <= effectiveDay ? s : { ...s, until: effectiveDay }))
  const taken = new Set(kept.map((s) => s.key))
  const added = next.map((s) => {
    let key = s.key
    for (let i = 2; taken.has(key); i++) key = `${s.key.slice(0, 34)}_${i}`
    taken.add(key)
    return { key, name: s.name, item_id: s.item_id, per_year: s.per_year, months: s.months, from: effectiveDay }
  })
  return [...kept, ...added]
}

/** A template push to a plan that was changed to this package: keep the stopped entries, replace the entries in force, same start day. */
export function refreshCurrentIncluded(current: readonly IncludedService[], next: readonly IncludedService[]): IncludedService[] {
  const stopped = current.filter((s) => s.until)
  const live = current.filter((s) => !s.until)
  const fromDay = live.map((s) => s.from).filter((x): x is string => !!x).sort()[0]
  if (!fromDay || stopped.length === 0) return next.map((s) => ({ ...s }))
  return switchIncluded(stopped, next, fromDay)
}

/** The services due on `ymd` (a date that is the plan's visit weekday); empty when none. Pure and window-independent. */
export function servicesDueOn(all: readonly IncludedService[], ymd: string): IncludedService[] {
  const services = all.filter((x) => activeOn(x, ymd))
  if (!services.length) return []
  const year = Number(ymd.slice(0, 4))
  const month = Number(ymd.slice(5, 7))
  const day = Number(ymd.slice(8, 10))
  const weekday = new Date(utc(ymd)).getUTCDay()
  const days = weekdayDays(year, month, weekday)
  const idx = days.indexOf(day)
  if (idx < 0) return []
  return services.filter((s) => {
    const c = serviceCountInMonth(s, month)
    return c > 0 && pickSlots(days.length, c).includes(idx)
  })
}

/** The visits a calendar month gets for a plan (distinct dates, since services share a stop), for the editor's preview. */
export function visitsInMonth(services: readonly IncludedService[], year: number, month: number, weekday: number): number {
  const days = weekdayDays(year, month, weekday)
  const dates = new Set<number>()
  for (const s of services) {
    const c = serviceCountInMonth(s, month)
    if (c > 0) for (const i of pickSlots(days.length, c)) dates.add(i)
  }
  return dates.size
}

/** Editor preview: per month, how many of EACH service, and how many visits (stops) that makes on the typical weekday. */
export function packagePreview(services: readonly IncludedService[], year = 2027, weekday = 2): Array<{ month: number; label: string; services: number; visits: number }> {
  return MONTH_NAMES.map((label, i) => ({
    month: i + 1,
    label,
    services: services.reduce((sum, s) => sum + Math.min(serviceCountInMonth(s, i + 1), weekdayDays(year, i + 1, weekday).length), 0),
    visits: visitsInMonth(services, year, i + 1, weekday),
  }))
}

/** The last day of a term of `months` payments starting in `start`'s month: start month + months - 1, last day (start 2027-03-15, 12 months → 2028-02-29). */
export function termEndDate(start: string, months: number): string {
  const total = Number(start.slice(5, 7)) - 1 + months - 1
  const ty = Number(start.slice(0, 4)) + Math.floor(total / 12)
  const tm = ((total % 12) + 12) % 12
  return new Date(Date.UTC(ty, tm + 1, 0, 12)).toISOString().slice(0, 10)
}

/** Pure: term months from a body (blank = none). */
export function cleanTermMonths(raw: unknown): R<number | null> {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null }
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > MAX_TERM_MONTHS) return { ok: false, error: `Term is 1 to ${MAX_TERM_MONTHS} months` }
  return { ok: true, value: n }
}

/** The placeholder season a package carries (plans need a season list; the package list decides the visits, not this). */
export const PACKAGE_PLACEHOLDER_SEASONS = Object.freeze([{ from: '01-01', to: '12-31', frequency: 'none' as const }])

/** A visit's one-line name: the plan name, then what is due that day for a package ("Bronze — Mowing, Bed maintenance"). */
export function nameWithServices(planName: string, services: readonly string[] | undefined): string {
  return services && services.length ? `${planName} — ${services.join(', ')}` : planName
}

/** A package's monthly price: its one price tier (the same price rules every template has — no second price field). */
export function packagePrice(t: { pricing: { tiers: Array<{ price: number }> } }): number | null {
  return t.pricing.tiers[0]?.price ?? null
}

// ---------------------------------------------------------------------------------------------------------------------
// Membership months (billing): a package bills its flat monthly fee for every month of its term, visits or not.
// ---------------------------------------------------------------------------------------------------------------------

export const monthAfter = (ym: string): string => {
  const y = Number(ym.slice(0, 4))
  const m = Number(ym.slice(5, 7))
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}

export type PausePeriod = { from: string; to: string | null }

/**
 * Pause periods from a plan's history rows (service_plan_changes: paused / resumed / auto_resumed), oldest first. `dayOf` turns a timestamp into the company's calendar day; `from` = the day
 * it was paused, `to` = the day it resumed (null = still paused). A resume with no open pause, or a second pause while paused, is ignored.
 */
export function pausePeriodsFromChanges(rows: ReadonlyArray<{ action: string; changed_at: string }>, dayOf: (iso: string) => string): PausePeriod[] {
  const sorted = [...rows].sort((a, b) => (a.changed_at < b.changed_at ? -1 : a.changed_at > b.changed_at ? 1 : 0))
  const out: PausePeriod[] = []
  for (const r of sorted) {
    const day = dayOf(r.changed_at) // the company's own day (service-plans `ymdInZone` with orgs.timezone), never the UTC slice
    const open = out.length > 0 && out[out.length - 1].to === null
    if (r.action === 'paused') {
      if (!open) out.push({ from: day, to: null })
    } else if (r.action === 'resumed' || r.action === 'auto_resumed') {
      if (open) out[out.length - 1].to = day
    }
  }
  return out
}

/**
 * The months (YYYY-MM, oldest first) a package plan bills a flat fee for, inside [fromMonth, toMonth]: the month containing the
 * start date bills in full, then every following month up to the end date's month, so a term of N months is N payments
 * (start Mar 15, 12 months, end Feb 29 = Mar ... Feb).
 * A month whose 1st falls inside a pause period (paused on/before it, resumed after it) is not billed; earlier and later months are.
 * The start month counts as covered from the start date.
 * `pauses` come from `pausePeriodsFromChanges`. A plan that is paused now but has no open pause in its history (unreadable or
 * missing) bills nothing: the safe answer.
 * Plans without included services are not packages: [] (they keep the visit-based rule).
 */
export function memberMonths(p: { start_date: string; end_date: string | null; status: string; included_services?: readonly unknown[] | null }, fromMonth: string, toMonth: string, pauses: readonly PausePeriod[] = []): string[] {
  if (!p.included_services || p.included_services.length === 0) return []
  if (p.status === 'paused' && !pauses.some((x) => x.to === null)) return []
  const startMonth = p.start_date.slice(0, 7) // the month containing the start date bills in full
  const endMonth = p.end_date ? p.end_date.slice(0, 7) : null
  const out: string[] = []
  for (let m = fromMonth > startMonth ? fromMonth : startMonth; m <= toMonth && (!endMonth || m <= endMonth); m = monthAfter(m)) {
    const first = m === startMonth && p.start_date > `${m}-01` ? p.start_date : `${m}-01` // the start month counts as covered from the start date
    if (pauses.some((x) => x.from <= first && (x.to === null || first < x.to))) continue
    out.push(m)
  }
  return out
}

/** "Mowing · Leaf removal · Bed maintenance +2 more": a package card's one-line "what's included" (the first `max` service names, then a count). */
export function includedSummary(services: ReadonlyArray<{ name: string }>, max = 3): string {
  const names = services.map((s) => s.name.trim()).filter(Boolean)
  const shown = names.slice(0, max).join(' · ')
  return names.length > max ? `${shown} +${names.length - max} more` : shown
}

/** "Jan 2027" from YYYY-MM (or a YYYY-MM-DD day). */
export function monthYearLabel(ym: string): string {
  return `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1] ?? ''} ${ym.slice(0, 4)}`
}

/** "12 months, Jan 2027 – Dec 2027": a package's term from its start day (the start month is the first paid month, `memberMonths`). */
export function termLabel(start: string, months: number): string {
  return `${months} month${months === 1 ? '' : 's'}, ${monthYearLabel(start)} – ${monthYearLabel(termEndDate(start, months))}`
}

/**
 * The package terms line on the quote, approval PDF and confirmation email (Nathan, 2026-12-05: a package continues month to month
 * after its term). Says nothing about cancelling early either way: that policy is the owner's to decide (TODO in the rules file).
 */
export function packageTermsLine(months: number): string {
  return `${months}-month membership, billed monthly. Continues month to month after that until cancelled.`
}

/** "Mowing 28× · Aeration 1×": what is included with how many of each (zero counts left out), through the one summary line. */
export function includedCountsLine(services: ReadonlyArray<Pick<IncludedService, 'key' | 'name'>>, counts: ReadonlyMap<string, number>): string {
  const shown = services.filter((s) => (counts.get(s.key) ?? 0) > 0).map((s) => ({ name: `${s.name.trim()} ${counts.get(s.key)}×` }))
  return includedSummary(shown, shown.length)
}

/**
 * A package's default start: the 1st of the first month that is at least 7 days after `today` (the company's day, YYYY-MM-DD).
 * Dec 4 -> Jan 1; Dec 25 -> Jan 1 (exactly 7 days); Dec 26 -> Feb 1. Pure calendar maths on the day's own numbers (no time zone, no DST).
 */
export function packageStartDefault(today: string): string {
  const d = new Date(utc(today) + 7 * DAY_MS)
  const y = d.getUTCFullYear()
  const m = d.getUTCMonth() + 1
  if (d.getUTCDate() === 1) return `${y}-${String(m).padStart(2, '0')}-01`
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
}

/**
 * After its term a package continues month to month (Nathan, 2026-12-05). The first day past the term (`termEnd` is the last day
 * of a month, `termEndDate`) once `today` (the company's day) is past it; null while the term runs or when no term is recorded.
 */
export function monthToMonthSince(termEnd: string | null | undefined, today: string): string | null {
  if (!termEnd || !/^\d{4}-\d{2}-\d{2}$/.test(termEnd) || today <= termEnd) return null
  return `${monthAfter(termEnd.slice(0, 7))}-01`
}
