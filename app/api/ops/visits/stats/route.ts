import { NextResponse } from 'next/server'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { categoryScopeOf } from '@/lib/category-scope'
import { addDaysYmd, ymdInZone } from '@/lib/service-plans'
import { loadVisitStatusRows } from '@/lib/service-plans-db'
import { servicePlanRouteAuth } from '@/lib/service-plans-access'
import { tickerWindows } from '@/lib/ticker-windows'
import { computeVisitStats } from '@/lib/visit-tiles'

export const dynamic = 'force-dynamic'

/**
 * GET /api/ops/visits/stats — the Visits board's ticker: the company's week (Sunday to Saturday) as calendar days, and the counts over the
 * very rows the board lists (same query, same category limit, same sign-in rule as GET /api/ops/visits). No money.
 */
export async function GET() {
  const ctx = await servicePlanRouteAuth('view')
  if (ctx instanceof Response) return ctx
  try {
    const tz = await loadOrgTimeZone(ctx.admin, ctx.orgId)
    const now = new Date()
    const today = ymdInZone(now, tz)
    const weekStart = ymdInZone(new Date(tickerWindows(tz).weekStart), tz)
    const rows = await loadVisitStatusRows(ctx.admin, ctx.orgId, {
      from: addDaysYmd(weekStart, -7),
      to: [addDaysYmd(weekStart, 6), addDaysYmd(today, 6)].sort().pop() as string,
      scope: categoryScopeOf(ctx.profile),
    })
    return NextResponse.json({ stats: computeVisitStats(rows, { weekStart, today }), week: { weekStart, today } })
  } catch (error) {
    console.error('[visits] stats failed', error)
    return NextResponse.json({ error: 'Failed to load visit numbers' }, { status: 500 })
  }
}
