/**
 * Crew time clock — the rules (pure, client-safe). ONE writer is lib/time-tracking-db.ts; this file decides what a tap
 * means, what counts as paid time, how a week splits into regular / overtime, and which wage-law items to warn about.
 *
 * Paid time for one person = (shift ∪ work ∪ travel) − breaks, where travel is the gap between a work entry closed with
 * "going to the next stop" and that person's next work entry the SAME local day, and a SHIFT is the day clock (Start day
 * → End day: driving, loading, fuel, dump runs — no stop needed). Taking the union means nobody is underpaid when they
 * also tap stops, or forget the day clock. Breaks never auto-deduct anything: a break is only what someone tapped
 * (Break / Lunch) or the office typed. Wage-law items are warnings only.
 *
 * Every time is an instant (ms since epoch / ISO with offset). Local days come from the company's time zone, through
 * Intl / date-fns-tz, so a clock change never adds or loses an hour.
 */
import { fromZonedTime } from 'date-fns-tz'
import { isUuid } from '@/lib/uuid'

export const TIME_KINDS = ['work', 'break', 'equipment', 'shift'] as const
export type TimeKind = (typeof TIME_KINDS)[number]
export const TIME_SOURCES = ['lead_tap', 'self_tap', 'typed', 'auto_closed'] as const
export type TimeSource = (typeof TIME_SOURCES)[number]

export type TimeEntry = {
  id: string
  userId: string | null
  subId: string | null
  workOrderId: string | null
  jobId: string | null
  kind: TimeKind
  startedAt: string
  endedAt: string | null
  source: TimeSource
  endSource: TimeSource | null
  closedForTravel: boolean
  needsReview: boolean
  reviewNote: string | null
  pricebookItemId: string | null
  tappedBy: string | null
  endedBy: string | null
  /** When the end was recorded on the server (a late close of an approved week is paid on the next week). */
  endedRecordedAt?: string | null
  /**
   * "Start on several lots": every stop this ONE work entry is on (2+, its own `workOrderId` / `jobId` first). Its job time
   * is split EVENLY over them (`entryStops` / `stopShareSeconds`); pay never reads this (one entry = one stretch of paid
   * time). null / absent = an ordinary one-stop entry.
   */
  sharedStops?: EntryStop[] | null
  /** "Flag job starts away from the lot" (migration 202612190130): 'away' / 'no_location', written once at a job clock-in. Office only; pay never reads it. */
  startFlag?: 'away' | 'no_location' | null
  /** Meters from the lot at that clock-in (when the phone gave a location). */
  startDistanceM?: number | null
}

/** One stop a work entry is on. */
export type EntryStop = { workOrderId: string | null; jobId: string | null }

/** Most lots one "Start on several lots" tap may carry (sod crews work 2–3 side by side). */
export const MAX_SHARED_STOPS = 6

export function entryFromRow(r: Record<string, unknown>): TimeEntry {
  return {
    id: String(r.id),
    userId: (r.user_id as string | null) ?? null,
    subId: (r.sub_id as string | null) ?? null,
    workOrderId: (r.work_order_id as string | null) ?? null,
    jobId: (r.production_job_id as string | null) ?? null,
    kind: r.kind as TimeKind,
    startedAt: String(r.started_at),
    endedAt: (r.ended_at as string | null) ?? null,
    source: r.source as TimeSource,
    endSource: (r.end_source as TimeSource | null) ?? null,
    closedForTravel: r.closed_for_travel === true,
    needsReview: r.needs_review === true,
    reviewNote: (r.review_note as string | null) ?? null,
    pricebookItemId: (r.pricebook_item_id as string | null) ?? null,
    tappedBy: (r.tapped_by_user_id as string | null) ?? null,
    endedBy: (r.ended_by_user_id as string | null) ?? null,
    endedRecordedAt: (r.ended_recorded_at as string | null) ?? null,
    sharedStops: sharedStopsFromRow(r),
    startFlag: r.start_flag === 'away' || r.start_flag === 'no_location' ? r.start_flag : null,
    startDistanceM: typeof r.start_distance_m === 'number' ? r.start_distance_m : null,
  }
}

/** The shared-stop columns (migration 202612190110) as stops; null when absent (not applied yet) or not a shared entry. */
function sharedStopsFromRow(r: Record<string, unknown>): EntryStop[] | null {
  const wos = r.shared_work_order_ids
  const jobs = r.shared_job_ids
  if (!Array.isArray(wos) || !Array.isArray(jobs) || wos.length < 2 || wos.length !== jobs.length) return null
  return wos.map((w, i) => ({ workOrderId: (w as string | null) ?? null, jobId: (jobs[i] as string | null) ?? null }))
}

/** The stops one work entry's time belongs to: its own, or every lot of a "Start on several lots" entry (split evenly). */
export function entryStops(e: Pick<TimeEntry, 'workOrderId' | 'jobId' | 'sharedStops'>): EntryStop[] {
  return e.sharedStops && e.sharedStops.length >= 2 ? e.sharedStops : [{ workOrderId: e.workOrderId, jobId: e.jobId }]
}

/**
 * The part of `seconds` (whole seconds) that belongs to the stops of an entry matching `on`: an even split over the entry's
 * stops, the remainder spread so the parts of all stops add up to `seconds` EXACTLY (no second lost or doubled). A one-stop
 * entry on the stop → all of it; not on it → 0.
 */
export function stopShareSeconds(e: Pick<TimeEntry, 'workOrderId' | 'jobId' | 'sharedStops'>, seconds: number, on: (s: EntryStop) => boolean): number {
  const stops = entryStops(e)
  const n = stops.length
  let part = 0
  stops.forEach((s, i) => {
    if (on(s)) part += Math.floor((seconds * (i + 1)) / n) - Math.floor((seconds * i) / n)
  })
  return part
}

