/**
 * What a crew sees about gutters on a job: the runs on the deal's newest gutter measurement, with feet, downspouts, notes
 * and corners, and a warning when those feet differ from the feet sold. Counts only — never a price. Shown only when the
 * sold job includes gutters (the company's gutter price book item on the accepted quote, or a signed change order that says
 * gutter), so a measured-but-declined gutter never reaches a crew.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { GutterRun, GutterTotals } from '@/lib/gutter-measure'
import { orgDb } from '@/lib/supabase/org-db'

export type CrewGutters = {
  runs: Array<Pick<GutterRun, 'points' | 'typed' | 'feet' | 'downspouts' | 'note'>>
  totals: Pick<GutterTotals, 'feet' | 'corners' | 'downspouts'>
  /** Feet of the gutter item on the sold quote; null when only a change order mentions gutters. */
  soldFeet: number | null
}

type SoldLine = { pricebook_item_id?: string | null; name?: string | null; unit?: string | null; quantity?: number | null }

/** Feet sold: lines of the company's gutter item (or the same name on another price list). Pure. */
export function soldGutterFeet(lines: readonly SoldLine[], itemId: string | null, itemName: string | null): number | null {
  const name = (itemName ?? '').trim().toLowerCase()
  const mine = lines.filter((l) => (!!itemId && l.pricebook_item_id === itemId) || (!!name && (l.name ?? '').trim().toLowerCase() === name))
  const feet = mine.reduce((a, l) => a + (Number(l.quantity) || 0), 0)
  return feet > 0 ? Math.round(feet * 100) / 100 : null
}

/**
 * The deal comes from the job's own accepted proposal or project only, never from matching an address. Any failed read
 * leaves the block out; it never breaks the crew page.
 */
export async function loadCrewGutters(
  admin: SupabaseClient,
  orgId: string,
  input: { proposalId: string | null; projectOpportunityId: string | null; soldLines: readonly SoldLine[]; changeOrderTexts: readonly string[] }
): Promise<CrewGutters | null> {
  try {
    // Both loaded only when needed: the run sheet is imported by plain libraries that must not pull in the request layer.
    const { isOrgFeatureOn } = await import('@/lib/org-features-server')
    if (!(await isOrgFeatureOn(orgId, 'gutterMeasure'))) return null
    const db = orgDb(admin, orgId)
    let dealId = input.projectOpportunityId
    if (input.proposalId) {
      const { data } = await db.from('proposals').select('opportunity_id').eq('id', input.proposalId).maybeSingle()
      dealId = (data as { opportunity_id: string | null } | null)?.opportunity_id ?? dealId
    }
    if (!dealId) return null
    const { loadDealGutter, loadGutterSettings } = await import('@/lib/area-measure-db')
    const { priceItemId } = await loadGutterSettings(admin, orgId)
    let itemName: string | null = null
    if (priceItemId) {
      const { data } = await db.from('pricebook_items').select('name').eq('id', priceItemId).maybeSingle()
      itemName = (data as { name: string | null } | null)?.name ?? null
    }
    const soldFeet = soldGutterFeet(input.soldLines, priceItemId, itemName)
    if (soldFeet === null && !input.changeOrderTexts.some((t) => /gutter/i.test(t))) return null
    const { data: deal } = await db.from('opportunities').select('lead_id').eq('id', dealId).maybeSingle()
    const measured = await loadDealGutter(admin, orgId, dealId, (deal as { lead_id: string | null } | null)?.lead_id ?? null)
    if (!measured) return null
    return {
      runs: measured.runs.map((r) => ({ points: r.points, typed: r.typed, feet: r.feet, downspouts: r.downspouts, note: r.note })),
      totals: { feet: measured.totals.feet, corners: measured.totals.corners, downspouts: measured.totals.downspouts },
      soldFeet,
    }
  } catch (e) {
    console.error('[gutter-crew] left out', e)
    return null
  }
}
