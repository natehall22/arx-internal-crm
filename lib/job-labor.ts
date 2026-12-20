/**
 * Job labor — who worked a job, for how long, against what was expected (pure, client-safe).
 *
 * No second time engine: a person's hours on a job are `stopWorkIntervals` (lib/time-tracking.ts), the same rule the job's
 * labor COST line uses (`syncTimeFeeds`), so the hours shown here and the dollars on the ledger always come from the same time.
 * Measured job time only (Start job → Stop job, minus lunch). Drive / shop time the day clock shares out to jobs is cost-only and
 * is NOT counted here (it is in the ledger's labor dollars). Only closed clocks count; a forgotten clock is capped by the clock's
 * own `autoCloseForgotten`, a clock still running is shown as "on the clock" and not added.
 *
 * Work type = the stop's trade (`work_orders.trade`), else the job's own trade (`production_jobs.job_type`, not `mixed`). The
 * company's trades ARE the grouping (a lawn & landscape company keeps sod + plants under one trade and tractor work under another),
 * so there is no mapping setting.
 *
 * Averages (`averageHoursPerUnit`) are the ONE place "hours per pallet / per unit" is worked out: weighted by units (Σ crew hours ÷
 * Σ units), never an average of per-job averages; jobs with no job time or no units are left out and counted.
 */
import { entryStops, isSplitEntry, localYmd, mergeIntervals, stopShareSeconds, stopWorkIntervals, totalSeconds, type Interval, type TimeEntry } from '@/lib/time-tracking'

export const NO_WORK_TYPE = 'No work type'

export type PersonLabor = { userId: string; name: string; seconds: number; days: number; onClockNow: boolean }
export type WorkTypeLabor = { trade: string | null; label: string; seconds: number; people: number }
export type CrewLabor = { subId: string; seconds: number; people: number }
/** One crew's hours of one work type on the job (the report's crew + work type filters read this). */
export type CrewTypeLabor = { subId: string | null; trade: string | null; seconds: number; userIds: string[] }

export type JobLaborSummary = {
  people: PersonLabor[]
  /** Σ every person's job hours (man-hours). */
  crewSeconds: number
  /** Wall clock with anyone on the job (overlaps once): "3 hours on site with 4 people". */
  onSiteSeconds: number
  /** People with any job time. */
  crewSize: number
  /** Local work days with job time. */
  days: number
  byWorkType: WorkTypeLabor[]
  /** Crews (sub_contractors) by job seconds, most first: the first is the job's main crew. */
  crews: CrewLabor[]
  /** Hours split by (crew the tap was filed under, work type). */
  cells: CrewTypeLabor[]
  /** Clocks still running on this job (not counted yet). */
  openClocks: number
}

export type LaborInput = {
  /** Work entries tapped on this job (removed ones already left out; open ones allowed). */
  jobWork: readonly TimeEntry[]
  /** Each person's own entries around those days (breaks, day clock) — the same set job costing reads. */
  personEntries: ReadonlyMap<string, readonly TimeEntry[]>
  names: ReadonlyMap<string, string>
  timeZone: string
  dayFirst: boolean
  /** Trade slug of a stop (work order), when known. */
  tradeOfStop: (workOrderId: string) => string | null
  /** The job's own trade (job_type); `mixed` / unknown → null. */
  jobTrade: string | null
  tradeLabel: (slug: string) => string
  /**
   * The job these entries are summed for. Needed when `jobWork` holds "Start on several lots" entries: such an entry gives this
   * job only its even share (`stopShareSeconds`), the same split job costing uses. Absent = every entry counts whole.
   */
  jobId?: string
}

const iv = (e: TimeEntry): Interval => ({ start: Date.parse(e.startedAt), end: Date.parse(e.endedAt!) })

