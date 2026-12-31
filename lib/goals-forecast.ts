import { easternWeekdayIndex, listEasternDatesInRange, toEasternDateIso } from '@/lib/goals-period'
import { soldOutlook, type SoldRow } from '@/lib/sold-outlook'

export type ForecastMetricKey =
  | 'doors'
  | 'sets'
  | 'sits'
  | 'sales'
  | 'revenueSigned'
  | 'revenueCollected'

export type RateWindow = '90d' | '180d' | 'all'

export type RateAssumption = {
  key: 'doorToSet' | 'setToSit' | 'sitToSale' | 'setToSaleLag'
  label: string
  kind: 'rate' | 'days'
  value: number | null
  window: RateWindow | null
  sampleSize: number
  note?: string
}

export type ForecastMetricOutput = {
  /** Booked/recorded so far inside the range, up to `asOf`. */
  actual: number
  /** End-of-range expectation, inclusive of `actual`. */
  projectedTotal: number
  goal: number | null
  /** goal − projectedTotal. Positive means short of goal. */
  gapToGoal: number | null
}

export type WeeklyTrendPoint = {
  weekStart: string
  sets: number
  sits: number
  sales: number
}

/** How the range's goal was assembled from per-month `org_monthly_goals` rows. */
export type GoalCoverage = {
  months: string[]
  monthsMissingGoal: string[]
  /** True when the range covers only part of at least one month, so its goal was prorated by day count. */
  prorated: boolean
  /** Months with no row still have a sold goal: the older number from the old Forecast page. Their other targets are missing. */
  olderSoldGoal?: boolean
}

export type ForecastResult = {
  rangeStart: string
  rangeEnd: string
  asOf: string
  metrics: Record<ForecastMetricKey, ForecastMetricOutput>
  weeklyTrend: WeeklyTrendPoint[]
  assumptions: RateAssumption[]
  goalCoverage: GoalCoverage
}

/** Who a record is credited to: the same two people the boards and Team Coaching credit. Left out = not read. */
export type Credited = { setterId?: string | null; closerId?: string | null }

export type HistorySet = Credited & {
  at: string
  opportunityId: string | null
  leadId: string | null
  /** The visit is over and nobody saved what happened: unknown, not a no-show, so it is left out of the set→sit rate. */
  noResult?: boolean
  /** Closed out by the owner as "outcome not recorded" (lib/appointment-closeout.ts): nobody is asked for it again. */
  closedOut?: boolean
  /** false = this inspection did not come from a knocked door (web, call-in, referral): never part of doors→set. */
  fromDoor?: boolean
}

export type HistorySit = Credited & {
  at: string
  opportunityId: string
  leadId: string | null
}

export type HistorySale = Credited & {
  signedAt: string
  projectCost: number
  opportunityId: string | null
}

export type ForecastHistory = {
  doors: string[]
  sets: HistorySet[]
  sits: HistorySit[]
  /** One person's history only: every sit of the company, to look a set's result up in. A visit and its deal can credit different people, so `sits` (theirs) would call it "did not happen". */
  everySit?: HistorySit[]
  sales: HistorySale[]
  /** Signed change orders (their signed delta, on the day signed): part of revenue sold, never a sale. Optional for older callers. */
  changeOrders?: HistorySale[]
  payments: { paidAt: string; amount: number }[]
}

export type ForecastGoals = Partial<Record<ForecastMetricKey, number | null>>

const MS_DAY = 86_400_000

/**
 * A set's outcome is normally recorded on the appointment day, but reps enter it
 * late often enough that grading the last few days as "no-show" understates the rate.
 * Sets scheduled inside this window are excluded from the set→sit denominator.
 */
const SET_TO_SIT_MATURITY_DAYS = 7

/** Fallback maturity/lag when there aren't enough closed sit→sale pairs to measure one. */
const DEFAULT_SIT_TO_SALE_LAG_DAYS = 21

/** A sit older than this is treated as dead pipeline, not a live chance to close. */
const MAX_OPEN_SIT_AGE_DAYS = 90

/** Beyond this, a set/sit-to-signing gap is data entry noise rather than a real sales cycle. */
const MAX_PLAUSIBLE_LAG_DAYS = 180

/** Minimum matured records before a conversion rate is trusted over a wider window (ten could read 75% on a 55% rate). */
export const MIN_RATE_SAMPLE = 20

/** Minimum records before a middle value (sale size, days to sign) is trusted over a wider window. */
const MIN_MEDIAN_SAMPLE = 10

/** Doors are high-volume, so the door→set ratio needs a proportionally larger denominator. */
export const MIN_DOOR_SAMPLE = 100

/** Below this many observed lags, the CDF falls back to a linear ramp. */
const MIN_LAG_CDF_SAMPLE = 8

function inRange(iso: string, start: Date, end: Date, asOf?: Date): boolean {
  const t = new Date(iso).getTime()
  const s = start.getTime()
  const e = (asOf ?? end).getTime()
  return Number.isFinite(t) && t >= s && t < e
}

