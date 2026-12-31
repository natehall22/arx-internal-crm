import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { getCustomDateRange, getDateRangeForTimeFrame } from '@/lib/date-ranges'
import { isCalendarDateString, isTimeFrame } from '@/lib/time-frames'
import { isLeaderboardScope, type LeaderboardScope } from '@/lib/dashboard-member-scope'
import { isBoardMetric, rankReps, type BoardMetric, type RankedRow } from '@/lib/reporting/rankings'
import { loadPersonPhotos } from '@/lib/entity-photo'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { refuseSubLogin } from '@/lib/sisu-route-auth'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * One board row. The first seven keys are what the iPhone app decodes (SisuView.swift) — keep them. The rest
 * are counts for the boards and motion (previous rank, change since this morning). Never a dollar amount.
 */
type LeaderboardEntry = {
  user_id: string
  full_name: string
  role: string
  primary_metric: number
  doors_knocked: number
  rank: number
  badge_count: number
  contacts: number
  appointments_set: number
  appointments_sat: number
  sales: number
  previous_rank: number | null
  rank_change: number | null
  primary_metric_previous: number | null
  /** App address of the person's photo (needs sign-in, like this route), or null. */
  photo_url: string | null
  /** Points earned in the period; only with metric=points. */
  points?: number
}

type LeaderboardResponse = {
  setters: LeaderboardEntry[]
  closers: LeaderboardEntry[]
  /** Only with metric=points: setters and closers on one board, ranked together. */
  all?: LeaderboardEntry[]
  timeframe: string
  startDate: string
  endDate: string
  asOf: string
  scope: LeaderboardScope
  /** Region only: no regional manager above the viewer, so the top of their chain stood in. */
  scopeFallback: boolean
  metric: BoardMetric | null
  movementWindow: 'today' | 'last_day' | null
  movementSince: string | null
}

function toEntry(row: RankedRow, badges: Map<string, number>, photos: Map<string, string>): LeaderboardEntry {
  return {
    user_id: row.user_id,
    full_name: row.full_name,
    role: row.role,
    primary_metric: row.primary_metric,
    doors_knocked: row.doors,
    rank: row.rank,
    badge_count: badges.get(row.user_id) ?? 0,
    contacts: row.contacts,
    appointments_set: row.set,
    appointments_sat: row.sat,
    sales: row.sales,
    previous_rank: row.previous_rank,
    rank_change: row.rank_change,
    primary_metric_previous: row.primary_metric_previous,
    photo_url: photos.get(row.user_id) ?? null,
    ...(row.points === undefined ? {} : { points: row.points }),
  }
}

export async function POST(request: NextRequest) {
  try {
    let authContext: Awaited<ReturnType<typeof requireAuthApi>>
    try {
      authContext = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const orgId = authContext.profile.org_id
    const sub = refuseSubLogin(authContext.profile)
    if (sub) return sub
    const featureOff = await orgFeatureOffResponse(orgId, 'incentives')
    if (featureOff) return featureOff

    // Only the window, scope and ranked metric are caller-controlled. Company and role come from the DB-verified
    // profile; the scope is resolved server-side from the company's own manager chain (never across companies).
    const searchParams = request.nextUrl.searchParams
    const rawTimeframe = searchParams.get('timeframe')
    if (rawTimeframe != null && !isTimeFrame(rawTimeframe)) {
      return NextResponse.json({ error: 'Invalid timeframe' }, { status: 400 })
    }
    const rawScope = searchParams.get('scope')
    if (rawScope != null && !isLeaderboardScope(rawScope)) {
      return NextResponse.json({ error: 'Invalid scope' }, { status: 400 })
    }
    const rawMetric = searchParams.get('metric')
    if (rawMetric != null && !isBoardMetric(rawMetric)) {
      return NextResponse.json({ error: 'Invalid metric' }, { status: 400 })
    }
    const timeframe = rawTimeframe ?? 'week'
    const customStartDate = searchParams.get('startDate')
    const customEndDate = searchParams.get('endDate')

    const admin = createServiceClient()
    const zone = await loadOrgTimeZone(admin, orgId)
    let dateRange
    if (timeframe === 'custom') {
      if (!isCalendarDateString(customStartDate) || !isCalendarDateString(customEndDate)) {
        return NextResponse.json(
          { error: 'A custom timeframe requires startDate and endDate as YYYY-MM-DD' },
          { status: 400 },
        )
      }
      dateRange = getCustomDateRange(customStartDate, customEndDate, zone)
    } else {
      dateRange = getDateRangeForTimeFrame(timeframe, zone, false)
    }

    const ranked = await rankReps(admin, {
      orgId,
      viewer: { id: authContext.profile.id, role: authContext.profile.role },
      scope: rawScope as LeaderboardScope | null,
      period: dateRange,
      timeZone: zone,
      rankBy: rawMetric as BoardMetric | null,
      roster: 'competitors',
    })

    const memberIds = [...ranked.setters, ...ranked.closers].map((r) => r.user_id)
    const photos = await loadPersonPhotos(admin, orgId, memberIds)
    const entry = (r: RankedRow) => toEntry(r, badgeCountByUserId, photos)
    const badgeCountByUserId = new Map<string, number>()
    if (memberIds.length > 0) {
      const { data: badgeRows, error: badgeCountError } = await admin
        .from('user_badges')
        .select('user_id')
        .eq('org_id', orgId)
        .in('user_id', memberIds)
      // Non-fatal: badge counts are bonus display data.
      if (badgeCountError) console.error('leaderboard: failed to fetch badge counts', badgeCountError)
      for (const row of badgeRows ?? []) badgeCountByUserId.set(row.user_id, (badgeCountByUserId.get(row.user_id) ?? 0) + 1)
    }

    return NextResponse.json({
      setters: ranked.setters.map(entry),
      closers: ranked.closers.map(entry),
      ...(ranked.all ? { all: ranked.all.map(entry) } : {}),
      timeframe,
      startDate: ranked.start,
      endDate: ranked.end,
      asOf: new Date().toISOString(),
      scope: ranked.scope,
      scopeFallback: ranked.scopeFallback,
      metric: (rawMetric as BoardMetric | null) ?? null,
      movementWindow: ranked.movementWindow,
      movementSince: ranked.movementSince,
    } satisfies LeaderboardResponse)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal server error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
