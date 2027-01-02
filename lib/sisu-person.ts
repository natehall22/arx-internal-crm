/**
 * The server side of a person's Sisu page: their badges, contest wins, how close the next badge is and their Day / Week /
 * Month place. Places come from the one ranking (`rankReps`) and only counts already on the leaderboard leave here: no
 * money, pay, goals or coaching. Every read is company-scoped.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import type { LeaderboardScope } from '@/lib/dashboard-member-scope'
import { getDateRangeForTimeFrame } from '@/lib/date-ranges'
import { loadPersonPhotos } from '@/lib/entity-photo'
import { loadOrgFeatures } from '@/lib/org-features'
import { fetchPeriodMetricRows, periodRowsBetween } from '@/lib/reporting/period-metrics'
import { laneForPerson, loadCustomRoleNames, rankReps, type Lane, type RankedRow } from '@/lib/reporting/rankings'
import { SUB_LOGIN_ROLE } from '@/lib/role-presets'
import { isSisuAdminRole } from '@/lib/sisu-admin-access'
import { loadBadgeProgressCounts } from '@/lib/sisu-badge-counts'
import { badgeProgressOf, closestBadge, counterFor, matchup, type BadgeCounter, type BadgeProgress, type Matchup } from '@/lib/sisu-badges'
import { orgDb } from '@/lib/supabase/org-db'

export type SisuViewer = { id: string; role: string | null }
export type BadgeDef = { id: string; name: string; description: string | null; icon_key: string; color_hex: string; image_url: string | null; criteria_type: string; criteria_value: number | null }
export type LockedBadge = BadgeDef & { progress: BadgeProgress | null }
export type PersonBadge = { id: string; badge_id: string; awarded_at: string; by_hand: boolean; note: string | null; incentive_badges: Omit<BadgeDef, 'id'> }
export type ContestWin = { name: string; endsAt: string }

/**
 * A person's badges, newest first. The note is for the person and the people who run Sisu, not for colleagues. Who awarded
 * it is never sent, only that a person did (the app's own awards leave awarded_by empty).
 */
export async function loadPersonBadges(admin: SupabaseClient, orgId: string, userId: string, viewer: SisuViewer): Promise<PersonBadge[]> {
  const { data, error } = await admin
    .from('user_badges')
    .select('id, badge_id, awarded_at, awarded_by, note, incentive_badges ( name, description, icon_key, color_hex, image_url, criteria_type, criteria_value )')
    .eq('user_id', userId)
    .eq('org_id', orgId)
    .order('awarded_at', { ascending: false })
  if (error) throw new Error(`badges not readable: ${error.message}`)
  const seesNote = userId === viewer.id || isSisuAdminRole(viewer.role)
  return ((data ?? []) as unknown as Array<PersonBadge & { awarded_by: string | null }>).map(({ awarded_by, note, ...b }) => ({ ...b, by_hand: awarded_by != null, note: seesNote ? note : null }))
}

/** First places in contests whose result is final, newest first. Cancelled and running contests, and a season's weekly heats, don't count. */
async function contestWins(admin: SupabaseClient, orgId: string, userId: string): Promise<ContestWin[]> {
  const db = orgDb(admin, orgId)
  const { data: firsts, error } = await db.from('sisu_contest_entrants').select('contest_id').eq('user_id', userId).eq('rank', 1).gt('value', 0)
  // Contests not set up yet (or unreadable): no list, never a failed page.
  if (error || !firsts?.length) return []
  const { data } = await db.from('sisu_contests').select('name, ends_at').in('id', (firsts as Array<{ contest_id: string }>).map((f) => f.contest_id)).eq('status', 'settled').is('parent_id', null).order('ends_at', { ascending: false }) // id-list-ok: the contests one person won
  return ((data ?? []) as Array<{ name: string; ends_at: string }>).map((c) => ({ name: c.name, endsAt: c.ends_at }))
}

const PERIODS = [['day', 'today'], ['week', 'week'], ['month', 'month']] as const
export type PeriodKey = (typeof PERIODS)[number][0]
export type PersonPeriod = { place: number | null; value: number; matchup: Matchup | null }

export type PersonPageData = {
  person: { id: string; name: string; photo_url: string | null; isMe: boolean }
  /** The viewer's own photo, for their side of "You vs". */
  viewerPhoto: string | null
  /** What the places are ranked on; null = this person has no leaderboard. */
  metric: 'set' | 'sales' | 'points' | null
  periods: Record<PeriodKey, PersonPeriod> | null
  badges: PersonBadge[]
  wins: ContestWin[]
  /** The countable badge they are closest to. */
  next: LockedBadge | null
  /** Badges still to get. Your own page only. */
  locked: LockedBadge[]
}