/** True when the entry is on several stops whose time goes to different places (so it is split, not whole). */
export function isSplitEntry(e: Pick<TimeEntry, 'workOrderId' | 'jobId' | 'sharedStops'>): boolean {
  return entryStops(e).length > 1
}

/**
 * Every column (`*`, server-side reads only — rows always go through `entryFromRow`): the shared-stop columns of migration
 * 202612190110 are read when they exist and simply absent before it, so no reader breaks if the code ships first.
 */
export const TIME_ENTRY_COLUMNS = '*'

// ---------------------------------------------------------------------------------------------------------------------
// Company settings (orgs.settings.timeTracking)
// ---------------------------------------------------------------------------------------------------------------------

export const TIME_TRACKING_SETTINGS_KEY = 'timeTracking'

export type TimeTrackingSettings = {
  /** A clock left running longer than this is stopped at the last tap and flagged (forgot to clock out). */
  autoCloseHours: number
  /** Save the phone's location at each tap (off unless the company turns it on). */
  captureLocation: boolean
  /** Weekly hours after which time is overtime (0 = never split). */
  overtimeAfterHours: number
  /** Warn when a day is longer than this with no break (0 = never). Warning only — nothing is deducted. */
  breakWarningAfterHours: number
  /**
   * Roles (slugs) that may clock THEMSELVES in on a job page without being on a crew (e.g. a working foreman's role).
   * Crew members always can. Field roles (setters, canvassers, inside sales) never can, even if listed.
   */
  selfClockRoles: string[]
  /**
   * "Crews clock in for the day, then at each job." ON: a person's pay on a day with a day clock is Start day → End day
   * minus breaks (job taps and drive gaps inside it add nothing and are never paid twice); job taps are for job costing
   * and hourly billing only; the rest of the day is "Shop / travel" (paid, not costed to any job); clocking in at a job
   * with no day started starts the day at that moment. OFF (the default, and what every company had before): pay is the
   * union of day clock, stop taps and tapped travel, and day time no stop covers is shared over that day's stops for costing.
   */
  dayFirst: boolean
  /**
   * "Crew leads can add items in the field": on a builder's lot the crew phone page offers "Add item" (from the lot's own price
   * list, counts only, never a price; lib/lot-work-db.ts). null = the company default (ON for lawn & landscape, OFF otherwise;
   * crewAddsLotItemsOn in lib/lot-work.ts).
   */
  crewAddItems: boolean | null
  /** A tap that reaches the server more than this many minutes after its stated time is flagged for the office ("came in late"). */
  lateTapFlagMinutes: number
  /**
   * A crew phone link tap (no sign-in) stated more than this many hours before it reaches the server is not written: it is
   * held for the office (Time page → Late crew taps) and counts nowhere until someone applies it. A forwarded link can't
   * write a shift from earlier in the week. Offline taps replayed inside this window go in (flagged).
   */
  crewLinkMaxBackdateHours: number
}

export const DEFAULT_TIME_TRACKING_SETTINGS: Readonly<TimeTrackingSettings> = Object.freeze({
  autoCloseHours: 12,
  captureLocation: false,
  overtimeAfterHours: 40,
  breakWarningAfterHours: 6,
  selfClockRoles: [],
  dayFirst: false,
  crewAddItems: null,
  lateTapFlagMinutes: 15,
  crewLinkMaxBackdateHours: 36,
}) as Readonly<TimeTrackingSettings>

const LIMITS = {
  autoCloseHours: [2, 24],
  overtimeAfterHours: [0, 80],
  breakWarningAfterHours: [0, 16],
  lateTapFlagMinutes: [5, 240],
  // Never past MAX_TAP_AGE_DAYS (the hard limit for every tap).
  crewLinkMaxBackdateHours: [1, 168],
} as const

function numberIn(v: unknown, [lo, hi]: readonly [number, number]): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null
}

/** The settings from `orgs.settings` (or the `timeTracking` object itself). Anything missing or bad is the default. */
export function readTimeTrackingSettings(stored: unknown): TimeTrackingSettings {
  const obj = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {}
  const t = TIME_TRACKING_SETTINGS_KEY in obj && obj[TIME_TRACKING_SETTINGS_KEY] && typeof obj[TIME_TRACKING_SETTINGS_KEY] === 'object' ? (obj[TIME_TRACKING_SETTINGS_KEY] as Record<string, unknown>) : obj
  return {
    autoCloseHours: numberIn(t.autoCloseHours, LIMITS.autoCloseHours) ?? DEFAULT_TIME_TRACKING_SETTINGS.autoCloseHours,
    captureLocation: typeof t.captureLocation === 'boolean' ? t.captureLocation : DEFAULT_TIME_TRACKING_SETTINGS.captureLocation,
    overtimeAfterHours: numberIn(t.overtimeAfterHours, LIMITS.overtimeAfterHours) ?? DEFAULT_TIME_TRACKING_SETTINGS.overtimeAfterHours,
    breakWarningAfterHours: numberIn(t.breakWarningAfterHours, LIMITS.breakWarningAfterHours) ?? DEFAULT_TIME_TRACKING_SETTINGS.breakWarningAfterHours,
    selfClockRoles: cleanRoles(t.selfClockRoles) ?? [],
    dayFirst: t.dayFirst === true,
    crewAddItems: typeof t.crewAddItems === 'boolean' ? t.crewAddItems : null,
    lateTapFlagMinutes: numberIn(t.lateTapFlagMinutes, LIMITS.lateTapFlagMinutes) ?? DEFAULT_TIME_TRACKING_SETTINGS.lateTapFlagMinutes,
    crewLinkMaxBackdateHours: numberIn(t.crewLinkMaxBackdateHours, LIMITS.crewLinkMaxBackdateHours) ?? DEFAULT_TIME_TRACKING_SETTINGS.crewLinkMaxBackdateHours,
  }
}