function median(values: number[]): number {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
  if (sorted.length === 0) return 0
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function percentile(values: number[], p: number): number {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
  if (sorted.length === 0) return 0
  const idx = (sorted.length - 1) * p
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

function daysAgo(asOf: Date, days: number): Date {
  return new Date(asOf.getTime() - days * MS_DAY)
}

function ms(iso: string): number {
  return new Date(iso).getTime()
}

export type StepRecord = { at: string; converted: boolean }

type ConversionRateResult = { rate: number; window: RateWindow; n: number }

const RATE_WINDOWS: { window: RateWindow; days: number }[] = [
  { window: '90d', days: 90 },
  { window: '180d', days: 180 },
  { window: 'all', days: 3650 },
]

/**
 * First window (90d → 180d → all-time) with at least `minN` matured records.
 * `records.at` is when the record entered the stage; `converted` is whether it
 * reached the next stage. Records newer than `maturityDays` are excluded entirely —
 * counting them as failures would drag every rate toward zero.
 */
function pickConversionRate(
  records: StepRecord[],
  asOf: Date,
  maturityDays: number,
  minN = MIN_RATE_SAMPLE
): ConversionRateResult {
  const maturedBefore = daysAgo(asOf, maturityDays).getTime()
  const matured = records.filter((row) => {
    const t = ms(row.at)
    return Number.isFinite(t) && t < maturedBefore
  })

  for (const { window, days } of RATE_WINDOWS) {
    const start = daysAgo(asOf, days).getTime()
    const sample = matured.filter((row) => ms(row.at) >= start)
    if (sample.length >= minN) {
      return { rate: sample.filter((r) => r.converted).length / sample.length, window, n: sample.length }
    }
  }

  const conversions = matured.filter((row) => row.converted).length
  return {
    rate: matured.length > 0 ? conversions / matured.length : 0,
    window: 'all',
    n: matured.length,
  }
}

/**
 * Expected events across the remaining days of the range, using each weekday's own
 * trailing average — Saturday and Sunday knock volume looks nothing like Tuesday's,
 * so a flat daily rate skews any range that doesn't end on a week boundary.
 */
function weekdayRunRate(events: string[], asOf: Date, rangeEnd: Date, historyWeeks = 8): number {
  const asOfMs = asOf.getTime()
  const historyStartMs = daysAgo(asOf, historyWeeks * 7).getTime()

  const weekdayTotals = Array.from({ length: 7 }, () => 0)
  const weeksWithData = new Set<number>()
  let total = 0

  for (const iso of events) {
    const t = ms(iso)
    if (!Number.isFinite(t) || t < historyStartMs || t >= asOfMs) continue
    weekdayTotals[easternWeekdayIndex(iso)] += 1
    weeksWithData.add(Math.floor((asOfMs - t) / (7 * MS_DAY)))
    total += 1
  }

  const flatDaily = total > 0 ? total / (historyWeeks * 7) : 0
  // With a full history every weekday slot has 8 observations, so the per-weekday
  // average stands on its own. With gaps, a weekday that happens to have no history
  // falls back to the flat daily rate rather than projecting zero.
  const hasFullHistory = weeksWithData.size >= historyWeeks

  let projected = 0
  for (const date of listEasternDatesInRange(asOf.toISOString(), rangeEnd.toISOString())) {
    const wd = easternWeekdayIndex(`${date}T12:00:00.000Z`)
    const weekdayAvg = weekdayTotals[wd] / historyWeeks
    projected += hasFullHistory || weekdayAvg > 0 ? weekdayAvg : flatDaily
  }

  return projected
}

/** Key a set to the pipeline record it belongs to: opportunity when present, else lead. */
function setKey(set: HistorySet): string | null {
  if (set.opportunityId) return `opp:${set.opportunityId}`
  if (set.leadId) return `lead:${set.leadId}`
  return null
}

function sitKeys(sit: HistorySit): string[] {
  const keys = [`opp:${sit.opportunityId}`]
  if (sit.leadId) keys.push(`lead:${sit.leadId}`)
  return keys
}

/** Inspections set at a door. */
const doorSets = (sets: HistorySet[]) => sets.filter((s) => s.fromDoor !== false)

/**
 * Doors → sets is a volume ratio, not a per-record join: a knock that books an
 * inspection isn't linked back to the door pin it came from. Measured over whole
 * windows, with doors as the denominator sample.
 */
function computeDoorToSetRate(doors: string[], sets: HistorySet[], asOf: Date): ConversionRateResult {
  const asOfMs = asOf.getTime()
  const countSince = (times: number[], startMs: number) =>
    times.reduce((n, t) => (t >= startMs && t < asOfMs ? n + 1 : n), 0)

  const doorTimes = doors.map(ms)
  const setTimes = doorSets(sets).map((s) => ms(s.at))

  for (const { window, days } of RATE_WINDOWS) {
    const start = daysAgo(asOf, days).getTime()
    const doorCount = countSince(doorTimes, start)
    if (doorCount >= MIN_DOOR_SAMPLE) {
      return { rate: countSince(setTimes, start) / doorCount, window, n: doorCount }
    }
  }

  const doorCount = countSince(doorTimes, -Infinity)
  return {
    rate: doorCount > 0 ? countSince(setTimes, -Infinity) / doorCount : 0,
    window: 'all',
    n: doorCount,
  }
}

/**
 * Share of sets that produced a qualifying inspection outcome on the SAME pipeline
 * record. The previous implementation matched a set to any sit on the same calendar
 * date anywhere in the org, which measured daily activity overlap rather than
 * conversion.
 */
function setToSitRecords(sets: HistorySet[], sits: HistorySit[]): StepRecord[] {
  const sitOppIds = new Set<string>()
  const latestSitByLead = new Map<string, number>()
  for (const sit of sits) {
    const t = ms(sit.at)
    if (!Number.isFinite(t)) continue
    sitOppIds.add(sit.opportunityId)
    if (sit.leadId) {
      const existing = latestSitByLead.get(sit.leadId)
      if (existing == null || t > existing) latestSitByLead.set(sit.leadId, t)
    }
  }

  return sets.filter((set) => !set.noResult).map((set) => {
    // An opportunity is a single deal, so any qualifying outcome on it means this
    // appointment sat. Outcome timestamps are entered by hand and routinely land
    // out of order relative to the appointment, so ordering is NOT required here.
    if (set.opportunityId) {
      return { at: set.at, converted: sitOppIds.has(set.opportunityId) }
    }
    // Lead-keyed fallback: a lead can be re-knocked and span several deals over
    // time, so only credit a sit on or after this appointment's day.
    const latest = set.leadId ? latestSitByLead.get(set.leadId) : undefined
    const setAt = ms(set.at)
    const setDayStart = setAt - (setAt % MS_DAY)
    return { at: set.at, converted: latest != null && latest >= setDayStart }
  })
}

/**
 * Days from a stage timestamp to the opportunity's first signing at or after it.
 * `null` when the opportunity never sold, sold beforehand, or the gap is too large
 * to be a real sales cycle.
 */
function signingLagDays(
  salesByOpp: Map<string, number[]>,
  opportunityId: string,
  fromMs: number,
  beforeMs = Infinity
): { signedAtMs: number; lagDays: number } | null {
  const signings = salesByOpp.get(opportunityId)
  if (!signings || !Number.isFinite(fromMs)) return null

  let earliest = Infinity
  for (const t of signings) {
    if (t >= fromMs && t < beforeMs && t < earliest) earliest = t
  }
  if (!Number.isFinite(earliest)) return null

  const lagDays = Math.round((earliest - fromMs) / MS_DAY)
  if (lagDays < 0 || lagDays > MAX_PLAUSIBLE_LAG_DAYS) return null
  return { signedAtMs: earliest, lagDays }
}

/** Days from sit to signed contract, for sits that did close. Drives maturity + landing math. */
function sitToSaleLagSamples(sits: HistorySit[], salesByOpp: Map<string, number[]>): number[] {
  const lags: number[] = []
  for (const sit of sits) {
    const lag = signingLagDays(salesByOpp, sit.opportunityId, ms(sit.at))
    if (lag) lags.push(lag.lagDays)
  }
  return lags
}

/**
 * Share of sits that became a signed contract on the SAME opportunity. The previous
 * implementation counted a sit as converted if any sale anywhere in the org was
 * signed on or after that date, which made the rate approach 100% by construction.
 */
function sitToSaleRecords(sits: HistorySit[], salesByOpp: Map<string, number[]>): StepRecord[] {
  // A signed contract on the opportunity IS the conversion, regardless of whether
  // it predates the recorded outcome timestamp. Verified against production: 11 of
  // 28 sold opportunities were signed BEFORE their inspection outcome was saved,
  // because reps set the outcome to "Sale" after the paperwork. Requiring the sale
  // to follow the sit discarded those as losses.
  return sits.map((sit) => ({
    at: sit.at,
    converted: (salesByOpp.get(sit.opportunityId)?.length ?? 0) > 0,
  }))
}

function groupSalesByOpp(sales: HistorySale[]): Map<string, number[]> {
  const salesByOpp = new Map<string, number[]>()
  for (const sale of sales) {
    if (!sale.opportunityId) continue
    const t = ms(sale.signedAt)
    if (!Number.isFinite(t)) continue
    const existing = salesByOpp.get(sale.opportunityId)
    if (existing) existing.push(t)
    else salesByOpp.set(sale.opportunityId, [t])
  }
  return salesByOpp
}

/** Days a sit gets before "no sale" counts against the rate: long enough for three of four sales to be signed. */
function sitMaturityDays(lags: number[]): number {
  return lags.length >= MIN_MEDIAN_SAMPLE ? Math.min(60, Math.max(7, Math.round(percentile(lags, 0.75)))) : DEFAULT_SIT_TO_SALE_LAG_DAYS
}

function medianSaleValue(sales: HistorySale[], asOf: Date): { value: number; n: number; window: RateWindow } {
  for (const { window, days } of RATE_WINDOWS) {
    const start = daysAgo(asOf, days)
    const sample = sales.filter((s) => inRange(s.signedAt, start, asOf))
    if (sample.length >= MIN_MEDIAN_SAMPLE) {
      return { value: median(sample.map((s) => s.projectCost)), n: sample.length, window }
    }
  }
  const all = sales.filter((s) => ms(s.signedAt) < asOf.getTime())
  return { value: median(all.map((s) => s.projectCost)), n: all.length, window: 'all' }
}

/** Median days from the first set on an opportunity to its signed contract. */
function medianSetToSaleLag(
  sets: HistorySet[],
  salesByOpp: Map<string, number[]>,
  asOf: Date
): { lagDays: number; n: number; window: RateWindow; samples: number[] } {
  const firstSetByOpp = new Map<string, number>()
  for (const set of sets) {
    if (!set.opportunityId) continue
    const t = ms(set.at)
    if (!Number.isFinite(t)) continue
    const existing = firstSetByOpp.get(set.opportunityId)
    if (existing == null || t < existing) firstSetByOpp.set(set.opportunityId, t)
  }

  const lags: { at: number; lag: number }[] = []
  for (const [oppId, setAt] of Array.from(firstSetByOpp.entries())) {
    const lag = signingLagDays(salesByOpp, oppId, setAt, asOf.getTime())
    if (lag) lags.push({ at: lag.signedAtMs, lag: lag.lagDays })
  }

  for (const { window, days } of RATE_WINDOWS) {
    const start = daysAgo(asOf, days).getTime()
    const sample = lags.filter((l) => l.at >= start).map((l) => l.lag)
    if (sample.length >= MIN_MEDIAN_SAMPLE) {
      return { lagDays: Math.round(median(sample)), n: sample.length, window, samples: sample }
    }
  }
  const all = lags.map((l) => l.lag)
  return {
    lagDays: all.length > 0 ? Math.round(median(all)) : DEFAULT_SIT_TO_SALE_LAG_DAYS,
    n: all.length,
    window: 'all',
    samples: all,
  }
}

/**
 * Cumulative share of eventual conversions that have signed by `days` after entering
 * the stage. Built from observed lags when there are enough of them, otherwise a
 * linear ramp over `fallbackLagDays` (median → half done, 2× median → all done).
 */
function buildLagCdf(lagSamples: number[], fallbackLagDays: number): (days: number) => number {
  const sorted = lagSamples.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b)
  if (sorted.length < MIN_LAG_CDF_SAMPLE) {
    const span = Math.max(1, fallbackLagDays * 2)
    return (days) => (days <= 0 ? 0 : Math.min(1, days / span))
  }
  return (days) => {
    if (days <= 0) return 0
    let count = 0
    for (const lag of sorted) {
      if (lag <= days) count += 1
      else break
    }
    return count / sorted.length
  }
}

/**
 * Expected share of a cohort's eventual conversions that land inside the remaining
 * window, for records that entered the stage `ageDays` ago. A sit that is already
 * older than the whole observed lag distribution contributes nothing — which is what
 * makes stale pipeline stop inflating the projection.
 */
function conversionShareInWindow(
  cdf: (days: number) => number,
  ageDays: number,
  remainingDays: number
): number {
  if (remainingDays <= 0) return 0
  const age = Math.max(0, ageDays)
  return Math.max(0, cdf(age + remainingDays) - cdf(age))
}

function buildMetricOutput(actual: number, projectedTotal: number, goal: number | null): ForecastMetricOutput {
  const total = Math.max(actual, projectedTotal)
  return {
    actual,
    projectedTotal: total,
    goal,
    gapToGoal: goal != null ? goal - total : null,
  }
}

/** Per-week actuals inside the range, for the trend chart. One pass per stage. */
function buildWeeklyTrend(
  sets: HistorySet[],
  sits: HistorySit[],
  sales: HistorySale[],
  rangeStart: Date,
  rangeEnd: Date
): WeeklyTrendPoint[] {
  const startMs = rangeStart.getTime()
  const endMs = rangeEnd.getTime()
  const weekCount = Math.max(1, Math.ceil((endMs - startMs) / (7 * MS_DAY)))

  const points: WeeklyTrendPoint[] = Array.from({ length: weekCount }, (_, i) => ({
    weekStart: toEasternDateIso(new Date(startMs + i * 7 * MS_DAY)),
    sets: 0,
    sits: 0,
    sales: 0,
  }))

  const tally = (iso: string, key: 'sets' | 'sits' | 'sales') => {
    const t = ms(iso)
    if (!Number.isFinite(t) || t < startMs || t >= endMs) return
    points[Math.min(weekCount - 1, Math.floor((t - startMs) / (7 * MS_DAY)))][key] += 1
  }

  for (const set of sets) tally(set.at, 'sets')
  for (const sit of sits) tally(sit.at, 'sits')
  for (const sale of sales) tally(sale.signedAt, 'sales')

  return points
}

const EMPTY_GOAL_COVERAGE: GoalCoverage = {
  months: [],
  monthsMissingGoal: [],
  prorated: false,
}

export function computeForecast(params: {
  rangeStart: Date
  rangeEnd: Date
  asOf: Date
  history: ForecastHistory
  /** Future appointments already on the calendar between `asOf` and `rangeEnd`. */
  knownFutureSets: string[]
  goals: ForecastGoals
  goalCoverage?: GoalCoverage
  /** The company's sold rows and the range as company days (lib/sold-rows.ts): the same ones Reports -> Forecast reads. Left out = the history's own sales. */
  sold?: { rows: SoldRow[]; start: string; end: string; today: string }
}): ForecastResult {
  const { rangeStart, rangeEnd, asOf, history, knownFutureSets, goals } = params
  const asOfClamped = asOf.getTime() < rangeEnd.getTime() ? asOf : rangeEnd
  const remainingDays = Math.max(0, (rangeEnd.getTime() - asOfClamped.getTime()) / MS_DAY)

  const salesByOpp = groupSalesByOpp(history.sales)

  // --- rates ---
  const sitToSaleLags = sitToSaleLagSamples(history.sits, salesByOpp)
  const sitToSaleMaturityDays = sitMaturityDays(sitToSaleLags)
  const sitToSaleLagDays =
    sitToSaleLags.length > 0 ? Math.round(median(sitToSaleLags)) : DEFAULT_SIT_TO_SALE_LAG_DAYS

  const doorToSet = computeDoorToSetRate(history.doors, history.sets, asOfClamped)
  const setToSit = pickConversionRate(setToSitRecords(history.sets, history.sits), asOfClamped, SET_TO_SIT_MATURITY_DAYS)
  const sitToSale = pickConversionRate(sitToSaleRecords(history.sits, salesByOpp), asOfClamped, sitToSaleMaturityDays)
  const saleValue = medianSaleValue(history.sales, asOfClamped)
  const setToSaleLag = medianSetToSaleLag(history.sets, salesByOpp, asOfClamped)

  // --- actuals inside the range ---
  const doorsActual = history.doors.filter((iso) => inRange(iso, rangeStart, rangeEnd, asOfClamped)).length
  const setsInRange = history.sets.filter((s) => inRange(s.at, rangeStart, rangeEnd, asOfClamped))
  const sitsActual = history.sits.filter((s) => inRange(s.at, rangeStart, rangeEnd, asOfClamped)).length
  const salesInRange = history.sales.filter((s) => inRange(s.signedAt, rangeStart, rangeEnd, asOfClamped))
  const revenueActual = salesInRange.reduce((sum, s) => sum + s.projectCost, 0)
    + (history.changeOrders ?? []).filter((c) => inRange(c.signedAt, rangeStart, rangeEnd, asOfClamped)).reduce((sum, c) => sum + c.projectCost, 0)
  const revenueCollectedActual = history.payments
    .filter((p) => inRange(p.paidAt, rangeStart, rangeEnd, asOfClamped))
    .reduce((sum, p) => sum + p.amount, 0)

  // --- doors + sets ---
  const doorsProjected = weekdayRunRate(history.doors, asOfClamped, rangeEnd)
  const setsRunRate = weekdayRunRate(
    history.sets.map((s) => s.at),
    asOfClamped,
    rangeEnd
  )

  // Known future bookings and the run-rate projection describe the SAME remaining
  // days: appointments booked so far are a floor on that total, not an addition to it.
  const knownBooked = knownFutureSets.length
  const setsIncremental = Math.max(0, setsRunRate - knownBooked)
  const futureSets = knownBooked + setsIncremental
  const setsTotal = setsInRange.length + futureSets

  // --- sits ---
  // Sets already inside the range whose record has no qualifying outcome yet.
  const sitKeySet = new Set<string>()
  for (const sit of history.sits) for (const key of sitKeys(sit)) sitKeySet.add(key)
  const setsAwaitingSitRows = setsInRange.filter((s) => {
    const key = setKey(s)
    return !key || !sitKeySet.has(key)
  })
  const setsAwaitingSit = setsAwaitingSitRows.length

  const sitsFromPending = (setsAwaitingSit + futureSets) * setToSit.rate
  const sitsTotal = sitsActual + sitsFromPending

  // --- sales ---
  // Three disjoint cohorts of live pipeline, each weighted by its chance of signing
  // before the range ends.
  const sitToSaleCdf = buildLagCdf(sitToSaleLags, sitToSaleLagDays)
  const setToSaleCdf = buildLagCdf(setToSaleLag.samples, setToSaleLag.lagDays)

  // Cohort 1 — sits already recorded with no sale on the opportunity. Each is
  // weighted by the slice of the lag curve that still lies inside the range, so an
  // old sit that never closed contributes ~nothing.
  const openSitCutoff = daysAgo(asOfClamped, MAX_OPEN_SIT_AGE_DAYS).getTime()
  let salesFromOpenSits = 0
  for (const sit of history.sits) {
    const t = ms(sit.at)
    if (!Number.isFinite(t) || t >= asOfClamped.getTime() || t < openSitCutoff) continue
    // Any sale on the opportunity closes it out — see sitToSaleRecords on why
    // sale-after-sit ordering can't be relied on.
    if ((salesByOpp.get(sit.opportunityId)?.length ?? 0) > 0) continue
    const ageDays = (asOfClamped.getTime() - t) / MS_DAY
    salesFromOpenSits += sitToSale.rate * conversionShareInWindow(sitToSaleCdf, ageDays, remainingDays)
  }

  // Cohort 2 — appointments inside the range that have already happened but have no
  // outcome recorded yet.
  let salesFromAwaitingSit = 0
  for (const set of setsAwaitingSitRows) {
    const ageDays = Math.max(0, (asOfClamped.getTime() - ms(set.at)) / MS_DAY)
    salesFromAwaitingSit +=
      setToSit.rate * sitToSale.rate * conversionShareInWindow(setToSaleCdf, ageDays, remainingDays)
  }

  // Cohort 3 — appointments still to come. They land spread across the remaining
  // window, so on average only half of it is left for them to convert in.
  const salesFromFutureSets =
    futureSets * setToSit.rate * sitToSale.rate * conversionShareInWindow(setToSaleCdf, 0, remainingDays / 2)

  const salesRemaining = salesFromOpenSits + salesFromAwaitingSit + salesFromFutureSets
  const salesTotal = salesInRange.length + salesRemaining
  // Sold dollars: the one projection every screen shows (lib/sold-outlook.ts says why it is not this funnel). Too little sold to
  // use it: the funnel's sales at the typical sale.
  const dayOf = (rows: HistorySale[], sale: boolean) => rows.map((r) => ({ day: toEasternDateIso(r.signedAt), amount: r.projectCost, sale }))
  const outlook = params.sold
    ? soldOutlook(params.sold.rows, params.sold)
    : soldOutlook([...dayOf(history.sales, true), ...dayOf(history.changeOrders ?? [], false)], {
        start: toEasternDateIso(rangeStart),
        end: toEasternDateIso(new Date(rangeEnd.getTime() - MS_DAY / 2)),
        today: toEasternDateIso(asOfClamped),
      })
  const revenueTotal = remainingDays === 0 ? revenueActual
    : outlook.likely !== null ? revenueActual + outlook.likely - outlook.soFar
    : revenueActual + salesRemaining * saleValue.value

  const assumptions: RateAssumption[] = [
    {
      key: 'doorToSet',
      label: 'Door → set rate',
      kind: 'rate',
      value: doorToSet.rate,
      window: doorToSet.window,
      sampleSize: doorToSet.n,
      note: 'Inspections set at a knocked door, per door',
    },
    {
      key: 'setToSit',
      label: 'Set → sit rate',
      kind: 'rate',
      value: setToSit.rate,
      window: setToSit.window,
      sampleSize: setToSit.n,
      note: `Excludes sets from the last ${SET_TO_SIT_MATURITY_DAYS} days — outcome not in yet`,
    },
    {
      key: 'sitToSale',
      label: 'Sit → sale rate',
      kind: 'rate',
      value: sitToSale.rate,
      window: sitToSale.window,
      sampleSize: sitToSale.n,
      note: `Excludes sits from the last ${sitToSaleMaturityDays} days — still deciding`,
    },
    {
      key: 'setToSaleLag',
      label: 'Set → sale lag',
      kind: 'days',
      value: setToSaleLag.lagDays,
      window: setToSaleLag.window,
      sampleSize: setToSaleLag.n,
      note: 'Median days from first appointment to signed contract',
    },
  ]

  return {
    rangeStart: rangeStart.toISOString(),
    rangeEnd: rangeEnd.toISOString(),
    asOf: asOfClamped.toISOString(),
    metrics: {
      doors: buildMetricOutput(doorsActual, doorsActual + doorsProjected, goals.doors ?? null),
      sets: buildMetricOutput(setsInRange.length, setsTotal, goals.sets ?? null),
      sits: buildMetricOutput(sitsActual, sitsTotal, goals.sits ?? null),
      sales: buildMetricOutput(salesInRange.length, salesTotal, goals.sales ?? null),
      revenueSigned: buildMetricOutput(revenueActual, revenueTotal, goals.revenueSigned ?? null),
      // Cash collection is driven by draw schedules and insurance timing, not the
      // sales funnel, so it carries no projection — and the revenue target is a
      // signed-revenue target, so it must not be reused here as a goal.
      revenueCollected: buildMetricOutput(revenueCollectedActual, revenueCollectedActual, null),
    },
    weeklyTrend: buildWeeklyTrend(history.sets, history.sits, history.sales, rangeStart, rangeEnd),
    assumptions,
    goalCoverage: params.goalCoverage ?? EMPTY_GOAL_COVERAGE,
  }
}

// ── The rates, now against the company's own past (Reports -> Forecast) ─────────────────────────────────────────────

export type LearnedStepKey = 'doorToSet' | 'setToSit' | 'sitToSale' | 'quoteToSale'
/** A stretch of the calendar with its name ("Apr to Jun"), as instants on the company's clock. */
export type NamedSpan = { label: string; startMs: number; endMs: number }
export type LearnedStep = {
  key: LearnedStepKey
  /** null = too few to say; `sample` says how few. */
  rate: number | null
  sample: number
  /** Days the rate rests on; null = everything there is. */
  days: number | null
  /** The same rate over everything before those days. */
  before: { rate: number; sample: number } | null
  best: { rate: number; sample: number; label: string } | null
  /** 'same' = the difference is no bigger than chance makes; null = nothing to compare with. */
  move: 'up' | 'down' | 'same' | null
}

/** How many entered a step between two instants, and how many got through it. */
type StepCount = (fromMs: number, toMs: number) => { through: number; entered: number }

/** Counts of any span, by looking up its two ends: each time is read once, however many spans and people ask. */
const countRecords = (records: StepRecord[]): StepCount => {
  const rows = records.map((r) => ({ t: ms(r.at), converted: r.converted })).filter((r) => Number.isFinite(r.t)).sort((a, b) => a.t - b.t)
  const through = [0]
  for (const r of rows) through.push(through[through.length - 1] + (r.converted ? 1 : 0))
  /** How many are before `at`. */
  const before = (at: number) => {
    let [lo, hi] = [0, rows.length]
    while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid].t < at) lo = mid + 1; else hi = mid }
    return lo
  }
  return (from, to) => {
    const [a, b] = [before(from), Math.max(before(from), before(to))]
    return { through: through[b] - through[a], entered: b - a }
  }
}

