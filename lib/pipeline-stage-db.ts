import type { SupabaseClient } from '@supabase/supabase-js'
import { categoryScopeOf, filterDealsToScope } from '@/lib/category-scope'
import { fetchScopedDeals, loadDealScope, type DealScope } from '@/lib/deal-scope'
import { dealScopeMode } from '@/lib/deal-scope'
import { canAccessCustomerRecordsFromPermissionNames, isRepLikeCustomerRecordRole } from '@/lib/permissions'
import { shouldScopeLeadsToInsideSalesWorker } from '@/lib/inside-sales-follow-up'
import { pipelineTabs } from '@/lib/pipeline-tabs'
import { dealIsQuoted, usesPipelineTabs, type StageDeal } from '@/lib/pipeline-stage'
import { orgDb } from '@/lib/supabase/org-db'
import { chunks } from '@/lib/id-chunks'
import { mapLimit } from '@/lib/map-limit'

const PAGE = 1000
const CHUNK = 100

/** Which of these deals have a quote for their stage (`dealIsQuoted`, the one rule). Reads only; a read error throws (callers then show every record, as today). */
export async function loadQuotedDealIds(admin: SupabaseClient, orgId: string, deals: ReadonlyArray<{ id: string; status?: string | null }>): Promise<Set<string>> {
  const quotes = new Map<string, string[]>()
  // Six chunks at a time (not one per 100 deals in turn, and not all at once); each chunk still pages.
  await mapLimit(chunks(deals.map((d) => d.id), CHUNK), 6, async (ids) => {
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await orgDb(admin, orgId)
          .from('proposals')
          .select('id, opportunity_id, status')
          .in('opportunity_id', ids)
          .order('id')
          .range(from, from + PAGE - 1)
        if (error) throw new Error(`quote read failed: ${error.message}`)
        for (const r of (data ?? []) as Array<{ opportunity_id: string | null; status: string | null }>) {
          if (r.opportunity_id) quotes.set(r.opportunity_id, [...(quotes.get(r.opportunity_id) ?? []), String(r.status ?? '')])
        }
        if ((data ?? []).length < PAGE) break
      }
  })
  return new Set(deals.filter((d) => dealIsQuoted(d.status, quotes.get(d.id) ?? [])).map((d) => d.id))
}

type Viewer = { id: string; org_id: string; role: string | null; is_super_admin?: boolean | null; [k: string]: unknown }

/** The ONE "is this person an inside-sales worker" answer (role slug or custom-role name), for both list routes. */
export async function isInsideSalesScoped(
  admin: SupabaseClient,
  profile: { org_id: string; role?: string | null; custom_role_id?: string | null },
  permissionNames: Iterable<string> | null
): Promise<boolean> {
  let name: string | null = null
  let display: string | null = null
  if (profile.custom_role_id) {
    const { data } = await orgDb(admin, profile.org_id).from('custom_roles').select('name, display_name').eq('id', profile.custom_role_id).maybeSingle()
    name = data?.name ?? null
    display = data?.display_name ?? null
  }
  return shouldScopeLeadsToInsideSalesWorker({ role: profile.role, customRoleName: name, customRoleDisplayName: display, permissionNames })
}

/**
 * Stage tabs are on only for a person who can open BOTH Leads and Opportunities (the menu's own rules, lib/pipeline-tabs.ts) and
 * works the whole pipeline (not a field role, not inside sales). Otherwise both lists show everything they always did.
 */
export function stageTabsFor(
  effective: { fullAccess: boolean; permissionNames: string[] | Set<string> },
  role: string,
  insideSalesScoped: boolean
): boolean {
  const both = pipelineTabs(effective, role)
  return both.leads && both.deals && usesPipelineTabs({ role, canViewOpportunities: both.deals, insideSalesScoped })
}

/**
 * Do this viewer's won deals live on the Customers page (and so leave the Opportunities tab)? Only for whole-company scope
 * (`dealScopeMode === 'all'`: the Customers page then lists every buyer), not a rep-like Customers role (that page lists only their own
 * projects), AND a person who can open /customers. Reps (their Customers
 * page lists only projects they own), managers (team scope) and anyone without customers access keep won deals in Opportunities.
 */
export function wonGoesToCustomers(
  viewer: { role?: string | null; is_super_admin?: boolean | null },
  effective: { fullAccess: boolean; permissionNames: string[] | Set<string> }
): boolean {
  return (
    dealScopeMode({ role: viewer.role ?? null, is_super_admin: viewer.is_super_admin ?? false }) === 'all' &&
    !isRepLikeCustomerRecordRole(viewer.role) &&
    canAccessCustomerRecordsFromPermissionNames({ fullAccess: effective.fullAccess, permissionNames: new Set(effective.permissionNames) })
  )
}

/**
 * The deals this viewer sees in the Opportunities list (the one scope in lib/deal-scope.ts, plus the work-category scope that list
 * applies), each with whether it has a quote. Pass `scope` when the request already loaded it.
 */
export async function loadViewerStageDeals(admin: SupabaseClient, viewer: Viewer, scope?: DealScope): Promise<StageDeal[]> {
  const sc = scope ?? (await loadDealScope(admin, viewer))
  const { data, error } = await fetchScopedDeals<{ id: string; lead_id: string | null; customer_id: string | null; status: string | null }>(
    sc,
    () => orgDb(admin, viewer.org_id).from('opportunities').select('id, lead_id, customer_id, status').order('id'),
    { paged: true }
  )
  if (error || !data) throw new Error(`deal read failed: ${error?.message}`)
  const inScope = await filterDealsToScope(admin, viewer.org_id, categoryScopeOf(viewer as never), data)
  const quoted = await loadQuotedDealIds(admin, viewer.org_id, inScope)
  return inScope.map((d) => ({ id: d.id, lead_id: d.lead_id, status: d.status, quoted: quoted.has(d.id) }))
}
