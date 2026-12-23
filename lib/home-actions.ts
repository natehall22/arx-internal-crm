/**
 * The top of the home screens (Today and Dashboard): the Quick create items, the shortcut tiles and what an empty number says.
 * Pure and client-safe. Shortcuts are cut from the menu this person already sees (`menuGroups(visibleNav())`), so no permission
 * rule lives here; counts are handed in by the page from lists it already loaded.
 */
import type { MenuItem } from '@/lib/nav-config'

export type HomeKind = 'setter' | 'ops' | 'owner' | 'closer' | 'crew'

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

/** A count beside a shortcut: drawn only above 0 (a list that failed to load hands in nothing, never a false 0). */
export type ShortcutCount = { count: number; text: string }
export type HomeShortcut = { key: string; href: string; label: string; line: string; count: number | null }

export const MAX_SHORTCUTS = 6

const ORDER: Record<HomeKind, readonly string[]> = {
  owner: ['schedule', 'jobs', 'quotes', 'invoices', 'customers', 'lots', 'builders', 'pipeline', 'team', 'reports'],
  ops: ['schedule', 'jobs', 'invoices', 'customers', 'lots', 'team', 'quotes', 'builders', 'pipeline', 'reports'],
  closer: ['pipeline', 'appointments', 'quotes', 'customers', 'canvass', 'my-pay', 'pricebook', 'reports'],
  setter: ['canvass', 'appointments', 'pipeline', 'sisu', 'customers', 'my-pay'],
  crew: ['schedule', 'jobs', 'customers', 'equipment', 'my-pay'],
}

/** The line under a shortcut's name when there is nothing to count. */
const LINE: Record<string, string> = {
  schedule: 'Who is going where', jobs: 'Every job by stage', quotes: 'Sent and waiting', invoices: 'Billing and payments',
  customers: 'Look anyone up', lots: 'Lots by builder', builders: 'Your builder accounts', pipeline: 'Leads and deals',
  team: 'Who is where now', reports: 'Your numbers in detail', appointments: 'Your calendar', canvass: 'Knock doors',
  'my-pay': 'What you have earned', pricebook: 'Items and prices', sisu: 'Contests and prizes', equipment: 'Rigs and tools',
}

export function shortcutsFor(kind: HomeKind, items: readonly MenuItem[], counts: Readonly<Record<string, ShortcutCount | undefined>>): HomeShortcut[] {
  // A company with its own Quotes row shows it as "quotes"; a menu without Schedule etc. simply has no tile.
  const byKey = new Map(items.map((i) => [i.key, i]))
  return ORDER[kind]
    .flatMap((key): HomeShortcut[] => {
      const item = byKey.get(key)
      if (!item) return []
      const c = counts[key]
      const some = c && c.count > 0 ? c : null
      return [{ key, href: item.href, label: item.label, line: some ? some.text : (LINE[key] ?? 'Open'), count: some ? some.count : null }]
    })
    .slice(0, MAX_SHORTCUTS)
}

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
