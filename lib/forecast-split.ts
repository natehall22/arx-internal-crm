/**
 * Reports -> Forecast, "Where it comes from": what is sold in a period, by customer type and by new or existing account. Pure. It only
 * sorts the page's own sold rows (`rpt_sales`) into groups, so the parts always add up to Sold so far; nothing is left out.
 *
 *  - Type = `effectiveCategory`: the job's own, else the customer's. None = "Not set".
 *  - New = the customer had no sale, job or plan before the period began, and was not imported from an older system.
 *  - Builder work = work on builders' lots, up to today, that is NOT in Sold because no signed sale covers it. Its own figure, never added.
 *  - A type's likely finish = `soldOutlook` over that type's own sales, with the same minimums: too few = no figure.
 */
import { categoryLabel, orderedCategories, type Category } from '@/lib/categories'
import { soldOutlook, type SoldRow } from '@/lib/sold-outlook'

export type SplitSale = SoldRow & { customerId: string | null; category: string | null }
export type SplitPart = { key: string; label: string; amount: number; sales: number; /** null = too few of these to say. */ likely: number | null }
export type LotWork = { day: string; jobId: string; amount: number }
export type BuilderWork = { amount: number; jobs: number; /** Lot jobs made in the period with no price and no work on them yet. */ unpriced: number }
export type PeriodSplit = { types: SplitPart[] | null; accounts: SplitPart[] | null; builder: BuilderWork | null }
type Span = { start: string; end: string }

export const NOT_SET = 'not_set'

const total = (rows: readonly SoldRow[]) => ({ amount: rows.reduce((t, r) => t + r.amount, 0), sales: rows.filter((r) => r.sale).length })

/**
 * Does this company group its work by type? It saved its own list, or real types have sales: one is enough, but a roofer needs two (one
 * stray type beside "Not set" says nothing, and its page stays as it is).
 */
export function usesTypes(sales: readonly SplitSale[], listSaved: boolean, roofing: boolean): boolean {
  return listSaved || new Set(sales.map((s) => s.category).filter(Boolean)).size >= (roofing ? 2 : 1)
}

export function splitPeriod(p: {
  sales: readonly SplitSale[]
  span: Span
  today: string
  categories: readonly Category[]
  byType: boolean
  /** Everything sold is one real type: show that one row. Off for a roofer. */
  oneTypeShown: boolean
  /** The first day each customer was a customer; null = new and existing are not told apart here (a roofer: nearly every sale is new). */
  since: ReadonlyMap<string, string> | null
  /** null = no lots looked at. */
  lots: { work: readonly LotWork[]; unpriced: readonly { day: string }[] } | null
}): PeriodSplit {
  const inside = <T extends { day: string }>(rows: readonly T[]) => rows.filter((r) => r.day >= p.span.start && r.day <= p.span.end)
  const sold = inside(p.sales)
  /** One part is no split. */
  const split = (parts: SplitPart[], oneShown = false) => (parts.length > 1 || (oneShown && parts.length === 1 && parts[0].key !== NOT_SET) ? parts : null)

  const order = orderedCategories(p.categories).map((c) => c.slug)
  const place = (slug: string) => { const i = order.indexOf(slug); return slug === NOT_SET ? Infinity : i < 0 ? order.length : i }
  const typeOf = (s: SplitSale) => s.category || NOT_SET
  const types = !p.byType ? [] : Array.from(new Set(sold.map(typeOf))).sort((a, b) => (place(a) === place(b) ? a.localeCompare(b) : place(a) - place(b))).map((key): SplitPart => ({
    key, label: key === NOT_SET ? 'Not set' : categoryLabel(key, p.categories), ...total(sold.filter((s) => typeOf(s) === key)),
    likely: soldOutlook(p.sales.filter((s) => typeOf(s) === key), { ...p.span, today: p.today }).likely,
  }))

  const since = p.since
  const accountOf = (s: SplitSale) => (!s.customerId ? 'unknown' : (since?.get(s.customerId) ?? s.day) < p.span.start ? 'existing' : 'new')
  const accounts = !since ? [] : ([['new', 'New accounts'], ['existing', 'Existing customers'], ['unknown', 'No customer on file']] as const).flatMap(([key, label]) => {
    const rows = sold.filter((s) => accountOf(s) === key)
    return rows.length ? [{ key, label, ...total(rows), likely: null }] : []
  })

  // Work dated ahead is planned, not done.
  const soFar = <T extends { day: string }>(rows: readonly T[]) => inside(rows).filter((r) => r.day <= p.today)
  const work = p.lots ? soFar(p.lots.work) : []
  const unpriced = p.lots ? soFar(p.lots.unpriced).length : 0
  return {
    types: split(types, p.oneTypeShown),
    accounts: split(accounts),
    builder: work.length || unpriced ? { amount: work.reduce((t, w) => t + w.amount, 0), jobs: new Set(work.map((w) => w.jobId)).size, unpriced } : null,
  }
}
