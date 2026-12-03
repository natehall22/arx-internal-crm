import type { StatTile } from '@/components/ui/stat-tiles'

type Row = { bought?: boolean; recurring?: boolean; created_at?: string | null }

/**
 * The Customers page's number tiles: counts of the very rows the list below holds (so they always agree with it), plus the
 * one money number — how many of those customers owe on a sent invoice — only when the viewer may see invoice amounts.
 * `rowCap` = the list read stops at this many rows, so every count says "N+" then (never a quiet undercount).
 * Nothing here names a person; a tile is a count and a link to the list behind it.
 */
export function customerTiles(
  rows: readonly Row[],
  o: { recurringOn: boolean; monthStartIso: string; owing: number | null | undefined; /** The unpaid read hit its cap: the count is a floor. */ owingCapped?: boolean; rowCap: number | null }
): StatTile[] {
  const monthStart = Date.parse(o.monthStartIso)
  const capped = o.rowCap !== null && rows.length >= o.rowCap
  const n = (v: number) => (capped ? `${v.toLocaleString('en-US')}+` : v)
  const tiles: StatTile[] = [{ key: 'customers', label: 'Customers', value: n(rows.filter((r) => r.bought).length), hint: 'have bought', href: CUSTOMERS_BOUGHT_PATH }]
  if (o.recurringOn) tiles.push({ key: 'plans', label: 'On a service plan', value: n(rows.filter((r) => r.recurring).length), href: customerViewPath('recurring') })
  // undefined = the viewer may not see money (no tile); null = it could not be loaded (a dash, never a false 0).
  if (o.owing !== undefined) tiles.push({ key: 'owe', label: 'Owe money', value: o.owing === null ? null : o.owingCapped ? `${o.owing.toLocaleString('en-US')}+` : o.owing, hint: 'on a sent invoice', href: '/billing' })
  tiles.push({ key: 'new', label: 'New this month', value: n(rows.filter((r) => !!r.created_at && Date.parse(r.created_at) >= monthStart).length) })
  return tiles
}

/** The list views a tile opens (?view=): only these ids, anything else is ignored. */
export const CUSTOMER_VIEW_PARAM = { customers: 'sys:customers', prospects: 'sys:prospects', recurring: 'sys:recurring', everyone: 'sys:everyone' } as const
/** The Customers page opened on a list view (?view=), optionally on a search (?q=). The one builder of those addresses. */
export function customerViewPath(view: keyof typeof CUSTOMER_VIEW_PARAM, q?: string | null): string {
  const query = String(q ?? '').trim()
  return `/customers?view=${view}${query ? `&q=${encodeURIComponent(query)}` : ''}`
}
/** Where won deals live for people whose won deals leave the pipeline: the Customers page, on the customers who have bought. */
export const CUSTOMERS_BOUGHT_PATH = customerViewPath('customers')
export function customerViewFromParam(v: string | undefined): string | undefined {
  return v && Object.prototype.hasOwnProperty.call(CUSTOMER_VIEW_PARAM, v) ? CUSTOMER_VIEW_PARAM[v as keyof typeof CUSTOMER_VIEW_PARAM] : undefined
}