export function summarizeJobLabor(input: LaborInput): JobLaborSummary {
  const closed = input.jobWork.filter((e) => e.kind === 'work' && e.userId && e.endedAt)
  const openClocks = input.jobWork.filter((e) => e.kind === 'work' && e.userId && !e.endedAt)
  const onJob = (st: { jobId: string | null }) => st.jobId === input.jobId
  const split = (e: TimeEntry) => !!input.jobId && isSplitEntry(e)
  // A several-lots entry's stop on THIS job (its own work order is the first lot's).
  const stopOf = (e: TimeEntry): string | null => (split(e) ? entryStops(e).find(onJob)?.workOrderId ?? null : e.workOrderId)
  const tradeOf = (e: TimeEntry): string | null => {
    const wo = stopOf(e)
    return (wo ? input.tradeOfStop(wo) : null) ?? input.jobTrade
  }
  const users = Array.from(new Set(closed.map((e) => e.userId!)))
  const people: PersonLabor[] = []
  const all: Interval[] = []
  const days = new Set<string>()
  const cells = new Map<string, { subId: string | null; trade: string | null; seconds: number; people: Set<string> }>()
  const sharedSets = new Map<string, { e: TimeEntry; list: Interval[] }>()
  for (const userId of users) {
    const mine = closed.filter((e) => e.userId === userId)
    const own = input.personEntries.get(userId) ?? []
    const rawNet = (list: TimeEntry[]) => stopWorkIntervals(list.map(iv), own, { timeZone: input.timeZone, dayFirst: input.dayFirst })
    // Seconds on this job: ordinary entries merged as before; each several-lots entry trimmed by the same rule, then its share.
    const secondsOf = (list: TimeEntry[]) =>
      totalSeconds(rawNet(list.filter((e) => !split(e)))) + list.filter(split).reduce((t, e) => t + stopShareSeconds(e, totalSeconds(rawNet([e])), onJob), 0)
    const whole = rawNet(mine.filter((e) => !split(e)))
    const seconds = secondsOf(mine)
    const myDays = new Set([...whole, ...mine.filter(split).flatMap((e) => rawNet([e]))].map((i) => localYmd(i.start, input.timeZone)))
    myDays.forEach((d) => days.add(d))
    all.push(...whole)
    // On-site wall clock for several-lots time: per set of lots, everyone's trimmed stretches are merged (overlaps once), then
    // this lot's share of the union (below).
    for (const e of mine.filter(split)) {
      const key = entryStops(e).map((st) => st.jobId).join(',')
      const g = sharedSets.get(key) ?? { e, list: [] as Interval[] }
      g.list.push(...rawNet([e]))
      sharedSets.set(key, g)
    }
    // Per (crew, work type): the person's taps of that crew and type only (one open clock per person, so cells never overlap in practice).
    const byCell = new Map<string, { subId: string | null; trade: string | null; list: TimeEntry[] }>()
    for (const e of mine) {
      const trade = tradeOf(e)
      const k = `${e.subId ?? ''}|${trade ?? ''}`
      const c = byCell.get(k) ?? { subId: e.subId ?? null, trade, list: [] }
      c.list.push(e)
      byCell.set(k, c)
    }
    byCell.forEach((c, k) => {
      const s = secondsOf(c.list)
      if (s <= 0) return
      const row = cells.get(k) ?? { subId: c.subId, trade: c.trade, seconds: 0, people: new Set<string>() }
      row.seconds += s
      row.people.add(userId)
      cells.set(k, row)
    })
    if (seconds > 0) people.push({ userId, name: input.names.get(userId) ?? 'Unknown person', seconds, days: myDays.size, onClockNow: false })
  }
  for (const e of openClocks) {
    const p = people.find((x) => x.userId === e.userId)
    if (p) p.onClockNow = true
    else people.push({ userId: e.userId!, name: input.names.get(e.userId!) ?? 'Unknown person', seconds: 0, days: 0, onClockNow: true })
  }
  people.sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name))
  const crewSeconds = people.reduce((t, p) => t + p.seconds, 0)
  const roll = (key: (c: { subId: string | null; trade: string | null }) => string) => {
    const out = new Map<string, { subId: string | null; trade: string | null; seconds: number; people: Set<string> }>()
    cells.forEach((c) => {
      const k = key(c)
      const row = out.get(k) ?? { subId: c.subId, trade: c.trade, seconds: 0, people: new Set<string>() }
      row.seconds += c.seconds
      c.people.forEach((u) => row.people.add(u))
      out.set(k, row)
    })
    return Array.from(out.values())
  }
  return {
    people,
    crewSeconds,
    onSiteSeconds: totalSeconds(mergeIntervals(all)) + Array.from(sharedSets.values()).reduce((t, g) => t + stopShareSeconds(g.e, totalSeconds(mergeIntervals(g.list)), onJob), 0),
    crewSize: people.filter((p) => p.seconds > 0).length,
    days: days.size,
    byWorkType: roll((c) => c.trade ?? '')
      .map((t) => ({ trade: t.trade, label: t.trade ? input.tradeLabel(t.trade) : NO_WORK_TYPE, seconds: t.seconds, people: t.people.size }))
      .sort((a, b) => b.seconds - a.seconds || a.label.localeCompare(b.label)),
    crews: roll((c) => c.subId ?? '')
      .filter((c): c is typeof c & { subId: string } => !!c.subId)
      .map((c) => ({ subId: c.subId, seconds: c.seconds, people: c.people.size }))
      .sort((a, b) => b.seconds - a.seconds || (a.subId < b.subId ? -1 : 1)),
    cells: Array.from(cells.values()).map((c) => ({ subId: c.subId, trade: c.trade, seconds: c.seconds, userIds: Array.from(c.people) })),
    openClocks: openClocks.length,
  }
}