/** Is the difference between two rates more than chance makes? At the usual `bar`, about one in five differences this size would show up with nothing really different; smaller ones are "about the same". */
export function realGap(a: { rate: number; sample: number }, b: { rate: number; sample: number }, bar = 1.28): boolean {
  const all = (a.rate * a.sample + b.rate * b.sample) / (a.sample + b.sample)
  return Math.abs(a.rate - b.rate) > Math.sqrt(all * (1 - all) * (1 / a.sample + 1 / b.sample)) * bar
}

/** The windows and minimum samples are the ones `pickConversionRate` uses, so this and the Goals page can never disagree on a rate. */
export function learnStep(key: LearnedStepKey, count: StepCount, asOf: Date, maturityDays: number, minSample: number, spans: readonly NamedSpan[]): LearnedStep {
  const until = daysAgo(asOf, maturityDays).getTime()
  const rateOf = (c: { through: number; entered: number }) => ({ rate: c.through / c.entered, sample: c.entered })
  const picked = RATE_WINDOWS.map((w) => ({ ...w, from: daysAgo(asOf, w.days).getTime() })).find((w) => count(w.from, until).entered >= minSample)
  if (!picked) return { key, rate: null, sample: count(-Infinity, until).entered, days: null, before: null, best: null, move: null }
  const now = count(picked.from, until)
  const earlier = picked.window === 'all' ? null : count(-Infinity, picked.from)
  const before = earlier && earlier.entered >= minSample ? rateOf(earlier) : null
  const best = spans
    .map((s) => ({ label: s.label, c: count(s.startMs, Math.min(s.endMs, until)) }))
    .filter((s) => s.c.entered >= minSample)
    .map((s) => ({ ...rateOf(s.c), label: s.label }))
    .sort((a, b) => b.rate - a.rate)[0] ?? null
  let move: LearnedStep['move'] = null
  if (before) move = !realGap(rateOf(now), before) ? 'same' : now.through / now.entered > before.rate ? 'up' : 'down'
  return { key, ...rateOf(now), days: picked.window === 'all' ? null : picked.days, before, best, move }
}

