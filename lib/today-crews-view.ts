/** Today's crews: the pure, client-safe parts (rows, pills, times). The loader is lib/today-crews.ts. */
export type CrewPill = 'on_site' | 'scheduled' | 'done' | 'needs_crew'
export const CREW_PILL_LABEL: Record<CrewPill, string> = { on_site: 'On site', scheduled: 'Scheduled', done: 'Done', needs_crew: 'Needs a crew' }
export type TodayCrewRow = { id: string; time: string | null; where: string; crew: string; pill: CrewPill; href: string | null; /** The trade's label (install crews only). */ trade?: string | null }

/**
 * Today's work counted by status, for the Operations pulse donut: one per crew booking or job with no crew row, and one per service
 * visit (a visit row above stands for several). Same pills as the rows, so the donut and the list never disagree.
 */
export type PulseCounts = Record<CrewPill, number>
export const PULSE_ORDER: readonly CrewPill[] = ['on_site', 'scheduled', 'needs_crew', 'done']
export const PULSE_LABEL: Record<CrewPill, string> = { on_site: 'In progress', scheduled: 'Scheduled', needs_crew: 'Needs a crew', done: 'Done' }
export const emptyPulseCounts = (): PulseCounts => ({ on_site: 0, scheduled: 0, needs_crew: 0, done: 0 })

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

