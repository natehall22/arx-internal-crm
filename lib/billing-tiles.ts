import type { StatTile } from '@/components/ui/stat-tiles'
import { invoiceDaysOverdue } from '@/lib/payment-terms'

type Unpaid = { balanceCents: number; dueAt: string | null }

/** Sent invoices still owing: how much, and how much of it is past its due day (company day), from the one unpaid list. */
export function unpaidTotals(rows: readonly Unpaid[], today: string): { owedCents: number; count: number; overdueCents: number; overdueCount: number } {
  let owedCents = 0
  let overdueCents = 0
  let overdueCount = 0
  for (const r of rows) {
    owedCents += r.balanceCents
    if (invoiceDaysOverdue(r.dueAt, today, r.balanceCents) > 0) {
      overdueCents += r.balanceCents
      overdueCount += 1
    }
  }
  return { owedCents, count: rows.length, overdueCents, overdueCount }
}

const usd = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const plural = (n: number, w: string) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`

/**
 * The Money page's number tiles (design-main-pages §6). Each number is from an existing loader: the unpaid list (the same one as Today's
 * unpaid card and the Unpaid tab), Ready to bill, and the Revenue report. `null` for a number that could not load = a dash, never 0;
 * `undefined` = the viewer may not see it (no tile): the Billed tile needs reports:financials, Ready to bill needs service plans.
 * When the unpaid list was cut off at its read cap, the totals are a floor and say "+".
 */
export function moneyTiles(o: {
  unpaid: ReturnType<typeof unpaidTotals> | null
  unpaidCapped: boolean
  readyToBill: number | null | undefined
  billed7dCents: number | null | undefined
}): StatTile[] {
  const plus = o.unpaidCapped ? '+' : ''
  const tiles: StatTile[] = [
    { key: 'unpaid', label: 'Unpaid', value: o.unpaid ? `${usd(o.unpaid.owedCents)}${plus}` : null, hint: o.unpaid ? plural(o.unpaid.count, 'invoice') : undefined, href: '/billing' },
    { key: 'overdue', label: 'Overdue', value: o.unpaid ? `${usd(o.unpaid.overdueCents)}${plus}` : null, hint: o.unpaid ? plural(o.unpaid.overdueCount, 'invoice') : undefined, tone: o.unpaid && o.unpaid.overdueCents > 0 ? 'bad' : undefined, href: '/billing?view=all&show=overdue' },
  ]
  if (o.readyToBill !== undefined) tiles.push({ key: 'ready', label: 'Ready to bill', value: o.readyToBill, hint: 'visits and months', href: '/billing?view=ready' })
  if (o.billed7dCents !== undefined) tiles.push({ key: 'billed', label: 'Billed, last 7 days', value: o.billed7dCents === null ? null : usd(o.billed7dCents), href: '/billing?view=all' })
  return tiles
}
