import type { SupabaseClient } from '@supabase/supabase-js'

import {
  defaultLeaderboardScope,
  loadOrgPeople,
  resolveScopeMembers,
  type LeaderboardScope,
  type OrgPerson,
} from '@/lib/dashboard-member-scope'
import { laneForPerson, type Lane } from '@/lib/people-lane'
import { shouldShowUserOnTeamLeaderboard } from '@/lib/dashboard-team-leaderboard'
import { startOfDay } from 'date-fns'
import { fromZonedTime, toZonedTime } from 'date-fns-tz'
import { loadPointsEarned } from '@/lib/reporting/points-earned'
import {
  fetchPeriodMetricRows,
  getContactDispositionIdSet,
  periodRowsBefore,
  salesInScope,
  summarizePeriodRows,
  type PeriodMetricRows,
  type PeriodStats,
} from '@/lib/reporting/period-metrics'

/**
 * THE ranking function (owner decision, Nathan 2026-12-15): (company, viewer, scope, period, metric) → ranked rows.
 * The Sisu leaderboard (web + iPhone), the dashboard Team scoreboard and heats all read their numbers here; nobody
 * counts doors, sets, sits or sales on their own.
 *
 *  - Metrics are COUNTS only: doors, contacts, appointments set, appointments sat, sales. No revenue, no pay.
 *  - `points` (2026-12-31) is a BOARD metric only: points earned in the period (lib/reporting/points-earned.ts). It is not in RANK_METRICS, so a
 *    contest, a heat or points-for-work can never run on it (points for points). Same people, scopes and ties as every other board.
 *  - Ties share a rank (1, 1, 3); tied people are listed by name.
 *  - Movement: `previous_rank` = the rank on the same board with only what had happened before the start of the
 *    period's last day (today for a current period) — "where you stood this morning". A one-day period has none.
 */

export const RANK_METRICS = ['doors', 'contacts', 'set', 'sat', 'sales'] as const
export type RankMetric = (typeof RANK_METRICS)[number]
export function isRankMetric(v: unknown): v is RankMetric {
  return typeof v === 'string' && (RANK_METRICS as readonly string[]).includes(v)
}

export type BoardMetric = RankMetric | 'points'
export const isBoardMetric = (v: unknown): v is BoardMetric => v === 'points' || isRankMetric(v)

export { CLOSER_ROLES, laneForPerson, type Lane } from '@/lib/people-lane'

export type RankedRow = {
  user_id: string
  full_name: string
  role: string
  lane: Lane
  doors: number
  contacts: number
  set: number
  sat: number
  sales: number
  /** Points earned in the period; only when the board is ranked by points. */
  points?: number
  /** Dashboard only: inspections booked with this closer, and appointments on their calendar (counts). */
  inspectionsReceived: number
  calendar: number
  primary_metric: number
  rank: number
  previous_rank: number | null
  /** previous_rank − rank: positive = moved up. Null when there is nothing to compare. */
  rank_change: number | null
  /** primary_metric before the movement cutoff (null when there is none). */
  primary_metric_previous: number | null
}

export type Rankings = {
  scope: LeaderboardScope
  scopeFallback: boolean
  start: string
  end: string
  /** Movement compares against this instant; null for a one-day period. */
  movementSince: string | null
  /** 'today' when the period is still running, 'last_day' for a past period, null when there is no movement. */
  movementWindow: 'today' | 'last_day' | null
  setters: RankedRow[]
  closers: RankedRow[]
  /** Contests (`entrantIds` given) and the points board: everyone on ONE board, ranked on `rankBy`, whatever their lane. */
  all?: RankedRow[]
  /** Distinct deals in the period: sits company-wide, sales touching the people on this board. */
  sitOpportunities: number
  saleOpportunities: number
}

export const metricOf = (stats: PeriodStats, metric: RankMetric): number =>
  metric === 'doors'
    ? stats.doors
    : metric === 'contacts'
      ? stats.contacts
      : metric === 'set'
        ? stats.inspectionsSet
        : metric === 'sat'
          ? stats.sits
          : stats.sales

/** Competition ranking on `value` (ties share a rank), tied people by name. Pure. */
export function assignRanks<T extends { full_name: string; value: number }>(rows: T[]): Array<T & { rank: number }> {
  const sorted = [...rows].sort((a, b) => b.value - a.value || a.full_name.localeCompare(b.full_name))
  let rank = 0
  let prev: number | null = null
  return sorted.map((r, i) => {
    if (prev === null || r.value !== prev) rank = i + 1
    prev = r.value
    return { ...r, rank }
  })
}

/** Start of the local day that holds the period's last instant (now for a running period). Pure given `now`. */
export function movementCutoff(start: Date, end: Date, timeZone: string, now: Date = new Date()): { since: string | null; window: 'today' | 'last_day' | null } {
  const running = now.getTime() < end.getTime()
  const lastInstant = running ? now : new Date(end.getTime() - 1)
  const dayStart = startOfLocalDay(lastInstant, timeZone)
  if (dayStart.getTime() <= start.getTime()) return { since: null, window: null }
  return { since: dayStart.toISOString(), window: running ? 'today' : 'last_day' }
}

