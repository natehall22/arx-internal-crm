/**
 * Recurring lines on a quote (client-safe, pure). A quote line tied to a service plan template (`service_plan_template_id`)
 * is RECURRING: it adds nothing to the one-time total (priceQuote leaves it out) and becomes a service plan when the quote is
 * approved. This file adds no schedule or price maths of its own — visit dates come from `planVisitDates` and prices from
 * the plan's own billing basis (lib/service-plans.ts), exactly what the plan will do once it exists.
 *
 * "First-season value" is the DOCUMENTED sale amount a recurring line adds to the signed contract (so sales reports and
 * commission, which read the contract, count it): the visits the plan would make in the FIRST season (the template season
 * the first visit falls in, through that season's last day) x the visit price; per-month plans: the months that have a
 * visit x the monthly price; per-year plans: one yearly price. Hourly templates have no price to estimate and are not
 * offered on quotes. Sales tax is not part of it (a plan's visits are taxed when they are billed, lib/service-billing*).
 * A membership PACKAGE (per-month template with included services) is the term instead: member months x the monthly price
 * (`packageFacts`, the billing rule `memberMonths`), its detail lists what is included with counts and the term months.
 */
import { formatCents } from '@/lib/format'
import { SOFT_WASH_TERMS_LINE, softWashDetail } from '@/lib/soft-wash'
import {
  BILLING_BASIS_LABELS,
  addDaysYmd,
  isYmd,
  monthDayLabel,
  planVisitDates,
  seasonFor,
  type BillingBasis,
  type Season,
  type ServicePlanSchedule,
} from '@/lib/service-plans'
import {
  DEFAULT_TERM_MONTHS,
  includedCountsLine,
  includedSummary,
  memberMonths,
  monthYearLabel,
  packageTermsLine,
  servicesDueOn,
  termEndDate,
  termLabel,
  type IncludedService,
} from '@/lib/service-packages'

export type RecurringTemplateFacts = {
  id: string
  version: number
  name: string
  billing_basis: BillingBasis
  seasons: Season[]
  /** A template that only sells at set price tiers cannot take a typed quote price. */
  allowCustom: boolean
  active: boolean
  /** A membership package: what is included (the visits come from this list, not the placeholder seasons) and its term. */
  included_services?: IncludedService[] | null
  term_months?: number | null
  /** The plan bills sales tax on top (the template's `taxable`, what service billing reads): the price reads "+ tax". */
  taxable?: boolean
  /**
   * A door-sold soft wash (lib/soft-wash.ts): the company's soft-wash template. The line is ONE visit on its start date (no season,
   * no "Cancel anytime"), its value is the price, and approval makes a one-off plan. Set only by `loadQuoteContext`.
   */
  oneVisit?: boolean
}

export type RecurringLineInput = {
  unit_price: number | string | null | undefined
  plan_start_date: string | null | undefined
  plan_weekday: number | null | undefined
}

export function isRecurringLine(l: { service_plan_template_id?: string | null }): boolean {
  return typeof l.service_plan_template_id === 'string' && l.service_plan_template_id.length > 0
}

/** Can a quote line use this template? (active, priced per visit / month / year, takes a typed price) */
export function templateOfferedOnQuote(t: Pick<RecurringTemplateFacts, 'active' | 'billing_basis' | 'allowCustom'>): boolean {
  return t.active && t.billing_basis !== 'per_hour' && t.allowCustom
}

/** The one short terms line, by the template's billing basis. */
export function recurringTermsLine(basis: BillingBasis): string {
  switch (basis) {
    case 'per_visit':
      return 'Billed after each visit. Cancel anytime.'
    case 'per_month':
      return 'Billed monthly. Cancel anytime.'
    case 'per_year':
      return 'Billed yearly. Cancel anytime.'
    case 'per_hour':
      return 'Billed by the hour after each visit. Cancel anytime.'
  }
}

export type RecurringFacts = {
  /** Price in cents per billing unit (visit / month / year). */
  priceCents: number
  basis: BillingBasis
  basisLabel: string
  /** "Apr 1–Oct 31" (the first season), or '' when the template makes no visits. */
  seasonLabel: string
  /** Estimated visits in the first season (0 = none). */
  visits: number
  /** Months with a visit in the first season (per-month plans). */
  months: number
  firstVisit: string | null
  firstSeasonEnd: string | null
  /** What this line adds to the sale amount (a package: the term total). */
  firstSeasonCents: number
  /** A membership package line: its term and tax flag (the value is then a TERM total, never a first season). */
  package?: { termMonths: number; taxable: boolean }
  termsLine: string
  /** "$45 per visit · Apr 1–Oct 31 · about 15 visits" (the line's name is shown by the caller). */
  detail: string
}

