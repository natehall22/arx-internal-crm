import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { isManagerSpoEligibleRole } from '@/lib/manager-commission-roles'
import { loadMyPaySummary } from '@/lib/my-pay-summary'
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
 * The signed-in person's own pay for the current pay week (the dashboard's pay cards and the iOS Sisu card). Never anyone else's:
 * nothing in the request is read. The first seven fields are what installed iOS builds decode, so their names and types stay;
 * `pay` is the fuller answer (lib/my-pay-summary.ts). A failed read is a 500, never $0.
 */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!profile.org_id) return NextResponse.json({ error: 'User profile not found' }, { status: 404 })

  try {
    const admin = createServiceClient()
    const [pay, hasCompPlan] = await Promise.all([
      loadMyPaySummary(admin, profile.org_id, profile.id, new Date()),
      hasResolvableCompPlanForUserOnDate(admin, profile.org_id, profile.id, null),
    ])
    const role = profile.role ?? ''
    return NextResponse.json({
      weeklyTotal: pay.current?.amount ?? 0,
      hasCompPlan,
      weekStart: pay.week.start,
      weekEnd: pay.week.end,
      role,
      perspectiveLane: resolveCommissionPerspectiveLane(role),
      isEstimate: pay.current?.state !== 'approved',
      pay,
    })
  } catch (error) {
    console.error('GET /api/commissions/weekly', error)
    return NextResponse.json({ error: 'Could not load your pay' }, { status: 500 })
  }
}