/** Days from an inspection to the signature, over sales signed in a span. Signed before the result was saved = the same day. */
function signLag(history: ForecastHistory, fromMs: number, toMs: number): { days: number; sample: number } {
  const sat = new Map<string, number>()
  for (const s of history.sits) sat.set(s.opportunityId, ms(s.at))
  const lags: number[] = []
  for (const sale of history.sales) {
    const t = ms(sale.signedAt)
    const from = sale.opportunityId ? sat.get(sale.opportunityId) : undefined
    if (from !== undefined && t >= fromMs && t < toMs) lags.push(Math.max(0, Math.round((t - from) / MS_DAY)))
  }
  return { days: Math.round(median(lags)), sample: lags.length }
}

export type LearnedFunnel = {
  steps: LearnedStep[]
  /** Middle number of days from an inspection to its signature. */
  signDays: { now: { days: number; sample: number } | null; before: { days: number; sample: number } | null }
}

/** One person's (or company's) records, counted once. Records are credited to one person each, so a team's rate is its people's parts added. */
export type FunnelParts = { doors: StepCount; sets: StepCount; setToSit: StepCount; sitToSale: StepCount; lags: number[] }
export function funnelParts(history: ForecastHistory): FunnelParts {
  const salesByOpp = groupSalesByOpp(history.sales)
  return {
    doors: countRecords(history.doors.map((at) => ({ at, converted: false }))),
    sets: countRecords(doorSets(history.sets).map((s) => ({ at: s.at, converted: false }))),
    setToSit: countRecords(setToSitRecords(history.sets, history.everySit ?? history.sits)),
    sitToSale: countRecords(sitToSaleRecords(history.sits, salesByOpp)),
    lags: sitToSaleLagSamples(history.sits, salesByOpp),
  }
}
/** The learned steps of these parts together: the same answer as `learnFunnel` over all their records. */
export function learnParts(parts: readonly FunnelParts[], asOf: Date, spans: readonly NamedSpan[] = []): LearnedStep[] {
  const all = (key: Exclude<keyof FunnelParts, 'lags'>): StepCount => (from, to) => parts.reduce((sum, p) => { const c = p[key](from, to); return { through: sum.through + c.through, entered: sum.entered + c.entered } }, { through: 0, entered: 0 })
  const [doors, sets] = [all('doors'), all('sets')]
  return [
    learnStep('doorToSet', (from, to) => ({ through: sets(from, to).entered, entered: doors(from, to).entered }), asOf, 0, MIN_DOOR_SAMPLE, spans),
    learnStep('setToSit', all('setToSit'), asOf, SET_TO_SIT_MATURITY_DAYS, MIN_RATE_SAMPLE, spans),
    learnStep('sitToSale', all('sitToSale'), asOf, sitMaturityDays(parts.flatMap((p) => p.lags)), MIN_RATE_SAMPLE, spans),
  ]
}

