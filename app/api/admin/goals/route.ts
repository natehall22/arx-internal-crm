import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { assertGoalsAdminAccess } from '@/lib/goals-admin-access'
import { GoalChangedError, getOrgMonthlyGoal, loadSavedGoals, upsertOrgMonthlyGoal } from '@/lib/goals-scorecard'
import { normalizeGoalMonth } from '@/lib/goals-period'
import { goalDollars } from '@/lib/revenue-goal'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    let profile
    try {
      profile = (await requireAuthApi()).profile
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (!assertGoalsAdminAccess(profile.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const planOff = await orgFeatureOffResponse(profile.org_id, 'fullReports')
    if (planOff) return planOff

    const month = request.nextUrl.searchParams.get('month')
    if (!month) {
      return NextResponse.json({ error: 'month query param required (YYYY-MM)' }, { status: 400 })
    }

    const supabase = createServiceClient()
    const [goal, saved] = await Promise.all([getOrgMonthlyGoal(supabase, profile.org_id, month), loadSavedGoals(supabase, profile.org_id)])
    // `olderGoal` = the monthly sold goal from the old Forecast page, in use until this month has its own.
    return NextResponse.json({ goal, olderGoal: goalDollars(goal?.revenue_target ?? null) === null ? goalDollars(saved.month) : null })
  } catch (error) {
    console.error('GET /api/admin/goals failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    let profile
    let userId: string
    try {
      const ctx = await requireAuthApi()
      profile = ctx.profile
      userId = ctx.authUser.id
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (!assertGoalsAdminAccess(profile.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const planOff = await orgFeatureOffResponse(profile.org_id, 'fullReports')
    if (planOff) return planOff

    const body = await request.json().catch(() => null)
    if (!body || typeof body.month !== 'string') {
      return NextResponse.json({ error: 'month required (YYYY-MM)' }, { status: 400 })
    }

    try {
      normalizeGoalMonth(body.month)
    } catch {
      return NextResponse.json({ error: 'Invalid month format' }, { status: 400 })
    }

    const supabase = createServiceClient()
    const goal = await upsertOrgMonthlyGoal(supabase, profile.org_id, userId, {
      month: body.month,
      doors_target: body.doors_target,
      sets_target: body.sets_target,
      sits_target: body.sits_target,
      sales_target: body.sales_target,
      revenue_target: body.revenue_target,
      notes: body.notes,
      ...(body.expected_updated_at === null || typeof body.expected_updated_at === 'string' ? { expected_updated_at: body.expected_updated_at } : {}),
    })

    return NextResponse.json({ goal })
  } catch (error) {
    if (error instanceof GoalChangedError) return NextResponse.json({ error: 'These goals were changed since you opened them. Reload the page, then make your change.' }, { status: 409 })
    console.error('PUT /api/admin/goals failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
