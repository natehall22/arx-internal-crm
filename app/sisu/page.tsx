export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

import { requireAuth } from '@/lib/auth'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { createClient } from '@/lib/supabase/server'
import Link from 'next/link'
import Nav from '@/components/Nav'
import IncentivesClient from './IncentivesClient'
import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionStartFor } from '@/lib/count-motion-server'
import { getDateRangeForTimeFrame } from '@/lib/date-ranges'
import { countDoorsForBadgeAward, countSalesForBadgeAward } from '@/lib/sisu-badge-counts'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { countUserDoors, countUserInspectionsSet, countUserSales } from '@/lib/reporting/period-metrics'
import { createServiceClient } from '@/lib/supabase/service'
import { loadHeatPayDates } from '@/lib/sisu-heats'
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

  const metricsAsOf = new Date().toISOString()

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

  // ── Approved/paid bonus lines (rep-visible pay confirmations) ────────────────
  // Pending/rejected are invisible to reps; paid rows stay visible after payroll.
  type ApprovedBonus = {
    id: string
    bonus_type: string
    amount: number
    source_id: string | null
    status: string
    scheduled_pay_date: string | null
  }

  // Supabase returns joined rows as an array when using !fkey syntax; normalize to first element.
  function pickScheduledPayDate(period: unknown): string | null {
    if (!period) return null
    const row = Array.isArray(period) ? period[0] : period
    if (!row || typeof row !== 'object') return null
    const p = row as Record<string, unknown>
    return typeof p.scheduled_pay_date === 'string' ? p.scheduled_pay_date : null
  }

  const { data: approvedBonusRows, error: bonusError } = await supabase
    .from('payroll_bonus_lines')
    .select(`
      id,
      bonus_type,
      amount,
      source_id,
      status,
      period:payroll_periods!payroll_bonus_lines_payroll_period_id_fkey (
        scheduled_pay_date
      )
    `)
    .eq('user_id', profile.id)
    .eq('org_id', profile.org_id)
    .in('status', ['approved', 'paid'])

  if (bonusError) {
    console.error('[sisu/page] Failed to fetch approved bonus lines:', bonusError)
  }

  const approvedBonuses: ApprovedBonus[] = (approvedBonusRows ?? [])
    .filter((row): row is NonNullable<typeof row> => row != null)
    .map((row) => ({
      id: row.id as string,
      bonus_type: row.bonus_type as string,
      amount: Number(row.amount),
      source_id: (row.source_id as string | null) ?? null,
      status: (row.status as string) ?? 'approved',
      scheduled_pay_date: pickScheduledPayDate(row.period),
    }))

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
    .select('id, badge_id, awarded_at, note')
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
    }
  })

  const [contestsOn, orgProfile] = await Promise.all([contestsAvailable(admin, profile.org_id), loadOrgProfile(admin, profile.org_id)])

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      {/* Sisu Phase 2: contests and the prize store. Before their database update only owners / admins see the buttons
          (their pages tell them what is waiting); reps and managers see nothing new. */}
      {(contestsOn || isContestAdmin(profile)) && (
      <nav aria-label="Contests and prizes" className="mx-auto flex max-w-6xl flex-wrap gap-2 px-4 pt-4">
        <Link href="/sisu/contests" className="inline-flex min-h-[44px] items-center rounded-ui bg-brand-700 px-4 text-base font-semibold text-white">Contests</Link>
        <Link href="/sisu/store" className="inline-flex min-h-[44px] items-center rounded-ui border border-surface-line bg-white px-4 text-base font-semibold text-ink">Prize store</Link>
      </nav>
      )}
      <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}>
        <IncentivesClient
          profile={profile}
          liveMetrics={liveMetrics}
          goal={goal}
          activeSpiffs={activeSpiffs}
          earnedBadges={earnedBadges}
          isSetterLike={isSetterLikeRole(profile.role)}
          approvedBonuses={approvedBonuses}
          metricsAsOf={metricsAsOf}
          orgProfile={clientOrgProfile(orgProfile)}
        />
      </MotionMemoryProvider>
    </div>
  )
}
