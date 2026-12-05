/**
 * Who is a "builder" customer (the lots path up front on their Customer File): the ONE rule.
 *
 * A builder is a customer whose work category is the company's new-build category (customers.category, slug `new_build`, the
 * default list's slug; slugs never change), OR who already has a lot (a property with a development / community). It only
 * applies while the lots feature is on for this viewer (`CustomerExtras.lots` non-null: projectTools on and the viewer may edit);
 * with it off nobody is a builder and every screen stays as it was. The category is the one store: there is no builder flag.
 *
 * Pure and client-safe.
 */
import type { CustomerExtras } from '@/lib/customer-file/customer-extras'
import { developmentKey } from '@/lib/properties'
import { LOT_STAGES, type AgreementStatus } from '@/lib/development-agreements'

export const NEW_BUILD_CATEGORY = 'new_build'

type WithCommunity = { community?: string | null }

/** Lots a customer has: properties with a development name (inactive ones count, they are still on file). */
export function lotCountOf(properties: ReadonlyArray<WithCommunity>): number {
  return properties.filter((p) => developmentKey(p.community) !== '').length
}

export function isBuilderCustomer(a: { category: string | null | undefined; lotCount: number; lotsOn: boolean }): boolean {
  if (!a.lotsOn) return false
  return String(a.category ?? '').trim() === NEW_BUILD_CATEGORY || a.lotCount > 0
}

/** The customer's distinct developments (first spelling kept), in the order they first appear. */
export function developmentsOf(properties: ReadonlyArray<WithCommunity>): string[] {
  const seen = new Map<string, string>()
  for (const p of properties) {
    const key = developmentKey(p.community)
    if (key && !seen.has(key)) seen.set(key, String(p.community).replace(/\s+/g, ' ').trim())
  }
  return Array.from(seen.values())
}

/** Developments with no agreement yet (neither signed nor sent). A development the map does not know is "needed". */
export function developmentsNeedingAgreement(developments: readonly string[], agreements: Record<string, AgreementStatus> | null | undefined): string[] {
  return developments.filter((d) => (agreements?.[developmentKey(d)]?.state ?? 'needed') === 'needed')
}

/** The header's one progress line for a builder (replaces the homeowner stepper). */
export function builderProgressLine(lotCount: number, developmentCount: number): string {
  if (lotCount <= 0) return 'Add this builder’s lots to get started.'
  return `${lotCount} lot${lotCount === 1 ? '' : 's'} in ${developmentCount} development${developmentCount === 1 ? '' : 's'}`
}

export const BUILDER_LOT_STEPS = LOT_STAGES

export type BuilderState = {
  customerId: string
  lots: NonNullable<CustomerExtras['lots']>
  lotCount: number
  developmentCount: number
  /** Developments with no agreement yet, when the viewer may send one (else empty: nothing to offer). */
  agreementsToSend: string[]
  progressLine: string
}

/** Pure part (tested): extras -> the builder state, or null when the customer is not a builder. */
export function builderStateFrom(customerId: string, category: string | null, extras: CustomerExtras | null): BuilderState | null {
  const lots = extras?.lots ?? null
  if (!extras || !lots) return null
  const lotCount = lotCountOf(extras.properties)
  if (!isBuilderCustomer({ category, lotCount, lotsOn: true })) return null
  const devs = developmentsOf(extras.properties)
  return {
    customerId,
    lots,
    lotCount,
    developmentCount: devs.length,
    agreementsToSend: lots.canSendAgreement ? developmentsNeedingAgreement(devs, lots.agreements) : [],
    progressLine: builderProgressLine(lotCount, devs.length),
  }
}