function cleanRoles(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > 30) return null
  if (!v.every((r) => typeof r === 'string' && /^[a-z0-9_ -]{1,60}$/i.test(r))) return null
  return Array.from(new Set((v as string[]).map((r) => r.trim().toLowerCase())))
}

/** An owner's save: `{ timeTracking: { autoCloseHours: 10, … } }` → keys to merge, or why not. */
export function parseTimeTrackingSettingsPatch(body: unknown): { set: Partial<TimeTrackingSettings> } | { error: string } {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const patch = b.timeTracking && typeof b.timeTracking === 'object' ? (b.timeTracking as Record<string, unknown>) : {}
  const set: Partial<TimeTrackingSettings> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'selfClockRoles') {
      const roles = cleanRoles(v)
      if (!roles) return { error: 'Pick roles from the list' }
      set.selfClockRoles = roles
    } else if (k === 'captureLocation') {
      if (typeof v !== 'boolean') return { error: 'Location must be on or off' }
      set.captureLocation = v
    } else if (k === 'crewAddItems') {
      if (typeof v !== 'boolean' && v !== null) return { error: 'Crew items must be on or off' }
      set.crewAddItems = v
    } else if (k === 'dayFirst') {
      if (typeof v !== 'boolean') return { error: 'Day clock must be on or off' }
      set.dayFirst = v
    } else if (k in LIMITS) {
      const key = k as keyof typeof LIMITS
      const n = numberIn(v, LIMITS[key])
      if (n === null) return { error: `${SETTING_LABELS[key]} must be between ${LIMITS[key][0]} and ${LIMITS[key][1]}` }
      set[key] = n
    } else {
      return { error: `Unknown setting: ${k}` }
    }
  }
  if (Object.keys(set).length === 0) return { error: 'Nothing to save' }
  return { set }
}

const SETTING_LABELS: Record<keyof typeof LIMITS, string> = {
  autoCloseHours: 'Stop a forgotten clock after (hours)',
  overtimeAfterHours: 'Overtime after (hours a week)',
  breakWarningAfterHours: 'Warn about no break after (hours)',
  lateTapFlagMinutes: 'Flag a tap that comes in late after (minutes)',
  crewLinkMaxBackdateHours: 'Refuse crew link taps older than (hours)',
}

// ---------------------------------------------------------------------------------------------------------------------
// Paid time
// ---------------------------------------------------------------------------------------------------------------------

export type Interval = { start: number; end: number }

const ms = (iso: string) => Date.parse(iso)

/** The local calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function localYmd(instantMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instantMs))
}

/** Local wall-clock HH:MM of an instant in a time zone. */
export function localHm(instantMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(instantMs))
}

/**
 * A wall-clock time on a local date → the instant (date-fns-tz, the time zone database). A time skipped by the spring
 * clock change resolves forward; an hour repeated in the fall resolves to its first occurrence.
 */
export function localTimeToInstant(ymd: string, hm: string, timeZone: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hm)) return null
  const d = fromZonedTime(`${ymd}T${hm}:00`, timeZone)
  if (!Number.isFinite(d.getTime())) return null
  // A wall time that doesn't exist (the spring gap) comes back an hour early from date-fns-tz: move it past the gap.
  if (localHm(d.getTime(), timeZone) !== hm || localYmd(d.getTime(), timeZone) !== ymd) {
    const later = new Date(d.getTime() + 3_600_000)
    if (localYmd(later.getTime(), timeZone) === ymd) return later
  }
  return d
}

/**
 * The company's calendar days covering [from, to] (instants, ms), each as the part of that local day inside the range:
 * consecutive, no gap, no overlap. Day edges come from the time zone database (local midnight), so a spring-forward day is
 * 23 h and a fall-back day 25 h. Labor cost is dated by these days (job lines and visit costs, one per day).
 */
export function localDayWindows(from: number, to: number, timeZone: string): Array<{ day: string; start: number; end: number }> {
  const out: Array<{ day: string; start: number; end: number }> = []
  if (!(to > from)) return out
  let day = localYmd(from, timeZone)
  let start = from
  for (let i = 0; i < 400 && start < to; i++) {
    const next = new Date(`${day}T12:00:00Z`)
    next.setUTCDate(next.getUTCDate() + 1)
    const nextDay = next.toISOString().slice(0, 10)
    const midnight = localTimeToInstant(nextDay, '00:00', timeZone)?.getTime() ?? start + 86_400_000
    const end = Math.min(to, midnight)
    out.push({ day, start, end })
    start = end
    day = nextDay
  }
  return out
}

/** Sorted, merged (overlaps and touching joined). */
export function mergeIntervals(list: Interval[]): Interval[] {
  const sorted = list.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start)
  const out: Interval[] = []
  for (const i of sorted) {
    const last = out[out.length - 1]
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end)
    else out.push({ ...i })
  }
  return out
}

/** a − b (both any list; result merged). */
export function subtractIntervals(a: Interval[], b: Interval[]): Interval[] {
  const cut = mergeIntervals(b)
  const out: Interval[] = []
  for (const i of mergeIntervals(a)) {
    let pieces: Interval[] = [i]
    for (const c of cut) {
      const next: Interval[] = []
      for (const p of pieces) {
        if (c.end <= p.start || c.start >= p.end) next.push(p)
        else {
          if (c.start > p.start) next.push({ start: p.start, end: c.start })
          if (c.end < p.end) next.push({ start: c.end, end: p.end })
        }
      }
      pieces = next
    }
    out.push(...pieces)
  }
  return out
}

