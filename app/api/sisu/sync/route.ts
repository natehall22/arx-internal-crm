import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { countDoorsForBadgeAward, countSalesForBadgeAward } from '@/lib/sisu-badge-counts'
import { countUserInspectionsSet, loadUserSaleSignedAts } from '@/lib/reporting/period-metrics'
import { syncHeatsForUser } from '@/lib/sisu-heats'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

type SyncRequestBody = {
  userId?: unknown
  user_id?: unknown
}

type EarnedBadgeRow = {
  badge_id: string
}

type OrgBadgeRow = {
  id: string
  name: string
  criteria_type: string
  criteria_value: number | string | null
  is_active: boolean
}

function requestedUserId(body: SyncRequestBody): string | null {
  if (typeof body.userId === 'string') return body.userId
  if (typeof body.user_id === 'string') return body.user_id
  return null
}

function toNumber(value: number | string | null | undefined) {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

export async function POST(request: NextRequest) {
  try {
    let profile
    try {
      ;({ profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const featureOff = await orgFeatureOffResponse(profile.org_id, 'incentives')
    if (featureOff) return featureOff

    const rawBody = (await request.json().catch(() => ({}))) as SyncRequestBody
    const bodyUserId = requestedUserId(rawBody)
    const userId = bodyUserId ?? profile.id

    // Callers may only sync themselves.
    if (userId !== profile.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const admin = createServiceClient()
    const userProfile = { id: profile.id, org_id: profile.org_id as string, role: profile.role as string }

    // Heats: the leaderboard's own counts (lib/sisu-heats.ts), receipt-time doors, atomic qualification.
    let updated
    try {
      updated = await syncHeatsForUser(admin, userProfile)
    } catch (heatError) {
      const message = heatError instanceof Error ? heatError.message : 'Failed to update Heat progress'
      return NextResponse.json({ error: message }, { status: 500 })
    }

    // The company's zone, read once and only if a badge needs it.
    let zonePromise: Promise<string> | null = null
    const zone = () => (zonePromise ??= loadOrgTimeZone(admin, userProfile.org_id))

    // ── Auto-award first-event badges ─────────────────────────────────────────
    // Fetch all active org badges for criteria types handled here
    const { data: orgBadgeRows, error: orgBadgeError } = await admin
      .from('incentive_badges')
      .select('id, name, criteria_type, criteria_value, is_active')
      .eq('org_id', userProfile.org_id)
      .eq('is_active', true)
      .in('criteria_type', [
        'first_inspection_set',
        'first_closed_sale',
        'doors_knocked_milestone',
        'closed_sales_milestone',
      ])

    if (orgBadgeError) {
      // Non-fatal: log and continue so spiff results are still returned
      console.error('[sisu/sync] badge fetch error:', orgBadgeError.message)
      return NextResponse.json(updated)
    }

    const eligibleBadges = (orgBadgeRows ?? []) as OrgBadgeRow[]

    if (eligibleBadges.length > 0) {
      // Fetch already-earned badges for this user
      const { data: earnedRows, error: earnedError } = await admin
        .from('user_badges')
        .select('badge_id')
        .eq('user_id', userId)
        .in(
          'badge_id',
          eligibleBadges.map((b) => b.id),
        )

      if (earnedError) {
        console.error('[sisu/sync] earned badge fetch error:', earnedError.message)
        return NextResponse.json(updated)
      }

      const earnedBadgeIds = new Set(
        ((earnedRows ?? []) as EarnedBadgeRow[]).map((r) => r.badge_id),
      )

      const unearnedBadges = eligibleBadges.filter((b) => !earnedBadgeIds.has(b.id))

      if (unearnedBadges.length > 0) {
        // Check first_inspection_set condition once (all-time, no date filter)
        let hasEverSetInspection: boolean | null = null
        const needsInspectionCheck = unearnedBadges.some(
          (b) => b.criteria_type === 'first_inspection_set',
        )
        if (needsInspectionCheck) {
          try {
            const ever = { start: new Date(0), end: new Date(Date.now() + 24 * 60 * 60 * 1000) }
            hasEverSetInspection = (await countUserInspectionsSet(admin, userProfile.org_id, userId, ever)) > 0
          } catch {
            hasEverSetInspection = null
          }
        }

        // Check first_closed_sale condition once (all-time, no date filter)
        let hasEverClosedSale: boolean | null = null
        const needsSaleCheck = unearnedBadges.some(
          (b) => b.criteria_type === 'first_closed_sale',
        )
        if (needsSaleCheck) {
          try {
            hasEverClosedSale = (await loadUserSaleSignedAts(admin, userProfile.org_id, userId)).length > 0
          } catch {
            hasEverClosedSale = null
          }
        }

        let weeklyDoorsKnocked: number | null = null
        const needsWeeklyDoorsCheck = unearnedBadges.some(
          (b) => b.criteria_type === 'doors_knocked_milestone',
        )
        if (needsWeeklyDoorsCheck) {
          try {
            weeklyDoorsKnocked = await countDoorsForBadgeAward(admin, userProfile.org_id, userId, await zone())
          } catch (doorsErr) {
            console.error('[sisu/sync] weekly doors count error:', doorsErr)
            weeklyDoorsKnocked = null
          }
        }

        let monthlyClosedSales: number | null = null
        const needsMonthlySalesCheck = unearnedBadges.some(
          (b) => b.criteria_type === 'closed_sales_milestone',
        )
        if (needsMonthlySalesCheck) {
          try {
            monthlyClosedSales = await countSalesForBadgeAward(admin, userProfile.org_id, userId, await zone())
          } catch (salesErr) {
            console.error('[sisu/sync] monthly closed sales count error:', salesErr)
            monthlyClosedSales = null
          }
        }

        for (const badge of unearnedBadges) {
          let conditionMet = false

          if (badge.criteria_type === 'first_inspection_set') {
            conditionMet = hasEverSetInspection === true
          } else if (badge.criteria_type === 'first_closed_sale') {
            conditionMet = hasEverClosedSale === true
          } else if (badge.criteria_type === 'doors_knocked_milestone') {
            const threshold = toNumber(badge.criteria_value)
            conditionMet =
              weeklyDoorsKnocked !== null && threshold > 0 && weeklyDoorsKnocked >= threshold
          } else if (badge.criteria_type === 'closed_sales_milestone') {
            const threshold = toNumber(badge.criteria_value)
            conditionMet =
              monthlyClosedSales !== null && threshold > 0 && monthlyClosedSales >= threshold
          }

          if (!conditionMet) continue

          const { error: insertBadgeError } = await admin.from('user_badges').insert({
            org_id: userProfile.org_id,
            user_id: userId,
            badge_id: badge.id,
            awarded_by: null,
          })

          if (insertBadgeError) {
            // Duplicate key = already exists (race), skip silently
            if (!insertBadgeError.message.includes('duplicate')) {
              console.error('[sisu/sync] badge insert error:', insertBadgeError.message)
            }
            continue
          }

          const { error: badgeNotifError } = await admin.from('notifications').insert({
            org_id: userProfile.org_id,
            recipient_user_id: userId,
            actor_user_id: userId,
            type: 'sisu_badge_earned',
            title: 'Badge earned.',
            body: `You earned the ${badge.name} badge.`,
          })
          if (badgeNotifError) {
            console.error('[sisu/sync] badge notification error:', badgeNotifError.message)
          }
        }
      }
    }

    return NextResponse.json(updated)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal server error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
