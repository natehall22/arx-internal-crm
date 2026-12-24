/**
 * The crew day flow (pure, client-safe; 2026-12-19, Nathan: "designed around the crew's desire paths"). One obvious button at a time on the
 * crew phone page `/crew/day/<token>`: Start day → Load list → the NEXT stop (Directions, Read before you start, Start job) → Finish job
 * (pallets, after photos, note, Done) → the next stop opens → End day. Nothing here writes: the clock is `applyClockTap`, pallets
 * `writeLotPalletsUsed`, lot items `addLotWorkLine`, photos the existing uploads, done / skip / roll their existing writers.
 *
 *  - ORDER: the printed sheet's numbering (`crewDayNumbers`) and `sortStops` (lib/truck-sheet.ts) — one order for paper and phone.
 *  - NEXT STOP ONLY: `startRefusal` is THE rule for which stops a job clock-in may start; the crew clock route enforces it on the server
 *    (lib/crew-flow-db.ts crewStartRefusal), the page only hides what the server would refuse.
 *  - SIDE BY SIDE: 2–3 open lots of the SAME development that are next to each other in today's route start as one shared entry (the
 *    existing "Start on several lots" clock); never lots of different developments or lots apart in the route.
 */
import { combineLoad, crewDayNumbers, dayLoad, sortStops, type LoadItem } from '@/lib/truck-sheet'
import { ROLL_REASON_LABELS, type RollReason } from '@/lib/work-order-rolls'

export type FlowStop = {
  id: string
  kind: 'visit' | 'job'
  /** THE stop number (crewDayNumbers). */
  position: number | null
  address: string | null
  /** Out of the way for today: a visit done / skipped, a job stop completed or worked today with no clock left on it. */
  closed: boolean
  /** A builder's lot (property tools): its development key; null = not a lot (never grouped). */
  development: string | null
}

/** Route order (the sheet's): by stop number, visits before job stops on a tie, then address, then id. */
export function orderStops<T extends FlowStop>(stops: readonly T[]): T[] {
  return sortStops(stops)
}

/** The first stop still to do, in route order; null when every stop is out of the way. */
export function nextStop<T extends FlowStop>(ordered: readonly T[]): T | null {
  return ordered.find((s) => !s.closed) ?? null
}

/** Pure: the day's stops for the flow (visits + job stops) with THE numbering, in route order. `worked` / `running` come from the clock. */
export function flowStopsOf(
  visits: ReadonlyArray<{ id: string; status: string; routePosition: number | null; address: string | null }>,
  projects: ReadonlyArray<{ id: string; status: string; address: string | null; lot: string | null; position?: number | null; development?: string | null }>,
  clock: { running: ReadonlySet<string>; worked: ReadonlySet<string> } = { running: new Set(), worked: new Set() }
): FlowStop[] {
  const dayVisits = visits.filter((v) => v.status !== 'cancelled')
  const numbers = crewDayNumbers(dayVisits.map((v) => ({ id: v.id, position: v.routePosition })), projects.map((p) => ({ id: p.id, position: p.position ?? null })))
  return orderStops([
    ...dayVisits.map((v) => ({ id: v.id, kind: 'visit' as const, position: numbers.get(v.id) ?? null, address: v.address, closed: v.status !== 'scheduled', development: null })),
    ...projects
      .filter((p) => p.status !== 'cancelled')
      .map((p) => ({
        id: p.id,
        kind: 'job' as const,
        position: numbers.get(p.id) ?? null,
        address: p.address,
        // A job stop is out of the way when completed, or worked today with nobody clocked in on it (Done without the photo rule, a second day, Driving to the next stop).
        closed: p.status === 'completed' || (clock.worked.has(p.id) && !clock.running.has(p.id)),
        development: p.lot ? p.development ?? null : null,
      })),
  ])
}

/** Most lots started side by side from the crew page (the clock itself allows up to MAX_SHARED_STOPS). */
export const SIDE_BY_SIDE_MAX = 3

/**
 * The next stop and the open lots right after it in today's route that are in the SAME development (stops already out of the way are
 * skipped over: they are behind the crew). A single stop when the next one is not a lot or no neighbour matches.
 */
export function sideBySideGroup<T extends FlowStop>(ordered: readonly T[], max = SIDE_BY_SIDE_MAX): T[] {
  const open = ordered.filter((s) => !s.closed)
  const first = open[0]
  if (!first) return []
  const group = [first]
  if (first.kind !== 'job' || !first.development) return group
  for (const s of open.slice(1)) {
    if (group.length >= max) break
    if (s.kind !== 'job' || s.development !== first.development) break
    group.push(s)
  }
  return group
}