export function learnFunnel(history: ForecastHistory, asOf: Date, spans: readonly NamedSpan[]): LearnedFunnel {
  const steps = learnParts([funnelParts(history)], asOf, spans)
  const half = daysAgo(asOf, 180).getTime()
  const enough = (l: { days: number; sample: number }) => (l.sample >= 5 ? l : null)
  return { steps, signDays: { now: enough(signLag(history, half, asOf.getTime())), before: enough(signLag(history, -Infinity, half)) } }
}

/** The quotes a company or a person has sent, as records for {@link learnQuotes}. One approved without being sent counts from its approval. */
export function quoteRecords(rows: readonly { status: string | null; sent_at: string | null; accepted_at: string | null }[], beforeIso: string): StepRecord[] {
  return rows.flatMap((q) => {
    const at = q.sent_at ?? q.accepted_at
    return at && at < beforeIso ? [{ at, converted: !!q.accepted_at || q.status === 'accepted' }] : []
  })
}

/** Quotes sent -> approved, for companies that sell by quote. A quote gets two weeks before "no answer" counts against the rate. */
export const learnQuotes = (quotes: StepRecord[], asOf: Date, spans: readonly NamedSpan[]): LearnedStep =>
  learnStep('quoteToSale', countRecords(quotes), asOf, 14, MIN_RATE_SAMPLE, spans)

