import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { categoryScopeOf, recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canSeeFinancials, hasFinancials } from '@/lib/financials-access'
import { loadForecastGoals, loadForecastPage } from '@/lib/forecast-page'
import { assertGoalsAdminAccess } from '@/lib/goals-admin-access'
import { addGoalMonths } from '@/lib/goals-period'
import { saveMonthlyRevenueGoal } from '@/lib/goals-scorecard'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { canAccessReportsFromPermissionNames } from '@/lib/permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { todayYmd } from '@/lib/timezone'
import { orgFeatureOffResponse } from '@/lib/org-features-server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MAX_GOAL = 1_000_000_000

/** Reports -> Forecast: where the period is headed, what that rests on, what the goal would take, and the open deals. */
export async function GET() {
  try {
    const { profile } = await requireAuthApi()
    const supabase = createServiceClient()
    // The plan and the permissions are asked for together and answered in the same order as ever. No figures are read before all three pass.
    const wholeCompany = seesEveryRecord(recordScopeOf(profile))
    const [planOff, permissions] = await Promise.all([
      orgFeatureOffResponse(profile.org_id, 'fullReports'),
      wholeCompany ? resolveEffectivePermissionNames(supabase, profile.id, profile) : null,
    ])
    if (planOff) return planOff
    // Company-wide totals: not for a closer (own records only, whatever they were granted) or a person limited to some categories.
    if (!permissions) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    // Sold dollars and deal values: reports:financials only.
    if (!canAccessReportsFromPermissionNames(permissions) || !hasFinancials(permissions)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const page = await loadForecastPage(supabase, profile.org_id, { id: profile.id, canSaveGoal: assertGoalsAdminAccess(profile.role) })
    // The list behind a row is read by /ids when it is opened: the page only needs how many.
    const counted = <T extends { ids: string[] }>(rows: T[]) => rows.map(({ ids, ...row }) => ({ ...row, count: ids.length }))
    return NextResponse.json({ ...page, deals: { live: counted(page.deals.live), quiet: counted(page.deals.quiet), saidNo: page.deals.saidNo ? counted([page.deals.saidNo])[0] : null } })
  } catch (error) {
    console.error('[reports/forecast]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/** Save goal: { month: 'YYYY-MM', goal: dollars }. This month or one of the next twelve; a past month's goal is changed in Settings -> Goals. */
export async function PATCH(request: NextRequest) {
  try {
    const { profile } = await requireAuthApi()
    const planOff = await orgFeatureOffResponse(profile.org_id, 'fullReports')
    if (planOff) return planOff
    const supabase = createServiceClient()
    // The goal store's own rule (Settings -> Goals), plus this page's.
    if (!assertGoalsAdminAccess(profile.role) || !(await canSeeFinancials(supabase, profile))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    // The company goal is a company-wide number, like the forecast it feeds: not for a person limited to some categories.
    if (categoryScopeOf(profile).limited) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const body = await request.json().catch(() => null)
    const month = body?.month
    const goal = typeof body?.goal === 'number' ? body.goal : NaN
    const today = todayYmd(await loadOrgTimeZone(supabase, profile.org_id))
    const thisMonth = today.slice(0, 7)
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < thisMonth || month > addGoalMonths(thisMonth, 12)) {
      return NextResponse.json({ error: 'Pick this month or a coming one.' }, { status: 400 })
    }
    if (!Number.isFinite(goal) || goal <= 0 || goal > MAX_GOAL) return NextResponse.json({ error: 'Type the goal in dollars.' }, { status: 400 })

    await saveMonthlyRevenueGoal(supabase, profile.org_id, profile.id, month, Math.round(goal * 100) / 100)
    // Saving changes the goals and nothing else, so only they are read again.
    return NextResponse.json({ ok: true, goals: await loadForecastGoals(supabase, profile.org_id, today) })
  } catch (error) {
    console.error('[reports/forecast PATCH]', error)
    return NextResponse.json({ error: 'The goal was not saved. Try again.' }, { status: 500 })
  }
}
