/**
 * Package -> quote (client-safe, pure): the ONE place that decides whether a plan / package can be quoted, builds the quote
 * builder's address, and makes the recurring line the builder starts with. Used by the Packages cards, the "New customer"
 * sheet (its Start a quote) and the builder itself, so they can never disagree.
 */
import { billsTax } from '@/lib/sales-tax'
import { templateOfferedOnQuote } from '@/lib/quotes/recurring'
import { DEFAULT_TERM_MONTHS, includedSummary, packagePrice, type IncludedService } from '@/lib/service-packages'

/**
 * What a package card shows (`components/service-plans/PackageTile.tsx`, the ONE card): Settings → Packages, the builder's
 * Recurring service picker, the New customer sheet and the Customer File's "Quote a package". Built only by `packageTileOf`.
 */
export type PackageTileData = {
  id: string
  name: string
  imageUrl: string | null
  /** The monthly price (the package's one price tier), or null when it has none. */
  price: number | null
  termMonths: number
  description: string
  /** "Mowing · Leaf removal · Bed maintenance +2 more" */
  included: string
  /** Sales tax is added on top (the template's `taxable`). */
  taxable: boolean
  active: boolean
}

export function packageTileOf(t: { id: string; name: string; image_url?: string | null; description?: string | null; term_months?: number | null; taxable?: boolean; active: boolean; included_services?: readonly IncludedService[] | null; pricing: { tiers: Array<{ price: number }> } }, salesTax?: { enabled: boolean } | null): PackageTileData {
  return {
    id: t.id,
    name: t.name,
    imageUrl: t.image_url ?? null,
    price: packagePrice(t),
    termMonths: t.term_months && t.term_months > 0 ? t.term_months : DEFAULT_TERM_MONTHS,
    description: (t.description ?? '').trim(),
    included: includedSummary(t.included_services ?? []),
    taxable: billsTax(salesTax, t.taxable),
    active: t.active,
  }
}

/**
 * The quote builder address. A quote needs a deal (the send link and approval refuse one without), so every start goes
 * through lead -> deal first (`NewCustomerPlan.startQuote`, the Customer File, the deal page) and arrives with `opportunityId`.
 * `planTemplate` opens the quote with that plan / package already on it as a recurring line (new quotes only).
 * Other builder callers (deal page, Sales tab, roof measure, AI estimate) still build their own string: KR-77.
 */
export function quoteBuilderHref(a: { opportunityId: string; customerName?: string | null; customerAddress?: string | null; planTemplate?: string | null }): string {
  const q = [`opportunity_id=${encodeURIComponent(a.opportunityId)}`, `customer_name=${encodeURIComponent(a.customerName ?? '')}`, `customer_address=${encodeURIComponent(a.customerAddress ?? '')}`]
  if (a.planTemplate) q.push(`plan_template=${encodeURIComponent(a.planTemplate)}`)
  return `/proposals/builder?${q.join('&')}`
}

/**
 * May this package be offered a Quote button? The builder's own filter (`templateOfferedOnQuote`: active, not hourly, takes a typed
 * price) plus the switches the builder and the New customer sheet need (plans + online quote approval on; a company priced from a
 * roof starts quotes elsewhere), plus a price to start from. People who see the Packages cards are admins and owners, who are never
 * pricing-barred or setter-like (`quoteHrefFor`'s rule); the lead / deal routes still check the person.
 */
export function packageQuotable(
  t: { active: boolean; billing_basis: 'per_visit' | 'per_month' | 'per_year' | 'per_hour'; pricing: { allowCustom: boolean; tiers: Array<{ price: number | null }> } },
  features: { servicePlans: boolean; quoteApproval: boolean; squaresPricing: boolean }
): boolean {
  const price = t.pricing.tiers[0]?.price
  return features.servicePlans && features.quoteApproval && !features.squaresPricing && templateOfferedOnQuote({ active: t.active, billing_basis: t.billing_basis, allowCustom: t.pricing.allowCustom }) && typeof price === 'number' && price > 0
}

