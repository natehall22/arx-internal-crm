import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { isDealTile, type PipelineStats } from '@/lib/pipeline-tiles'
import { loadDealTileIds, resolvePipelineScope } from '@/lib/pipeline-scope'
import { createServiceClient } from '@/lib/supabase/service'
import { tickerWindows } from '@/lib/ticker-windows'

export const dynamic = 'force-dynamic'

/**
 * Counts behind the Pipeline tickers (Leads and Opportunities tabs): ONE aggregate SQL call per view (public.pipeline_lead_stats /
 * pipeline_deal_stats, migration 202612040030), never rows loaded into JS. Same visibility as the two lists (lib/pipeline-scope.ts).
 *   GET ?view=leads            -> { stats }
 *   GET ?view=deals            -> { stats }
 *   GET ?view=deals&tile=<key> -> { ids }   the deals behind one deals tile (the list filters to exactly these)
 * `stats: null` = the numbers could not load (migration not applied, read failed): the page shows dashes.
 * The Leads list filters on the SAME definitions as database columns (`when` on /api/leads), so it needs no ids.
 */
export async function GET(request: NextRequest) {
  let ctx: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const view = request.nextUrl.searchParams.get('view')
  if (view !== 'leads' && view !== 'deals') return NextResponse.json({ error: 'view must be leads or deals' }, { status: 400 })
  const tile = request.nextUrl.searchParams.get('tile')
  if (tile !== null && (view !== 'deals' || !isDealTile(tile))) return NextResponse.json({ error: 'Unknown tile' }, { status: 400 })
  try {
    const { authUser, profile } = ctx
    const admin = createServiceClient()
    const scope = await resolvePipelineScope(admin, authUser.id, profile as never)
    const allowed = view === 'leads' ? scope.canViewLeads : scope.canViewDeals
    if (!allowed) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const w = tickerWindows(await loadOrgTimeZone(admin, scope.orgId))
    const windows = { p_w0: w.weekStart, p_w1: w.soFarEnd, p_p0: w.prevWeekStart, p_p1: w.prevSoFarEnd }
    const base = { p_org: scope.orgId, p_user: scope.userId, p_deal_mode: scope.dealMode, p_cat: scope.cat }

    if (view === 'deals' && tile) {
      const ids = await loadDealTileIds(admin, scope, tile, w)
      return NextResponse.json({ ids, windows: w })
    }

    const { data, error } =
      view === 'leads'
        ? await admin.rpc('pipeline_lead_stats', {
            ...base,
            p_lead_scope: scope.leadScope,
            p_inside_ids: scope.insideIds,
            p_inbound_perm: scope.inboundPerm,
            p_inbound_all: scope.inboundAll,
            p_stage_tabs: scope.stageTabs,
            ...windows,
          })
        : await admin.rpc('pipeline_deal_stats', { ...base, ...windows })
    if (error) {
      // Migration 202612040030 not applied (or a real error): dashes, never a false 0.
      console.error('Pipeline stats failed:', error.message)
      return NextResponse.json({ stats: null, windows: w })
    }
    const stats: PipelineStats = {}
    for (const r of (data ?? []) as Array<{ tile: string; n: number | string }>) stats[r.tile] = Number(r.n)
    return NextResponse.json({ stats, windows: w })
  } catch (error) {
    console.error('Pipeline stats error:', error)
    return NextResponse.json({ error: 'Failed to load pipeline numbers' }, { status: 500 })
  }
}