/** Hours, 2 decimals (exact seconds / 3600, the payroll rule; rounding only for display). */
export const hoursOf = (seconds: number): number => Math.round((seconds / 3600) * 100) / 100

export type EstimateSource = 'job' | 'price_book'
export type LaborEstimate = { hours: number | null; source: EstimateSource | null; /** Sold lines whose item has no crew hours per unit. */ linesWithoutHours: number }

/**
 * Expected crew hours: the job's own estimate (`production_jobs.estimated_hours`, set by the office) wins; else Σ qty × the price
 * book's crew hours per unit over the sold lines (only when EVERY counted line has hours, else blank: a partial sum reads as
 * "beat the time" when it isn't). Blank is not zero.
 */
export function laborEstimate(jobHours: number | null | undefined, lines: ReadonlyArray<{ qty: number; hoursPerUnit: number | null }>): LaborEstimate {
  if (typeof jobHours === 'number' && Number.isFinite(jobHours) && jobHours > 0) return { hours: jobHours, source: 'job', linesWithoutHours: 0 }
  const counted = lines.filter((l) => Number.isFinite(l.qty) && l.qty > 0)
  const missing = counted.filter((l) => l.hoursPerUnit == null || !Number.isFinite(l.hoursPerUnit)).length
  if (counted.length === 0 || missing > 0) return { hours: null, source: null, linesWithoutHours: missing }
  const sum = counted.reduce((t, l) => t + l.qty * (l.hoursPerUnit as number), 0)
  return sum > 0 ? { hours: Math.round(sum * 100) / 100, source: 'price_book', linesWithoutHours: 0 } : { hours: null, source: null, linesWithoutHours: 0 }
}

/** actual − estimated (hours, 2 dp); null when either is unknown. Positive = over. */
export function hoursOverEstimate(actualSeconds: number, estimate: number | null): number | null {
  if (estimate == null || actualSeconds <= 0) return null
  return Math.round((actualSeconds / 3600 - estimate) * 100) / 100
}

// ---------------------------------------------------------------------------------------------------------------------
// Averages across jobs
// ---------------------------------------------------------------------------------------------------------------------

export type UnitSource = 'used' | 'sold'
export type UnitJob = {
  jobId: string
  crewSeconds: number
  crewSize: number
  /** Units on the job (pallets used when entered, else sold), null = none known. */
  units: number | null
  unitSource: UnitSource | null
  crewKey: string | null
  crewName: string | null
}

export type CrewAverage = { crewKey: string; crewName: string; jobs: number; units: number; crewHours: number; hoursPerUnit: number; avgCrewSize: number }

export type UnitAverage = {
  jobs: number
  units: number
  crewHours: number
  /** Σ crew hours ÷ Σ units (weighted), null when no job counts. */
  hoursPerUnit: number | null
  /** Fastest / slowest single job (hours per unit). */
  minPerUnit: number | null
  maxPerUnit: number | null
  avgCrewSize: number | null
  /** Jobs left out, and why. */
  leftOut: { noTime: number; noUnits: number; soldOnly: number }
  /** Per crew, fastest (fewest hours per unit) first. */
  byCrew: CrewAverage[]
}

const r2 = (n: number) => Math.round(n * 100) / 100

/**
 * THE average-hours-per-unit rule (report, and later crew incentives' "beat the time" and estimates). A job counts when it has
 * job time AND units (with `actualOnly`, units must be the actual count entered, not the sold scope).
 */