export function clipIntervals(list: Interval[], from: number, to: number): Interval[] {
  return list.map((i) => ({ start: Math.max(i.start, from), end: Math.min(i.end, to) })).filter((i) => i.end > i.start)
}

export function totalSeconds(list: Interval[]): number {
  return Math.round(list.reduce((s, i) => s + (i.end - i.start), 0) / 1000)
}

export type PaidTime = {
  /** The day clock (shift) minus breaks. */
  shift: Interval[]
  /** Work minus breaks (job time). */
  work: Interval[]
  /** Paid drive time between stops (minus any break taken on the way). */
  travel: Interval[]
  /** Shift ∪ work ∪ travel − breaks: what payroll pays. */
  paid: Interval[]
  breaks: Interval[]
  /** Inside the day clock but on no job tap (shop, loading, driving): paid, never costed to a job. */
  shopTravel: Interval[]
}

/**
 * One person's paid time from their entries (any order, removed ones already left out). Open entries run to `now`
 * when given, else they don't count yet (payroll only takes closed time).
 */
export function paidTime(entries: TimeEntry[], opts: { timeZone: string; now?: number; dayFirst?: boolean }): PaidTime {
  const end = (e: TimeEntry) => (e.endedAt ? ms(e.endedAt) : opts.now ?? null)
  const work: Interval[] = []
  const shifts: Interval[] = []
  const breaks: Interval[] = []
  for (const e of entries) {
    const stop = end(e)
    if (stop == null) continue
    if (e.kind === 'work') work.push({ start: ms(e.startedAt), end: stop })
    else if (e.kind === 'shift') shifts.push({ start: ms(e.startedAt), end: stop })
    else if (e.kind === 'break') breaks.push({ start: ms(e.startedAt), end: stop })
  }
  const works = entries.filter((e) => e.kind === 'work' && end(e) != null).sort((a, b) => ms(a.startedAt) - ms(b.startedAt))
  const travel: Interval[] = []
  for (let i = 0; i < works.length - 1; i++) {
    const a = works[i]
    const b = works[i + 1]
    if (!a.closedForTravel || !a.endedAt) continue
    const from = ms(a.endedAt)
    const to = ms(b.startedAt)
    if (to <= from) continue
    if (localYmd(from, opts.timeZone) !== localYmd(to, opts.timeZone)) continue
    travel.push({ start: from, end: to })
  }
  const workNet = subtractIntervals(work, breaks)
  const shiftNet = subtractIntervals(shifts, breaks)
  const travelNet = subtractIntervals(subtractIntervals(travel, work), breaks)
  const shopTravel = subtractIntervals(shiftNet, workNet)
  if (opts.dayFirst) {
    // A day with a day clock is paid as Start day → End day minus breaks: stop taps and tapped drive gaps that START on
    // such a local day are job costing only. Days with no day clock (old data, a crew that never tapped Start day) keep
    // the union rule exactly.
    const dayKeys = daysOfShifts(shifts, opts.timeZone)
    const onOtherDay = (i: Interval) => !dayKeys.has(localYmd(i.start, opts.timeZone))
    return { shift: shiftNet, work: workNet, travel: travelNet, paid: mergeIntervals([...shiftNet, ...workNet.filter(onOtherDay), ...travelNet.filter(onOtherDay)]), breaks: mergeIntervals(breaks), shopTravel }
  }
  return { shift: shiftNet, work: workNet, travel: travelNet, paid: mergeIntervals([...shiftNet, ...workNet, ...travelNet]), breaks: mergeIntervals(breaks), shopTravel }
}

/**
 * One person's paid time split by local day (company zone), inside [from, to]: `paidSeconds` (what payroll pays that day),
 * `driveSeconds` (the paid drive between stops inside it), `jobSeconds` (paid minus drive: on the job, in the shop) and
 * `breakSeconds` (lunch, never paid). Days with nothing are left out. Display only (pay previews); pay itself is never re-added from
 * it. Pure.
 */
export type PaidDay = { day: string; paidSeconds: number; jobSeconds: number; driveSeconds: number; breakSeconds: number }
export function paidTimeByDay(t: Pick<PaidTime, 'paid' | 'travel' | 'breaks'>, from: number, to: number, timeZone: string): PaidDay[] {
  const out: PaidDay[] = []
  const paidDrive = subtractIntervals(t.travel, subtractIntervals(t.travel, t.paid))
  for (const w of localDayWindows(from, to, timeZone)) {
    const paidSeconds = totalSeconds(clipIntervals(t.paid, w.start, w.end))
    const driveSeconds = totalSeconds(clipIntervals(paidDrive, w.start, w.end))
    const breakSeconds = totalSeconds(clipIntervals(t.breaks, w.start, w.end))
    if (paidSeconds <= 0 && breakSeconds <= 0) continue
    out.push({ day: w.day, paidSeconds, jobSeconds: Math.max(0, paidSeconds - driveSeconds), driveSeconds, breakSeconds })
  }
  return out
}

/**
 * The local days that have a day clock, keyed on the shift's START day only (a 10 PM – 2 AM shift is Monday's day; Tuesday
 * morning's job taps are not inside "a day that has a day clock"). Same rule as hourly billing's day.
 */
export function daysOfShifts(shifts: Interval[], timeZone: string): Set<string> {
  const out = new Set<string>()
  for (const i of shifts) out.add(localYmd(i.start, timeZone))
  return out
}

/**
 * Day first, job costing: job time that starts on a day with a day clock counts only inside the day (the same part payroll
 * pays); job time on days with no day clock is untouched.
 */
export function workInsideDays(work: Interval[], shifts: Interval[], timeZone: string): Interval[] {
  const dayKeys = daysOfShifts(shifts, timeZone)
  return work.flatMap((w) => {
    if (!dayKeys.has(localYmd(w.start, timeZone))) return [w]
    return subtractIntervals([w], subtractIntervals([w], shifts))
  })
}

