/**
 * Sisu points for the work itself (2026-12-30, Nathan): what each action is worth, the focus (an action worth more for
 * some days) and the ledger rows one finished day earns. Pure and client-safe; lib/sisu-work-points-db.ts reads and writes.
 *
 *  - Actions ARE the board's metrics (`RANK_METRICS`); the things counted come from `creditedRows`, the rows the boards count.
 *  - Every save adds a VERSION with the moment it starts, so work is always paid at the value that applied when it happened.
 *  - Off until an owner / admin turns it on; nothing before the first `on` version ever has a price.
 */
import { creditedRows, type PeriodMetricRows } from '@/lib/reporting/period-metrics'
import { RANK_METRICS, type Lane, type RankMetric } from '@/lib/reporting/rankings'
import { parseDateValue, ymdInZone } from '@/lib/timezone'
import { isCalendarDateString } from '@/lib/time-frames'

export type PerAction = Record<RankMetric, number>
export type Focus = { metrics: RankMetric[]; times: number; startsOn: string; endsOn: string }
export type PointsVersion = { from: string; on: boolean; values: PerAction; caps: PerAction; /** Current and coming, by first day; never two on the same action on the same day. */ focuses: Focus[] }

/** Full days after a work day before its points are added: cancelled work drops out first. */
export const POINTS_WAIT_DAYS = 3
/** A longer gap (Sisu switched off, a long outage) is not paid late. */
export const MAX_CATCH_UP_DAYS = 14
export const MAX_ACTION_POINTS = 10_000
export const MAX_DAILY_CAP = 1_000
export const FOCUS_TIMES = [2, 3, 4, 5] as const
export const MAX_FOCUS_DAYS = 62
/** Current and coming focuses at once. */
export const MAX_FOCUSES = 6
/** Versions older than this are dropped, except the one still in force then. Longer than any day that can still be paid. */
const KEEP_VERSIONS_MS = 45 * 86_400_000

/** What the settings form starts with (nothing is on until it is saved on). */
export const SUGGESTED_VALUES: PerAction = { doors: 1, contacts: 2, set: 10, sat: 20, sales: 50 }
export const SUGGESTED_CAPS: PerAction = { doors: 100, contacts: 25, set: 5, sat: 5, sales: 3 }

const whole = (v: unknown, min: number, max: number): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isInteger(n) && n >= min && n <= max ? n : null
}
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

function perAction(v: unknown, min: number, max: number): PerAction | null {
  const out = {} as PerAction
  for (const m of RANK_METRICS) {
    const n = whole(obj(v)[m], min, max)
    if (n === null) return null
    out[m] = n
  }
  return out
}

function readFocus(v: unknown): Focus | null {
  const f = obj(v)
  const metrics = RANK_METRICS.filter((m) => Array.isArray(f.metrics) && f.metrics.includes(m))
  const times = whole(f.times, 2, 5)
  const startsOn = String(f.startsOn ?? '')
  const endsOn = String(f.endsOn ?? '')
  if (!metrics.length || times === null || !isCalendarDateString(startsOn) || !isCalendarDateString(endsOn) || endsOn < startsOn) return null
  return { metrics, times, startsOn, endsOn }
}

/** `orgs.settings.sisu.points.versions`, oldest first. An unreadable version is dropped (it can never pay a guessed value). */
export function readVersions(settings: unknown): PointsVersion[] {
  const raw = obj(obj(obj(settings).sisu).points).versions
  if (!Array.isArray(raw)) return []
  return raw
    .flatMap((r) => {
      const v = obj(r)
      const values = perAction(v.values, 0, MAX_ACTION_POINTS)
      const caps = perAction(v.caps, 1, MAX_DAILY_CAP)
      const at = Date.parse(String(v.from ?? ''))
      return values && caps && Number.isFinite(at) ? [{ from: new Date(at).toISOString(), on: v.on === true, values, caps, focuses: Array.isArray(v.focuses) ? v.focuses.flatMap((f) => readFocus(f) ?? []) : [] }] : []
    })
    .sort((a, b) => Date.parse(a.from) - Date.parse(b.from))
}

export const latestVersion = (versions: readonly PointsVersion[]): PointsVersion | null => versions[versions.length - 1] ?? null

/** The version in force at an instant, or null (before the first one). */
export function versionAt(versions: readonly PointsVersion[], atMs: number): PointsVersion | null {
  let found: PointsVersion | null = null
  for (const v of versions) if (Date.parse(v.from) <= atMs) found = v
  return found
}

