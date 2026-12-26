import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveCategoryScope } from '@/lib/category-scope'
import { dealScopeMode } from '@/lib/deal-scope'
import { effectiveHasPermission, resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import {
  DIDNT_SIT_PIPELINE_PREFIX,
  HANDOFF_INSIDE_SALES_PIPELINE_PREFIX,
  KNOCKBACK_PIPELINE_PREFIX,
  REP_WORKING_HANDOFF_PIPELINE_PREFIX,
  STORM_PIPELINE_PREFIX,
} from '@/lib/inside-sales-follow-up'
import { LEADS_PERMISSIONS } from '@/lib/nav-config'
import { canViewInboundList } from '@/lib/pipeline-stage'
import { isInsideSalesScoped, stageTabsFor } from '@/lib/pipeline-stage-db'
import { orgDb } from '@/lib/supabase/org-db'

type Profile = {
  org_id: string
  role: string
  custom_role_id?: string | null
  is_super_admin?: boolean | null
} & Record<string, unknown>

/** The arguments of public.pipeline_lead_stats / pipeline_deal_stats (migration 202612040030), minus the windows. */
export type PipelineScope = {
  orgId: string
  userId: string
  canViewLeads: boolean
  canViewDeals: boolean
  leadScope: 'all' | 'own' | 'inside'
  insideIds: string[]
  insideSalesScoped: boolean
  /** inside sales + may see inbound (the list's `channel.eq.inbound` branch) */
  inboundPerm: boolean
  /** the Leads page's "may see every inbound lead" answer (lib/pipeline-stage.ts canViewInboundList) */
  inboundAll: boolean
  /** null = no work-category limit, else the allowed slugs (and '__none') */
  cat: string[] | null
  stageTabs: boolean
  dealMode: 'all' | 'self' | 'team'
}

/** Roles whose Leads list is their own leads only (the list route and the tiles). */
export const OWN_LEADS_ROLES: readonly string[] = ['rep', 'sales_rep', 'closer', 'canvasser', 'setter']

/**
 * Inside-sales leads the Leads list adds to a worker's own (the same two reads as app/api/leads/route.ts, capped at 400 ids because
 * they travel in one query). KNOWN REDUNDANCY: that route still carries its own copy (not touched here: its query paths are being
 * reworked on perf/pipeline-lists); point the route at this the day that branch lands.
 */
export async function loadInsideSalesLeadIds(admin: SupabaseClient, orgId: string, userId: string): Promise<string[]> {
  const db = orgDb(admin, orgId)
  const [assigned, queued] = await Promise.all([
    db.from('opportunities').select('lead_id').eq('assigned_user_id', userId).not('lead_id', 'is', null).limit(400),
    db
      .from('opportunities')
      .select('lead_id')
      .not('lead_id', 'is', null)
      .not('status', 'in', '(won,lost)')
      .in('pipeline_stage', [DIDNT_SIT_PIPELINE_PREFIX, HANDOFF_INSIDE_SALES_PIPELINE_PREFIX, KNOCKBACK_PIPELINE_PREFIX, STORM_PIPELINE_PREFIX, REP_WORKING_HANDOFF_PIPELINE_PREFIX])
      .order('follow_up_at', { ascending: true, nullsFirst: false })
      .limit(400),
  ])
  if (assigned.error || queued.error) throw new Error(`inside-sales scope: ${(assigned.error || queued.error)!.message}`)
  const ids = new Set<string>()
  for (const row of [...(assigned.data ?? []), ...(queued.data ?? [])] as Array<{ lead_id: string | null }>) {
    if (row.lead_id) ids.add(row.lead_id)
    if (ids.size >= 400) break
  }
  return Array.from(ids)
}

/**
 * WHO sees WHICH pipeline rows, as the arguments the tile SQL needs: the same answers the two list routes use (role scope, inside
 * sales, inbound, work category, stage tabs, deal scope), so a tile can never count a row the list under it would not show.
 */
export async function resolvePipelineScope(admin: SupabaseClient, userId: string, profile: Profile): Promise<PipelineScope> {
  const orgId = profile.org_id
  const effective = await resolveEffectivePermissionNames(admin, userId, { role: profile.role, custom_role_id: profile.custom_role_id ?? null })
  const { fullAccess, permissionNames } = effective
  const canViewLeads = fullAccess || LEADS_PERMISSIONS.some((p) => effectiveHasPermission({ fullAccess, permissionNames }, p))
  const insideSalesScoped = await isInsideSalesScoped(admin, profile, permissionNames)
  const hasInbound = ['leads:view_inbound', 'leads:manage_inbound', 'leads:claim_inbound'].some((p) => effectiveHasPermission({ fullAccess, permissionNames }, p))
  const scope = await resolveCategoryScope(admin, { ...(profile as never as { id: string; org_id: string }), id: userId })
  const leadScope = insideSalesScoped ? 'inside' : OWN_LEADS_ROLES.includes(profile.role) ? 'own' : 'all'
  return {
    orgId,
    userId,
    canViewLeads,
    canViewDeals: effectiveHasPermission({ fullAccess, permissionNames }, 'opportunities:view'),
    leadScope,
    insideIds: leadScope === 'inside' && canViewLeads ? await loadInsideSalesLeadIds(admin, orgId, userId) : [],
    insideSalesScoped,
    inboundPerm: fullAccess || hasInbound,
    inboundAll: canViewInboundList({ role: profile.role, fullAccess, hasInboundPermission: hasInbound }),
    cat: scope.limited ? Array.from(scope.allowed) : null,
    stageTabs: stageTabsFor({ fullAccess, permissionNames }, profile.role, insideSalesScoped),
    dealMode: dealScopeMode({ role: profile.role, is_super_admin: profile.is_super_admin }),
  }
}

/**
 * The ids behind one deals tile (public.pipeline_deal_tile_ids), paged at 1000. null = could not load (migration not applied / read
 * failed). Shared by /api/pipeline/stats?tile= and the Customers page's Won window, so both read the same rows the tile counted.
 */
export async function loadDealTileIds(
  admin: ReturnType<typeof import('@/lib/supabase/service').createServiceClient>,
  scope: PipelineScope,
  tile: string,
  w: { weekStart: string; soFarEnd: string; prevWeekStart: string; prevSoFarEnd: string }
): Promise<string[] | null> {
  const args = { p_org: scope.orgId, p_user: scope.userId, p_deal_mode: scope.dealMode, p_cat: scope.cat, p_tile: tile, p_w0: w.weekStart, p_w1: w.soFarEnd, p_p0: w.prevWeekStart, p_p1: w.prevSoFarEnd }
  const ids: string[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.rpc('pipeline_deal_tile_ids', args).range(from, from + 999)
    if (error) {
      console.error('Pipeline tile ids failed:', error.message)
      return null
    }
    for (const row of (data ?? []) as Array<string | { pipeline_deal_tile_ids?: string }>) ids.push(typeof row === 'string' ? row : String(row.pipeline_deal_tile_ids))
    if ((data ?? []).length < 1000) break
  }
  return ids
}
