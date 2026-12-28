import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { orgDb } from '@/lib/supabase/org-db'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { mayCoach } from '@/lib/coaching-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const { profile } = await requireAuthApi()
    const planOff = await orgFeatureOffResponse(profile.org_id, 'fullReports')
    if (planOff) return planOff
    const supabase = createServiceClient()

    const userId = request.nextUrl.searchParams.get('userId') || profile.id

    // Their own, or someone they manage: the answer holds that person's income goal and commission rate.
    if (!(await mayCoach(supabase, profile, userId))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { data: goals, error: goalsError } = await supabase
      .from('coaching_goals')
      .select('*')
      .eq('user_id', userId)
      .eq('org_id', profile.org_id)
      .maybeSingle()

    // Never "no goals yet" for a read that failed: saving over that would wipe them.
    if (goalsError) {
      console.error('[coaching/goals GET]', goalsError)
      return NextResponse.json({ error: 'The goals could not be loaded. Try again.' }, { status: 500 })
    }

    // Also fetch the user's comp plan for commission rate pre-fill
    const todayStr = await orgTodayYmd(supabase, profile.org_id)
    const { data: userCompPlan, error: planError } = await supabase
      .from('user_comp_plans')
      .select('override_percentage, comp_plans(plan_type, base_percentage, flat_amount, is_active)')
      .eq('user_id', userId)
      .eq('org_id', profile.org_id)
      .lte('effective_from', todayStr)
      .or(`effective_to.is.null,effective_to.gte.${todayStr}`)
      .order('effective_from', { ascending: false })
      .limit(1)
      .maybeSingle()
    // The goals still load; only the pre-filled rate is missing.
    if (planError) console.error('[coaching/goals GET] comp plan', planError)

    const plan = Array.isArray(userCompPlan?.comp_plans)
      ? (userCompPlan!.comp_plans as any[])[0]
      : userCompPlan?.comp_plans as any
    let commissionRate: number | null = null
    if (plan?.is_active !== false && (plan?.plan_type === 'percentage' || plan?.base_percentage)) {
      commissionRate = userCompPlan?.override_percentage ?? plan?.base_percentage ?? null
    }

    return NextResponse.json({ goals: goals || null, commissionRate })
  } catch (error) {
    console.error('[coaching/goals GET]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const { profile } = await requireAuthApi()
    const planOff = await orgFeatureOffResponse(profile.org_id, 'fullReports')
    if (planOff) return planOff
    const supabase = createServiceClient()

    const body = await request.json()
    const { userId, ...goalFields } = body

    const targetUserId = userId || profile.id

    // Their own, or someone they manage.
    if (!(await mayCoach(supabase, profile, targetUserId))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    // An admin may set goals only for someone in their own company. The upsert below is keyed on user_id alone, so a
    // foreign user id used to overwrite that person's goals in their company and re-home the row into this one.
    if (targetUserId !== profile.id) {
      const { data: target } = await orgDb(supabase, profile.org_id).from('users').select('id').eq('id', targetUserId).maybeSingle()
      if (!target) {
        return NextResponse.json({ error: 'User not found' }, { status: 404 })
      }
    }

    const payload = {
      org_id: profile.org_id,
      user_id: targetUserId,
      annual_income_goal: goalFields.annual_income_goal ?? null,
      avg_deal_value: goalFields.avg_deal_value ?? null,
      working_days_per_week: goalFields.working_days_per_week ?? 5,
      working_weeks_per_year: goalFields.working_weeks_per_year ?? 50,
      close_rate_override: goalFields.close_rate_override ?? null,
      stick_rate_override: goalFields.stick_rate_override ?? null,
      commission_rate_override: goalFields.commission_rate_override ?? null,
      updated_by: targetUserId !== profile.id ? profile.id : null,
      updated_at: new Date().toISOString(),
    }

    // org-scope-ok: user_id is the caller or a user just checked to be in the caller's company
    const { data, error } = await supabase
      .from('coaching_goals')
      .upsert(payload, { onConflict: 'user_id' })
      .select()
      .single()

    if (error) {
      console.error('[coaching/goals PUT]', error)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json({ goals: data })
  } catch (error) {
    console.error('[coaching/goals PUT]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