/** The focus on this action on this day, if any. Days are the company's calendar days, so the clock changes in March and November don't matter. */
export const focusFor = (focuses: readonly Focus[], metric: RankMetric, ymd: string): Focus | null => focuses.find((f) => f.metrics.includes(metric) && f.startsOn <= ymd && ymd <= f.endsOn) ?? null

/** What one action was worth at an instant: points, the most that count that day, and the focus multiplier (1 = none). */
export function priceAt(versions: readonly PointsVersion[], metric: RankMetric, atMs: number, timeZone: string): { points: number; cap: number; times: number } {
  const v = versionAt(versions, atMs)
  if (!v?.on || !v.values[metric]) return { points: 0, cap: 0, times: 1 }
  const times = focusFor(v.focuses, metric, ymdInZone(new Date(atMs), timeZone))?.times ?? 1
  return { points: v.values[metric] * times, cap: v.caps[metric], times }
}

/** Add a version starting now; versions too old to matter go. */
export function withVersion(versions: readonly PointsVersion[], next: Omit<PointsVersion, 'from'>, now: Date): PointsVersion[] {
  const last = latestVersion(versions)
  const from = Math.max(now.getTime(), last ? Date.parse(last.from) + 1 : 0)
  const cutoff = now.getTime() - KEEP_VERSIONS_MS
  const kept = versions.filter((v, i) => Date.parse(v.from) >= cutoff || i === versions.length - 1 || Date.parse(versions[i + 1].from) >= cutoff)
  return [...kept, { ...next, from: new Date(from).toISOString() }]
}

// ─── Input ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `shown` = the actions this company has; the others are saved as 0, so they never count as "at least one action". */
export function cleanValues(body: Record<string, unknown>, shown: readonly RankMetric[] = RANK_METRICS): { value: Pick<PointsVersion, 'on' | 'values' | 'caps'> } | { error: string } {
  const values = perAction(body.values, 0, MAX_ACTION_POINTS)
  if (!values) return { error: 'Points are whole numbers, 0 or more. 0 earns nothing.' }
  for (const m of RANK_METRICS) if (!shown.includes(m)) values[m] = 0
  const caps = perAction(body.caps, 1, MAX_DAILY_CAP)
  if (!caps) return { error: 'The most per day is a whole number from 1 to 1,000.' }
  if (typeof body.on !== 'boolean') return { error: 'Say if points for work are on or off.' }
  if (body.on && RANK_METRICS.every((m) => values[m] === 0)) return { error: 'Give at least one action points, or turn it off.' }
  return { value: { on: body.on, values, caps } }
}

export function cleanFocus(body: Record<string, unknown>, values: PerAction, today: string, others: readonly Focus[] = [], words: ActionWords = actionWords()): { value: Focus } | { error: string } {
  const metrics = Array.isArray(body.metrics) ? RANK_METRICS.filter((m) => (body.metrics as unknown[]).includes(m)) : []
  if (!metrics.length) return { error: 'Pick what to focus on.' }
  if (metrics.some((m) => values[m] === 0)) return { error: 'That action earns 0 points. Give it points first.' }
  const times = whole(body.times, 2, 5)
  if (times === null) return { error: 'Pick how much more it is worth.' }
  const startsOn = String(body.startsOn ?? '')
  const endsOn = String(body.endsOn ?? '')
  if (!isCalendarDateString(startsOn) || !isCalendarDateString(endsOn)) return { error: 'Pick a first and a last day.' }
  if (endsOn < startsOn) return { error: 'The last day is before the first day.' }
  if (endsOn < today) return { error: 'The last day has passed.' }
  if (Math.round((parseDateValue(endsOn).getTime() - parseDateValue(startsOn).getTime()) / 86_400_000) >= MAX_FOCUS_DAYS) return { error: `A focus is ${MAX_FOCUS_DAYS} days at most.` }
  const clash = others.find((f) => f.startsOn <= endsOn && startsOn <= f.endsOn && f.metrics.some((m) => metrics.includes(m)))
  if (clash) return { error: `${words[clash.metrics.find((m) => metrics.includes(m))!].one} already has a focus from ${shortDay(clash.startsOn)} to ${shortDay(clash.endsOn)}. End that one first, or pick other days.` }
  if (others.length >= MAX_FOCUSES) return { error: `${MAX_FOCUSES} focuses at once is the most.` }
  return { value: { metrics, times, startsOn, endsOn } }
}

/**
 * Can this company record an appointment as sat? The boards' view (`rpt_sits`) reads only the outcomes SAVED in settings, so a
 * company that never saved them has no sits at all, whatever defaults the settings screen shows.
 */