/**
 * One person's MEASURED time on one stop (job or visit): their stop taps merged (overlapping taps count once), on "day first"
 * trimmed to the day clock on days that have one (the part payroll pays), minus their breaks. Only closed entries count (a
 * forgotten clock is capped by `autoCloseForgotten`, an open one is not time yet). The ONE rule shared by job labor cost
 * (`syncTimeFeeds`) and the job labor view (lib/job-labor.ts) so the hours and the dollars can never disagree.
 */
export function stopWorkIntervals(stopWork: Interval[], personEntries: readonly TimeEntry[], opts: { timeZone: string; dayFirst?: boolean }): Interval[] {
  const closed = (kind: TimeKind) => personEntries.filter((e) => e.kind === kind && e.endedAt).map((e) => ({ start: ms(e.startedAt), end: ms(e.endedAt!) }))
  let mine = mergeIntervals(stopWork)
  if (opts.dayFirst) mine = workInsideDays(mine, closed('shift'), opts.timeZone)
  return subtractIntervals(mine, closed('break'))
}

/** Hours an open day clock may run before the phone asks "still working?": 2 h before the system stops it (never under 1 h). */
export function shiftReminderAfterHours(settings: Pick<TimeTrackingSettings, 'autoCloseHours'>): number {
  return Math.max(1, settings.autoCloseHours - 2)
}

export type StopShare = {
  /** The visit, else `job:<id>` — one share per stop. */
  key: string
  workOrderId: string | null
  jobId: string | null
  /** Day-clock time not covered by any stop tap, given to this stop for its labor cost. */
  allocatedSeconds: number
}

/**
 * Job costing for the day clock. One person's paid shift time that NO stop tap covers (driving, loading, fuel, dump
 * runs) is spread over the completed stops they worked inside that same shift: by each stop's expected hours when every
 * stop has one, else evenly. Pay never reads this (pay = paidTime); a shift with no completed stop gives nothing to any
 * job. The result is the ALLOCATED part — a stop's measured time is its own taps (paidTime.work), kept separate.
 * `from`/`to` clip the uncovered time to a pay week (the stops are still the whole shift's).
 */
export function allocateShiftTime(
  entries: TimeEntry[],
  opts: { expectedHours?: (stop: { workOrderId: string | null; jobId: string | null }) => number | null | undefined; from?: number; to?: number; now?: number; dayFirst?: boolean }
): { stops: StopShare[]; unallocatedSeconds: number } {
  // "Day first": time inside the day on no job is Shop / travel — paid, never given to a job.
  if (opts.dayFirst) return { stops: [], unallocatedSeconds: 0 }
  const t = paidTime(entries, { timeZone: 'UTC', now: opts.now })
  const from = opts.from ?? -Infinity
  const to = opts.to ?? Infinity
  const done = (e: TimeEntry) => (e.endedAt ? ms(e.endedAt) : opts.now ?? null)
  const shiftRaw = mergeIntervals(entries.filter((e) => e.kind === 'shift').flatMap((e) => (done(e) == null ? [] : [{ start: ms(e.startedAt), end: done(e)! }])))
  // Everything inside a shift that is not a stop tap: drive time between stops included (one rule inside a shift).
  const uncovered = subtractIntervals(subtractIntervals(shiftRaw, t.breaks), t.work)
  const stopEntries = entries.filter((e) => e.kind === 'work' && e.endedAt && (e.workOrderId || e.jobId))
  const shares = new Map<string, StopShare>()
  let unallocated = 0
  for (const win of shiftRaw) {
    const mine = clipIntervals(clipIntervals(uncovered, win.start, win.end), from, to)
    const seconds = totalSeconds(mine)
    if (seconds <= 0) continue
    const inWin = new Map<string, { workOrderId: string | null; jobId: string | null }>()
    for (const e of stopEntries) {
      if (ms(e.endedAt!) <= win.start || ms(e.startedAt) >= win.end) continue
      // A "several lots" entry counts every lot as a stop worked inside the shift.
      for (const st of entryStops(e)) if (st.workOrderId || st.jobId) inWin.set(st.workOrderId ?? `job:${st.jobId}`, { workOrderId: st.workOrderId, jobId: st.jobId })
    }
    if (inWin.size === 0) {
      unallocated += seconds
      continue
    }
    const list = Array.from(inWin.entries()).sort(([a], [b]) => (a < b ? -1 : 1))
    const expected = list.map(([, s]) => opts.expectedHours?.(s) ?? null)
    const weights = expected.every((x) => typeof x === 'number' && x > 0) ? (expected as number[]) : list.map(() => 1)
    const sum = weights.reduce((a, b) => a + b, 0)
    let given = 0
    list.forEach(([key, s], i) => {
      const part = i === list.length - 1 ? seconds - given : Math.round((seconds * weights[i]) / sum)
      given += part
      const row = shares.get(key) ?? { key, workOrderId: s.workOrderId, jobId: s.jobId, allocatedSeconds: 0 }
      row.allocatedSeconds += part
      shares.set(key, row)
    })
  }
  return { stops: Array.from(shares.values()), unallocatedSeconds: unallocated }
}

/** Regular / overtime hours for a week's paid seconds. Exact (no rounding to quarter hours): hours = seconds / 3600. */
export function splitOvertime(paidSeconds: number, overtimeAfterHours: number): { regularHours: number; overtimeHours: number } {
  const hours = Math.max(0, paidSeconds) / 3600
  if (!overtimeAfterHours || hours <= overtimeAfterHours) return { regularHours: hours, overtimeHours: 0 }
  return { regularHours: overtimeAfterHours, overtimeHours: hours - overtimeAfterHours }
}

