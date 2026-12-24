import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { resolveOpsAccess } from '@/lib/ops-access'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { ymdInZone } from '@/lib/timezone'
import { loadWeatherCompany } from '@/lib/weather-access'
import { companySpot, fetchGridForecast } from '@/lib/weather-forecast'
import { forecastDays } from '@/lib/weather-work'

export const dynamic = 'force-dynamic'

/**
 * GET /api/weather — the company's seven-day forecast and warning limits, for people who see the schedule (the same job-board
 * gate as GET /api/ops/install-schedule; field roles are denied there). `?company=1` answers the company facts at once, with no
 * outside call, so the screen reads its jobs without waiting for the forecast. No jobs in this answer: the screen reads those from the
 * schedule's own routes, with the viewer's own scope. `status` is never "ok" with a forecast that could not be read.
 */
export async function GET(request: Request) {
  let ctx
  try {
    ctx = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { authUser, profile } = ctx
  const admin = createServiceClient()
  const { canJobBoard } = await resolveOpsAccess(admin, authUser.id, profile)
  if (!canJobBoard) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  try {
    const [company, timeZone, visitsOn] = await Promise.all([
      loadWeatherCompany(admin, profile.org_id),
      loadOrgTimeZone(admin, profile.org_id),
      isOrgFeatureOn(profile.org_id, 'servicePlans'),
    ])
    const now = new Date()
    // Who can actually save the address (PUT /api/admin/settings type 'general').
    const canSetAddress = ['admin', 'regional_manager', 'sales_manager'].includes(profile.role)
    const base = { today: ymdInZone(now, timeZone), visitsOn, limits: company.limits, trades: company.trades, canSetAddress }
    if (new URL(request.url).searchParams.get('company') === '1') return NextResponse.json(base)
    const spot = await companySpot(admin, profile.org_id, company.scheduling)
    if (spot.status !== 'ok') return NextResponse.json({ ...base, status: spot.status, days: [] })
    const forecast = await fetchGridForecast(spot.lat, spot.lng)
    if (!forecast) return NextResponse.json({ ...base, status: 'failed', days: [] })
    return NextResponse.json({ ...base, status: 'ok', near: forecast.near, days: forecastDays(forecast.grid, now, timeZone, company.limits.hours) })
  } catch (e) {
    console.error('[weather GET]', e)
    return NextResponse.json({ error: 'Forecast couldn’t load' }, { status: 500 })
  }
}