/**
 * THE next-stop rule for a job clock-in on the crew link. Allowed: the next stop (or lots of its side-by-side group), a stop the crew is
 * clocked in on right now (a re-tap), or a stop already worked today that is not finished (going back to it). Anything else — a stop
 * further down the route nobody has touched — is refused until the stop before it is Done or Skipped. null = allowed.
 */
export function startRefusal(ordered: readonly FlowStop[], targetIds: readonly string[], o: { running: ReadonlySet<string>; workedOpen: ReadonlySet<string> }): string | null {
  if (targetIds.length === 0) return null
  const known = new Set(ordered.map((s) => s.id))
  // A stop this list doesn't hold (yesterday's, another kind of work): the clock's own checks decide.
  if (targetIds.some((id) => !known.has(id))) return null
  const group = sideBySideGroup(ordered)
  const groupIds = new Set(group.map((s) => s.id))
  if (targetIds.length > 1) {
    if (targetIds.every((id) => groupIds.has(id) || o.running.has(id))) return null
  } else {
    const id = targetIds[0]
    if (groupIds.has(id) || o.running.has(id) || o.workedOpen.has(id)) return null
  }
  const next = group[0]
  if (!next) return 'Every stop today is done or skipped.'
  const label = next.position != null ? `stop ${next.position}` : 'the stop before it'
  return `Finish or skip ${label}${next.address ? ` (${next.address})` : ''} first.`
}

// ---------------------------------------------------------------------------------------------------------------------
// Location guard: "Flag job starts away from the lot" (office only)
// ---------------------------------------------------------------------------------------------------------------------

/** A job clock-in farther than this from the lot is flagged "Started away from the lot" (still started). */
export const START_AWAY_METERS = 300

/** Great-circle distance in meters (haversine; plenty for a few hundred meters). */
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000
  const rad = (d: number) => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

export type StartFlag = 'away' | 'no_location'

/** A stored or sent latitude / longitude pair as numbers; null when either is missing or out of range. */
export const coord = (lat: unknown, lng: unknown): { lat: number; lng: number } | null => {
  const a = typeof lat === 'number' ? lat : lat == null || lat === '' ? NaN : Number(lat)
  const b = typeof lng === 'number' ? lng : lng == null || lng === '' ? NaN : Number(lng)
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 ? { lat: a, lng: b } : null
}

/**
 * The flag for one job start: no phone location → 'no_location'; the lot has no map point → nothing (can't check); farther than the limit
 * → 'away' with the distance. Never refuses the start.
 */
export function startFlagFor(phone: { lat: unknown; lng: unknown } | null, site: { lat: unknown; lng: unknown } | null, limit = START_AWAY_METERS): { flag: StartFlag | null; meters: number | null } {
  const p = phone ? coord(phone.lat, phone.lng) : null
  if (!p) return { flag: 'no_location', meters: null }
  const s = site ? coord(site.lat, site.lng) : null
  if (!s) return { flag: null, meters: null }
  const m = Math.round(distanceMeters(p, s))
  return { flag: m > limit ? 'away' : null, meters: m }
}

export const START_FLAG_LABELS: Record<StartFlag, string> = { away: 'Started away from the lot', no_location: 'No location' }

// ---------------------------------------------------------------------------------------------------------------------
// "Finished fast" (office only)
// ---------------------------------------------------------------------------------------------------------------------

/** Crew hours per scope pallet below this share of the company average is "Finished fast". */
export const FAST_FINISH_RATIO = 0.4
/** The company average needs at least this many jobs before anything is called fast. */
export const FAST_FINISH_MIN_JOBS = 3

/**
 * Hours per SCOPE pallet (sold) far below the company's average (`averageHoursPerUnit`, lib/job-labor.ts — the one average). Not while a
 * clock still runs on the job, not without scope pallets or time, not on a thin average.
 */
export function finishedFast(o: { crewSeconds: number; scopePallets: number | null; avgHoursPerPallet: number | null; averageJobs: number; running?: boolean }): boolean {
  if (o.running || !(o.crewSeconds > 0) || !(o.scopePallets && o.scopePallets > 0)) return false
  if (!(o.avgHoursPerPallet && o.avgHoursPerPallet > 0) || o.averageJobs < FAST_FINISH_MIN_JOBS) return false
  return o.crewSeconds / 3600 / o.scopePallets < FAST_FINISH_RATIO * o.avgHoursPerPallet
}

// ---------------------------------------------------------------------------------------------------------------------
// Load list and the truck count
// ---------------------------------------------------------------------------------------------------------------------

export type ScopeLine = { name: string; qty?: number; unit?: string | null }

