import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { isManagerSpoEligibleRole } from '@/lib/manager-commission-roles'
import { COMMISSION_ROLES } from '@/lib/comp-plan-defaults'
import { loadMyPaySummary } from '@/lib/my-pay-summary'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { hasResolvableCompPlanForUserOnDate } from '@/lib/payroll-export'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Closer lane — aligned with Sisu leaderboard. */
const CLOSER_ROLES = new Set(['closer', 'sales_rep', 'rep'])

type CommissionPerspectiveLane = 'setter' | 'closer' | 'manager' | 'other'

function resolveCommissionPerspectiveLane(role: string | null | undefined): CommissionPerspectiveLane {
  if (isSetterLikeRole(role)) return 'setter'
  if (role && CLOSER_ROLES.has(role)) return 'closer'
  if (isManagerSpoEligibleRole(role)) return 'manager'
  return 'other'
}

/**
 * The signed-in person's own pay. Never anyone else's: nothing in the request is read. A failed read is a 500, never $0.
 *
 * `pay` is the answer (lib/my-pay-summary.ts); the web card reads only that. The other seven fields are what installed iPhone apps
 * decode, so their names and types stay, and they must keep the words fixed inside that app true: "THIS WEEK'S COMMISSION ESTIMATE",
 * "Estimate of your commission earnings this week (Sun-Sat ET)", "Not a paycheck - estimate from funded commission rows". So:
 *  - `weeklyTotal` is NOT the next check. It is the commission on jobs that became payable (finished, paid for, costs in) from Sunday
 *    to Saturday, Eastern: no hours, bonuses, minimums or advances, whether or not that pay week is approved. `weekStart` / `weekEnd` are
 *    that Sunday and Saturday, and `isEstimate` is always true.
 *  - `hasCompPlan: false` makes the app say "Ask your manager to assign a comp plan", so it is false only for someone whose role earns.
 */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!profile.org_id) return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
  const planOff = await orgFeatureOffResponse(profile.org_id, 'payroll')
  if (planOff) return planOff

  try {
    const admin = createServiceClient()
    const role = profile.role ?? ''
    const [{ calendarWeek, ...pay }, planned] = await Promise.all([
      loadMyPaySummary(admin, profile.org_id, profile.id, new Date()),
      hasResolvableCompPlanForUserOnDate(admin, profile.org_id, profile.id, null),
    ])
    return NextResponse.json({
      weeklyTotal: calendarWeek.total,
      hasCompPlan: planned || !COMMISSION_ROLES.has(role),
      weekStart: calendarWeek.start,
      weekEnd: calendarWeek.end,
      role,
      perspectiveLane: resolveCommissionPerspectiveLane(role),
      isEstimate: true,
      pay,
    })
  } catch (error) {
    console.error('GET /api/commissions/weekly', error)
    return NextResponse.json({ error: 'Could not load your pay' }, { status: 500 })
  }
}
