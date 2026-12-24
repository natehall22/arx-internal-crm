/**
 * The shortcut tiles (moved from Today to the Dashboard, Nathan 2026-12-23). Pure and client-safe. Cut from the menu this person
 * already sees (`menuGroups(visibleNav())`), so no permission rule lives here.
 */
import type { CardData } from '@/lib/dashboard-cards'
import type { MenuItem } from '@/lib/nav-config'

export type HomeKind = 'setter' | 'ops' | 'owner' | 'closer' | 'crew'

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

/** Shortcut counts read off cards already on the page (never another query, never a second number). Pure. */
export function shortcutCounts(cards: readonly CardData[], terms: { job: string; jobs: string }): Record<string, ShortcutCount | undefined> {
  const n = (key: string) => { const c = cards.find((x) => x.key === key); return c?.kind === 'tile' && c.value !== null ? c.value : null }
  const of = (key: string, text: (v: number) => string): ShortcutCount | undefined => { const v = n(key); return v === null ? undefined : { count: v, text: text(v) } }
  return {
    schedule: of('jobs-today', (v) => `${(v === 1 ? terms.job : terms.jobs).toLowerCase()} today`) ?? of('visits-left-today', () => 'visits left today'),
    invoices: of('unpaid-count', () => 'unpaid'),
  }
}
