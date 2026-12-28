import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { hasFinancials } from '@/lib/financials-access'
import { FORECAST_PERIODS, forecastRowLabel, isForecastRowKey, isJobRowKey, loadForecastRows, rowListIds, type ForecastPeriod } from '@/lib/forecast-rows'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { canAccessReportsFromPermissionNames } from '@/lib/permissions'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * The records behind ONE Forecast row, from the same `loadForecastRows` the forecast numbers use (so the list a row opens can never
 * differ from what it counted). Same gates as the forecast itself (reports + reports:financials, not for a closer or a category-limited person).
 *   GET ?row=<key>&period=month|quarter|year -> { label, kind: 'jobs' | 'deals', ids, unlinkedJobs, unlinkedAppointments, jobCount, dealCount }
 * `ids` are production job ids for a signed row (the job board lists them) and opportunity ids for every other row.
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
    const periodRaw = request.nextUrl.searchParams.get('period') || 'quarter'
    if (!(FORECAST_PERIODS as readonly string[]).includes(periodRaw)) return NextResponse.json({ error: 'Unknown period' }, { status: 400 })

    const { rows } = await loadForecastRows(admin, profile.org_id, periodRaw as ForecastPeriod)
    const { jobIds, dealIds, unlinkedJobs, unlinkedAppointments } = rowListIds(rows, row)
    const jobsKind = isJobRowKey(row)
    return NextResponse.json({ label: forecastRowLabel(row), kind: jobsKind ? 'jobs' : 'deals', ids: jobsKind ? jobIds : dealIds, unlinkedJobs: jobsKind ? 0 : unlinkedJobs, unlinkedAppointments: jobsKind ? 0 : unlinkedAppointments, jobCount: jobIds.length, dealCount: dealIds.length })
  } catch (error) {
    console.error('[reports/forecast/ids]', error)
    return NextResponse.json({ error: 'Could not load this list' }, { status: 500 })
  }
}
