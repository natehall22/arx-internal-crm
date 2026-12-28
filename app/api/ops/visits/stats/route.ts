import { NextResponse } from 'next/server'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadCrewDaySettings } from '@/lib/crew-day-db'
import { recordScopeOf } from '@/lib/category-scope'
import { weekStartOf } from '@/lib/dispatch-week'
import { addDaysYmd, ymdInZone } from '@/lib/service-plans'
import { loadVisitStatusRows } from '@/lib/service-plans-db'
import { servicePlanRouteAuth } from '@/lib/service-plans-access'
import { computeVisitStats } from '@/lib/visit-tiles'

export const dynamic = 'force-dynamic'

/**
 * GET /api/ops/visits/stats?from=YYYY-MM-DD — the Visits board's ticker: counts for the seven days the board is showing (no `from`: the
 * company's current week, on its week start and time zone), over the very rows the board lists (same query, same category limit, same
 * sign-in rule as GET /api/ops/visits). No money.
 */
export async function GET(request: Request) {
  const ctx = await servicePlanRouteAuth('view')
  if (ctx instanceof Response) return ctx
  try {
    const [tz, crewDay] = await Promise.all([loadOrgTimeZone(ctx.admin, ctx.orgId), loadCrewDaySettings(ctx.admin, ctx.orgId)])
    const today = ymdInZone(new Date(), tz)
    const from = new URL(request.url).searchParams.get('from')
    const weekStart = from && /^\d{4}-\d{2}-\d{2}$/.test(from) && !Number.isNaN(Date.parse(`${from}T12:00:00Z`)) ? from : weekStartOf(today, crewDay.weekStartDay)
    const rows = await loadVisitStatusRows(ctx.admin, ctx.orgId, {
      from: addDaysYmd(weekStart, -7),
      to: addDaysYmd(weekStart, 6),
      scope: recordScopeOf(ctx.profile),
    })
    return NextResponse.json({ stats: computeVisitStats(rows, { weekStart, today }), week: { weekStart, today } })
  } catch (error) {
    console.error('[visits] stats failed', error)
    return NextResponse.json({ error: 'Failed to load visit numbers' }, { status: 500 })
  }
}
