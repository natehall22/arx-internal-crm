/**
 * The top of the home screens (Today and Dashboard): the Quick create items, the shortcut tiles and what an empty number says.
 * Pure and client-safe. Shortcuts are cut from the menu this person already sees (`menuGroups(visibleNav())`), so no permission
 * rule lives here; counts are handed in by the page from lists it already loaded.
 */
export type QuickCreateData = {
  leadHref: string | null
  quote: { href: string; label: string } | null
  /** The one-off visit sheet (service plans on and the person may edit visits), in the company's word. */
  visitLabel: string | null
  task: boolean
}

export function quickCreateFor(i: { pages: readonly string[]; fullAccess: boolean; permissionNames: ReadonlySet<string>; quoteWord: string; visitWord: string; visitEdit: boolean; tasks: boolean }): QuickCreateData {
  const may = (name: string) => i.fullAccess || i.permissionNames.has(name)
  return {
    leadHref: i.pages.includes('/leads') && may('leads:create') ? '/leads/new' : null,
    quote: i.pages.includes('/proposals') && may('proposals:create') ? { href: '/proposals/builder', label: `New ${i.quoteWord.toLowerCase()}` } : null,
    visitLabel: i.visitEdit ? `New ${i.visitWord.toLowerCase()}` : null,
    task: i.tasks,
  }
}

export { MAX_SHORTCUTS, shortcutsFor, type HomeKind, type HomeShortcut, type ShortcutCount } from '@/lib/home-shortcuts'

/* ------------------------------------------------------------------------ *
 * Empty numbers: a short line and the one action that starts them, instead of "$0".
 * Every line is true whenever the number is 0 with nothing in the earlier period, for a new company or a busy one.
 * ------------------------------------------------------------------------ */
type Start = 'lead' | 'quote' | 'visit'
const EMPTY: Record<string, { text: string; start?: Start }> = {
  'revenue-month': { text: 'Nothing billed yet this month', start: 'quote' },
  'collected-month': { text: 'No payments yet this month' },
  'dollars-sold-month': { text: 'No sales yet this month', start: 'quote' },
  'billed-7d': { text: 'Nothing billed in the last 7 days' },
  'open-pipeline': { text: 'No quotes waiting', start: 'quote' },
  'deals-by-stage': { text: 'No open deals', start: 'lead' },
  'projects-active': { text: 'No jobs in progress' },
  'profit-month': { text: 'Shows once a finished job has costs' },
  'sits-week': { text: 'None yet this week' },
  'sales-week': { text: 'No sales yet this week' },
  'inspections-set-week': { text: 'None set yet this week', start: 'lead' },
  'appointments-week': { text: 'None yet this week', start: 'lead' },
  'jobs-today': { text: 'Nothing left on today’s schedule' },
  'visits-left-today': { text: 'No visits left today', start: 'visit' },
  'unpaid-count': { text: 'Nothing unpaid' },
  'unpaid-overdue': { text: 'Nothing unpaid' },
  'office-not-assigned': { text: 'Everything is assigned' },
}

export type TileEmpty = { text: string; start?: Start }

export const SPARK_WEEKS = 8
export const SPARK_MIN_POINTS = 3

/**
 * A sparkline's points: eight seven-day totals ending on `today` (company days), oldest first. Weeks before the first one with
 * anything in it are left off, and under three points there is no line. Pure; real rows only.
 */
export function weeklySeries(rows: ReadonlyArray<{ day: string; value: number }>, today: string): number[] | undefined {
  const end = Date.parse(`${today}T00:00:00Z`)
  const weeks = Array<number>(SPARK_WEEKS).fill(0)
  for (const r of rows) {
    const ago = Math.round((end - Date.parse(`${r.day}T00:00:00Z`)) / 86_400_000)
    const w = Math.floor(ago / 7)
    if (ago >= 0 && w < SPARK_WEEKS) weeks[SPARK_WEEKS - 1 - w] += r.value
  }
  const first = weeks.findIndex((v) => v !== 0)
  if (first < 0) return undefined
  const out = weeks.slice(first).map((v) => Math.round(v * 100) / 100)
  return out.length >= SPARK_MIN_POINTS ? out : undefined
}

/** `value` 0 (never null: that is a failed read) and nothing the period before. `previous` null = that read failed: keep the number. */
export function emptyFor(key: string, value: number | null, previous: number | null | undefined): TileEmpty | undefined {
  return value === 0 && previous !== null && !previous ? EMPTY[key] : undefined
}

export type TileStart = { href: string; label: string }

/** The action an empty tile offers: only what this person's Quick create offers (a visit opens from Quick create itself). */
export function startFor(empty: TileEmpty | undefined, q: QuickCreateData | null | undefined): TileStart | undefined {
  if (!empty?.start || !q) return undefined
  if (empty.start === 'quote' && q.quote) return q.quote
  if (empty.start === 'lead' && q.leadHref) return { href: q.leadHref, label: 'Add a lead' }
  return undefined
}

/** An empty tile's action, filled in for this person: the whole tile then opens the create flow. Pure. */
export function withStarts<T extends { href?: string; empty?: TileEmpty & { cta?: string } }>(tiles: T[], q: QuickCreateData | null | undefined): T[] {
  return tiles.map((t) => {
    const start = startFor(t.empty, q)
    return start && t.empty ? { ...t, href: start.href, empty: { ...t.empty, cta: `${start.label} ›` } } : t
  })
}
