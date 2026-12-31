export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { createClient } from '@/lib/supabase/server'
import Link from 'next/link'
import Nav from '@/components/Nav'
import { buttonVariants } from '@/components/ui/button'
import IncentivesClient from './IncentivesClient'
import { getDateRangeForTimeFrame } from '@/lib/date-ranges'
import { countDoorsForBadgeAward, countSalesForBadgeAward } from '@/lib/sisu-badge-counts'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadPersonPhoto } from '@/lib/entity-photo'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { countUserDoors, countUserInspectionsSet, countUserSales } from '@/lib/reporting/period-metrics'
import { createServiceClient } from '@/lib/supabase/service'
import { loadHeatPayDates } from '@/lib/sisu-heats'
import EarnPointsBox from '@/components/sisu/EarnPointsBox'
import { loadEarn, loadPoints, topPlacePoints } from '@/lib/sisu-store-db'
import { loadEarnInfo, pointsInUse } from '@/lib/sisu-work-points-db'
import { contestsAvailable } from '@/lib/sisu-contests-db'
import { isContestAdmin } from '@/lib/sisu-contest-rules'
import { clientOrgProfile, loadOrgProfile } from '@/lib/org-profile'
import type {
  Heat,
  HeatAchievement,
  HeatWithProgress,
  UserIncentiveGoal,
  IncentiveBadge,
  UserBadge,
  BadgeWithEarned,
  LiveMetrics,
} from '@/lib/incentive-metrics'