/**
 * Today's load list: the stops' crew scope (run sheet counts, lot work lines) totalled by item + unit with the truck sheet's own rules
 * (`combineLoad` drops services / labor / zero, `dayLoad` adds the stops up). Counts only, never a price.
 */
export function loadList(perStop: ReadonlyArray<readonly ScopeLine[]>): LoadItem[] {
  return dayLoad(perStop.map((lines) => combineLoad(lines.filter((l) => typeof l.qty === 'number').map((l) => ({ name: l.name, unit: l.unit ?? null, quantity: l.qty as number })))))
}

/** "3 left on the truck" / "Used 2 more than loaded" / null when nothing was loaded. */
export function truckLeftText(loaded: number | null, used: number): string | null {
  if (loaded == null) return null
  const left = Math.round((loaded - used) * 100) / 100
  if (left >= 0) return `${left} left on the truck`
  return `Used ${-left} more than loaded`
}

export const MAX_PALLETS_LOADED = 10_000

/** A "Pallets loaded on truck" save: blank = clear, else 0–10,000 (two decimals). */
export function parsePalletsLoaded(v: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return { ok: true, value: null }
  const n = typeof v === 'number' ? v : Number(String(v).trim())
  if (!Number.isFinite(n) || n < 0 || n > MAX_PALLETS_LOADED) return { ok: false, error: 'Pallets loaded must be a number from 0 to 10,000' }
  return { ok: true, value: Math.round(n * 100) / 100 }
}

// ---------------------------------------------------------------------------------------------------------------------
// Can't finish / Skip-problem
// ---------------------------------------------------------------------------------------------------------------------

export const CANT_FINISH_REASONS = ['weather', 'material_short', 'builder', 'other'] as const
export type CantFinishReason = (typeof CANT_FINISH_REASONS)[number]
export const CANT_FINISH_LABELS: Record<CantFinishReason, string> = { weather: 'Weather', material_short: 'Material short', builder: 'Builder issue', other: 'Other' }
/** The roll log's reason (its four are fixed in the database): Material short is logged as Other, the bell names it. */
export const CANT_FINISH_ROLL_REASON: Record<CantFinishReason, RollReason> = { weather: 'weather', material_short: 'other', builder: 'builder_asked', other: 'other' }

export type CrewProblem = { kind: 'cant_finish' | 'problem'; label: string; palletsSoFar: number | null; note: string | null }
export const MAX_PROBLEM_NOTE = 200

/** The phone's problem report riding on a roll (office bell). Unknown / bad input = no report (the roll itself still runs). */
export function parseCrewProblem(v: unknown): CrewProblem | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const kind = o.kind === 'cant_finish' || o.kind === 'problem' ? o.kind : null
  if (!kind) return null
  const reason = typeof o.reason === 'string' ? o.reason : ''
  // Can't finish has its own four reasons; Skip / Problem on a job stop uses the roll's four.
  const label = kind === 'cant_finish' ? (CANT_FINISH_LABELS as Record<string, string>)[reason] : (ROLL_REASON_LABELS as Record<string, string>)[reason]
  const pal = o.palletsSoFar == null || o.palletsSoFar === '' ? null : Number(o.palletsSoFar)
  const note = typeof o.note === 'string' ? o.note.trim().slice(0, MAX_PROBLEM_NOTE) || null : null
  return { kind, label: label || 'Other', palletsSoFar: pal != null && Number.isFinite(pal) && pal >= 0 && pal <= MAX_PALLETS_LOADED ? pal : null, note }
}

/** The office bell's words (no customer contact details, no money). */
export function problemBell(p: CrewProblem, o: { crewName: string; stopLabel: string; toDayLabel: string }): { title: string; body: string } {
  const what = p.kind === 'cant_finish' ? `couldn’t finish (${p.label})` : `skipped it: ${p.label}`
  const parts = [`${o.crewName} ${what}.`, p.palletsSoFar != null ? `${p.palletsSoFar} pallet${p.palletsSoFar === 1 ? '' : 's'} laid so far.` : null, `Moved to ${o.toDayLabel}.`, p.note ? `“${p.note}”` : null]
  return { title: `Crew problem: ${o.stopLabel}`.slice(0, 120), body: parts.filter(Boolean).join(' ').slice(0, 300) }
}

// ---------------------------------------------------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------------------------------------------------

/** "1h 20m" / "35m" / "0m". */
export function durationText(ms: number): string {
  const mins = Math.max(0, Math.floor(ms / 60_000))
  const h = Math.floor(mins / 60)
  return h > 0 ? `${h}h ${mins % 60}m` : `${mins}m`
}