// ---------------------------------------------------------------------------------------------------------------------
// Wage-law warnings (warnings only — nothing is ever deducted or changed by them)
// ---------------------------------------------------------------------------------------------------------------------

export type TimeWarning = { code: 'no_break' | 'long_day' | 'overtime' | 'open_clock' | 'needs_review' | 'outside_day'; day: string | null; text: string }

/** Warnings for one person's week. `days` = the local dates in the week, oldest first. */
export function weekWarnings(entries: TimeEntry[], opts: { timeZone: string; settings: TimeTrackingSettings; weekFrom: number; weekTo: number; now: number }): TimeWarning[] {
  const out: TimeWarning[] = []
  const t = paidTime(entries, { timeZone: opts.timeZone, dayFirst: opts.settings.dayFirst })
  if (opts.settings.dayFirst) {
    // Job time outside the day clock on a day that has one is NOT paid under this rule: say so loudly.
    const shifts = t.shift.length ? entries.filter((e) => e.kind === 'shift' && e.endedAt).map((e) => ({ start: ms(e.startedAt), end: ms(e.endedAt!) })) : []
    const dayKeys = daysOfShifts(shifts, opts.timeZone)
    for (const e of entries) {
      if (e.kind !== 'work' || !e.endedAt || ms(e.startedAt) < opts.weekFrom || ms(e.startedAt) > opts.weekTo) continue
      const day = localYmd(ms(e.startedAt), opts.timeZone)
      if (!dayKeys.has(day)) continue
      const outside = subtractIntervals([{ start: ms(e.startedAt), end: ms(e.endedAt) }], shifts)
      if (totalSeconds(outside) >= 60) out.push({ code: 'outside_day', day, text: `${formatDuration(totalSeconds(outside))} of job time is outside the day clock — not paid. Fix the day times.` })
    }
  }
  const byDay = new Map<string, { paid: number; breaks: number }>()
  for (const i of clipIntervals(t.paid, opts.weekFrom, opts.weekTo)) {
    const d = localYmd(i.start, opts.timeZone)
    const row = byDay.get(d) ?? { paid: 0, breaks: 0 }
    row.paid += (i.end - i.start) / 1000
    byDay.set(d, row)
  }
  for (const i of clipIntervals(t.breaks, opts.weekFrom, opts.weekTo)) {
    const d = localYmd(i.start, opts.timeZone)
    const row = byDay.get(d) ?? { paid: 0, breaks: 0 }
    row.breaks += (i.end - i.start) / 1000
    byDay.set(d, row)
  }
  for (const [day, r] of Array.from(byDay.entries()).sort()) {
    if (opts.settings.breakWarningAfterHours > 0 && r.paid > opts.settings.breakWarningAfterHours * 3600 && r.breaks === 0) {
      out.push({ code: 'no_break', day, text: `${formatDuration(r.paid)} with no break` })
    }
    if (r.paid > 12 * 3600) out.push({ code: 'long_day', day, text: `Long day: ${formatDuration(r.paid)}` })
  }
  const week = totalSeconds(clipIntervals(t.paid, opts.weekFrom, opts.weekTo))
  const split = splitOvertime(week, opts.settings.overtimeAfterHours)
  if (split.overtimeHours > 0) out.push({ code: 'overtime', day: null, text: `Overtime: ${formatDuration(split.overtimeHours * 3600)}` })
  for (const e of entries) {
    if (!e.endedAt && (e.kind === 'work' || e.kind === 'shift') && ms(e.startedAt) < opts.weekTo) out.push({ code: 'open_clock', day: localYmd(ms(e.startedAt), opts.timeZone), text: 'Still clocked in' })
    if (e.needsReview && ms(e.startedAt) >= opts.weekFrom && ms(e.startedAt) <= opts.weekTo) out.push({ code: 'needs_review', day: localYmd(ms(e.startedAt), opts.timeZone), text: e.reviewNote || 'Check this time' })
  }
  return out
}

/** "7 h 20 min", "45 min", "0 min". */
export function formatDuration(seconds: number): string {
  const mins = Math.round(Math.max(0, seconds) / 60)
  const h = Math.floor(mins / 60)
  const m = mins % 60
  if (h === 0) return `${m} min`
  return m ? `${h} h ${m} min` : `${h} h`
}

// ---------------------------------------------------------------------------------------------------------------------
// Taps (from a phone, possibly queued offline)
// ---------------------------------------------------------------------------------------------------------------------

export const CLOCK_ACTIONS = ['clock_in', 'clock_out', 'break_start', 'break_end', 'equipment_start', 'equipment_stop', 'finish_answer', 'day_start', 'day_end'] as const
export type ClockAction = (typeof CLOCK_ACTIONS)[number]
/** Actions that act on people: each names them (`userIds`), never "everyone". */
export const PEOPLE_ACTIONS: readonly ClockAction[] = ['clock_in', 'clock_out', 'break_start', 'break_end', 'day_start', 'day_end']

/** Actions that only FINISH something running. They still work when the company's clock was turned off with people on it. */
export const FINISHING_ACTIONS: readonly ClockAction[] = ['clock_out', 'break_end', 'equipment_stop', 'finish_answer', 'day_end']

export type ClockTap = {
  tapId: string
  action: ClockAction
  /** When it was tapped, by the phone's clock. */
  at: string
  /** The phone's clock when the tap was SENT (the server compares it with its own to catch a wrong phone clock). */
  deviceNow: string
  workOrderId: string | null
  jobId: string | null
  /**
   * clock_in only — "Start on several lots": 2+ of today's lot stops worked side by side. One work entry carries them all and
   * its job time is split evenly; `workOrderId` is the first of them. Empty for an ordinary one-stop clock-in.
   */
  workOrderIds: string[]
  /** Who (crew members ticked). Required for clock in / out / break / start day / end day; never empty for those. */
  userIds: string[]
  /** clock_out: leaving for the next stop (the drive is paid). */
  forTravel: boolean
  /** clock_out: the "done for the day" button. Under day first the server ends the day too (the phone can't know what a queued tap started). */
  endOfDay: boolean
  pricebookItemId: string | null
  /** equipment_stop / finish_answer. */
  entryId: string | null
  /** finish_answer: 'HH:MM' local. */
  finishTime: string | null
  lat: number | null
  lng: number | null
  /** Crew link: the lead the phone says is tapping. */
  tappedBy: string | null
}

