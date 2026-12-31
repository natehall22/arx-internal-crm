import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { getDateRangeForTimeFrame, getDateRangeWithDebug, getCustomDateRange } from '@/lib/date-ranges'
import { canSeeTeamScoreboard, isLeaderboardScope } from '@/lib/dashboard-member-scope'
import { loadCloseRates } from '@/lib/coaching-data'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { rankReps, teamScoreboard } from '@/lib/reporting/rankings'
import { createServiceClient } from '@/lib/supabase/service'
import { orgTimeZone } from '@/lib/timezone'

export const dynamic = 'force-dynamic'

/**
 * The dashboard Team scoreboard. Its numbers and its people come from THE ranking function (lib/reporting/rankings.ts),
 * the same one the Sisu leaderboard reads, so the two can never drift. Counts and rates only (no dollars).
 */
export async function GET(request: NextRequest) {
  try {
    let profile
    try {
      ;({ profile } = await requireAuthApi())
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!profile?.org_id) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    const supabase = createServiceClient()
    // The company's own zone (`orgs.timezone`) for every day/week/custom boundary.
    const { data: orgRow } = await supabase.from('orgs').select('timezone').eq('id', profile.org_id).single()
    const zone = orgTimeZone(orgRow?.timezone)

    const searchParams = request.nextUrl.searchParams
    const timeframe = searchParams.get('timeframe') || 'week'
    const customStartDate = searchParams.get('startDate')
    const customEndDate = searchParams.get('endDate')
    const debug = searchParams.get('debug') === '1'
    const rawScope = searchParams.get('scope')
    const dateRange =
      timeframe === 'custom' && customStartDate && customEndDate
        ? getCustomDateRange(customStartDate, customEndDate, zone)
        : debug
          ? getDateRangeWithDebug(timeframe, zone)
          : getDateRangeForTimeFrame(timeframe, zone, false)

    // A picked scope is honoured only for people who see the scoreboard, or who use Sisu (incentives on), where every
    // rep may pick Team / Region / National. Everyone else (crew leads, field techs…) gets their default scope.
    const pickedScope =
      isLeaderboardScope(rawScope) && (canSeeTeamScoreboard(profile) || (await isOrgFeatureOn(profile.org_id, 'incentives')))
        ? rawScope
        : null
    const [closeRateOf, ranked] = await Promise.all([loadCloseRates(supabase, profile.org_id), rankReps(supabase, {
      orgId: profile.org_id,
      viewer: { id: profile.id, role: profile.role },
      scope: pickedScope,
      period: { start: dateRange.start, end: dateRange.end },
      timeZone: zone,
      roster: 'everyone',
    })])
    const board = teamScoreboard(ranked, closeRateOf)

    const response: Record<string, unknown> = { ...board, teamMemberCount: board.teamMemberStats.length }
    if (debug) {
      response._debug = {
        timeframe,
        timezone: zone,
        start_utc: ranked.start,
        end_utc: ranked.end,
        scope: ranked.scope,
        aggregates: 'rankings',
        team_member_count: board.teamMemberStats.length,
        viewer_role: profile.role,
        week_starts_on: 'Sunday',
      }
    }
    return NextResponse.json(response)
  } catch (error) {
    console.error('Team stats error:', error)
    return NextResponse.json({ error: 'Failed to fetch team stats' }, { status: 500 })
  }
}
