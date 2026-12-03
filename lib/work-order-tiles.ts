import type { StatTile } from '@/components/ui/stat-tiles'
import { inWindow, type TickerWindows } from '@/lib/ticker-windows'

/**
 * The Work orders ticker. Counted from the rows the list already holds (the page reads every work order the person may see), so a tile
 * and the view it opens are the same rows by construction. Open / needs scheduling are points in time (no change line);
 * new and done are the week so far against the same weekdays last week, on the company calendar.
 */
export type WoRow = { status: string; scheduled_date: string | null; created_at: string; completed_at?: string | null }

const DONE = new Set(['completed', 'cancelled'])
export const woIsOpen = (w: Pick<WoRow, 'status'>) => !DONE.has(w.status)
export const woNeedsScheduling = (w: WoRow) => woIsOpen(w) && !w.scheduled_date
export const woNewSoFar = (w: WoRow, t: Pick<TickerWindows, 'weekStart' | 'soFarEnd'>) => inWindow(w.created_at, t.weekStart, t.soFarEnd)
export const woDoneSoFar = (w: WoRow, t: Pick<TickerWindows, 'weekStart' | 'soFarEnd'>) => w.status === 'completed' && inWindow(w.completed_at, t.weekStart, t.soFarEnd)

export type WoStats = { open: number; needsScheduling: number; created: number; createdPrev: number; done: number; donePrev: number }

export function computeWorkOrderStats(rows: readonly WoRow[], w: TickerWindows): WoStats {
  const s: WoStats = { open: 0, needsScheduling: 0, created: 0, createdPrev: 0, done: 0, donePrev: 0 }
  for (const r of rows) {
    if (woIsOpen(r)) s.open++
    if (woNeedsScheduling(r)) s.needsScheduling++
    if (inWindow(r.created_at, w.weekStart, w.soFarEnd)) s.created++
    else if (inWindow(r.created_at, w.prevWeekStart, w.prevSoFarEnd)) s.createdPrev++
    if (r.status === 'completed') {
      if (inWindow(r.completed_at, w.weekStart, w.soFarEnd)) s.done++
      else if (inWindow(r.completed_at, w.prevWeekStart, w.prevSoFarEnd)) s.donePrev++
    }
  }
  return s
}

/** `stats` null = the week is unknown: dashes. */
export function workOrderTiles(stats: WoStats | null, base = '/work-orders'): StatTile[] {
  const vs = 'vs last week'
  return [
    { key: 'open', label: 'Open', value: stats ? stats.open : null, href: `${base}?view=open` },
    { key: 'unscheduled', label: 'Needs scheduling', value: stats ? stats.needsScheduling : null, hint: 'open, no day yet', tone: stats && stats.needsScheduling > 0 ? 'warn' : undefined, href: `${base}?view=unscheduled` },
    { key: 'new', label: 'New this week', value: stats ? stats.created : null, compare: { current: stats ? stats.created : null, previous: stats?.createdPrev, vs }, href: `${base}?view=new_week` },
    { key: 'done', label: 'Done this week', value: stats ? stats.done : null, compare: { current: stats ? stats.done : null, previous: stats?.donePrev, vs }, href: `${base}?view=done_week` },
  ]
}

export const WORK_ORDER_VIEW_PARAM = { open: 'sys:open', unscheduled: 'sys:unscheduled', done: 'sys:done', new_week: 'sys:new_week', done_week: 'sys:done_week' } as const
export function workOrderViewFromParam(v: string | null | undefined): string | undefined {
  return v && Object.prototype.hasOwnProperty.call(WORK_ORDER_VIEW_PARAM, v) ? WORK_ORDER_VIEW_PARAM[v as keyof typeof WORK_ORDER_VIEW_PARAM] : undefined
}
