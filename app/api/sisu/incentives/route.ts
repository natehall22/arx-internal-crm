import { NextResponse } from 'next/server'
import { loadHeatPayDates } from '@/lib/sisu-heats'
import { requireAuthApi } from '@/lib/auth'
import { loadPersonPhotos } from '@/lib/entity-photo'
import { isOrgFeatureOn, orgFeatureOffResponse } from '@/lib/org-features-server'
import { getDateRangeForTimeFrame } from '@/lib/date-ranges'
import { getEasternTodayIso } from '@/lib/eastern-datetime'
import { countUserDoors, countUserInspectionsSet, countUserSales } from '@/lib/reporting/period-metrics'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import type {
  Heat,
  HeatAchievement,
  HeatWithProgress,
  UserIncentiveGoal,
} from '@/lib/incentive-metrics'
import { formatReward } from '@/lib/incentive-metrics'
import { CASH_ASK_OFFICE } from '@/lib/sisu-contest-rules'
import { pointsInUse } from '@/lib/sisu-work-points-db'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

type UserProfile = {
  id: string
  org_id: string
  role: string
}

type IncentivesResponse = {
  liveMetrics: {
    inspectionsSet: number
    doorsKnocked: number
    closedSales: number
  }
  goal: UserIncentiveGoal | null
  activeSpiffs: HeatWithProgress[]
  asOf: string
  /** App address of the caller's own photo (needs sign-in), or null. */
  photo_url: string | null
  /** false = the company does not use points: the app hides its points board (the web tab's own rule). */
  points_in_use: boolean
}

/**
 * Rep-facing SPIFFs + incentive goal + this-week live metrics for the current
 * user only. Mirrors the data app/sisu/page.tsx server-renders for the web
 * Sisu page (spiffs + goal + week-to-date counts), exposed as JSON so the iOS
 * app can render the same "Active SPIFFs" and "Incentive Goals" sections.
 * Always scoped to the authenticated caller — there is no userId param, unlike
 * /api/sisu/badges, since a rep can only ever see their own SPIFF progress and
 * goal targets here (admins manage other reps' goals via /api/admin/sisu/goals).
 */