export const isUuidLike = isUuid
const optUuid = (v: unknown): string | null | false => (v == null || v === '' ? null : isUuidLike(v) ? v : false)
const isoOk = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v))

export function parseClockTap(body: unknown): { tap: ClockTap } | { error: string } {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  if (!b) return { error: 'Bad request' }
  if (typeof b.tapId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(b.tapId)) return { error: 'Bad tap id' }
  if (!(CLOCK_ACTIONS as readonly string[]).includes(String(b.action))) return { error: 'Unknown action' }
  if (!isoOk(b.at) || !isoOk(b.deviceNow)) return { error: 'Bad time' }
  const workOrderId = optUuid(b.workOrderId)
  const jobId = optUuid(b.jobId)
  const pricebookItemId = optUuid(b.pricebookItemId)
  const entryId = optUuid(b.entryId)
  const tappedBy = optUuid(b.tappedBy)
  if (workOrderId === false || jobId === false || pricebookItemId === false || entryId === false || tappedBy === false) return { error: 'Bad id' }
  const userIds = Array.isArray(b.userIds) ? b.userIds : []
  if (userIds.length > 50 || !userIds.every(isUuidLike)) return { error: 'Bad people list' }
  const num = (v: unknown, lim: number) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= lim ? v : null)
  const finishTime = typeof b.finishTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(b.finishTime) ? b.finishTime : null
  const action = b.action as ClockAction
  // Several lots at once: clock_in only, real ids, de-duplicated (one id is an ordinary clock-in on that stop).
  const rawStops = b.workOrderIds == null ? [] : b.workOrderIds
  if (!Array.isArray(rawStops) || !rawStops.every(isUuidLike)) return { error: 'Bad stop list' }
  const workOrderIds = Array.from(new Set(rawStops as string[]))
  if (workOrderIds.length > MAX_SHARED_STOPS) return { error: `Pick up to ${MAX_SHARED_STOPS} lots` }
  if (workOrderIds.length > 1 && action !== 'clock_in') return { error: 'Bad stop list' }
  if (workOrderIds.length > 1 && (jobId || (workOrderId && workOrderId !== workOrderIds[0]))) return { error: 'Bad stop list' }
  const firstStop = workOrderIds.length ? workOrderIds[0] : workOrderId
  if (action === 'clock_in' && !firstStop && !jobId) return { error: 'Which stop or job?' }
  // Who, always by name: an empty list never means "everyone".
  if (PEOPLE_ACTIONS.includes(action) && userIds.length === 0) return { error: 'Pick who' }
  if (action === 'equipment_start' && !pricebookItemId) return { error: 'Which equipment?' }
  if ((action === 'equipment_stop' || action === 'finish_answer') && !entryId) return { error: 'Which entry?' }
  if (action === 'finish_answer' && !finishTime) return { error: 'What time did you finish?' }
  return {
    tap: {
      tapId: b.tapId,
      action,
      at: new Date(b.at).toISOString(),
      deviceNow: new Date(b.deviceNow).toISOString(),
      workOrderId: firstStop,
      jobId,
      workOrderIds: workOrderIds.length > 1 ? workOrderIds : [],
      userIds: Array.from(new Set(userIds as string[])),
      forTravel: b.forTravel === true,
      endOfDay: b.endOfDay === true,
      pricebookItemId,
      entryId,
      finishTime,
      lat: num(b.lat, 90),
      lng: num(b.lng, 180),
      tappedBy,
    },
  }
}

/** A queued tap older than this is refused (a phone that sat offline over a week needs the office). */
export const MAX_TAP_AGE_DAYS = 7
/** The phone clock is trusted, but when it is this far off the server the entry is flagged for the office. */
export const CLOCK_SKEW_FLAG_SECONDS = 5 * 60

export type TapTime = { at: Date; skewSeconds: number; flag: string | null } | { error: string; /** too_old: past MAX_TAP_AGE_DAYS; over_cap: past the crew link cap (held for the office, lib/time-tracking-db.ts). */ code: 'too_old' | 'over_cap'; statedAt?: Date }

export type TapTimeRules = {
  /** Flag a tap whose (corrected) time is more than this many minutes before it reached the server. Default 15. */
  lateFlagMinutes?: number
  /** Refuse a tap stated more than this many hours before it reached the server (crew phone links only). Null = only MAX_TAP_AGE_DAYS. */
  maxBackdateHours?: number | null
  /** The office applying a held late tap: no age limit at all (it decided the tap is real). */
  officeApplied?: boolean
}

/** The rules a tap is judged by: the company's settings, and the backdating cap only for the crew phone link (no sign-in). */
export function tapTimeRules(settings: Pick<TimeTrackingSettings, 'lateTapFlagMinutes' | 'crewLinkMaxBackdateHours'>, via: 'crew_link' | 'signed_in'): TapTimeRules {
  return { lateFlagMinutes: settings.lateTapFlagMinutes, maxBackdateHours: via === 'crew_link' ? settings.crewLinkMaxBackdateHours : null }
}

