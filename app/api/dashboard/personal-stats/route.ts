import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { getDateRangeForTimeFrame, getCustomDateRange } from '@/lib/date-ranges'
import { dashboardCloseRate, loadCloseRates } from '@/lib/coaching-data'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { isDashboardPersonalKpiOrgWide } from '@/lib/dashboard-personal-kpi-scope'
import { getContactDispositionIdSet } from '@/lib/sales-metrics'
import { fetchPeriodMetricRows, summarizePeriodRows } from '@/lib/reporting/period-metrics'
import { orgTimeZone } from '@/lib/timezone'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  let profile: Awaited<ReturnType<typeof requireAuthApi>>['profile']
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const supabase = createServiceClient()

    // The company's own zone (`orgs.timezone`) for the period boundaries, and its canvass dispositions — one read.
    const { data: orgRow } = await supabase
      .from('orgs')
      .select('settings, timezone')
      .eq('id', profile.org_id)
      .single()
    const zone = orgTimeZone(orgRow?.timezone)

    const timeframe = request.nextUrl.searchParams.get('timeframe') || 'week'
    const customStartDate = request.nextUrl.searchParams.get('startDate')
    const customEndDate = request.nextUrl.searchParams.get('endDate')
    const { start, end } =
      timeframe === 'custom' && customStartDate && customEndDate
        ? getCustomDateRange(customStartDate, customEndDate, zone)
        : getDateRangeForTimeFrame(timeframe, zone, false)

    const isSetter = isSetterLikeRole(profile.role)
    const orgWideKpis = isDashboardPersonalKpiOrgWide(profile.role)

    const contactDispositionIdSet = getContactDispositionIdSet(
      orgRow?.settings?.canvass_dispositions as any[] | undefined
    )

    // Everything below comes from the reporting views — the same rows the Dashboard page, the leaderboard
    // and /reports use — so the number cannot change between first paint and this refetch.
    const [rows, close] = await Promise.all([fetchPeriodMetricRows(supabase, {
      orgId: profile.org_id,
      startIso: start.toISOString(),
      endIso: end.toISOString(),
    }), dashboardCloseRate(supabase, profile, orgWideKpis, loadCloseRates(supabase, profile.org_id))])
    const stats = summarizePeriodRows(rows, orgWideKpis ? null : new Set([profile.id]), {
      setterLane: isSetter,
      contactDispositionIdSet,
    })
    const { doors: doorsKnocked, contacts, inspectionsSet, sits, sales, calendar: apptCount } = stats

    const efficiency = apptCount > 0 ? parseFloat(((sales / apptCount) * 100).toFixed(1)) : null

    return NextResponse.json({
      doorsKnocked,
      contacts,
      inspectionsSet,
      sits,
      sales,
      // Team Coaching's own rate, sit by sit; it looks back up to a year, whatever the period.
      ...close,
      efficiency,
    })
  } catch (error) {
    console.error('Personal stats error:', error)
    return NextResponse.json({ error: 'Failed to fetch personal stats' }, { status: 500 })
  }
}
