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
 * gate as GET /api/ops/install-schedule; field roles are denied there). No jobs in this answer: the screen reads those from the
 * schedule's own routes, with the viewer's own scope. `status` is never "ok" with a forecast that could not be read.
 */
export async function GET() {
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
    const base = { today: ymdInZone(now, timeZone), visitsOn, limits: company.limits, trades: company.trades }
    const spot = await companySpot(admin, profile.org_id, company.scheduling)
    if (spot.status !== 'ok') return NextResponse.json({ ...base, status: spot.status, days: [] })
    const grid = await fetchGridForecast(spot.lat, spot.lng)
    if (!grid) return NextResponse.json({ ...base, status: 'failed', days: [] })
    return NextResponse.json({ ...base, status: 'ok', days: forecastDays(grid, now, timeZone, company.limits.hours) })
  } catch (e) {
    console.error('[weather GET]', e)
    return NextResponse.json({ error: 'Forecast couldn’t load' }, { status: 500 })
  }
}
