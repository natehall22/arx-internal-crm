/**
 * What a crew sees about gutters on a job: the runs on the deal's newest gutter measurement, with feet, downspouts, notes
 * and corners, and a warning when those feet differ from the feet sold. Counts only — never a price. Shown only when the
 * sold job includes gutters (the company's gutter price book item on the accepted quote, or a signed change order that says
 * gutter), so a measured-but-declined gutter never reaches a crew.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadDealGutter, loadGutterSettings } from '@/lib/gutter-measure-load'
import type { GutterRun, GutterTotals } from '@/lib/gutter-measure'
import { loadOrgFeatures } from '@/lib/org-features'
import { orgDb } from '@/lib/supabase/org-db'

export type CrewGutters = {
  runs: Array<Pick<GutterRun, 'points' | 'typed' | 'feet' | 'downspouts' | 'note'>>
  totals: Pick<GutterTotals, 'feet' | 'corners' | 'downspouts'>
  /** Feet sold: the quote's gutter feet plus signed change orders; null when a change order leaves them unknown. */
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

const REMOVES = /\b(remove[sd]?|removing|removal|delete[sd]?|cancel\w*|take (?:off|out)|no longer|declin\w*|credit\w*|omit\w*)\b/i
const ADDS = /\b(add\w*|additional|extra|install\w*|new)\b/i
/** Taking the OLD gutter down, or swapping one for another, does not take gutters off the job. */
const KEEPS = /\b(replace\w*|re-?(?:install|hang|attach|set)\w*|put (?:it |them )?back|install\w*|add\w*|new|old|existing|damaged|rotten)\b/i
/** Gutter guards, covers, downspouts and the like are parts: adding or removing one never changes the feet of gutter. */
const NOT_THE_RUN = /gutter[- ]?(guard|cover|screen|apron|clean)\w*|(?:gutter[- ]?)?(?:downspout|elbow|end ?cap|splash ?(?:block|guard)|extension|hanger)s?(?: (?:from|on|off)(?: of)?(?: the)? gutters?)?/gi
const FEET = /(\d[\d,]*(?:\.\d+)?)[\s-]*(?:ft\b|feet\b|foot\b|lf\b|lin(?:ear|\.)\s*f)/i

/**
 * Are gutters on the sold job, and how many feet: the quote's gutter feet, then each SIGNED change order in order. A change
 * order is free text (no line items), so only plain wording is read: a feet number adds to or takes off the total; a removal
 * with no number takes gutters off; an addition with no number makes the total unknown (no warning). Pure.
 */
export function gutterScope(quoteFeet: number | null, changeOrderTexts: readonly string[]): { sold: boolean; feet: number | null } {
  let sold = quoteFeet !== null
  let feet = quoteFeet
  for (const text of changeOrderTexts) {
    for (const clause of text.split(/[;\n]|\.(?!\d)/)) {
      const c = clause.replace(NOT_THE_RUN, ' ')
      if (!/gutter/i.test(c)) continue
      const found = FEET.exec(c)
      const n = found ? Number(found[1].replace(/,/g, '')) : null
      if (REMOVES.test(c) && !KEEPS.test(c)) {
        if (n !== null && feet !== null && feet > n) feet -= n
        else {
          sold = false
          feet = null
        }
      } else if (ADDS.test(c)) {
        // Added to a job that had none: these are the feet. Added with no number: the total is not known.
        feet = n === null ? null : !sold ? n : feet === null ? null : feet + n
        sold = true
      } else {
        sold = true
      }
    }
  }
  return { sold, feet: sold ? feet : null }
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
    if (!(await loadOrgFeatures(admin, orgId)).gutterMeasure) return null
    const db = orgDb(admin, orgId)
    let dealId = input.projectOpportunityId
    if (input.proposalId) {
      const { data } = await db.from('proposals').select('opportunity_id').eq('id', input.proposalId).maybeSingle()
      dealId = (data as { opportunity_id: string | null } | null)?.opportunity_id ?? dealId
    }
    if (!dealId) return null
    const { priceItemId } = await loadGutterSettings(admin, orgId)
    let itemName: string | null = null
    if (priceItemId) {
      const { data } = await db.from('pricebook_items').select('name').eq('id', priceItemId).maybeSingle()
      itemName = (data as { name: string | null } | null)?.name ?? null
    }
    const scope = gutterScope(soldGutterFeet(input.soldLines, priceItemId, itemName), input.changeOrderTexts)
    if (!scope.sold) return null
    const measured = await loadDealGutter(admin, orgId, dealId)
    if (!measured) return null
    return {
      runs: measured.runs.map((r) => ({ points: r.points, typed: r.typed, feet: r.feet, downspouts: r.downspouts, note: r.note })),
      totals: { feet: measured.totals.feet, corners: measured.totals.corners, downspouts: measured.totals.downspouts },
      soldFeet: scope.feet,
    }
  } catch (e) {
    console.error('[gutter-crew] left out', e)
    return null
  }
}