export function countsSits(settings: unknown): boolean {
  const list = obj(settings).inspection_outcomes
  const yes = (v: unknown) => v === true || v === 'true'
  return Array.isArray(list) && list.some((o) => !!obj(o).id && yes(obj(o).counts_as_sit) && (obj(o).active == null || yes(obj(o).active)))
}
export const shownMetrics = (canvassing: boolean, settings: unknown): RankMetric[] =>
  RANK_METRICS.filter((m) => (m === 'sat' ? countsSits(settings) : canvassing || (m !== 'doors' && m !== 'contacts')))

// ─── Words ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ActionWords = Record<RankMetric, { one: string; many: string }>
/** `appointment`: the company's own word (service companies), else "Appointment" as the contests say. */
export function actionWords(appointment = 'Appointment'): ActionWords {
  return {
    doors: { one: 'Door knocked', many: 'doors' }, // roofing-ok: shown only with canvassing on (loadEarnInfo, loadPointsSettings)
    contacts: { one: 'Contact made', many: 'contacts' },
    set: { one: `${appointment} set`, many: `${appointment.toLowerCase()}s set` },
    sat: { one: `${appointment} sat`, many: `${appointment.toLowerCase()}s sat` },
    sales: { one: 'Sale', many: 'sales' },
  }
}

export const shortDay = (ymd: string): string => new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).format(parseDateValue(ymd))
export const timesWord = (n: number): string => (n === 2 ? 'double' : n === 3 ? 'triple' : `${n} times`)

// ─── One finished day → ledger rows ──────────────────────────────────────────────────────────────────────────────────

export type WorkLedgerRow = { user_id: string; delta: number; reason: string; source: 'work'; source_key: string; work_day: string }

/**
 * What existed when an action STARTED earning: the appointments sat and the sales then (a later re-save moves their date, and
 * they must not pay), and `set` = appointments set started then (one first booked before `at` does not pay when it is moved).
 */
export type WorkedBefore = { at: string; set: boolean; sat: ReadonlySet<string>; sales: ReadonlySet<string> }

/**
 * An appointment's deal. A reschedule cancels the row and makes a new one with a new id, so "set" is keyed by the deal: `deal`
 * is what a new payment is keyed by, `aliases` every id an earlier payment may carry, `firstAt` when this setter first booked it.
 */
export type SetDeal = { deal: string; aliases: string[]; firstAt: string }

type DayArgs = {
  day: string
  rows: PeriodMetricRows
  people: ReadonlyArray<{ user_id: string; lane: Lane }>
  versions: readonly PointsVersion[]
  timeZone: string
  contactDispositionIdSet: Set<string>
  before?: readonly WorkedBefore[]
  setDeals?: ReadonlyMap<string, SetDeal>
  words?: ActionWords
}
type Item = { ms: number; key: string; keys: string[] }
const ITEM_METRICS = ['set', 'sat', 'sales'] as const
type ItemMetric = (typeof ITEM_METRICS)[number]
export const placeKey = (userId: string, metric: string, day: string) => `${userId}|${metric}|${day}`
const itemKey = (metric: ItemMetric, id: string, userId: string) => `work:${metric}:${id}:${userId}`

/** One person's appointments and sales of the day that may pay, in time order, each deal once. */
function dayItems(args: DayArgs, person: { user_id: string; lane: Lane }, metric: ItemMetric): Item[] {
  const mine = creditedRows(args.rows, new Set([person.user_id]), { setterLane: person.lane === 'setters', contactDispositionIdSet: args.contactDispositionIdSet })
  const raw: Array<{ at: string; id: string; aliases: string[]; firstAt?: string }> =
    metric === 'set'
      ? mine.set.flatMap((r) => {
          if (!r.id) return []
          const d = args.setDeals?.get(r.id)
          return [{ at: r.at, id: d?.deal ?? r.id, aliases: d?.aliases ?? [], firstAt: d?.firstAt }]
        })
      : metric === 'sat'
        ? mine.sat.map((r) => ({ at: r.at, id: r.opportunity_id, aliases: [] }))
        : mine.sales.map((r) => ({ at: r.at, id: r.key ?? r.opportunity_id, aliases: [] }))
  const old = (r: (typeof raw)[number], ms: number) =>
    (args.before ?? []).some((b) => ms >= Date.parse(b.at) && (metric === 'set' ? b.set && !!r.firstAt && Date.parse(r.firstAt) < Date.parse(b.at) : b[metric].has(r.id)))
  const seen = new Set<string>()
  return raw
    .map((r) => ({ r, ms: Date.parse(r.at) }))
    .filter(({ r, ms }) => !old(r, ms))
    .sort((a, b) => a.ms - b.ms || a.r.id.localeCompare(b.r.id))
    .flatMap(({ r, ms }) => {
      const key = itemKey(metric, r.id, person.user_id)
      const keys = Array.from(new Set([key, ...r.aliases.map((a) => itemKey(metric, a, person.user_id))]))
      // Aliases too: one row with only the lead and one with its deal are the same booking.
      if (keys.some((k) => seen.has(k))) return []
      seen.add(key)
      return [{ ms, key, keys }]
    })
}