function startOfLocalDay(at: Date, timeZone: string): Date {
  // The zone database (date-fns-tz), right on both clock-change days.
  return fromZonedTime(startOfDay(toZonedTime(at, timeZone)), timeZone)
}

export type RankArgs = {
  orgId: string
  viewer: { id: string; role: string }
  /** Left out = the viewer's default ({@link defaultLeaderboardScope}). */
  scope?: LeaderboardScope | null
  period: { start: Date; end: Date }
  timeZone: string
  /** Ranked metric for both boards; left out = setters on appointments set, closers on sales. */
  rankBy?: BoardMetric | null
  /** `competitors` (Sisu): only people with a board lane. `everyone` (dashboard): every person, non-setters with closers. */
  roster: 'competitors' | 'everyone'
  /**
   * Contests: rank exactly these people (frozen entrants) instead of a scope; the result also carries `all` (one board
   * across lanes). A person's lane still decides how their sets are credited (the setter lane credits the setter).
   */
  entrantIds?: ReadonlySet<string> | null
  /** Already-read rows for the period (heats pass receipt-time rows); left out = read here. */
  rows?: PeriodMetricRows
  now?: Date
}

/** Custom-role names for the people who have one (inside sales is a custom role at most companies). */
export async function loadCustomRoleNames(admin: SupabaseClient, orgId: string, people: OrgPerson[]) {
  const names = new Map<string, { name: string | null; display_name: string | null }>()
  if (!people.some((p) => p.custom_role_id)) return names
  const { data, error } = await admin.from('custom_roles').select('id, name, display_name').eq('org_id', orgId)
  // Without the names an inside sales person lands in the closer lane (and loses the sits they booked) or on no board at all.
  if (error) throw new Error(`rankings: custom roles not readable: ${error.message}`)
  for (const r of (data ?? []) as Array<{ id: string; name: string | null; display_name: string | null }>) names.set(r.id, r)
  return names
}

export async function rankReps(admin: SupabaseClient, args: RankArgs): Promise<Rankings> {
  const scope = args.scope ?? defaultLeaderboardScope(args.viewer.role)
  const [people, rows, orgRow] = await Promise.all([
    loadOrgPeople(admin, args.orgId),
    args.rows
      ? Promise.resolve(args.rows)
      : fetchPeriodMetricRows(admin, { orgId: args.orgId, startIso: args.period.start.toISOString(), endIso: args.period.end.toISOString() }),
    admin.from('orgs').select('settings').eq('id', args.orgId).maybeSingle(),
  ])
  // Contests place and pay on this: without the company's own contact list the default one could name another winner.
  if (orgRow.error) throw new Error(`rankings: company settings not readable: ${orgRow.error.message}`)
  const contactDispositionIdSet = getContactDispositionIdSet(
    ((orgRow.data as { settings?: { canvass_dispositions?: unknown[] } } | null)?.settings?.canvass_dispositions ?? null) as never
  )
  const customRoles = await loadCustomRoleNames(admin, args.orgId, people)
  const resolved = args.entrantIds
    ? { memberIds: args.entrantIds, fallback: false }
    : resolveScopeMembers(people, args.viewer.id, scope)
  const movement = movementCutoff(args.period.start, args.period.end, args.timeZone, args.now)
  const before = movement.since ? periodRowsBefore(rows, movement.since) : null

  const points =
    args.rankBy === 'points' ? await loadPointsEarned(admin, { orgId: args.orgId, period: args.period, timeZone: args.timeZone, before: movement.since && movement.window ? { since: movement.since, window: movement.window } : null }) : null

  type Candidate = { person: OrgPerson; lane: Lane; stats: PeriodStats; prevStats: PeriodStats | null }
  const candidates: Candidate[] = []
  for (const person of people) {
    if (!resolved.memberIds.has(person.id)) continue
    const cr = person.custom_role_id ? customRoles.get(person.custom_role_id) : undefined
    const boardLane = laneForPerson({ role: person.role, customRoleName: cr?.name, customRoleDisplayName: cr?.display_name })
    const lane: Lane | null = boardLane ?? (args.roster === 'everyone' || args.entrantIds ? 'closers' : null)
    if (!lane) continue
    const opts = { setterLane: lane === 'setters', contactDispositionIdSet }
    const only = new Set([person.id])
    const stats = summarizePeriodRows(rows, only, opts)
    // Inactive / hidden people only appear with credited activity in the window (same rule as before).
    if (
      !shouldShowUserOnTeamLeaderboard(person, {
        doorsKnocked: stats.doors,
        contacts: stats.contacts,
        inspectionsSet: stats.inspectionsSet,
        inspectionsReceived: stats.inspectionsReceived,
        sits: stats.sits,
        sales: stats.sales,
      })
    )
      continue
    candidates.push({ person, lane, stats, prevStats: before ? summarizePeriodRows(before, only, opts) : null })
  }

  const board = (lane: Lane | null): RankedRow[] => {
    const metric: BoardMetric = args.rankBy ?? (lane === 'setters' ? 'set' : 'sales')
    // Never below 0 on the board (owner, 2026-12-31): a correction larger than what was earned in this period shows 0.
    const shown = (of: Map<string, number> | undefined, c: Candidate) => Math.max(0, of?.get(c.person.id) ?? 0)
    const valueNow = (c: Candidate) => (metric === 'points' ? shown(points?.total, c) : metricOf(c.stats, metric))
    const valueBefore = (c: Candidate) => (metric === 'points' ? shown(points?.before, c) : metricOf(c.prevStats as PeriodStats, metric))
    const mine = lane === null ? candidates : candidates.filter((c) => c.lane === lane)
    const name = (c: Candidate) => c.person.full_name || 'Unknown'
    const nowRanks = assignRanks(mine.map((c) => ({ c, full_name: name(c), value: valueNow(c) })))
    const prevRank = new Map<string, number>()
    if (before) {
      for (const r of assignRanks(mine.map((c) => ({ c, full_name: name(c), value: valueBefore(c) })))) {
        prevRank.set(r.c.person.id, r.rank)
      }
    }
    return nowRanks.map(({ c, rank, value }) => {
      const previous = before ? prevRank.get(c.person.id) ?? null : null
      return {
        user_id: c.person.id,
        full_name: name(c),
        role: c.person.role,
        lane: c.lane,
        doors: c.stats.doors,
        contacts: c.stats.contacts,
        set: c.stats.inspectionsSet,
        sat: c.stats.sits,
        sales: c.stats.sales,
        ...(points ? { points: valueNow(c) } : {}),
        inspectionsReceived: c.stats.inspectionsReceived,
        calendar: c.stats.calendar,
        primary_metric: value,
        rank,
        previous_rank: previous,
        rank_change: previous === null ? null : previous - rank,
        primary_metric_previous: c.prevStats ? valueBefore(c) : null,
      }
    })
  }

  const ids = new Set(candidates.map((c) => c.person.id))
  return {
    scope,
    scopeFallback: resolved.fallback,
    start: args.period.start.toISOString(),
    end: args.period.end.toISOString(),
    movementSince: movement.since,
    movementWindow: movement.window,
    setters: board('setters'),
    closers: board('closers'),
    ...(args.entrantIds || points ? { all: board(null) } : {}),
    sitOpportunities: rows.sits.length,
    saleOpportunities: salesInScope(rows, ids).length,
  }
}