/**
 * When a tap happened. Phone time is used (the tap may have sat in the offline queue); when the phone's clock is more
 * than a couple of minutes off the server's at send time, the tap is moved by that difference and, past
 * CLOCK_SKEW_FLAG_SECONDS, flagged. A time still in the future is pulled back to now and flagged.
 *
 * Backdating (security audit M1): the phone also sends `deviceNow`, so a matching `deviceNow` hides any skew. The tap's
 * own lateness (receipt minus stated time) is therefore judged on its own: past `lateFlagMinutes` it is flagged ("came in
 * late"), and on a crew link past `maxBackdateHours` it is refused. An honest offline replay inside the cap still goes in.
 */
export function resolveTapTime(tap: Pick<ClockTap, 'at' | 'deviceNow'>, serverNow: Date, rules: TapTimeRules = {}): TapTime {
  const skewMs = Date.parse(tap.deviceNow) - serverNow.getTime()
  const skewSeconds = Math.round(skewMs / 1000)
  let at = Date.parse(tap.at) - (Math.abs(skewMs) > 120_000 ? skewMs : 0)
  let flag: string | null = Math.abs(skewSeconds) >= CLOCK_SKEW_FLAG_SECONDS ? `Phone clock was ${formatDuration(Math.abs(skewSeconds))} ${skewSeconds > 0 ? 'fast' : 'slow'} — check this time` : null
  if (at > serverNow.getTime() + 120_000) {
    at = serverNow.getTime()
    flag = flag ?? 'Tapped time was in the future — check this time'
  }
  if (!rules.officeApplied && at < serverNow.getTime() - MAX_TAP_AGE_DAYS * 86_400_000) return { error: `That tap is more than ${MAX_TAP_AGE_DAYS} days old — ask the office to add the time.`, code: 'too_old' }
  const lateMs = serverNow.getTime() - at
  const cap = rules.officeApplied ? null : rules.maxBackdateHours
  if (cap != null && cap > 0 && lateMs > cap * 3_600_000) return { error: `That tap is more than ${cap} hours old — ask the office to add the time.`, code: 'over_cap', statedAt: new Date(at) }
  const lateFlagMinutes = rules.lateFlagMinutes ?? DEFAULT_TIME_TRACKING_SETTINGS.lateTapFlagMinutes
  if (lateMs > lateFlagMinutes * 60_000) {
    const late = `Came in ${formatDuration(Math.round(lateMs / 1000))} after its time — check this time`
    flag = flag ? `${flag}. ${late}` : late
  }
  return { at: new Date(at), skewSeconds, flag }
}

// ---------------------------------------------------------------------------------------------------------------------
// Office edits
// ---------------------------------------------------------------------------------------------------------------------

export type EntryEdit = {
  startedAt?: string
  endedAt?: string | null
  kind?: TimeKind
  workOrderId?: string | null
  jobId?: string | null
  needsReview?: boolean
  /** Server-only (never parsed from a request): the "check this time" note shown with the flag. */
  reviewNote?: string
  /** Server-only: the crew tap this office entry stands for (a held late pair's clock-in), so a retry recognises it. */
  clientTapId?: string
}

export const ENTRY_FIELD_LABELS: Record<string, string> = {
  started_at: 'Start',
  ended_at: 'End',
  kind: 'Type',
  work_order_id: 'Visit / crew',
  production_job_id: 'Job',
  needs_review: 'Needs a look',
  user_id: 'Person',
}

/** An office edit / add: the reason is required (min 3 characters); times are full ISO instants. */
export function parseEntryEdit(body: unknown, opts: { adding: boolean }): { edit: EntryEdit & { userId?: string }; reason: string } | { error: string } {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  if (!b) return { error: 'Bad request' }
  const reason = typeof b.reason === 'string' ? b.reason.trim() : ''
  if (reason.length < 3) return { error: 'Say why (a few words)' }
  if (reason.length > 500) return { error: 'Reason is too long' }
  const edit: EntryEdit & { userId?: string } = {}
  if ('startedAt' in b) {
    if (!isoOk(b.startedAt)) return { error: 'Bad start time' }
    edit.startedAt = new Date(b.startedAt).toISOString()
  }
  if ('endedAt' in b) {
    if (b.endedAt === null) edit.endedAt = null
    else if (!isoOk(b.endedAt)) return { error: 'Bad end time' }
    else edit.endedAt = new Date(b.endedAt).toISOString()
  }
  if ('kind' in b) {
    if (b.kind !== 'work' && b.kind !== 'break' && b.kind !== 'shift') return { error: 'Type must be stop time, break or day' }
    edit.kind = b.kind
  }
  for (const [k, key] of [['workOrderId', 'workOrderId'], ['jobId', 'jobId']] as const) {
    if (k in b) {
      const v = optUuid(b[k])
      if (v === false) return { error: 'Bad id' }
      edit[key] = v
    }
  }
  if ('needsReview' in b) {
    if (typeof b.needsReview !== 'boolean') return { error: 'Bad flag' }
    edit.needsReview = b.needsReview
  }
  if (opts.adding) {
    if (!isUuidLike(b.userId)) return { error: 'Whose time?' }
    edit.userId = b.userId
    if (!edit.startedAt || !edit.endedAt) return { error: 'Start and end are both needed' }
    edit.kind = edit.kind ?? 'work'
    if (edit.kind === 'work' && !edit.workOrderId && !edit.jobId) return { error: 'Which job or visit?' }
  }
  if (edit.startedAt && edit.endedAt && Date.parse(edit.endedAt) < Date.parse(edit.startedAt)) return { error: 'End is before start' }
  if (edit.startedAt && edit.endedAt && Date.parse(edit.endedAt) - Date.parse(edit.startedAt) > 24 * 3_600_000) return { error: 'One entry can’t be longer than 24 hours — split it' }
  if (!opts.adding && Object.keys(edit).length === 0) return { error: 'Nothing to change' }
  return { edit, reason }
}
