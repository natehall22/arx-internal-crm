import type { SupabaseClient } from '@supabase/supabase-js'
import { categoryScopeOf, filterDealsToScope } from '@/lib/category-scope'
import { opportunityRepScopeFilter } from '@/lib/opportunity-scope'
import { QUOTE_SENT_PROPOSAL_STATUSES, type StageDeal } from '@/lib/pipeline-stage'
import { orgDb } from '@/lib/supabase/org-db'

const PAGE = 1000
const CHUNK = 100

/** Which of these deals have a quote that was sent (a proposal that left draft). Reads only; a read error throws (callers then show every record, as today). */
export async function loadQuoteSentDealIds(admin: SupabaseClient, orgId: string, dealIds: readonly string[]): Promise<Set<string>> {
  const sent = new Set<string>()
  for (let i = 0; i < dealIds.length; i += CHUNK) {
    const ids = dealIds.slice(i, i + CHUNK)
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await orgDb(admin, orgId)
        .from('proposals')
        .select('id, opportunity_id')
        .in('opportunity_id', ids)
        .in('status', [...QUOTE_SENT_PROPOSAL_STATUSES])
        .order('id')
        .range(from, from + PAGE - 1)
      if (error) throw new Error(`quote-sent read failed: ${error.message}`)
      for (const r of (data ?? []) as Array<{ opportunity_id: string | null }>) if (r.opportunity_id) sent.add(r.opportunity_id)
      if ((data ?? []).length < PAGE) break
    }
  }
  return sent
}

type Viewer = { id: string; org_id: string; role: string | null; [k: string]: unknown }

/**
 * The deals this viewer sees in the Opportunities list (the same role scope and work-category scope that list applies),
 * each with whether its quote was sent. Used by the Leads list to decide which lead rows its deals have moved past.
 */
export async function loadViewerStageDeals(admin: SupabaseClient, viewer: Viewer): Promise<StageDeal[]> {
  const rows: Array<{ id: string; lead_id: string | null; customer_id: string | null; status: string | null }> = []
  const repFilter = await opportunityRepScopeFilter(admin, viewer.org_id, viewer.id, viewer.role)
  for (let from = 0; ; from += PAGE) {
    let q = orgDb(admin, viewer.org_id).from('opportunities').select('id, lead_id, customer_id, status').order('id').range(from, from + PAGE - 1)
    if (repFilter) q = q.or(repFilter)
    const { data, error } = await q
    if (error) throw new Error(`deal read failed: ${error.message}`)
    rows.push(...((data ?? []) as typeof rows))
    if ((data ?? []).length < PAGE) break
  }
  const inScope = await filterDealsToScope(admin, viewer.org_id, categoryScopeOf(viewer as never), rows)
  const sent = await loadQuoteSentDealIds(admin, viewer.org_id, inScope.map((d) => d.id))
  return inScope.map((d) => ({ id: d.id, lead_id: d.lead_id, status: d.status, quoteSent: sent.has(d.id) }))
}
