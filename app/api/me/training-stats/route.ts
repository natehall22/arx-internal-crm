/**
 * GET /api/me/training-stats — the signed-in person's own training milestones: doors knocked and inspections set
 * today (company day), and all-time sales with the first sale's date. Read by the rep-training site server-side with
 * the rep's own Bearer token. No params: nothing a caller passes can widen the scope. Counts only, never money.
 * Same definitions as Sisu and the dashboard (`lib/reporting/period-metrics.ts` over the `rpt_*` views).
 */
import { NextResponse } from 'next/server'

import { CompanyLookupUnavailableError, requireAuthApi } from '@/lib/auth'
import { COMPANY_LOOKUP_UNAVAILABLE } from '@/lib/company-host'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { getDateRangeForTimeFrame } from '@/lib/date-ranges'
import { ymdInZone } from '@/lib/payroll-week-schedule'
import { countUserDoors, countUserInspectionsSet, loadUserSaleSignedAts } from '@/lib/reporting/period-metrics'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch (e) {
    if (e instanceof CompanyLookupUnavailableError) {
      return NextResponse.json({ error: 'Temporarily unavailable', code: COMPANY_LOOKUP_UNAVAILABLE }, { status: 503, headers: NO_STORE })
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  try {
    const admin = createServiceClient()
    const orgId = profile.org_id
    const userId = profile.id
    const timezone = await loadOrgTimeZone(admin, orgId)
    const today = getDateRangeForTimeFrame('today', timezone)
    const [doors, inspectionsSet, saleSignedAts] = await Promise.all([
      countUserDoors(admin, orgId, userId, today),
      countUserInspectionsSet(admin, orgId, userId, today),
      loadUserSaleSignedAts(admin, orgId, userId),
    ])
    const first = saleSignedAts[0]
    return NextResponse.json(
      {
        timezone,
        date: ymdInZone(today.start, timezone),
        today: { doors, inspectionsSet },
        sales: { count: saleSignedAts.length, firstSaleDate: first ? ymdInZone(new Date(first), timezone) : null },
      },
      { headers: NO_STORE }
    )
  } catch (e) {
    console.error('GET /api/me/training-stats', e)
    return NextResponse.json({ error: 'Could not load your training stats' }, { status: 500, headers: NO_STORE })
  }
}
