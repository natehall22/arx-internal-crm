import type { StatTile } from '@/components/ui/stat-tiles'

/**
 * The Pipeline page's number tiles. Every number is a count of rows the list under it already holds, by the same status
 * the list's own Status filter uses, so tapping a tile opens the list on that filter and the two always agree
 * (lib/__tests__/pipeline-parity.test.ts). Nothing here reads money, a new table or a new status.
 */
/** Where won deals live: the Customers page, on its "bought" customers (the one filter for who has signed). */
export const CUSTOMERS_WON_PATH = '/customers?view=customers'

export const LEAD_TILE_STATUSES = [
  { status: 'new', label: 'New leads' },
  { status: 'contacted', label: 'Contacted' },
  { status: 'appointment', label: 'Appointment set' },
  { status: 'estimate_sent', label: 'Estimate sent' },
] as const

export const DEAL_TILE_STATUSES = [
  { status: 'open', label: 'Open' },
  { status: 'in_progress', label: 'In progress' },
  { status: 'negotiation', label: 'Negotiation' },
  { status: 'won', label: 'Won' },
] as const

/** Leads: `counts` = the list API's own total for that status (null = could not load: a dash, never a false 0). */
export function leadStatusTiles(counts: Record<string, number | null>, base = '/leads'): StatTile[] {
  return LEAD_TILE_STATUSES.map((t) => ({ key: t.status, label: t.label, value: counts[t.status] ?? null, href: `${base}?status=${t.status}` }))
}

/**
 * Opportunities: counted from the rows the page loaded (null rows = still loading / failed). With stage tabs on, the rows are the
 * quote-sent deals (won deals are customers, on the Customers page): open / in progress / negotiation / lost, so a tile always
 * opens a list that holds what it counted. No stage = the four tiles as before.
 */
export function dealStageTiles(rows: Array<{ status?: string | null }> | null, base = '/opportunities', stage?: 'opportunity' | null): StatTile[] {
  const defs: ReadonlyArray<{ status: string; label: string }> =
    stage === 'opportunity' ? [...DEAL_TILE_STATUSES.filter((t) => t.status !== 'won'), { status: 'lost', label: 'Lost' }] : DEAL_TILE_STATUSES
  return defs.map((t) => ({
    key: t.status,
    label: t.label,
    value: rows ? rows.filter((r) => String(r.status || '').toLowerCase() === t.status).length : null,
    href: `${base}?status=${t.status}`,
  }))
}
