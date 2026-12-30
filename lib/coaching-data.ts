/**
 * The rows Team Coaching counts from (server only): the trend route and one person's forecast card read them here, so a set, a sit or a
 * sale is counted by one rule on the page. `peopleIds` must be the company's own user ids, already allowed by lib/coaching-access.ts.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { CoachingAppt, CoachingData } from '@/lib/coaching-trend'
import { chunks } from '@/lib/id-chunks'
import { normalizeInspectionOutcomeId } from '@/lib/inspection-outcomes'
import { saleKeyOf } from '@/lib/reporting/period-metrics'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

/** Everything in the range, past the database's 1,000-row stop, in a fixed order. A read that fails throws: never a 0. */
export async function loadCoachingData(admin: SupabaseClient, orgId: string, peopleIds: readonly string[], sitOutcomes: ReadonlySet<string>, fromIso: string, toIso: string): Promise<CoachingData> {
  const db = orgDb(admin, orgId)
  type SitRow = { id: string; owner_user_id: string | null; setter_user_id: string | null; inspection_outcome: string | null; inspection_outcome_at: string | null }
  const [apptParts, sitRows, saleRows] = await Promise.all([
    Promise.all(chunks(Array.from(peopleIds)).map((part) => {
      const ids = part.join(',')
      return fetchSupabaseAllPages<CoachingAppt>((from, to) =>
        db
          .from('scheduled_appointments')
          .select('id, canvasser_user_id, closer_user_id, created_at, appointment_type, status')
          .or(`canvasser_user_id.in.(${ids}),closer_user_id.in.(${ids})`)
          .gte('created_at', fromIso)
          .lt('created_at', toIso)
          .order('created_at')
          .order('id')
          .range(from, to)
      )
    })),
    fetchSupabaseAllPages<SitRow>((from, to) =>
      db
        .from('opportunities')
        .select('id, owner_user_id, setter_user_id, inspection_outcome, inspection_outcome_at')
        .not('inspection_outcome', 'is', null)
        .not('inspection_outcome_at', 'is', null)
        .gte('inspection_outcome_at', fromIso)
        .lt('inspection_outcome_at', toIso)
        .order('inspection_outcome_at')
        .order('id')
        .range(from, to)
    ),
    fetchSupabaseAllPages<Record<string, unknown>>((from, to) =>
      db
        // `rpt_sales`, the ONE definition of a sale (signed agreements + door soft wash sales), credited as the boards credit it.
        .from('rpt_sales')
        .select('contract_id, opportunity_id, agreement_type, signed_at, closer_user_id, setter_user_id')
        .gte('signed_at', fromIso)
        .lt('signed_at', toIso)
        .order('signed_at', { ascending: false })
        .order('contract_id')
        .range(from, to)
    ),
  ])

  // An inspection set by one person for another can come back in two parts: once each.
  const appts = Array.from(new Map(apptParts.flat().map((a) => [a.id, a])).values())
  // Each sale once (a split deal's two agreements = one sale; a door soft wash = its own sale).
  const seen = new Set<string>()
  const sales: CoachingData['sales'] = []
  for (const r of saleRows) {
    const key = saleKeyOf(r)
    if (!key || seen.has(key)) continue
    seen.add(key)
    sales.push({ owner_user_id: (r.closer_user_id as string | null) ?? null, setter_user_id: (r.setter_user_id as string | null) ?? null, at: (r.signed_at as string | null) ?? null })
  }
  return {
    appts,
    sits: sitRows.filter((o) => sitOutcomes.has(normalizeInspectionOutcomeId(o.inspection_outcome))).map((o) => ({ setter_user_id: o.setter_user_id, owner_user_id: o.owner_user_id, at: o.inspection_outcome_at })),
    sales,
  }
}
