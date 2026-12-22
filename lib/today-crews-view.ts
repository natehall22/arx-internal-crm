/** Today's crews: the pure, client-safe parts (rows, pills, times). The loader is lib/today-crews.ts. */
import { tradeHoursOn } from '@/lib/dispatch'
import { addDaysYmd } from '@/lib/service-plans'
export type CrewPill = 'on_site' | 'scheduled' | 'done' | 'needs_crew'
export const CREW_PILL_LABEL: Record<CrewPill, string> = { on_site: 'On site', scheduled: 'Scheduled', done: 'Done', needs_crew: 'Needs a crew' }
<<<<<<< ours
export type TodayCrewRow = { id: string; time: string | null; where: string; crew: string; pill: CrewPill; href: string | null; /** The trade's label (install crews only). */ trade?: string | null }

/**
 * Today's work counted by status, for the Operations pulse donut: one per crew booking or job with no crew row, and one per service
 * visit (a visit row above stands for several). Same pills as the rows, so the donut and the list never disagree.
 */
export type PulseCounts = Record<CrewPill, number>
export const PULSE_ORDER: readonly CrewPill[] = ['on_site', 'scheduled', 'needs_crew', 'done']
export const PULSE_LABEL: Record<CrewPill, string> = { on_site: 'In progress', scheduled: 'Scheduled', needs_crew: 'Needs a crew', done: 'Done' }
export const emptyPulseCounts = (): PulseCounts => ({ on_site: 0, scheduled: 0, needs_crew: 0, done: 0 })
=======
export type TodayCrewRow = { id: string; time: string | null; where: string; crew: string; pill: CrewPill; href: string | null; /** The crew (sub_contractors id) when the row is one crew's work; Fleet reads it. */ subId?: string | null }
>>>>>>> theirs

export const TODAYS_CREWS_CAP = 8

