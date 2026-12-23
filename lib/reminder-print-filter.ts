/**
 * The print page's Whose / When filter. No server imports: the dropdowns (a client component) use it too.
 */
import { addDaysYmd, weekdayOfYmd } from '@/lib/service-plans'

export type PrintWhen = 'open' | 'overdue' | 'today' | 'week'
export const PRINT_WHEN_LABELS: Record<PrintWhen, string> = { open: 'All open', overdue: 'Overdue', today: 'Due today', week: 'This week' }
export type PrintFilter = { who: 'mine' | 'all' | 'person'; personId: string | null; when: PrintWhen }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** `?who=mine|all|<person id>&when=open|overdue|today|week`. Unknown values fall back to mine / all open. */
export function parsePrintFilter(sp: { who?: string | null; when?: string | null }): PrintFilter {
  const when = (['open', 'overdue', 'today', 'week'] as const).find((w) => w === sp.when) ?? 'open'
  if (sp.who === 'all') return { who: 'all', personId: null, when }
  if (typeof sp.who === 'string' && UUID_RE.test(sp.who)) return { who: 'person', personId: sp.who, when }
  return { who: 'mine', personId: null, when }
}

/** The day range of `when` on the company's clock (`today`). This week = Monday through Sunday. */
export function printRange(when: PrintWhen, today: string): { from?: string; to?: string } {
  if (when === 'overdue') return { to: addDaysYmd(today, -1) }
  if (when === 'today') return { from: today, to: today }
  if (when === 'week') {
    const monday = addDaysYmd(today, -((weekdayOfYmd(today) + 6) % 7))
    return { from: monday, to: addDaysYmd(monday, 6) }
  }
  return {}
}
