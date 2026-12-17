/**
 * What the proposal builder needs from the quote-margin setting (lib/quote-margin.ts). Server only.
 *
 * - `quoteMargin`: the panel's goal and overhead, ONLY for people who may see price-book costs (`costsOk`, the same canSeeFinancials
 *   answer that strips cost columns). Everyone else gets null, so the browser never holds the company's overhead or goal.
 * - `quoteExtras`: the sod waste default and the travel rule (with the travel item's sell-side fields), for everyone who may build a
 *   quote. `drivingMiles` = Google DRIVING miles from the company's office address to the deal's address (lib/drive-distance.ts,
 *   cached per address pair); null = unknown (no address, API off or failed) and the builder asks instead of guessing.
 *   `straightLineMiles` is only a labelled hint ("about X miles straight-line") from the deal's saved map point; it never decides.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadRouteStart } from '@/lib/crew-route'
import { drivingMilesCached } from '@/lib/drive-distance'
import { getOrgBrand } from '@/lib/org-brand'
import { readQuoteMarginSettings } from '@/lib/quote-margin'
import { milesBetween } from '@/lib/route-order'
import { orgDb } from '@/lib/supabase/org-db'

export type TripItem = { id: string; name: string; unit: string; unit_price: number; is_taxable: boolean | null; description: string | null; category: string | null }

export type BuilderQuoteMargin = { targetPercent: number; overheadCents: number } | null
export type BuilderQuoteExtras = {
  /** Quick pricing Items step (lib/quote-margin.ts quickPricing). */
  quickPricing: boolean
  sodWastePercent: number | null
  trip: { minMiles: number; item: TripItem } | null
  drivingMiles: number | null
  straightLineMiles: number | null
}

export async function loadBuilderQuoteMargin(
  admin: SupabaseClient,
  orgId: string,
  orgSettings: unknown,
  opts: { costsOk: boolean; opportunity: { lat?: unknown; lng?: unknown; address_text?: unknown } | null }
): Promise<{ quoteMargin: BuilderQuoteMargin; quoteExtras: BuilderQuoteExtras }> {
  const s = readQuoteMarginSettings(orgSettings)
  const quoteMargin: BuilderQuoteMargin = s.panel && opts.costsOk ? { targetPercent: s.targetPercent, overheadCents: s.overheadCents } : null
  let trip: BuilderQuoteExtras['trip'] = null
  let drivingMiles: number | null = null
  let straightLineMiles: number | null = null
  if (s.tripMinMiles !== null && s.tripItemId) {
    // Sell-side columns only: the trip line is a customer line like any other.
    const { data, error } = await orgDb(admin, orgId)
      .from('pricebook_items')
      .select('id, name, unit, unit_price, is_taxable, description, category, active')
      .eq('id', s.tripItemId)
      .maybeSingle()
    const row = (error ? null : data) as (Record<string, unknown> & { active?: boolean | null }) | null
    // A retired / deleted / unreadable item = no rule (the screen never offers a charge it cannot add).
    if (row && row.active !== false) {
      trip = {
        minMiles: s.tripMinMiles,
        item: {
          id: String(row.id),
          name: String(row.name ?? 'Travel fee'),
          unit: String(row.unit ?? 'each'),
          unit_price: Number(row.unit_price) || 0,
          is_taxable: typeof row.is_taxable === 'boolean' ? row.is_taxable : null,
          description: typeof row.description === 'string' ? row.description : null,
          category: typeof row.category === 'string' ? row.category : null,
        },
      }
      const jobAddress = typeof opts.opportunity?.address_text === 'string' ? opts.opportunity.address_text : ''
      const lat = Number(opts.opportunity?.lat)
      const lng = Number(opts.opportunity?.lng)
      const hasPoint = opts.opportunity?.lat != null && opts.opportunity?.lng != null && Number.isFinite(lat) && Number.isFinite(lng)
      const [driving, straight] = await Promise.all([
        (async () => {
          if (!jobAddress.trim()) return null
          try {
            const office = (await getOrgBrand(admin, orgId)).address
            return office.trim() ? await drivingMilesCached(admin, orgId, office, jobAddress) : null
          } catch {
            return null
          }
        })(),
        (async () => {
          if (!hasPoint) return null
          try {
            const start = await loadRouteStart(admin, orgId)
            return start ? Math.round(milesBetween(start, { lat, lng }) * 10) / 10 : null
          } catch {
            return null
          }
        })(),
      ])
      drivingMiles = driving
      straightLineMiles = straight
    }
  }
  return { quoteMargin, quoteExtras: { quickPricing: s.quickPricing, sodWastePercent: s.sodWastePercent, trip, drivingMiles, straightLineMiles } }
}