export default async function IncentivesPage() {
  const { profile } = await requireAuth()
  await requireOrgFeaturePage(profile.org_id, 'incentives')
  const supabase = createClient()

  // The company's own week and day (orgs.timezone), so goal effective dates match its business day.
  const admin = createServiceClient()
  const zone = await loadOrgTimeZone(admin, profile.org_id)
  const { start: weekStart, end: weekEnd } = getDateRangeForTimeFrame('week', zone)
  const today = new Date().toLocaleDateString('en-CA', { timeZone: zone }) // YYYY-MM-DD in the company zone

  // ── Live metrics ─────────────────────────────────────────────────────────────

  // This week's inspections set, doors and closed sales — the reporting views, like the dashboard and /reports.
  const weekRange = { start: weekStart, end: weekEnd }
  const [inspectionsSet, doorsKnocked, closedSales] = await Promise.all([
    countUserInspectionsSet(admin, profile.org_id, profile.id, weekRange),
    countUserDoors(admin, profile.org_id, profile.id, weekRange),
    countUserSales(admin, profile.org_id, profile.id, weekRange),
  ])

  const [closedSalesMonth, doorsKnockedForBadge] = await Promise.all([
    countSalesForBadgeAward(admin, profile.org_id, profile.id, zone),
    countDoorsForBadgeAward(admin, profile.org_id, profile.id, zone),
  ])

  const liveMetrics: LiveMetrics = {
    inspectionsSet,
    doorsKnocked,
    doorsKnockedForBadge,
    closedSales,
    closedSalesMonth,
  }

  // ── Current incentive goal ────────────────────────────────────────────────────
  const { data: goalRows } = await supabase
    .from('user_incentive_goals')
    .select(
      'id, weekly_doors_target, weekly_inspections_target, weekly_sales_target, weekly_revenue_target, effective_from, effective_to'
    )
    .eq('user_id', profile.id)
    .eq('org_id', profile.org_id)
    .lte('effective_from', today)
    .or(`effective_to.is.null,effective_to.gte.${today}`)
    .order('effective_from', { ascending: false })
    .limit(1)

  const goal = (goalRows?.[0] ?? null) as UserIncentiveGoal | null

  // ── Active SPIFFs ─────────────────────────────────────────────────────────────
  const { data: spiffRows } = await supabase
    .from('spiff_programs')
    .select(
      'id, org_id, name, description, trigger_metric, threshold, reward_type, reward_amount, reward_note, eligible_roles, starts_at, ends_at, status'
    )
    .eq('org_id', profile.org_id)
    .eq('status', 'active')
    .lte('starts_at', new Date().toISOString())
    .gte('ends_at', new Date().toISOString())
    .order('ends_at', { ascending: true })

  const spiffs = (spiffRows ?? []) as Heat[]

  // Filter by eligible_roles: empty array = all roles
  const eligibleSpiffs = spiffs.filter(
    (s) => s.eligible_roles.length === 0 || s.eligible_roles.includes(profile.role)
  )

  // Fetch this user's achievement rows for these spiffs
  const spiffIds = eligibleSpiffs.map((s) => s.id)
  let achievementMap = new Map<string, HeatAchievement>()

  if (spiffIds.length > 0) {
    const { data: achievementRows } = await supabase
      .from('spiff_achievements')
      .select('id, spiff_program_id, user_id, current_value, qualified, qualified_at, payout_amount, payroll_period_id')
      .eq('user_id', profile.id)
      .in('spiff_program_id', spiffIds)

    for (const row of achievementRows ?? []) {
      achievementMap.set(row.spiff_program_id, row as HeatAchievement)
    }
  }

  // The pay date a rep sees comes from THEIR payroll line for the heat (Sisu Phase 2: a cash win becomes a pending bonus
  // line, key sisu:heat:<heat>:<person>), and only once the owner approved it — never from the old achievement column.
  const payDateByHeatId = await loadHeatPayDates(admin, profile.org_id, profile.id, eligibleSpiffs.filter((s) => s.reward_type === 'cash' && achievementMap.get(s.id)?.qualified).map((s) => s.id))

  const activeSpiffs: HeatWithProgress[] = eligibleSpiffs.map((s) => {
    const ach = achievementMap.get(s.id)
    return {
      ...s,
      currentValue: ach ? Number(ach.current_value) : 0,
      qualified: ach?.qualified ?? false,
      // Only a CASH heat carries an amount (a win pending payroll approval, not pay).
      payout_amount: s.reward_type === 'cash' && ach?.payout_amount != null ? Number(ach.payout_amount) : null,
      payroll_pay_date: payDateByHeatId.get(s.id) ?? null,
    }
  })

  // ── Badges ────────────────────────────────────────────────────────────────────
  // Fetch all org badges + which ones this user has earned
  const { data: allBadgeRows } = await supabase
    .from('incentive_badges')
    .select(
      'id, org_id, name, description, icon_key, color_hex, criteria_type, criteria_value, is_active, sort_order, image_url'
    )
    .eq('org_id', profile.org_id)
    .eq('is_active', true)
    .order('sort_order', { ascending: true })

  const { data: userBadgeRows } = await supabase
    .from('user_badges')
    .select('id, badge_id, awarded_at, awarded_by, note')
    .eq('user_id', profile.id)
    .eq('org_id', profile.org_id)

  const userBadgeMap = new Map<string, UserBadge>(
    (userBadgeRows ?? []).map((ub) => [ub.badge_id, ub as UserBadge])
  )

  const earnedBadges: BadgeWithEarned[] = (allBadgeRows ?? []).map((b) => {
    const ub = userBadgeMap.get(b.id)
    return {
      ...(b as IncentiveBadge),
      earned: !!ub,
      awarded_at: ub?.awarded_at ?? null,
      by_hand: ub?.awarded_by != null,
      note: ub?.note ?? null,
    }
  })

  const [contestsOn, orgProfile, photo, showPoints] = await Promise.all([contestsAvailable(admin, profile.org_id), loadOrgProfile(admin, profile.org_id), loadPersonPhoto(admin, profile.org_id, profile.id), pointsInUse(admin, profile.org_id)])

  // The person's points and how they earn them. The page never fails over this box: an unreadable one is left out.
  const points = contestsOn
    ? await Promise.all([loadPoints(admin, profile.org_id, profile.id), loadEarn(admin, profile.org_id, profile.id, new Date()), loadEarnInfo(admin, profile.org_id, profile)]).catch((e) => {
        console.error('[sisu] points box not read:', e instanceof Error ? e.message : e)
        return null
      })
    : null

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
        <IncentivesClient
          profile={profile}
          liveMetrics={liveMetrics}
          goal={goal}
          activeSpiffs={activeSpiffs}
          earnedBadges={earnedBadges}
          isSetterLike={isSetterLikeRole(profile.role)}
          orgProfile={clientOrgProfile(orgProfile)}
          photo={photo}
          showPoints={showPoints}
          points={points ? <EarnPointsBox balance={points[0]} earn={points[1]} earnTop={topPlacePoints(points[1])} work={points[2]} timeZone={zone} /> : null}
          // Sisu Phase 2: contests and the prize store. Before their database update only owners / admins see the buttons
          // (their pages tell them what is waiting); reps and managers see nothing new.
          links={contestsOn || isContestAdmin(profile) ? (
            <nav aria-label="Contests and prizes" className="flex flex-wrap gap-2">
              <Link href="/sisu/contests" className={buttonVariants({ variant: 'secondary' })}>Contests</Link>
              <Link href="/sisu/store" className={buttonVariants({ variant: 'secondary' })}>Prize store</Link>
            </nav>
          ) : null}
        />
    </div>
  )
}
