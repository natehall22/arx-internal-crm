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
export type PointsVersion = { from: string; on: boolean; values: PerAction; caps: PerAction; focus: Focus | null }

/** Full days after a work day before its points are added: cancelled work drops out first. */
export const POINTS_WAIT_DAYS = 3
/** A longer gap (Sisu switched off, a long outage) is not paid late. */
export const MAX_CATCH_UP_DAYS = 14
export const MAX_ACTION_POINTS = 10_000
export const MAX_DAILY_CAP = 1_000
export const FOCUS_TIMES = [2, 3, 4, 5] as const
export const MAX_FOCUS_DAYS = 62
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
      return values && caps && Number.isFinite(at) ? [{ from: new Date(at).toISOString(), on: v.on === true, values, caps, focus: readFocus(v.focus) }] : []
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

/** Is this day inside the focus? Days are the company's calendar days, so the clock changes in March and November don't matter. */
export const focusOn = (focus: Focus | null, ymd: string): boolean => !!focus && focus.startsOn <= ymd && ymd <= focus.endsOn

/** What one action was worth at an instant: points, the most that count that day, and the focus multiplier (1 = none). */
export function priceAt(versions: readonly PointsVersion[], metric: RankMetric, atMs: number, timeZone: string): { points: number; cap: number; times: number } {
  const v = versionAt(versions, atMs)
  if (!v?.on || !v.values[metric]) return { points: 0, cap: 0, times: 1 }
  const times = focusOn(v.focus, ymdInZone(new Date(atMs), timeZone)) && v.focus!.metrics.includes(metric) ? v.focus!.times : 1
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

export function cleanValues(body: Record<string, unknown>): { value: Pick<PointsVersion, 'on' | 'values' | 'caps'> } | { error: string } {
  const values = perAction(body.values, 0, MAX_ACTION_POINTS)
  if (!values) return { error: 'Points are whole numbers, 0 or more. 0 earns nothing.' }
  const caps = perAction(body.caps, 1, MAX_DAILY_CAP)
  if (!caps) return { error: 'The most per day is a whole number from 1 to 1,000.' }
  if (typeof body.on !== 'boolean') return { error: 'Say if points for work are on or off.' }
  if (body.on && RANK_METRICS.every((m) => values[m] === 0)) return { error: 'Give at least one action points, or turn it off.' }
  return { value: { on: body.on, values, caps } }
}

export function cleanFocus(body: Record<string, unknown>, values: PerAction, today: string): { value: Focus } | { error: string } {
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
  return { value: { metrics, times, startsOn, endsOn } }
}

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

/** What was already an appointment sat or a sale before points began: a later re-save moves its date, and it must not pay. */
export type WorkedBefore = { at: string; sat: ReadonlySet<string>; sales: ReadonlySet<string> }

/**
 * The ledger rows a finished day earns. Doors and contacts: one row per person per day. Appointments and sales: one row each,
 * keyed by the thing itself, so an outcome saved again or an agreement signed again on another day never pays the same person twice.
 * The daily limit counts the first ones of the day, in time order.
 */
export function dayLedgerRows(args: {
  day: string
  rows: PeriodMetricRows
  people: ReadonlyArray<{ user_id: string; lane: Lane }>
  versions: readonly PointsVersion[]
  timeZone: string
  contactDispositionIdSet: Set<string>
  before?: readonly WorkedBefore[]
  words?: ActionWords
}): WorkLedgerRow[] {
  const words = args.words ?? actionWords()
  const when = shortDay(args.day)
  const workedBefore = (kind: 'sat' | 'sales', id: string, atMs: number) => (args.before ?? []).some((b) => b[kind].has(id) && atMs >= Date.parse(b.at))
  const out: WorkLedgerRow[] = []
  for (const p of args.people) {
    const mine = creditedRows(args.rows, new Set([p.user_id]), { setterLane: p.lane === 'setters', contactDispositionIdSet: args.contactDispositionIdSet })
    const things: Record<RankMetric, Array<{ at: string; id?: string }>> = {
      doors: mine.doors,
      contacts: mine.contacts,
      set: mine.set,
      sat: mine.sat.map((r) => ({ at: r.at, id: r.opportunity_id })),
      sales: mine.sales.map((r) => ({ at: r.at, id: r.key ?? r.opportunity_id })),
    }
    for (const metric of RANK_METRICS) {
      const list = things[metric]
        .map((r) => ({ ...r, ms: Date.parse(r.at) }))
        .filter((r) => !((metric === 'sat' || metric === 'sales') && r.id && workedBefore(metric, r.id, r.ms)))
        .sort((a, b) => a.ms - b.ms || String(a.id ?? '').localeCompare(String(b.id ?? '')))
      const perDay = metric === 'doors' || metric === 'contacts'
      let paid = 0
      let points = 0
      let priced = 0
      let times = 1
      for (const r of list) {
        const price = priceAt(args.versions, metric, r.ms, args.timeZone)
        if (price.points <= 0) continue
        priced++
        if (paid >= price.cap) continue
        paid++
        points += price.points
        times = Math.max(times, price.times)
        if (!perDay && r.id) {
          out.push({ user_id: p.user_id, delta: price.points, reason: `${words[metric].one}${price.times > 1 ? ` (focus ×${price.times})` : ''} · ${when}`, source: 'work', source_key: `work:${metric}:${r.id}:${p.user_id}`, work_day: args.day })
        }
      }
      if (perDay && points > 0) {
        const count = paid === 1 && priced === 1 ? words[metric].one : priced > paid ? `${paid} of ${priced} ${words[metric].many} (daily limit)` : `${paid} ${words[metric].many}`
        out.push({ user_id: p.user_id, delta: points, reason: `${count}${times > 1 ? ` (focus ×${times})` : ''} · ${when}`, source: 'work', source_key: `work:${metric}:${args.day}:${p.user_id}`, work_day: args.day })
      }
    }
  }
  return out
}
