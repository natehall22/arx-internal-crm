import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { hasFinancials } from '@/lib/financials-access'
import { loadForecastDeals } from '@/lib/forecast-page'
import { QUIET_ALL_KEY, forecastRowLabel, isForecastRowKey } from '@/lib/forecast-row-keys'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { canAccessReportsFromPermissionNames } from '@/lib/permissions'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * The deals behind ONE Forecast row, from the same `loadForecastDealList` the page draws (so the list a row opens can never differ from
 * what it counted). Same gates as the forecast itself (reports + reports:financials, not for a closer or a category-limited person).
 *   GET ?row=<key> -> { label, ids }   (opportunity ids)
 */
export async function GET(request: NextRequest) {
  let ctx: Awaited<ReturnType<typeof requireAuthApi>>
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const { profile } = ctx
    const planOff = await orgFeatureOffResponse(profile.org_id, 'fullReports')
    if (planOff) return planOff
    if (!seesEveryRecord(recordScopeOf(profile))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const admin = createServiceClient()
    const perms = await resolveEffectivePermissionNames(admin, profile.id, profile)
    if (!canAccessReportsFromPermissionNames(perms) || !hasFinancials(perms)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const row = request.nextUrl.searchParams.get('row')
    if (!isForecastRowKey(row)) return NextResponse.json({ error: 'Unknown row' }, { status: 400 })

    const deals = await loadForecastDeals(admin, profile.org_id, profile.id)
    const rows = row === QUIET_ALL_KEY ? deals.quiet : [...deals.live, ...deals.quiet, ...(deals.saidNo ? [deals.saidNo] : [])].filter((r) => r.key === row)
    return NextResponse.json({ label: forecastRowLabel(row), ids: rows.flatMap((r) => r.ids) })
  } catch (error) {
    console.error('[reports/forecast/ids]', error)
    return NextResponse.json({ error: 'Could not load this list' }, { status: 500 })
  }
}