/** One dashboard Team scoreboard row (counts and count-based rates; never dollars). */
export type TeamStatRow = {
  id: string
  name: string
  role: string
  rank: number
  doorsKnocked: number
  contacts: number
  inspectionsSet: number
  /** Appointments booked with this closer in the period (reassignment moves credit). */
  inspectionsReceived: number
  sits: number
  sales: number
  closeRate: string
  efficiency: string
  /** Motion data (same as the Sisu board): rank at the start of the period's last day, and the change since. */
  previousRank: number | null
  rankChange: number | null
}

/** The dashboard Team scoreboard's shape, from the one ranking. `closeRateOf` = Team Coaching's close rate (`loadCloseRates`), never the period's sales over its sits. */
export function teamScoreboard(ranked: Rankings, closeRateOf: (people: { id: string; setter: boolean }[]) => { rate: number | null } | null): {
  teamMemberStats: TeamStatRow[]
  setterStats: TeamStatRow[]
  closerStats: TeamStatRow[]
  distinctDealCounts: { sitOpportunitiesInPeriod: number; saleOpportunitiesInPeriod: number }
} {
  const pct = (n: number, d: number) => (d > 0 ? ((n / d) * 100).toFixed(0) : '—')
  const closeText = (c: { rate: number | null } | null) => (c?.rate == null ? '—' : String(Math.round(c.rate * 100)))
  const row = (r: RankedRow): TeamStatRow => ({
    id: r.user_id,
    name: r.full_name,
    role: r.role,
    rank: r.rank,
    doorsKnocked: r.doors,
    contacts: r.contacts,
    inspectionsSet: r.set,
    inspectionsReceived: r.inspectionsReceived,
    sits: r.sat,
    sales: r.sales,
    closeRate: closeText(closeRateOf([{ id: r.user_id, setter: r.lane === 'setters' }])),
    efficiency: pct(r.sales, r.calendar),
    previousRank: r.previous_rank,
    rankChange: r.rank_change,
  })
  const setterStats = ranked.setters.map(row)
  const closerStats = ranked.closers.map(row)
  return {
    teamMemberStats: [...setterStats, ...closerStats],
    setterStats,
    closerStats,
    distinctDealCounts: { sitOpportunitiesInPeriod: ranked.sitOpportunities, saleOpportunitiesInPeriod: ranked.saleOpportunities },
  }
}
