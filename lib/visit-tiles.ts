import type { StatTile } from '@/components/ui/stat-tiles'
import { weekStartOf } from '@/lib/dispatch-week'
import { addDaysYmd } from '@/lib/service-plans'

/**
 * The Visits board ticker. The company's Sunday-to-Saturday week, as calendar DAYS (a visit sits on a day, so no clock or DST is
 * involved once the days are known). One predicate set serves the counts (server) and the board's tap-through focus (client):
 *  - scheduled this week = not cancelled, any day this week, against last week
 *  - done / skipped      = this week so far (through today), against the same days last week
 *  - no crew yet         = still to do in the next 7 days (the board's default window) with no crew and no person on it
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
  const ahead = addDaysYmd(w.today, 6)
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
    if (visitMatchesFocus(r, 'nocrew') && within(d, w.today, ahead)) s.noCrew++
  }
  return s
}

/** `week` = { weekStart, today } days for the tap-through links. `stats` null = could not load: dashes. */
export function visitTiles(stats: VisitStats | null, week: VisitWeek, base = '/ops/schedule'): StatTile[] {
  const vs = 'vs last week'
  // "So far" numbers are set against the same days of last week, and say so.
  const sameDays = 'vs same days last week'
  const weekHref = (focus: VisitFocus, from: string) => `${base}?view=visits&from=${from}&focus=${focus}`
  return [
    { key: 'week', label: 'Visits this week', value: stats ? stats.week : null, compare: { current: stats ? stats.week : null, previous: stats?.weekPrev, vs }, href: weekHref('week', week.weekStart) },
    { key: 'done', label: 'Done so far', value: stats ? stats.done : null, compare: { current: stats ? stats.done : null, previous: stats?.donePrev, vs: sameDays }, href: weekHref('done', week.weekStart) },
    { key: 'skipped', label: 'Skipped so far', value: stats ? stats.skipped : null, compare: { current: stats ? stats.skipped : null, previous: stats?.skippedPrev, vs: sameDays, lowerIsBetter: true }, href: weekHref('skipped', week.weekStart) },
    { key: 'nocrew', label: 'No crew yet', value: stats ? stats.noCrew : null, hint: 'next 7 days', tone: stats && stats.noCrew > 0 ? 'warn' : undefined, href: weekHref('nocrew', week.today) },
  ]
}