/** null = no such person in this company. */
export async function loadPersonPage(
  admin: SupabaseClient,
  orgId: string,
  viewer: SisuViewer,
  personId: string,
  opts: { scope: LeaderboardScope | null; points: boolean },
): Promise<PersonPageData | null> {
  const { data: target, error: targetError } = await admin.from('users').select('id, org_id, full_name, role, custom_role_id').eq('id', personId).eq('org_id', orgId).maybeSingle()
  if (targetError) throw new Error(`person not readable: ${targetError.message}`)
  if (!target || target.org_id !== orgId || target.role === SUB_LOGIN_ROLE) return null

  const isMe = personId === viewer.id
  const [customRoles, badges, wins, zone, features, defs] = await Promise.all([
    loadCustomRoleNames(admin, orgId, [target as never]),
    loadPersonBadges(admin, orgId, personId, viewer),
    contestWins(admin, orgId, personId),
    loadOrgTimeZone(admin, orgId),
    loadOrgFeatures(admin, orgId),
    admin.from('incentive_badges').select('id, name, description, icon_key, color_hex, image_url, criteria_type, criteria_value').eq('org_id', orgId).eq('is_active', true).order('sort_order', { ascending: true }),
  ])
  if (defs.error) throw new Error(`badge list not readable: ${defs.error.message}`)
  const custom = target.custom_role_id ? customRoles.get(target.custom_role_id) : undefined
  const lane: Lane | null = laneForPerson({ role: target.role, customRoleName: custom?.name, customRoleDisplayName: custom?.display_name })

  const have = new Set(badges.map((b) => b.badge_id))
  // Door badges mean nothing to a company without door knocking.
  const open = ((defs.data ?? []) as BadgeDef[]).filter((b) => !have.has(b.id) && (features.canvassing || b.criteria_type !== 'doors_knocked_milestone'))
  // Counts only for someone with a board (their numbers are public there) or for yourself.
  const wanted = new Set(lane !== null || isMe ? open.map(counterFor).filter((c): c is BadgeCounter => c !== null) : [])
  const counts = await loadBadgeProgressCounts(admin, orgId, personId, zone, wanted)
  const locked = open.map((b) => ({ ...b, progress: badgeProgressOf(b, counts) }))

  const onBoard = lane !== null || opts.points
  // One read covering all three periods (a week can start before its month), cut per period.
  const ranges = PERIODS.map(([, timeframe]) => getDateRangeForTimeFrame(timeframe, zone, false))
  const read = onBoard
    ? await fetchPeriodMetricRows(admin, { orgId, keepRepeats: true, startIso: new Date(Math.min(...ranges.map((r) => r.start.getTime()))).toISOString(), endIso: new Date(Math.max(...ranges.map((r) => r.end.getTime()))).toISOString() })
    : null
  const boards = read
    ? await Promise.all(
        ranges.map(async (period) => {
          const ranked = await rankReps(admin, {
            orgId,
            viewer: { id: viewer.id, role: viewer.role ?? '' },
            scope: opts.scope,
            period,
            rows: periodRowsBetween(read, period.start.toISOString(), period.end.toISOString()),
            timeZone: zone,
            rankBy: opts.points ? 'points' : null,
            roster: 'competitors',
          })
          return (opts.points ? ranked.all : ranked[lane as Lane]) ?? []
        }),
      )
    : null

  const periodOf = (rows: RankedRow[]): PersonPeriod => {
    const row = rows.find((r) => r.user_id === personId)
    // Nobody is placed at 0.
    return { place: row && row.primary_metric > 0 ? row.rank : null, value: row?.primary_metric ?? 0, matchup: matchup(rows.map((r) => ({ id: r.user_id, name: r.full_name, value: r.primary_metric })), personId, viewer.id) }
  }
  const periods = boards ? (Object.fromEntries(PERIODS.map(([key], i) => [key, periodOf(boards[i])])) as Record<PeriodKey, PersonPeriod>) : null

  const all = periods ? Object.values(periods) : []
  const faces = await loadPersonPhotos(admin, orgId, [personId, viewer.id, ...all.flatMap((p) => (p.matchup ? [p.matchup.them.id] : []))])
  for (const p of all) if (p.matchup) p.matchup.them = { ...p.matchup.them, photo: faces.get(p.matchup.them.id) ?? null }

  return {
    person: { id: personId, name: target.full_name || 'Unknown', photo_url: faces.get(personId) ?? null, isMe },
    viewerPhoto: faces.get(viewer.id) ?? null,
    metric: !onBoard ? null : opts.points ? 'points' : lane === 'setters' ? 'set' : 'sales',
    periods,
    badges,
    wins,
    next: closestBadge(locked),
    locked: isMe ? locked : [],
  }
}