export function averageHoursPerUnit(jobs: readonly UnitJob[], opts: { actualOnly?: boolean } = {}): UnitAverage {
  const leftOut = { noTime: 0, noUnits: 0, soldOnly: 0 }
  const counted: UnitJob[] = []
  for (const j of jobs) {
    if (!(j.crewSeconds > 0)) leftOut.noTime++
    else if (j.units == null || !(j.units > 0)) leftOut.noUnits++
    else if (opts.actualOnly && j.unitSource !== 'used') leftOut.soldOnly++
    else counted.push(j)
  }
  const sum = (list: UnitJob[]) => {
    const units = list.reduce((t, j) => t + (j.units as number), 0)
    const secs = list.reduce((t, j) => t + j.crewSeconds, 0)
    return { units, hours: secs / 3600, size: list.reduce((t, j) => t + j.crewSize, 0) / Math.max(1, list.length) }
  }
  const all = sum(counted)
  const per = counted.map((j) => j.crewSeconds / 3600 / (j.units as number))
  const crews = new Map<string, UnitJob[]>()
  for (const j of counted) {
    const k = j.crewKey ?? ''
    const list = crews.get(k) ?? []
    list.push(j)
    crews.set(k, list)
  }
  const byCrew: CrewAverage[] = Array.from(crews.entries())
    .map(([k, list]) => {
      const s = sum(list)
      return { crewKey: k, crewName: k ? list[0].crewName ?? 'Crew' : 'No crew', jobs: list.length, units: r2(s.units), crewHours: r2(s.hours), hoursPerUnit: r2(s.hours / s.units), avgCrewSize: r2(s.size) }
    })
    .sort((a, b) => a.hoursPerUnit - b.hoursPerUnit || a.crewName.localeCompare(b.crewName))
  return {
    jobs: counted.length,
    units: r2(all.units),
    crewHours: r2(all.hours),
    hoursPerUnit: counted.length ? r2(all.hours / all.units) : null,
    minPerUnit: per.length ? r2(Math.min(...per)) : null,
    maxPerUnit: per.length ? r2(Math.max(...per)) : null,
    avgCrewSize: counted.length ? r2(all.size) : null,
    leftOut,
    byCrew,
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Money (reports:financials only — the caller decides; numbers from the ledger, never typed)
// ---------------------------------------------------------------------------------------------------------------------

/** Profit per crew hour = (sold − direct cost) ÷ crew hours; null when hours or sold are unknown. */
export function profitPerCrewHour(sold: number | null, directCost: number, crewSeconds: number): number | null {
  if (sold == null || !(crewSeconds > 0)) return null
  return r2((sold - directCost) / (crewSeconds / 3600))
}

// ---------------------------------------------------------------------------------------------------------------------
// Report query
// ---------------------------------------------------------------------------------------------------------------------

export const LABOR_REPORT_MAX_DAYS = 366
const YMD = /^\d{4}-\d{2}-\d{2}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SLUG = /^[a-z][a-z0-9_]{0,39}$/

export type LaborReportQuery = {
  from: string
  to: string
  crewId: string | null
  leadUserId: string | null
  development: string | null
  builderId: string | null
  workType: string | null
  unit: string | null
  actualOnly: boolean
}

/** The report's filters from a query string. Dates are company-local days; at most a year at a time. */
export function parseLaborReportQuery(q: { get(name: string): string | null }): { filters: LaborReportQuery } | { error: string } {
  const from = q.get('from') ?? ''
  const to = q.get('to') ?? ''
  if (!YMD.test(from) || !YMD.test(to) || Number.isNaN(Date.parse(`${from}T12:00:00Z`)) || Number.isNaN(Date.parse(`${to}T12:00:00Z`))) return { error: 'Pick a start and end date.' }
  const span = (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000
  if (span < 0) return { error: 'The end date is before the start date.' }
  if (span >= LABOR_REPORT_MAX_DAYS) return { error: 'Pick a range of a year or less.' }
  const id = (name: string): string | null | false => {
    const v = (q.get(name) ?? '').trim()
    if (!v) return null
    return UUID.test(v) ? v : false
  }
  const crewId = id('crew')
  const leadUserId = id('lead')
  const builderId = id('builder')
  if (crewId === false || leadUserId === false || builderId === false) return { error: 'Unknown filter.' }
  const workType = (q.get('workType') ?? '').trim() || null
  if (workType && !SLUG.test(workType)) return { error: 'Unknown work type.' }
  const unit = (q.get('unit') ?? '').trim() || null
  if (unit && unit !== 'pallet' && !UUID.test(unit)) return { error: 'Unknown unit.' }
  const development = (q.get('development') ?? '').trim().slice(0, 200) || null
  return { filters: { from, to, crewId, leadUserId, development, builderId, workType, unit, actualOnly: q.get('actualOnly') === '1' } }
}