const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 === 0 ? 0 : 2 }).format(cents / 100)

function scheduleOf(seasons: Season[], start: string, weekday: number | null, end: string | null, included?: IncludedService[] | null): ServicePlanSchedule {
  return { status: 'active', start_date: start, end_date: end, paused_until: null, seasons, preferred_weekday: weekday, ...(included && included.length ? { included_services: included } : {}) }
}

/** Is this template a membership package (a flat monthly price for a list of included services)? */
export function isPackageTemplate(t: { billing_basis: BillingBasis; included_services?: readonly unknown[] | null }): boolean {
  return t.billing_basis === 'per_month' && !!t.included_services && t.included_services.length > 0
}

/**
 * A package line: the estimate is the term's member months x the monthly price — `memberMonths`, the SAME rule Ready to bill and
 * `planContractValue` use (the start month bills in full, then each month to the term's end). No term on the package = the
 * default 12 months (the plan's first year). Visits and the per-service counts come from `planVisitDates` / `servicesDueOn`.
 */
function packageFacts(t: Pick<RecurringTemplateFacts, 'seasons' | 'included_services' | 'term_months' | 'taxable'>, priceCents: number, start: string | null, weekday: number | null): RecurringFacts {
  const pkg = t.included_services ?? []
  const price = `${money(priceCents)} ${BILLING_BASIS_LABELS.per_month}${t.taxable ? ' + tax' : ''}`
  const term = t.term_months && t.term_months > 0 ? t.term_months : DEFAULT_TERM_MONTHS
  const termsLine = packageTermsLine(term)
  const base = { priceCents, basis: 'per_month' as const, basisLabel: BILLING_BASIS_LABELS.per_month, termsLine, package: { termMonths: term, taxable: t.taxable === true } }
  if (!start) return { ...base, seasonLabel: '', visits: 0, months: 0, firstVisit: null, firstSeasonEnd: null, firstSeasonCents: 0, detail: [price, includedSummary(pkg, pkg.length)].filter(Boolean).join(' · ') }
  const end = termEndDate(start, term)
  const months = memberMonths({ start_date: start, end_date: end, status: 'active', included_services: pkg }, start.slice(0, 7), end.slice(0, 7))
  const dates = planVisitDates(scheduleOf(t.seasons, start, weekday, end, pkg), start, end)
  const counts = new Map<string, number>()
  for (const d of dates) for (const s of servicesDueOn(pkg, d)) counts.set(s.key, (counts.get(s.key) ?? 0) + 1)
  return {
    ...base,
    seasonLabel: `${monthYearLabel(start)} – ${monthYearLabel(end)}`,
    visits: dates.length,
    months: months.length,
    firstVisit: dates[0] ?? null,
    firstSeasonEnd: end,
    firstSeasonCents: months.length * priceCents,
    detail: [price, includedCountsLine(pkg, counts), termLabel(start, term)].filter(Boolean).join(' · '),
  }
}

/**
 * `today` (company-local day): visits are counted from max(line start, today), so a start date already past never counts visits
 * that cannot happen. The plan itself is started on the same day (lib/quotes/recurring-plans.ts).
 */
