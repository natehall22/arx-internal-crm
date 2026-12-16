/**
 * Who is a "builder" customer (the lots path up front on their Customer File): the ONE rule.
 *
 * A builder is a customer whose work category is the company's new-build category (customers.category, slug `new_build`, the
 * default list's slug; slugs never change, so a renamed label still counts). CATEGORY ONLY: a homeowner who typed a subdivision, or
 * a customer who happens to have a lot, does not flip layouts. It applies only while the company has property tools on; without
 * them nobody is a builder and every screen stays as it was. The category is the one store: there is no builder flag.
 * Everyone, builder or not, can still use the plain "Add lots" button in the Properties card.
 *
 * Pure and client-safe.
 */
import type { CustomerExtras } from '@/lib/customer-file/customer-extras'
import { developmentKey } from '@/lib/properties'

export const NEW_BUILD_CATEGORY = 'new_build'

type WithCommunity = { community?: string | null; /** Missing = serviced. */ active?: boolean | null }

const isServiced = (p: WithCommunity) => p.active !== false

/** Lots a customer has: ACTIVE properties with a development name (a lot marked no longer serviced is counted by {@link inactiveLotCountOf}). */
export function lotCountOf(properties: ReadonlyArray<WithCommunity>): number {
  return properties.filter((p) => isServiced(p) && developmentKey(p.community) !== '').length
}

/** Lots with a development name that are marked no longer serviced. */
export function inactiveLotCountOf(properties: ReadonlyArray<WithCommunity>): number {
  return properties.filter((p) => !isServiced(p) && developmentKey(p.community) !== '').length
}

export function isBuilderCustomer(a: { category: string | null | undefined; projectTools: boolean }): boolean {
  return a.projectTools && String(a.category ?? '').trim() === NEW_BUILD_CATEGORY
}

/**
 * A builder's own one-off deal (a booked or completed appointment, a quote, a signed contract or a job) keeps its own pipeline: stepper, next step and "Now:" line stay,
 * and Add lots sits beside them. Only a deal with none of those is replaced by the lots path.
 */
export function builderLeadsFile(ctx: { proposalCount: number; signedContract: boolean; job: unknown | null; hasAppointment?: boolean }): boolean {
  return !(ctx.proposalCount > 0 || ctx.signedContract || ctx.job || ctx.hasAppointment)
}

/** The customer's distinct developments with at least one ACTIVE lot (first spelling kept), in the order they first appear. */
export function developmentsOf(properties: ReadonlyArray<WithCommunity>): string[] {
  const seen = new Map<string, string>()
  for (const p of properties) {
    if (!isServiced(p)) continue
    const key = developmentKey(p.community)
    if (key && !seen.has(key)) seen.set(key, String(p.community).replace(/\s+/g, ' ').trim())
  }
  return Array.from(seen.values())
}

/** The one progress line for a builder (file header and the Developments & lots card): active lots only, plus ", K no longer serviced". `canAdd` = the viewer may add lots. */
export function builderProgressLine(lotCount: number, developmentCount: number, canAdd = true, noLongerServiced = 0): string {
  const tail = noLongerServiced > 0 ? `, ${noLongerServiced} no longer serviced` : ''
  if (lotCount <= 0) return noLongerServiced > 0 ? `No active lots${tail}` : canAdd ? 'Add this builder’s lots to get started.' : 'No lots yet.'
  return `${lotCount} lot${lotCount === 1 ? '' : 's'} in ${developmentCount} development${developmentCount === 1 ? '' : 's'}${tail}`
}

/** The line from a property list: the ONE counter, so the header and the card never disagree. */
export function builderLineOf(properties: ReadonlyArray<WithCommunity>, canAdd = true): string {
  return builderProgressLine(lotCountOf(properties), developmentsOf(properties).length, canAdd, inactiveLotCountOf(properties))
}

export type BuilderState = {
  customerId: string
  /** The Add lots tools. Null = the viewer may not edit (read-only): the line and chip show, the buttons do not. */
  lots: NonNullable<CustomerExtras['lots']> | null
  lotCount: number
  developmentCount: number
  progressLine: string
}

/** Pure part (tested): category + property tools + extras -> the builder state, or null when the customer is not a builder. */
export function builderStateFrom(a: { customerId: string; category: string | null; projectTools: boolean; extras: CustomerExtras | null }): BuilderState | null {
  if (!isBuilderCustomer({ category: a.category, projectTools: a.projectTools })) return null
  // The customer's records could not be read (a failed read, or no access): show nothing rather than a wrong "No lots yet." - the normal header stays.
  if (!a.extras) return null
  const lots = a.extras.lots ?? null
  const properties = a.extras.properties
  const lotCount = lotCountOf(properties)
  const devs = developmentsOf(properties)
  return {
    customerId: a.customerId,
    lots,
    lotCount,
    developmentCount: devs.length,
    progressLine: builderLineOf(properties, !!lots),
  }
}