/** The recurring quote line a package starts a quote with (price = the package's price, start = a date the rep can change; the template's description rides along to the customer). */
export function packageQuoteLine(t: { id: string; name: string; description?: string | null }, price: number, startDate: string, id: string) {
  return { id, pricebook_item_id: null, category: 'Recurring service', name: t.name, description: (t.description ?? '').trim(), unit: 'each', quantity: 1, unit_price: price, line_total: 0, is_adder: false, show_to_customer: true, service_plan_template_id: t.id, plan_start_date: startDate, plan_weekday: null as number | null }
}

export type StartingPlan = { kind: 'line'; template: { id: string; name: string; description?: string | null }; price: number; start: string } | { kind: 'picker'; templateId: string; price: string; start: string }

/**
 * What a builder opened with `?plan_template=` does with it. Nothing unless it is a NEW quote (no `proposal_id`) and the id is one of
 * the templates THIS builder was offered (the server offers only this company's active, quotable plans, so a junk id or another
 * company's id is simply not found). A plan with a price and a start date goes on the quote as a line at once; otherwise the
 * "Add recurring service" picker is preselected for the rep to finish.
 */
export function startingPlan(a: { wanted: string | null; proposalId: string | null; offered: Array<{ id: string; name: string; description?: string | null; defaultPrice: number | null; package?: unknown }>; startDefault: unknown; packageStartDefault?: unknown }): StartingPlan | null {
  if (!a.wanted || a.proposalId) return null
  const t = a.offered.find((x) => x.id === a.wanted)
  if (!t) return null
  const start = startDefaultFor(t, a)
  if (t.defaultPrice != null && t.defaultPrice > 0 && start) return { kind: 'line', template: { id: t.id, name: t.name, description: t.description ?? '' }, price: t.defaultPrice, start }
  return { kind: 'picker', templateId: t.id, price: t.defaultPrice != null ? String(t.defaultPrice) : '', start }
}

/** The start a new recurring line gets: a package starts on the 1st of a month (`packageStartDefault`), any other plan a week out. '' = none. */
export function startDefaultFor(t: { package?: unknown }, d: { startDefault?: unknown; packageStartDefault?: unknown }): string {
  const v = t.package ? d.packageStartDefault : d.startDefault
  return typeof v === 'string' ? v : ''
}

/** Add the starting plan's line unless that plan is already on the quote (a second run, a strict-mode double effect: exactly one line). */
export function withStartingLine<T extends { service_plan_template_id?: string | null }>(lines: T[], plan: Extract<StartingPlan, { kind: 'line' }>, id: string): Array<T | ReturnType<typeof packageQuoteLine>> {
  return lines.some((l) => l.service_plan_template_id === plan.template.id) ? lines : [...lines, packageQuoteLine(plan.template, plan.price, plan.start, id)]
}

/** Package order everywhere: cheapest first (monthly price, none last), then name. Works on a tile (`price`) or a builder template (`defaultPrice`). */
export function byPackagePrice(a: { name: string; price?: number | null; defaultPrice?: number | null }, b: { name: string; price?: number | null; defaultPrice?: number | null }): number {
  const pa = a.price ?? a.defaultPrice ?? null
  const pb = b.price ?? b.defaultPrice ?? null
  if (pa !== pb) return pa === null ? 1 : pb === null ? -1 : pa - pb
  return a.name.localeCompare(b.name)
}

/** One package per quote: put `line` (a package's line) on the quote and drop every other package line. Ordinary plan lines stay. */
export function withOnlyPackage<T extends { service_plan_template_id?: string | null }>(lines: readonly T[], isPackageId: (templateId: string) => boolean, line: T): T[] {
  return [...lines.filter((l) => !(l.service_plan_template_id && isPackageId(l.service_plan_template_id))), line]
}