export function recurringFacts(t: Pick<RecurringTemplateFacts, 'billing_basis' | 'seasons' | 'included_services' | 'term_months' | 'taxable' | 'oneVisit'>, line: RecurringLineInput, today?: string): RecurringFacts {
  const priceCents = Math.round((Number(line.unit_price) || 0) * 100)
  const basis = t.billing_basis
  const rawStart = isYmd(line.plan_start_date) ? line.plan_start_date : null
  // A door-sold soft wash: one visit on the day the customer agreed to (never moved to "today": a past day makes the line unsellable instead).
  if (t.oneVisit) {
    const n = rawStart ? 1 : 0
    return { priceCents, basis: 'per_visit', basisLabel: BILLING_BASIS_LABELS.per_visit, termsLine: SOFT_WASH_TERMS_LINE, seasonLabel: '', visits: n, months: n, firstVisit: rawStart, firstSeasonEnd: rawStart, firstSeasonCents: n * priceCents, detail: rawStart ? softWashDetail(rawStart, priceCents) : money(priceCents) }
  }
  const start = rawStart && today && isYmd(today) && today > rawStart ? today : rawStart
  const weekday = line.plan_weekday != null && Number.isInteger(Number(line.plan_weekday)) && Number(line.plan_weekday) >= 0 && Number(line.plan_weekday) <= 6 ? Number(line.plan_weekday) : null
  if (isPackageTemplate(t)) return packageFacts(t, priceCents, start, weekday)
  const base = { priceCents, basis, basisLabel: BILLING_BASIS_LABELS[basis], termsLine: recurringTermsLine(basis) }
  const empty = (): RecurringFacts => ({ ...base, seasonLabel: '', visits: 0, months: 0, firstVisit: null, firstSeasonEnd: null, firstSeasonCents: 0, detail: `${money(priceCents)} ${BILLING_BASIS_LABELS[basis]}` })
  if (!start) return empty()
  const first = planVisitDates(scheduleOf(t.seasons, start, weekday, null), start, addDaysYmd(start, 400))[0]
  if (!first) return empty()
  const season = seasonFor(t.seasons, first)
  if (!season) return empty()
  const wraps = season.from > season.to
  const year = Number(first.slice(0, 4)) + (wraps && first.slice(5) >= season.from ? 1 : 0)
  let end = `${year}-${season.to}`
  if (!isYmd(end)) end = `${year}-02-28`
  const dates = planVisitDates(scheduleOf(t.seasons, start, weekday, end), start, end)
  const months = new Set(dates.map((d) => d.slice(0, 7))).size
  const units = basis === 'per_visit' ? dates.length : basis === 'per_month' ? months : dates.length > 0 ? 1 : 0
  const seasonLabel = `${monthDayLabel(season.from)}–${monthDayLabel(season.to)}`
  const about = basis === 'per_month' ? `about ${months} month${months === 1 ? '' : 's'}` : basis === 'per_year' ? 'one yearly charge' : `about ${dates.length} visit${dates.length === 1 ? '' : 's'}`
  return {
    ...base,
    seasonLabel,
    visits: dates.length,
    months,
    firstVisit: dates[0] ?? null,
    firstSeasonEnd: end,
    firstSeasonCents: units * priceCents,
    detail: `${money(priceCents)} ${BILLING_BASIS_LABELS[basis]} · ${seasonLabel} · ${about}`,
  }
}

/** A short key of everything about a recurring line the customer relied on (goes into the quote fingerprint). */
export function recurringKey(t: Pick<RecurringTemplateFacts, 'id' | 'version'>, line: RecurringLineInput): string {
  return [t.id, t.version, line.plan_start_date ?? '', line.plan_weekday ?? ''].join(':')
}

type ValueLine = { chosen: boolean; firstSeasonCents: number; priceCents?: number; package?: { termMonths: number; months: number; taxable: boolean } | null; oneVisit?: unknown }

/**
 * The value lines printed under the approved recurring service (approval PDF): a package prints its TERM total
 * ("12-month membership: 12 × $169/mo = $2,028 + tax"), ordinary plans keep the first-season estimate sentence.
 */
export function recurringValueLines(rec: readonly ValueLine[]): string[] {
  const chosen = rec.filter((r) => r.chosen)
  const out = chosen.filter((r) => r.package).map((r) => {
    const p = r.package as NonNullable<ValueLine['package']>
    return `${p.termMonths}-month membership: ${p.months} × ${money(r.priceCents ?? 0)}/mo = ${money(r.firstSeasonCents)}${p.taxable ? ' + tax' : ''}`
  })
  // A one-visit soft wash prints its price in its own detail line ("$300 · one wash on … · due after the wash"); it is not a first season.
  const plain = chosen.filter((r) => !r.package && !r.oneVisit)
  if (plain.length) out.push(`Estimated first-season value of the recurring service (counted in the sale, billed as it is performed): ${formatCents(plain.reduce((n, r) => n + r.firstSeasonCents, 0))}`)
  return out
}

/** Does an approval's recurring estimate include a membership package (a term total rather than a first season)? */
export function approvalHasPackage(a: { snapshot: { recurring?: Array<{ chosen: boolean; package?: unknown }> } }): boolean {
  return (a.snapshot.recurring ?? []).some((r) => r.chosen && !!r.package)
}

/** The approved recurring lines' first-season estimate (cents), from the approval's snapshot. 0 when there are none. */
export function approvalRecurringEstimateCents(a: { snapshot: { recurring?: Array<{ chosen: boolean; firstSeasonCents: number }> } }): number {
  return (a.snapshot.recurring ?? []).filter((r) => r.chosen).reduce((n, r) => n + r.firstSeasonCents, 0)
}

/** The one-time total of an approval (tax included): `total_cents`, except a plan-only approval (which stores the estimate there as a placeholder) has none. */
export function approvalOneTimeCents(a: { total_cents: number; snapshot: { planOnly?: boolean } }): number {
  return a.snapshot.planOnly === true ? 0 : a.total_cents
}