/** Goals for one range, in the shape `fetchGoalsForRange` returns. */
export type RangeGoals = { goals: ForecastGoals; coverage: GoalCoverage }

export function computeQuarterCompare(params: {
  rangeA: { start: Date; end: Date }
  rangeB: { start: Date; end: Date }
  asOf: Date
  history: ForecastHistory
  knownFutureSets: string[]
  primary: RangeGoals
  compare: RangeGoals
  sold?: Parameters<typeof computeForecast>[0]['sold']
}): {
  primary: ForecastResult
  compare: ForecastResult
  deltas: Record<ForecastMetricKey, number | null>
} {
  const { rangeA, rangeB, asOf, history, knownFutureSets } = params
  const primary = computeForecast({
    rangeStart: rangeA.start,
    rangeEnd: rangeA.end,
    asOf,
    history,
    knownFutureSets,
    goals: params.primary.goals,
    goalCoverage: params.primary.coverage,
    sold: params.sold,
  })
  const compare = computeForecast({
    rangeStart: rangeB.start,
    rangeEnd: rangeB.end,
    asOf,
    history,
    // The compare range is historical — nothing is still "on the calendar" for it.
    knownFutureSets: [],
    goals: params.compare.goals,
    goalCoverage: params.compare.coverage,
  })

  const deltas = {} as Record<ForecastMetricKey, number | null>
  for (const key of Object.keys(primary.metrics) as ForecastMetricKey[]) {
    deltas[key] = primary.metrics[key].projectedTotal - compare.metrics[key].projectedTotal
  }

  return { primary, compare, deltas }
}