/** "07:30:00" → "7:30 AM" (a wall-clock time already in the company's zone). Pure. */
export function wallTime(hms: string | null | undefined): string | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(hms ?? '')
  if (!m) return null
  const h = Number(m[1])
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`
}

/** One crew row's pill. Pure. */
export function crewPill(r: { woStatus?: string | null; jobStatus?: string | null; hasCrew: boolean }): CrewPill {
  if (r.woStatus === 'completed' || r.jobStatus === 'complete' || r.jobStatus === 'collected') return 'done'
  if (!r.hasCrew) return 'needs_crew'
  if (r.woStatus === 'in_progress' || r.jobStatus === 'in_progress') return 'on_site'
  return 'scheduled'
}

/** Timed rows first by time, then the rest by place. Pure. */
export function sortCrewRows(rows: TodayCrewRow[]): TodayCrewRow[] {
  const key = (t: string | null) => { const m = /^(\d+):(\d+) (AM|PM)$/.exec(t ?? ''); return m ? ((Number(m[1]) % 12) + (m[3] === 'PM' ? 12 : 0)) * 60 + Number(m[2]) : 24 * 60 }
  return [...rows].sort((a, b) => key(a.time) - key(b.time) || a.where.localeCompare(b.where))
}


/** The scheduled work in a span of company days, as read once by `loadCrewWork` (lib/today-crews.ts). Client-safe shape. */
export type CrewWorkItems = {
  /** Crew bookings (trade work orders): first day + `install_days` (½ … 2; `tradeHoursOn` decides which days it covers). */
  bookings: Array<{ id: string; jobId: string; start: string; installDays: number; time: string | null; where: string; crewKey: string | null; crew: string; pill: CrewPill; trade: string | null }>
  /** Jobs on the schedule in the span (a job no booking covers reads as needing a crew). */
  jobs: Array<{ id: string; day: string; where: string; pill: CrewPill }>
  /** Service visits in the span; `hours` null = nobody set hours (never counted as zero). */
  visits: Array<{ id: string; day: string; status: string; crewKey: string | null; crew: string; hours: number | null }>
  /** A read stopped at its cap: the totals may be short (said on the card). */
  truncated?: boolean
}

/** One crew over a week, month, quarter or year: how much work, hours planned against what it can do, and how much is done. */
export type CrewRangeRow = {
  id: string
  crew: string
  jobs: number
  planned: number
  /** Items with no hours set (not counted in `planned`). */
  noHours: number
  /** Crew-day hours × workdays (Mon–Fri) in the span; 0 for "No crew assigned". */
  capacity: number
  done: number
  /** planned ÷ capacity as a whole percent, capped at 100 for the bar; null = no capacity. */
  pct: number | null
}

const isWeekday = (ymd: string) => { const d = new Date(`${ymd}T00:00:00Z`).getUTCDay(); return d !== 0 && d !== 6 }

/**
 * A span per crew, and its status counts (one per booking, job with no booking, visit: the same buckets as the Today view). Days are
 * company calendar days (bare YYYY-MM-DD), so a clock change cannot move work between days. Pure.
 */
export function crewRangeView(items: CrewWorkItems, span: { start: string; end: string }, dayHours: number): { crews: CrewRangeRow[]; counts: PulseCounts; total: number } {
  const days: string[] = []
  for (let d = span.start; d <= span.end && days.length < 367; d = addDaysYmd(d, 1)) days.push(d)
  const workdays = days.filter(isWeekday).length
  const counts = emptyPulseCounts()
  const byCrew = new Map<string, CrewRangeRow>()
  const row = (key: string, crew: string): CrewRangeRow => {
    let r = byCrew.get(key)
    if (!r) { r = { id: key, crew, jobs: 0, planned: 0, noHours: 0, capacity: key === 'none' ? 0 : dayHours * workdays, done: 0, pct: null }; byCrew.set(key, r) }
    return r
  }
  const covered = new Set<string>()
  for (const b of items.bookings) {
    // Only the days of the booking inside the span (a two-day booking across the edge counts its inside day).
    const hours = [0, 1].reduce((t, i) => { const d = addDaysYmd(b.start, i); return d >= span.start && d <= span.end ? t + tradeHoursOn(b.start, b.installDays, d, dayHours) : t }, 0)
    if (hours <= 0) continue
    covered.add(b.jobId)
    counts[b.pill] += 1
    const r = row(b.crewKey ?? 'none', b.crew)
    r.jobs += 1
    r.planned += hours
    if (b.pill === 'done') r.done += 1
  }
  for (const j of items.jobs) {
    if (j.day < span.start || j.day > span.end || covered.has(j.id)) continue
    counts[j.pill] += 1
    const r = row('none', 'No crew assigned')
    r.jobs += 1
    r.noHours += 1
    if (j.pill === 'done') r.done += 1
  }
  for (const v of items.visits) {
    if (v.day < span.start || v.day > span.end) continue
    const done = v.status === 'completed' || v.status === 'skipped'
    counts[done ? 'done' : v.crewKey ? 'scheduled' : 'needs_crew'] += 1
    const r = row(v.crewKey ?? 'none', v.crewKey ? v.crew : 'No crew assigned')
    r.jobs += 1
    // A skipped visit takes no time; a visit with no hours set is counted apart, never as zero.
    if (v.status !== 'skipped') { if (v.hours === null) r.noHours += 1; else r.planned += v.hours }
    if (done) r.done += 1
  }
  const crews = Array.from(byCrew.values()).map((r) => ({ ...r, planned: Math.round(r.planned * 100) / 100, pct: r.capacity > 0 ? Math.min(100, Math.round((r.planned / r.capacity) * 100)) : null }))
  crews.sort((a, b) => (a.id === 'none' ? 1 : 0) - (b.id === 'none' ? 1 : 0) || b.planned - a.planned || a.crew.localeCompare(b.crew))
  return { crews, counts, total: crews.reduce((t, r) => t + r.jobs, 0) }
}