/** Every ledger key an appointment or sale of this day could already have been paid under. */
export const dayItemKeys = (args: DayArgs): string[] =>
  Array.from(new Set(args.people.flatMap((p) => ITEM_METRICS.flatMap((m) => dayItems(args, p, m).flatMap((i) => i.keys)))))

/**
 * The ledger rows a finished day earns. Doors and contacts: one row per person per day. Appointments and sales: one row each,
 * keyed by the deal, so an outcome saved again, an appointment moved or an agreement signed again never pays the same person twice.
 * `paid` = keys that are not paid again. `used` = how many the ledger already holds per person, action and day (`placeKey`): those
 * places of the daily limit are gone, even when the sale behind one was cancelled later.
 */
export function dayLedgerRows(args: DayArgs & { paid?: ReadonlySet<string>; used?: ReadonlyMap<string, number> }): WorkLedgerRow[] {
  const words = args.words ?? actionWords()
  const when = shortDay(args.day)
  const row = (user_id: string, delta: number, what: string, times: number, source_key: string): WorkLedgerRow => ({ user_id, delta, reason: `${what}${times > 1 ? ` (focus ×${times})` : ''}${DAY_MARK}${when}`, source: 'work', source_key, work_day: args.day })
  const out: WorkLedgerRow[] = []
  for (const p of args.people) {
    const mine = creditedRows(args.rows, new Set([p.user_id]), { setterLane: p.lane === 'setters', contactDispositionIdSet: args.contactDispositionIdSet })
    for (const metric of ['doors', 'contacts'] as const) {
      const priced = mine[metric]
        .map((r) => Date.parse(r.at))
        .sort((a, b) => a - b)
        .map((ms) => priceAt(args.versions, metric, ms, args.timeZone))
        .filter((x) => x.points > 0)
      let count = 0
      let points = 0
      let times = 1
      for (const price of priced) {
        if (count >= price.cap) continue
        count++
        points += price.points
        times = Math.max(times, price.times)
      }
      if (points <= 0) continue
      const what = priced.length > count ? `${count} of ${priced.length} ${words[metric].many} (daily limit)` : count === 1 ? words[metric].one : `${count} ${words[metric].many}`
      out.push(row(p.user_id, points, what, times, `work:${metric}:${args.day}:${p.user_id}`))
    }
    for (const metric of ITEM_METRICS) {
      let used = args.used?.get(placeKey(p.user_id, metric, args.day)) ?? 0
      for (const i of dayItems(args, p, metric)) {
        if (i.keys.some((k) => args.paid?.has(k))) continue
        const price = priceAt(args.versions, metric, i.ms, args.timeZone)
        if (price.points <= 0 || used >= price.cap) continue
        used++
        out.push(row(p.user_id, price.points, words[metric].one, price.times, i.key))
      }
    }
  }
  return out
}

/** Between what was done and the day, in a work row's reason. */
const DAY_MARK = ' · '

/** Points history on screen: a person's work of one day is ONE line ("Mon, Jan 4: 42 doors, Sale"). Other rows are untouched. */
export function groupWorkDays<T extends { id: string; user_id: string; delta: number; reason: string; created_at: string; source: string }>(rows: readonly T[]): T[] {
  const out: T[] = []
  const at = new Map<string, number>()
  const parts = new Map<string, string[]>()
  for (const r of rows) {
    const cut = r.source === 'work' ? r.reason.lastIndexOf(DAY_MARK) : -1
    if (cut < 0) {
      out.push(r)
      continue
    }
    const day = r.reason.slice(cut + DAY_MARK.length)
    // The year keeps "Mon, Jan 4" of two years apart.
    const key = `${r.user_id}|${r.created_at.slice(0, 4)}|${day}`
    const i = at.get(key)
    if (i === undefined) {
      at.set(key, out.length)
      parts.set(key, [])
      out.push({ ...r })
    } else out[i] = { ...out[i], delta: Number(out[i].delta) + Number(r.delta) }
    parts.get(key)!.push(r.reason.slice(0, cut))
    const counted = new Map<string, number>()
    for (const w of parts.get(key)!) counted.set(w, (counted.get(w) ?? 0) + 1)
    const row = out[at.get(key)!]
    row.reason = `${day}: ${Array.from(counted, ([w, n]) => (n > 1 ? `${w} ×${n}` : w)).join(', ')}`
  }
  return out
}
