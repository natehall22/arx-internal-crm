import type { StatTile } from '@/components/ui/stat-tiles'
import { weekStartOf } from '@/lib/dispatch-week'
import { addDaysYmd } from '@/lib/service-plans'

/**
 * The Visits board ticker. Every number is about the WEEK ON SCREEN (the board's seven days, which start on the company's week start),
 * as calendar DAYS (a visit sits on a day, so no clock or DST is involved once the days are known). One predicate set serves the counts
 * (server) and the board's tap-through focus (client):
 *  - scheduled  = not cancelled, any day of the week shown, against the week before it
 *  - done / skipped = that week through today, against the same days of the week before (a finished week: all of it)
 *  - no crew yet    = that week's visits still to do with no crew and no person on them
 */
export type VisitLite = { status: string; scheduledDate: string; subId: string | null; userId: string | null }

export const VISIT_FOCI = ['week', 'done', 'skipped', 'nocrew'] as const
export type VisitFocus = (typeof VISIT_FOCI)[number]
export function visitFocusFromParam(v: string | null | undefined): VisitFocus | null {
  return (VISIT_FOCI as readonly string[]).includes(v ?? '') ? (v as VisitFocus) : null
}

/** Does a visit belong in a tile's list? (The board applies this to the visits it shows; the stats count it over the same rows.) */
export function visitMatchesFocus(v: Pick<VisitLite, 'status' | 'subId' | 'userId'>, focus: VisitFocus | null): boolean {
  switch (focus) {
    case 'week': return v.status !== 'cancelled'
    case 'done': return v.status === 'completed'
    case 'skipped': return v.status === 'skipped'
    case 'nocrew': return v.status === 'scheduled' && !v.subId && !v.userId
    default: return true
  }
}

/**
 * The first day the board opens on. A tile's link (`focus`) opens exactly on its `from` day, which is the day its number was
 * counted from; any other link (or none) opens on the company's week holding that day (or today).
 */
export function visitsOpenFrom(from: string | null | undefined, focus: VisitFocus | null, today: string, weekStartDay: number): string {
  const named = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : null
  return focus && named ? named : weekStartOf(named ?? today, weekStartDay)
}

/** What a tapped tile lists: the tile's own rows, so "so far" stops at today. */
export function inFocusList(v: Pick<VisitLite, 'status' | 'scheduledDate' | 'subId' | 'userId'>, focus: VisitFocus | null, today: string): boolean {
  return visitMatchesFocus(v, focus) && !((focus === 'done' || focus === 'skipped') && v.scheduledDate > today)
}

export type VisitWeek = { weekStart: string; today: string }
export type VisitStats = { week: number; weekPrev: number; done: number; donePrev: number; skipped: number; skippedPrev: number; noCrew: number }

/** `weekStart` / `today` are company calendar days (YYYY-MM-DD). */
export function computeVisitStats(rows: readonly VisitLite[], w: VisitWeek): VisitStats {
  const weekEnd = addDaysYmd(w.weekStart, 6)
  const prevStart = addDaysYmd(w.weekStart, -7)
  const prevEnd = addDaysYmd(w.weekStart, -1)
  const soFarEnd = w.today < weekEnd ? w.today : weekEnd
  const prevSoFarEnd = addDaysYmd(soFarEnd, -7)
  const within = (d: string, a: string, b: string) => d >= a && d <= b
  const s: VisitStats = { week: 0, weekPrev: 0, done: 0, donePrev: 0, skipped: 0, skippedPrev: 0, noCrew: 0 }
  for (const r of rows) {
    const d = r.scheduledDate
    if (visitMatchesFocus(r, 'week')) {
      if (within(d, w.weekStart, weekEnd)) s.week++
      else if (within(d, prevStart, prevEnd)) s.weekPrev++
    }
    if (visitMatchesFocus(r, 'done')) {
      if (within(d, w.weekStart, soFarEnd)) s.done++
      else if (within(d, prevStart, prevSoFarEnd)) s.donePrev++
    }
    if (visitMatchesFocus(r, 'skipped')) {
      if (within(d, w.weekStart, soFarEnd)) s.skipped++
      else if (within(d, prevStart, prevSoFarEnd)) s.skippedPrev++
    }
    if (visitMatchesFocus(r, 'nocrew') && within(d, w.weekStart, weekEnd)) s.noCrew++
  }
  return s
}

/** `week` = the shown week's first day and the company's today. `stats` null = could not load: dashes, or while `loading`, that word. */
export function visitTiles(stats: VisitStats | null, week: VisitWeek, { base = '/ops/schedule', loading = false }: { base?: string; loading?: boolean } = {}): StatTile[] {
  const current = week.today >= week.weekStart && week.today <= addDaysYmd(week.weekStart, 6)
  const ahead = week.weekStart > week.today
  // "10 more than last week": more visits is not better or worse, so the change is a count in plain ink.
  const vs = current ? 'last week' : 'the week before'
  // "So far" numbers are set against the same days of the week before, and say so. A week still to come has nothing to compare.
  const sameDays = current ? 'same days last week' : vs
  const soFar = current ? ' so far' : ''
  const href = (focus: VisitFocus) => `${base}?view=visits&from=${week.weekStart}&focus=${focus}`
  const past = (now: number | undefined, previous: number | undefined) => (ahead ? undefined : { current: now ?? null, previous, vs: sameDays, count: true })
  const shown = (n: number | undefined) => (stats ? n ?? 0 : loading ? 'Loading' : null)
  return [
    { key: 'week', label: current ? 'Visits this week' : 'Visits that week', value: shown(stats?.week), compare: { current: stats ? stats.week : null, previous: stats?.weekPrev, vs, count: true }, href: href('week') },
    { key: 'done', label: `Done${soFar}`, value: shown(stats?.done), compare: past(stats?.done, stats?.donePrev), href: href('done') },
    { key: 'skipped', label: `Skipped${soFar}`, value: shown(stats?.skipped), compare: past(stats?.skipped, stats?.skippedPrev), href: href('skipped') },
    { key: 'nocrew', label: 'No crew yet', value: shown(stats?.noCrew), hint: current ? 'this week' : 'that week', tone: stats && stats.noCrew > 0 ? 'warn' : undefined, href: href('nocrew') },
  ]
}
