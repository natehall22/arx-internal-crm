import type { StatTile } from '@/components/ui/stat-tiles'

/**
 * The Pipeline page's number tiles. Every number is a count of rows the list under it already holds, by the same status
 * the list's own Status filter uses, so tapping a tile opens the list on that filter and the two always agree
 * (lib/__tests__/pipeline-parity.test.ts). Nothing here reads money, a new table or a new status.
 */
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
 * Opportunities: counted from the rows the page loaded (null rows = still loading / failed). With stage tabs on, the rows are one
 * stage's: the Opportunities tab (quote sent) counts its open / in progress / negotiation / lost deals, the Customers tab (signed)
 * counts Won, so a tile always opens a list that holds what it counted. No stage = the four tiles as before.
 */
export function dealStageTiles(rows: Array<{ status?: string | null }> | null, base = '/opportunities', stage?: 'opportunity' | 'customer' | null): StatTile[] {
  const defs: ReadonlyArray<{ status: string; label: string }> =
    stage === 'customer' ? [{ status: 'won', label: 'Won' }]
    : stage === 'opportunity' ? [...DEAL_TILE_STATUSES.filter((t) => t.status !== 'won'), { status: 'lost', label: 'Lost' }]
    : DEAL_TILE_STATUSES
  const prefix = stage === 'customer' ? `${base}?stage=customer&status=` : `${base}?status=`
  return defs.map((t) => ({
    key: t.status,
    label: t.label,
    value: rows ? rows.filter((r) => String(r.status || '').toLowerCase() === t.status).length : null,
    href: `${prefix}${t.status}`,
  }))
}