export async function GET() {
  try {
    let authContext: Awaited<ReturnType<typeof requireAuthApi>>
    try {
      authContext = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const featureOff = await orgFeatureOffResponse(authContext.profile.org_id, 'incentives')
    if (featureOff) return featureOff

    const admin = createServiceClient()
    const profile: UserProfile = {
      id: authContext.authUser.id,
      org_id: authContext.profile.org_id,
      role: authContext.profile.role,
    }

    // The company's own week and day (orgs.timezone).
    const zone = await loadOrgTimeZone(admin, profile.org_id)
    const { start: weekStart, end: weekEnd } = getDateRangeForTimeFrame('week', zone)
    const today = getEasternTodayIso(zone)
    const nowIso = new Date().toISOString()

    // ── Live metrics (this week) ──────────────────────────────────────────────
    const weekRange = { start: weekStart, end: weekEnd }
    let inspectionsSet = 0
    let doorsKnocked = 0
    try {
      ;[inspectionsSet, doorsKnocked] = await Promise.all([
        countUserInspectionsSet(admin, profile.org_id, profile.id, weekRange),
        countUserDoors(admin, profile.org_id, profile.id, weekRange),
      ])
    } catch (metricError) {
      const message = metricError instanceof Error ? metricError.message : 'Failed to count this week'
      return NextResponse.json({ error: message }, { status: 500 })
    }

    let closedSales = 0
    try {
      closedSales = await countUserSales(admin, profile.org_id, profile.id, {
        start: weekStart,
        end: weekEnd,
      })
    } catch (salesError) {
      const message = salesError instanceof Error ? salesError.message : 'Failed to count closed sales'
      return NextResponse.json({ error: message }, { status: 500 })
    }

    // ── Current incentive goal ────────────────────────────────────────────────
    const { data: goalRows, error: goalError } = await admin
      .from('user_incentive_goals')
      .select(
        'id, weekly_doors_target, weekly_inspections_target, weekly_sales_target, weekly_revenue_target, effective_from, effective_to',
      )
      .eq('user_id', profile.id)
      .eq('org_id', profile.org_id)
      .lte('effective_from', today)
      .or(`effective_to.is.null,effective_to.gte.${today}`)
      .order('effective_from', { ascending: false })
      .limit(1)

    if (goalError) {
      return NextResponse.json({ error: goalError.message }, { status: 500 })
    }
    const goal = (goalRows?.[0] ?? null) as UserIncentiveGoal | null

    // ── Active SPIFFs ─────────────────────────────────────────────────────────
    const { data: spiffRows, error: spiffError } = await admin
      .from('spiff_programs')
      .select(
        'id, org_id, name, description, trigger_metric, threshold, reward_type, reward_amount, reward_note, eligible_roles, starts_at, ends_at, status',
      )
      .eq('org_id', profile.org_id)
      .eq('status', 'active')
      .lte('starts_at', nowIso)
      .gte('ends_at', nowIso)
      .order('ends_at', { ascending: true })

    if (spiffError) {
      return NextResponse.json({ error: spiffError.message }, { status: 500 })
    }

    const spiffs = (spiffRows ?? []) as Heat[]
    const eligibleSpiffs = spiffs.filter(
      (s) => s.eligible_roles.length === 0 || s.eligible_roles.includes(profile.role),
    )

    const spiffIds = eligibleSpiffs.map((s) => s.id)
    const achievementMap = new Map<string, HeatAchievement>()

    if (spiffIds.length > 0) {
      const { data: achievementRows, error: achError } = await admin
        .from('spiff_achievements')
        .select(
          'id, spiff_program_id, user_id, current_value, qualified, qualified_at, payout_amount, payroll_period_id',
        )
        .eq('user_id', profile.id)
        .in('spiff_program_id', spiffIds)

      if (achError) {
        return NextResponse.json({ error: achError.message }, { status: 500 })
      }

      for (const row of achievementRows ?? []) {
        achievementMap.set(row.spiff_program_id, row as HeatAchievement)
      }
    }

    // Pay dates come from the rep's own payroll line for the heat, once approved (one reader with /sisu).
    const payDateByHeatId = await loadHeatPayDates(admin, profile.org_id, profile.id, eligibleSpiffs.filter((s) => s.reward_type === 'cash' && achievementMap.get(s.id)?.qualified).map((s) => s.id))

    const payrollOff = !(await isOrgFeatureOn(profile.org_id, 'payroll'))
    const activeSpiffs: HeatWithProgress[] = eligibleSpiffs.map((s) => {
      const ach = achievementMap.get(s.id)
      return {
        ...s,
        currentValue: ach ? Number(ach.current_value) : 0,
        qualified: ach?.qualified ?? false,
        // How the reward reads to the rep (iPhone shows this as is): "Gift card · $50", "$100 Cash", "Recognition".
        reward_label: s.reward_type === 'cash' && payrollOff ? CASH_ASK_OFFICE : formatReward(s),
        // Only a CASH heat carries an amount, and it is a win pending payroll approval — never "paid".
        payout_amount: s.reward_type === 'cash' && ach?.payout_amount != null ? Number(ach.payout_amount) : null,
        payroll_pay_date: payDateByHeatId.get(s.id) ?? null,
      }
    })

    return NextResponse.json({
      liveMetrics: { inspectionsSet, doorsKnocked, closedSales },
      goal,
      activeSpiffs,
      asOf: nowIso,
      photo_url: (await loadPersonPhotos(admin, profile.org_id, [profile.id])).get(profile.id) ?? null,
      points_in_use: await pointsInUse(admin, profile.org_id),
    } satisfies IncentivesResponse)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal server error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
