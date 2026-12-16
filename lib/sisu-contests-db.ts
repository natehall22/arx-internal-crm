/**
 * Sisu contests (Phase 2) — server side: create, live board, start alerts, "passed you", settle, cash lines, the KR-97
 * flag and the owner's queues. Rules live in lib/sisu-contest-rules.ts (pure); counts come ONLY from the one ranking
 * function (`rankReps`, lib/reporting/rankings.ts) over receipt-time rows (a backdated knock can't land in a window).
 *
 * Fail safe: until migration 202612160100 is applied every reader answers "not available" (no 500), the hourly job
 * does nothing for contests, and no cash line is attempted. Every query here is company-scoped (`orgDb`).
 *
 * Settle is idempotent (double run, overlapping cron, retry):
 *  1. claim: open → settling (conditional; a stale claim > 10 min may be taken over);
 *  2. place: final standings written once, then `placed_at` flips (conditional) — only that runner notifies;
 *  3. awards: points (ledger `source_key`, unique) and cash (payroll_bonus_lines `source_key`, unique, through the
 *     crew-incentives placement path `placeLines`) — re-running adds nothing;
 *  4. settled (conditional). A deferred cash line (pay week being approved) leaves it in `settling` for the next run.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { placeLines, type PlaceableLine } from '@/lib/crew-incentives-db'
import { loadOrgPeople, type OrgPerson } from '@/lib/dashboard-member-scope'
import { loadPayWeekSchedule } from '@/lib/payroll-week-schedule-server'
import { fetchPeriodMetricRows, saleOpportunityIds } from '@/lib/reporting/period-metrics'
import { laneForPerson, rankReps, type RankMetric } from '@/lib/reporting/rankings'
import {
  CONTEST_FORMAT_LABELS,
  CONTEST_METRIC_LABELS,
  cleanContestInput,
  contestCashKey,
  contestPointsKey,
  decideContestCreate,
  heatCashKey,
  isContestAdmin,
  mayCreateContests,
  ordinal,
  passedAlerts,
  placeIndividual,
  placeSeason,
  placeTeams,
  rankTeams,
  readRewards,
  resolveEntrants,
  rewardWords,
  seasonPointsFor,
  seasonWeeks,
  type Award,
  type ContestActor,
  type ContestFormat,
  type Standing,
  type TeamStanding,
} from '@/lib/sisu-contest-rules'
import { sendSisuNotice } from '@/lib/sisu-heats'
import { orgDb } from '@/lib/supabase/org-db'

// ---------------------------------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------------------------------

export type ContestRow = {
  id: string
  org_id: string
  created_by: string | null
  name: string
  format: ContestFormat
  metric: RankMetric
  starts_at: string
  ends_at: string
  parent_id: string | null
  rewards: unknown
  status: 'open' | 'settling' | 'settled' | 'cancelled'
  start_alerted_at: string | null
  settle_claimed_at: string | null
  placed_at: string | null
  settled_at: string | null
  refreshed_at: string | null
}
const CONTEST_COLS = 'id, org_id, created_by, name, format, metric, starts_at, ends_at, parent_id, rewards, status, start_alerted_at, settle_claimed_at, placed_at, settled_at, refreshed_at'

export type EntrantRow = {
  id: string
  contest_id: string
  user_id: string
  team_manager_id: string | null
  value: number | string | null
  rank: number | null
  passed_alert_at: string | null
  place: number | null
  points_awarded: number | null
  cash_amount: number | string | null
  prize: string | null
  prize_status: 'awarded' | 'handed_out' | null
  counted_sale_ids: string[] | null
  sale_cancelled_at: string | null
}
const ENTRANT_COLS = 'id, contest_id, user_id, team_manager_id, value, rank, passed_alert_at, place, points_awarded, cash_amount, prize, prize_status, counted_sale_ids, sale_cancelled_at'

/** Heats that qualify from this instant on are paid through payroll lines (earlier wins predate Phase 2). */
export const SISU_CASH_SINCE = '2026-12-16T00:00:00.000Z'
const SETTLE_CLAIM_STALE_MS = 10 * 60_000
const REFRESH_EVERY_MS = 60_000
const CASH_LOOKBACK_DAYS = 90
const FLAG_LOOKBACK_DAYS = 180

export const CONTESTS_UNAVAILABLE = 'Contests are not switched on yet: the database update for them (202612160100) is waiting for the owner.'

// ---------------------------------------------------------------------------------------------------------------------
// Availability, audit
// ---------------------------------------------------------------------------------------------------------------------

/** Is the contests migration applied? A missing table (or any read error) = no, never a 500. */
export async function contestsAvailable(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const { error } = await orgDb(admin, orgId).from('sisu_contests').select('id').limit(1)
    return !error
  } catch {
    return false
  }
}

/** One audit row per Sisu action (best effort: a failed audit write is logged, never undoes the action). */
export async function writeSisuAudit(admin: SupabaseClient, orgId: string, actorId: string | null, action: string, subjectId: string | null, detail: Record<string, unknown> | null = null): Promise<void> {
  const { error } = await orgDb(admin, orgId).from('sisu_audit_log').insert({ actor_user_id: actorId, action, subject_id: subjectId, detail })
  if (error) console.error('[sisu] audit write failed:', action, error.message)
}

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23505'

// ---------------------------------------------------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------------------------------------------------

/** The company's people and who is on a Sisu board (active, shown, with a lane — custom roles included). */
async function loadCompetitors(admin: SupabaseClient, orgId: string): Promise<{ people: OrgPerson[]; isCompetitor: (id: string) => boolean; names: Map<string, string> }> {
  const people = await loadOrgPeople(admin, orgId)
  const customIds = people.some((p) => p.custom_role_id)
  const roles = new Map<string, { name: string | null; display_name: string | null }>()
  if (customIds) {
    const { data } = await orgDb(admin, orgId).from('custom_roles').select('id, name, display_name')
    for (const r of (data ?? []) as Array<{ id: string; name: string | null; display_name: string | null }>) roles.set(r.id, r)
  }
  const ok = new Set(
    people
      .filter((p) => p.active !== false && p.show_in_reports !== false)
      .filter((p) => {
        const cr = p.custom_role_id ? roles.get(p.custom_role_id) : undefined
        return laneForPerson({ role: p.role, customRoleName: cr?.name, customRoleDisplayName: cr?.display_name }) !== null
      })
      .map((p) => p.id)
  )
  return { people, isCompetitor: (id) => ok.has(id), names: new Map(people.map((p) => [p.id, p.full_name || 'Unknown'])) }
}

// ---------------------------------------------------------------------------------------------------------------------
// Create — THE one function (screen, AI connector apply)
// ---------------------------------------------------------------------------------------------------------------------

export type CreateResult = { ok: true; id: string; entrants: number } | { ok: false; status: 400 | 403 | 409 | 500; error: string }

/** What a create would do, without writing (the AI connector's preview and the form's check). */
export async function planContest(admin: SupabaseClient, orgId: string, actor: ContestActor, body: unknown, now = new Date()) {
  const zone = await loadOrgTimeZone(admin, orgId)
  const cleaned = cleanContestInput(body, zone, now)
  if ('error' in cleaned) return { ok: false as const, status: 400 as const, error: cleaned.error }
  const input = cleaned.value
  if (!mayCreateContests(actor)) return { ok: false as const, status: 403 as const, error: 'Only managers and admins create contests.' }
  const { people, isCompetitor, names } = await loadCompetitors(admin, orgId)
  const resolved = resolveEntrants(people, actor, input, isCompetitor)
  if ('error' in resolved) return { ok: false as const, status: 400 as const, error: resolved.error }
  const decision = decideContestCreate(actor, people, { format: input.format, entrantIds: resolved.entrants.map((e) => e.userId), teamManagerIds: input.teamManagerIds, rewards: input.rewards })
  if (!decision.ok) return { ok: false as const, status: 403 as const, error: decision.error }
  return { ok: true as const, input, entrants: resolved.entrants, zone, names }
}

export async function createContest(admin: SupabaseClient, orgId: string, actor: ContestActor, body: unknown, now = new Date()): Promise<CreateResult> {
  if (!(await contestsAvailable(admin, orgId))) return { ok: false, status: 409, error: CONTESTS_UNAVAILABLE }
  const plan = await planContest(admin, orgId, actor, body, now)
  if (!plan.ok) return plan
  const { input, entrants, zone } = plan
  const db = orgDb(admin, orgId)
  const { data: made, error } = await db
    .from('sisu_contests')
    .insert({ created_by: actor.id, name: input.name, format: input.format, metric: input.metric, starts_at: input.startsAt, ends_at: input.endsAt, rewards: input.rewards, status: 'open' })
    .select('id')
    .single()
  if (error || !made) return { ok: false, status: 500, error: 'The contest could not be saved. Try again.' }
  const id = (made as { id: string }).id
  const ids: string[] = [id]
  try {
    await insertEntrants(admin, orgId, id, entrants)
    if (input.format === 'season') {
      // Weekly heats feed the season. They carry no rewards of their own: their places become season points.
      const weeks = seasonWeeks(input.startsAt, input.endsAt, zone)
      for (let i = 0; i < weeks.length; i++) {
        const w = weeks[i]
        const { data: child, error: childError } = await db
          .from('sisu_contests')
          .insert({ created_by: actor.id, name: `${input.name} · week ${i + 1}`, format: 'blitz', metric: input.metric, starts_at: w.startsAt, ends_at: w.endsAt, rewards: [], status: 'open', parent_id: id })
          .select('id')
          .single()
        if (childError || !child) throw new Error(childError?.message ?? 'week not saved')
        ids.push((child as { id: string }).id)
        await insertEntrants(admin, orgId, (child as { id: string }).id, entrants)
      }
    }
  } catch (e) {
    // Nothing half-made: the contest (and its weeks, by cascade) goes.
    await db.from('sisu_contests').delete().eq('id', id)
    console.error('[sisu] contest create failed, rolled back:', e)
    return { ok: false, status: 500, error: 'The contest could not be saved. Try again.' }
  }
  await writeSisuAudit(admin, orgId, actor.id, 'contest.created', id, { format: input.format, metric: input.metric, entrants: entrants.length, rewards: input.rewards, weeks: ids.length - 1 })
  return { ok: true, id, entrants: entrants.length }
}

async function insertEntrants(admin: SupabaseClient, orgId: string, contestId: string, entrants: Array<{ userId: string; teamManagerId: string | null }>) {
  const { error } = await orgDb(admin, orgId)
    .from('sisu_contest_entrants')
    .insert(entrants.map((e) => ({ contest_id: contestId, user_id: e.userId, team_manager_id: e.teamManagerId })))
  if (error) throw new Error(error.message)
}

/** Cancel before it settles: an admin, or the manager who made it. One function, audited. */
export async function cancelContest(admin: SupabaseClient, orgId: string, actor: ContestActor, contestId: string): Promise<{ ok: true } | { ok: false; status: 403 | 404 | 409; error: string }> {
  const db = orgDb(admin, orgId)
  const { data } = await db.from('sisu_contests').select('id, created_by, status, parent_id').eq('id', contestId).maybeSingle()
  const c = data as Pick<ContestRow, 'id' | 'created_by' | 'status' | 'parent_id'> | null
  if (!c) return { ok: false, status: 404, error: 'Not found' }
  if (!isContestAdmin(actor) && c.created_by !== actor.id) return { ok: false, status: 403, error: 'Only an admin or the person who made it can cancel it.' }
  if (c.parent_id) return { ok: false, status: 409, error: 'Cancel the season, not one week.' }
  const { data: flipped } = await db.from('sisu_contests').update({ status: 'cancelled' }).eq('id', contestId).eq('status', 'open').select('id')
  if (!(flipped?.length ?? 0)) return { ok: false, status: 409, error: 'It is already settling or settled.' }
  await db.from('sisu_contests').update({ status: 'cancelled' }).eq('parent_id', contestId).eq('status', 'open')
  await writeSisuAudit(admin, orgId, actor.id, 'contest.cancelled', contestId)
  return { ok: true }
}

// ---------------------------------------------------------------------------------------------------------------------
// Standings (the one ranking function)
// ---------------------------------------------------------------------------------------------------------------------

async function loadEntrants(admin: SupabaseClient, orgId: string, contestIds: string[]): Promise<EntrantRow[]> {
  if (!contestIds.length) return []
  const { data, error } = await orgDb(admin, orgId).from('sisu_contest_entrants').select(ENTRANT_COLS).in('contest_id', contestIds)
  if (error) throw new Error(error.message)
  return (data ?? []) as EntrantRow[]
}

/** Each entrant's count in the contest window, from `rankReps` (the board's own numbers), plus the sales behind it. */
export async function computeStandings(admin: SupabaseClient, contest: ContestRow, entrants: EntrantRow[], names: Map<string, string>, now: Date): Promise<Standing[]> {
  const start = new Date(contest.starts_at)
  const end = new Date(contest.ends_at)
  const base = entrants.map((e) => ({ userId: e.user_id, name: names.get(e.user_id) ?? 'Unknown', value: 0, teamManagerId: e.team_manager_id, saleIds: [] as string[] }))
  if (now.getTime() < start.getTime() || !entrants.length) return base
  const rows = await fetchPeriodMetricRows(admin, { orgId: contest.org_id, startIso: start.toISOString(), endIso: end.toISOString(), timeBasis: 'receipt' })
  const zone = await loadOrgTimeZone(admin, contest.org_id)
  const ranked = await rankReps(admin, {
    orgId: contest.org_id,
    viewer: { id: entrants[0].user_id, role: 'admin' },
    scope: 'national',
    period: { start, end },
    timeZone: zone,
    rankBy: contest.metric,
    roster: 'competitors',
    rows,
    entrantIds: new Set(entrants.map((e) => e.user_id)),
    now,
  })
  const value = new Map((ranked.all ?? []).map((r) => [r.user_id, r.primary_metric]))
  return base.map((b) => ({ ...b, value: value.get(b.userId) ?? 0, saleIds: contest.metric === 'sales' ? saleOpportunityIds(rows, new Set([b.userId])) : [] }))
}

/** Season: points from the settled weekly heats (their places) and the season total of the metric. */
async function seasonRows(admin: SupabaseClient, contest: ContestRow, entrants: EntrantRow[], names: Map<string, string>, now: Date) {
  const db = orgDb(admin, contest.org_id)
  const { data: kids } = await db.from('sisu_contests').select('id, status').eq('parent_id', contest.id)
  const settledIds = ((kids ?? []) as Array<{ id: string; status: string }>).filter((k) => k.status === 'settled').map((k) => k.id)
  const weekly = await loadEntrants(admin, contest.org_id, settledIds)
  const totals = await computeStandings(admin, contest, entrants, names, now)
  return totals.map((t) => ({
    userId: t.userId,
    name: t.name,
    total: t.value,
    saleIds: t.saleIds,
    seasonPoints: seasonPointsFor(weekly.filter((w) => w.user_id === t.userId).map((w) => w.place)),
  }))
}

async function awardsFor(admin: SupabaseClient, contest: ContestRow, entrants: EntrantRow[], names: Map<string, string>, now: Date): Promise<Award[]> {
  const rewards = readRewards(contest.rewards)
  const keepSales = contest.metric === 'sales'
  if (contest.format === 'season') return placeSeason(await seasonRows(admin, contest, entrants, names, now), rewards, { keepSales })
  const standings = await computeStandings(admin, contest, entrants, names, now)
  if (contest.format === 'team') return placeTeams(standings, rewards, teamNamesOf(entrants, names), { keepSales })
  const awards = placeIndividual(standings, rewards, { keepSales })
  // A season's weekly heat places its top three (season points) even though it carries no rewards of its own.
  return contest.parent_id ? awards.map((a) => ({ ...a, place: a.place ?? (a.value > 0 && a.rank <= 3 ? a.rank : null) })) : awards
}

const teamNamesOf = (entrants: EntrantRow[], names: Map<string, string>) =>
  new Map(Array.from(new Set(entrants.map((e) => e.team_manager_id).filter(Boolean) as string[])).map((id) => [id, `${names.get(id) ?? 'Team'}'s team`]))

// ---------------------------------------------------------------------------------------------------------------------
// Live board
// ---------------------------------------------------------------------------------------------------------------------

export type BoardRow = { userId: string; name: string; rank: number; value: number; place: number | null; isMe: boolean; team: string | null }
export type ContestBoard = {
  id: string
  name: string
  format: ContestFormat
  formatLabel: string
  metric: RankMetric
  metricLabel: string
  startsAt: string
  endsAt: string
  phase: 'upcoming' | 'live' | 'ended' | 'settled' | 'cancelled'
  rows: BoardRow[]
  teams: TeamStanding[] | null
  /** Reward per place in words: points and prizes for everyone; cash amounts only for owners / admins. */
  rewards: Array<{ place: number; label: string }>
  /** The viewer's own result in words (their own cash included), once settled. */
  myReward: string | null
  /** Season: "season points" are the ranked value; the weekly heats are listed. */
  valueLabel: string
  weeks: Array<{ id: string; name: string; startsAt: string; endsAt: string; phase: ContestBoard['phase'] }>
  parent: { id: string; name: string } | null
  canCancel: boolean
  asOf: string
  /** The company's zone: every time on the page is shown in it. */
  timeZone: string
}

function phaseOf(c: Pick<ContestRow, 'status' | 'starts_at' | 'ends_at'>, now: Date): ContestBoard['phase'] {
  if (c.status === 'cancelled') return 'cancelled'
  if (c.status === 'settled') return 'settled'
  if (now.getTime() < Date.parse(c.starts_at)) return 'upcoming'
  if (now.getTime() < Date.parse(c.ends_at)) return 'live'
  return 'ended'
}

export function rewardLabels(rewards: ReturnType<typeof readRewards>, showCash: boolean): Array<{ place: number; label: string }> {
  return rewards
    .map((r) => ({ place: r.place, label: [showCash && r.cash ? `$${r.cash}` : !showCash && r.cash ? 'Cash' : null, r.points ? `${r.points} points` : null, r.prize].filter(Boolean).join(' · ') }))
    .filter((r) => r.label)
}

/** The board a person sees: names, ranks and counts only. Refreshes stored ranks (and "passed you") at most once a minute. */
export async function loadContestBoard(admin: SupabaseClient, orgId: string, viewer: ContestActor, contestId: string, now = new Date()): Promise<ContestBoard | null> {
  const db = orgDb(admin, orgId)
  const { data } = await db.from('sisu_contests').select(CONTEST_COLS).eq('id', contestId).maybeSingle()
  const contest = data as ContestRow | null
  if (!contest) return null
  const [entrants, comp] = await Promise.all([loadEntrants(admin, orgId, [contest.id]), loadCompetitors(admin, orgId)])
  const phase = phaseOf(contest, now)
  const rewards = readRewards(contest.rewards)
  const admins = isContestAdmin(viewer)
  const mine = entrants.find((e) => e.user_id === viewer.id)

  let rows: BoardRow[]
  let teams: TeamStanding[] | null = null
  if (contest.placed_at) {
    // Final: the stored result (late activity never moves a settled board).
    rows = entrants
      .map((e) => ({ userId: e.user_id, name: comp.names.get(e.user_id) ?? 'Unknown', rank: e.rank ?? entrants.length, value: Number(e.value ?? 0), place: e.place, isMe: e.user_id === viewer.id, team: e.team_manager_id ? `${comp.names.get(e.team_manager_id) ?? 'Team'}'s team` : null }))
      .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
    if (contest.format === 'team') teams = rankTeams(rows.map((r) => ({ userId: r.userId, name: r.name, value: r.value, teamManagerId: entrants.find((e) => e.user_id === r.userId)?.team_manager_id ?? null })), teamNamesOf(entrants, comp.names))
  } else if (phase === 'cancelled') {
    rows = []
  } else {
    const awards = await awardsFor(admin, contest, entrants, comp.names, now)
    const team = new Map(entrants.map((e) => [e.user_id, e.team_manager_id]))
    rows = awards
      .map((a) => ({ userId: a.userId, name: comp.names.get(a.userId) ?? 'Unknown', rank: a.rank, value: a.value, place: null, isMe: a.userId === viewer.id, team: team.get(a.userId) ? `${comp.names.get(team.get(a.userId) as string) ?? 'Team'}'s team` : null }))
      .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
    if (contest.format === 'team') teams = rankTeams(awards.map((a) => ({ userId: a.userId, name: '', value: a.value, teamManagerId: team.get(a.userId) ?? null })), teamNamesOf(entrants, comp.names))
    if (phase === 'live' && contest.format !== 'team' && contest.format !== 'season') {
      await refreshRanks(admin, contest, entrants, rows, now).catch((e) => console.error('[sisu] refresh failed:', e))
    }
  }
  const { data: kids } = contest.format === 'season' ? await db.from('sisu_contests').select('id, name, starts_at, ends_at, status').eq('parent_id', contest.id).order('starts_at') : { data: [] }
  let parent: ContestBoard['parent'] = null
  if (contest.parent_id) {
    const { data: p } = await db.from('sisu_contests').select('id, name').eq('id', contest.parent_id).maybeSingle()
    if (p) parent = p as { id: string; name: string }
  }
  return {
    id: contest.id,
    name: contest.name,
    format: contest.format,
    formatLabel: contest.parent_id ? 'Season week' : CONTEST_FORMAT_LABELS[contest.format],
    metric: contest.metric,
    metricLabel: CONTEST_METRIC_LABELS[contest.metric],
    startsAt: contest.starts_at,
    endsAt: contest.ends_at,
    phase,
    rows,
    teams,
    rewards: rewardLabels(rewards, admins),
    myReward: mine && contest.placed_at && mine.place ? rewardWords({ cashCents: Math.round(Number(mine.cash_amount ?? 0) * 100), points: mine.points_awarded, prize: mine.prize }, { showCash: true }) || null : null,
    // Season: the rank comes from season points (weekly places); the number shown is the season total.
    valueLabel: contest.format === 'season' ? `${CONTEST_METRIC_LABELS[contest.metric]} (season total)` : CONTEST_METRIC_LABELS[contest.metric],
    weeks: ((kids ?? []) as Array<Pick<ContestRow, 'id' | 'name' | 'starts_at' | 'ends_at' | 'status'>>).map((k) => ({ id: k.id, name: k.name, startsAt: k.starts_at, endsAt: k.ends_at, phase: phaseOf(k, now) })),
    parent,
    canCancel: (contest.status === 'open') && !contest.parent_id && (admins || contest.created_by === viewer.id),
    asOf: now.toISOString(),
    timeZone: await loadOrgTimeZone(admin, orgId),
  }
}

/**
 * Store each entrant's live rank and send "X passed you" (rate-limited per person). At most once a minute per contest:
 * only the request that wins the `refreshed_at` flip writes, so two viewers polling never double-alert.
 */
async function refreshRanks(admin: SupabaseClient, contest: ContestRow, entrants: EntrantRow[], rows: BoardRow[], now: Date) {
  const db = orgDb(admin, contest.org_id)
  const cutoff = new Date(now.getTime() - REFRESH_EVERY_MS).toISOString()
  const { data: won } = await db.from('sisu_contests').update({ refreshed_at: now.toISOString() }).eq('id', contest.id).eq('status', 'open').or(`refreshed_at.is.null,refreshed_at.lt.${cutoff}`).select('id')
  if (!(won?.length ?? 0)) return
  const previous = new Map(entrants.map((e) => [e.user_id, e.rank]))
  const lastAlert = new Map(entrants.map((e) => [e.user_id, e.passed_alert_at]))
  const alerts = passedAlerts(previous, rows, lastAlert, now)
  for (const r of rows) {
    const e = entrants.find((x) => x.user_id === r.userId)
    if (e && (e.rank !== r.rank || Number(e.value ?? 0) !== r.value)) await db.from('sisu_contest_entrants').update({ rank: r.rank, value: r.value }).eq('id', e.id)
  }
  for (const a of alerts) {
    const e = entrants.find((x) => x.user_id === a.userId)
    if (!e) continue
    const gapCutoff = new Date(now.getTime() - 30 * 60_000).toISOString()
    // The rate limit is a conditional flip too: a second runner with a stale read can't send it again.
    const { data: flipped } = await db.from('sisu_contest_entrants').update({ passed_alert_at: now.toISOString() }).eq('id', e.id).or(`passed_alert_at.is.null,passed_alert_at.lt.${gapCutoff}`).select('id')
    if (!(flipped?.length ?? 0)) continue
    await sendSisuNotice(admin, contest.org_id, a.userId, { type: 'sisu_contest_passed', title: 'You got passed', body: `${a.passerName} just passed you in ${contest.name}.`, push: { type: 'sisu_contest', contest_id: contest.id } })
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------------------------------------------------

export type ContestListItem = { id: string; name: string; formatLabel: string; metricLabel: string; startsAt: string; endsAt: string; phase: ContestBoard['phase']; entered: boolean; entrants: number }

/** Contests running, coming up, or settled in the last 14 days (weeks of a season are shown on the season's page). */
export async function listContests(admin: SupabaseClient, orgId: string, viewerId: string, now = new Date()): Promise<ContestListItem[]> {
  const db = orgDb(admin, orgId)
  const since = new Date(now.getTime() - 14 * 86_400_000).toISOString()
  const { data, error } = await db.from('sisu_contests').select(CONTEST_COLS).is('parent_id', null).neq('status', 'cancelled').gte('ends_at', since).order('ends_at', { ascending: true }).limit(50)
  if (error) throw new Error(error.message)
  const contests = (data ?? []) as ContestRow[]
  const entrants = await loadEntrants(admin, orgId, contests.map((c) => c.id))
  return contests.map((c) => ({
    id: c.id,
    name: c.name,
    formatLabel: CONTEST_FORMAT_LABELS[c.format],
    metricLabel: CONTEST_METRIC_LABELS[c.metric],
    startsAt: c.starts_at,
    endsAt: c.ends_at,
    phase: phaseOf(c, now),
    entered: entrants.some((e) => e.contest_id === c.id && e.user_id === viewerId),
    entrants: entrants.filter((e) => e.contest_id === c.id).length,
  }))
}

/** What the create form may offer this person: the people they may pick and the teams (admins only). */
export async function contestFormOptions(admin: SupabaseClient, orgId: string, actor: ContestActor) {
  const { people, isCompetitor } = await loadCompetitors(admin, orgId)
  const adminActor = isContestAdmin(actor)
  const { ownTeamOf } = await import('@/lib/sisu-contest-rules')
  const pool = adminActor ? people.map((p) => p.id) : Array.from(ownTeamOf(people, actor.id) ?? [])
  const reps = people.filter((p) => pool.includes(p.id) && isCompetitor(p.id)).map((p) => ({ id: p.id, name: p.full_name || 'Unknown' })).sort((a, b) => a.name.localeCompare(b.name))
  const teams = adminActor ? people.filter((p) => p.active !== false && ownTeamOf(people, p.id)).map((p) => ({ id: p.id, name: `${p.full_name || 'Unknown'}'s team` })).sort((a, b) => a.name.localeCompare(b.name)) : []
  return { canCreate: mayCreateContests(actor), canSetCash: adminActor, reps, teams, timeZone: await loadOrgTimeZone(admin, orgId) }
}

// ---------------------------------------------------------------------------------------------------------------------
// Hourly: start alerts, settle, cash, KR-97
// ---------------------------------------------------------------------------------------------------------------------

/** "A contest is starting": once per contest (conditional flip). Season weeks are not announced; the season is. */
export async function alertStartedContests(admin: SupabaseClient, orgId: string, now = new Date()): Promise<number> {
  const db = orgDb(admin, orgId)
  const nowIso = now.toISOString()
  const { data, error } = await db.from('sisu_contests').select(CONTEST_COLS).eq('status', 'open').lte('starts_at', nowIso).gt('ends_at', nowIso).is('start_alerted_at', null)
  if (error) return 0
  let sent = 0
  for (const c of (data ?? []) as ContestRow[]) {
    const { data: flipped } = await db.from('sisu_contests').update({ start_alerted_at: nowIso }).eq('id', c.id).is('start_alerted_at', null).select('id')
    if (!(flipped?.length ?? 0) || c.parent_id) continue
    const entrants = await loadEntrants(admin, orgId, [c.id])
    for (const e of entrants) {
      await sendSisuNotice(admin, orgId, e.user_id, { type: 'sisu_contest_started', title: `${c.name} has started`, body: `${CONTEST_FORMAT_LABELS[c.format]} on ${CONTEST_METRIC_LABELS[c.metric].toLowerCase()} is live. Go.`, push: { type: 'sisu_contest', contest_id: c.id } })
      sent += 1
    }
  }
  return sent
}

export type SettleSummary = { settled: number; waiting: number; cashDeferred: number }

/** Every contest whose end has passed, weeks before their season (same end time: the week first). */
export async function settleEndedContests(admin: SupabaseClient, orgId: string, now = new Date()): Promise<SettleSummary> {
  const out: SettleSummary = { settled: 0, waiting: 0, cashDeferred: 0 }
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('sisu_contests').select(CONTEST_COLS).in('status', ['open', 'settling']).lte('ends_at', now.toISOString()).order('ends_at', { ascending: true }).limit(100)
  if (error) return out
  const due = ((data ?? []) as ContestRow[]).sort((a, b) => Date.parse(a.ends_at) - Date.parse(b.ends_at) || (a.parent_id ? 0 : 1) - (b.parent_id ? 0 : 1))
  if (!due.length) return out
  const comp = await loadCompetitors(admin, orgId)
  for (const c of due) {
    const r = await settleContest(admin, c, comp.names, now)
    if (r === 'settled') out.settled += 1
    else if (r === 'waiting') out.waiting += 1
    else if (typeof r === 'number') out.cashDeferred += r
  }
  return out
}

/** One contest. Returns 'settled', 'waiting' (season with an open week / claimed elsewhere) or the deferred cash count. */
export async function settleContest(admin: SupabaseClient, contest: ContestRow, names: Map<string, string>, now: Date): Promise<'settled' | 'waiting' | number> {
  const db = orgDb(admin, contest.org_id)
  const nowIso = now.toISOString()
  const stale = new Date(now.getTime() - SETTLE_CLAIM_STALE_MS).toISOString()
  // 1. Claim (one runner at a time; a crashed runner's claim is taken over after 10 minutes).
  let { data: claimed } = await db.from('sisu_contests').update({ status: 'settling', settle_claimed_at: nowIso }).eq('id', contest.id).eq('status', 'open').select(CONTEST_COLS)
  if (!(claimed?.length ?? 0)) {
    ;({ data: claimed } = await db
      .from('sisu_contests')
      .update({ settle_claimed_at: nowIso })
      .eq('id', contest.id)
      .eq('status', 'settling')
      .or(`settle_claimed_at.is.null,settle_claimed_at.lt.${stale}`)
      .select(CONTEST_COLS))
  }
  const mine = ((claimed ?? []) as ContestRow[])[0]
  if (!mine) return 'waiting'
  const release = async (status: 'open' | 'settling') => {
    await db.from('sisu_contests').update({ status, settle_claimed_at: null }).eq('id', contest.id).eq('settle_claimed_at', nowIso)
  }
  try {
    if (mine.format === 'season') {
      const { data: kids } = await db.from('sisu_contests').select('id, status').eq('parent_id', mine.id)
      if (((kids ?? []) as Array<{ status: string }>).some((k) => k.status !== 'settled' && k.status !== 'cancelled')) {
        await release(mine.placed_at ? 'settling' : 'open')
        return 'waiting'
      }
    }
    let entrants = await loadEntrants(admin, mine.org_id, [mine.id])
    // 2. Place (once).
    if (!mine.placed_at) {
      const awards = await awardsFor(admin, mine, entrants, names, now)
      for (const a of awards) {
        const e = entrants.find((x) => x.user_id === a.userId)
        if (!e) continue
        const { error } = await db
          .from('sisu_contest_entrants')
          .update({
            value: a.value,
            rank: a.rank,
            place: a.place,
            points_awarded: a.points || null,
            cash_amount: a.cashCents > 0 ? a.cashCents / 100 : null,
            prize: a.prize,
            prize_status: a.prize ? 'awarded' : null,
            counted_sale_ids: a.place && a.countedSaleIds.length ? a.countedSaleIds : null,
          })
          .eq('id', e.id)
        if (error) throw new Error(error.message)
      }
      const { data: placed } = await db.from('sisu_contests').update({ placed_at: nowIso }).eq('id', mine.id).is('placed_at', null).eq('settle_claimed_at', nowIso).select('id')
      if (!(placed?.length ?? 0)) {
        await release('settling')
        return 'waiting'
      }
      entrants = await loadEntrants(admin, mine.org_id, [mine.id])
      await notifyResults(admin, mine, entrants)
    }
    // 3. Awards (idempotent by source key).
    await writeContestPoints(admin, mine, entrants)
    const cash = await placeSisuCash(admin, mine.org_id, contestCashLines(mine, entrants), now)
    if (cash.deferred > 0) {
      await release('settling')
      return cash.deferred
    }
    // 4. Done.
    const { data: done } = await db.from('sisu_contests').update({ status: 'settled', settled_at: nowIso, settle_claimed_at: null }).eq('id', mine.id).eq('status', 'settling').eq('settle_claimed_at', nowIso).select('id')
    return (done?.length ?? 0) > 0 ? 'settled' : 'waiting'
  } catch (e) {
    console.error('[sisu] contest settle failed:', mine.id, e)
    await release(mine.placed_at ? 'settling' : 'open').catch(() => undefined)
    return 'waiting'
  }
}

async function notifyResults(admin: SupabaseClient, contest: ContestRow, entrants: EntrantRow[]) {
  if (contest.parent_id) return // a season week: the season's own result is the message
  for (const e of entrants) {
    const reward = rewardWords({ cashCents: Math.round(Number(e.cash_amount ?? 0) * 100), points: e.points_awarded, prize: e.prize }, { showCash: true })
    const body = e.place
      ? `You placed ${ordinal(e.place)} in ${contest.name}.${reward ? ` ${reward}.` : ''}`
      : `${contest.name} is over. You finished ${ordinal(e.rank ?? entrants.length)}.`
    await sendSisuNotice(admin, contest.org_id, e.user_id, { type: 'sisu_contest_ended', title: e.place ? `${ordinal(e.place)} place` : `${contest.name} is over`, body, push: { type: 'sisu_contest', contest_id: contest.id } })
  }
}

/** Points ONLY from contest places. One ledger row per (contest, person), ever. */
async function writeContestPoints(admin: SupabaseClient, contest: ContestRow, entrants: EntrantRow[]) {
  const db = orgDb(admin, contest.org_id)
  for (const e of entrants) {
    if (!e.place || !(Number(e.points_awarded ?? 0) > 0)) continue
    const { error } = await db.from('sisu_points_ledger').insert({
      user_id: e.user_id,
      delta: Number(e.points_awarded),
      reason: `${ordinal(e.place)} place — ${contest.name}`,
      source: 'contest_place',
      source_key: contestPointsKey(contest.id, e.user_id),
      contest_id: contest.id,
    })
    if (error && !isUniqueViolation(error)) throw new Error(error.message)
  }
}

export function contestCashLines(contest: Pick<ContestRow, 'id' | 'name' | 'ends_at'>, entrants: EntrantRow[]): PlaceableLine[] {
  return entrants
    .filter((e) => e.place && Number(e.cash_amount ?? 0) > 0)
    .map((e) => ({
      rule: 'sisu' as const,
      bonusType: 'sisu_contest' as const,
      userId: e.user_id,
      cents: Math.round(Number(e.cash_amount) * 100),
      reason: `Contest win — ${contest.name}, ${ordinal(e.place as number)} place`,
      sourceKey: contestCashKey(contest.id, e.user_id),
      sourceId: e.id,
      earnedAt: new Date(Date.parse(contest.ends_at) - 1),
    }))
}

/** Cash wins → pending payroll lines through THE placement path (crew incentives' `placeLines`). An owner approves each. */
export async function placeSisuCash(admin: SupabaseClient, orgId: string, lines: PlaceableLine[], now: Date) {
  if (!lines.length) return { proposed: 0, existing: 0, deferred: 0 }
  const schedule = await loadPayWeekSchedule(admin, orgId)
  const r = await placeLines(admin, orgId, lines, schedule, now)
  return { proposed: r.proposed, existing: r.existing, deferred: r.deferred }
}

/**
 * Qualified CASH heats → pending payroll lines (Phase 1 stored the amount as a win pending payroll; this places it).
 * Completed heats only, qualified since SISU_CASH_SINCE, once ever per (heat, person). Also retries contests left in
 * `settling` by a deferred line (their settle is re-run by `settleEndedContests`).
 */
export async function placeHeatCash(admin: SupabaseClient, orgId: string, now = new Date()) {
  const db = orgDb(admin, orgId)
  const since = new Date(Math.max(Date.parse(SISU_CASH_SINCE), now.getTime() - CASH_LOOKBACK_DAYS * 86_400_000)).toISOString()
  const { data: heats, error } = await db.from('spiff_programs').select('id, name, ends_at').eq('status', 'completed').eq('reward_type', 'cash').gte('ends_at', since)
  if (error || !(heats ?? []).length) return { proposed: 0, existing: 0, deferred: 0 }
  const byId = new Map(((heats ?? []) as Array<{ id: string; name: string; ends_at: string }>).map((h) => [h.id, h]))
  const { data: wins, error: winsError } = await db.from('spiff_achievements').select('id, spiff_program_id, user_id, payout_amount, qualified_at').eq('qualified', true).gte('qualified_at', SISU_CASH_SINCE).in('spiff_program_id', Array.from(byId.keys()))
  if (winsError) return { proposed: 0, existing: 0, deferred: 0 }
  const lines: PlaceableLine[] = ((wins ?? []) as Array<{ id: string; spiff_program_id: string; user_id: string; payout_amount: number | string | null }>)
    .filter((w) => Number(w.payout_amount ?? 0) > 0)
    .map((w) => {
      const h = byId.get(w.spiff_program_id) as { id: string; name: string; ends_at: string }
      return { rule: 'sisu' as const, bonusType: 'sisu_heat' as const, userId: w.user_id, cents: Math.round(Number(w.payout_amount) * 100), reason: `Heat won — ${h.name}`, sourceKey: heatCashKey(h.id, w.user_id), sourceId: w.id, earnedAt: new Date(h.ends_at) }
    })
  return placeSisuCash(admin, orgId, lines, now)
}

/**
 * KR-97: a sale that counted toward a placed contest result or a qualified sales heat is later cancelled → flag it for
 * the owner (Today, "Sisu wins to review"). Never clawed back. A sale counts as cancelled when it has left `rpt_sales`
 * (the cancel route voided its agreement) or its project's job is cancelled. A read error flags nothing.
 */
export async function flagCancelledSales(admin: SupabaseClient, orgId: string, now = new Date()): Promise<number> {
  const db = orgDb(admin, orgId)
  const since = new Date(now.getTime() - FLAG_LOOKBACK_DAYS * 86_400_000).toISOString()
  const [entrantsRes, heatsRes] = await Promise.all([
    db.from('sisu_contest_entrants').select('id, counted_sale_ids').not('counted_sale_ids', 'is', null).is('sale_cancelled_at', null).gte('created_at', since),
    db.from('spiff_achievements').select('id, counted_sale_ids').not('counted_sale_ids', 'is', null).is('sale_cancelled_at', null).gte('qualified_at', since),
  ])
  const subjects: Array<{ table: 'sisu_contest_entrants' | 'spiff_achievements'; id: string; ids: string[] }> = []
  if (!entrantsRes.error) for (const r of (entrantsRes.data ?? []) as Array<{ id: string; counted_sale_ids: string[] }>) subjects.push({ table: 'sisu_contest_entrants', id: r.id, ids: r.counted_sale_ids ?? [] })
  if (!heatsRes.error) for (const r of (heatsRes.data ?? []) as Array<{ id: string; counted_sale_ids: string[] }>) subjects.push({ table: 'spiff_achievements', id: r.id, ids: r.counted_sale_ids ?? [] })
  const all = Array.from(new Set(subjects.flatMap((s) => s.ids)))
  if (!all.length) return 0
  const cancelled = await cancelledSaleIds(admin, orgId, all)
  if (!cancelled) return 0
  let flagged = 0
  for (const s of subjects) {
    if (!s.ids.some((id) => cancelled.has(id))) continue
    const { data } = await db.from(s.table).update({ sale_cancelled_at: now.toISOString() }).eq('id', s.id).is('sale_cancelled_at', null).select('id')
    flagged += data?.length ?? 0
  }
  return flagged
}

/** Of these opportunity ids, the ones whose sale was cancelled; null when either read failed (fail safe: flag nothing). */
export async function cancelledSaleIds(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Set<string> | null> {
  const db = orgDb(admin, orgId)
  const out = new Set<string>()
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200)
    const [live, projects] = await Promise.all([db.from('rpt_sales').select('opportunity_id').in('opportunity_id', chunk), db.from('projects').select('id, opportunity_id').in('opportunity_id', chunk)])
    if (live.error || projects.error) return null
    const stillSold = new Set(((live.data ?? []) as Array<{ opportunity_id: string }>).map((r) => r.opportunity_id))
    for (const id of chunk) if (!stillSold.has(id)) out.add(id)
    const projectOpp = new Map(((projects.data ?? []) as Array<{ id: string; opportunity_id: string }>).map((p) => [p.id, p.opportunity_id]))
    if (projectOpp.size) {
      const { data: jobs, error } = await db.from('production_jobs').select('project_id').eq('status', 'cancelled').in('project_id', Array.from(projectOpp.keys()))
      if (error) return null
      for (const j of (jobs ?? []) as Array<{ project_id: string }>) {
        const opp = projectOpp.get(j.project_id)
        if (opp) out.add(opp)
      }
    }
  }
  return out
}

/** The hourly Sisu job's contest part (inside /api/cron/sync-setter-ramp; no new cron). Each step on its own. */
export async function runContestHour(admin: SupabaseClient, orgId: string, now = new Date()) {
  const result = { started: 0, settled: 0, waiting: 0, cashDeferred: 0, heatCash: 0, flagged: 0 }
  if (!(await contestsAvailable(admin, orgId))) return result
  const step = async <T>(name: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run()
    } catch (e) {
      console.error(`[sisu] hourly ${name} failed for ${orgId}:`, e instanceof Error ? e.message : e)
      return null
    }
  }
  result.started = (await step('start alerts', () => alertStartedContests(admin, orgId, now))) ?? 0
  const s = await step('settle', () => settleEndedContests(admin, orgId, now))
  if (s) Object.assign(result, { settled: s.settled, waiting: s.waiting, cashDeferred: s.cashDeferred })
  result.heatCash = (await step('heat cash', () => placeHeatCash(admin, orgId, now)))?.proposed ?? 0
  result.flagged = (await step('KR-97 flags', () => flagCancelledSales(admin, orgId, now))) ?? 0
  return result
}

// ---------------------------------------------------------------------------------------------------------------------
// Owner: review flags and hand out contest prizes (each ONE function, audited)
// ---------------------------------------------------------------------------------------------------------------------

export type OwnerReview = {
  flags: Array<{ kind: 'contest' | 'heat'; id: string; who: string; what: string }>
  prizes: Array<{ id: string; who: string; prize: string; contest: string }>
}

/** What the owner has to look at: wins whose sale was cancelled (unreviewed) and contest prizes not handed out yet. */
export async function loadOwnerReview(admin: SupabaseClient, orgId: string): Promise<OwnerReview> {
  const db = orgDb(admin, orgId)
  const [flagRes, heatFlagRes, prizeRes, comp] = await Promise.all([
    db.from('sisu_contest_entrants').select('id, user_id, contest_id, place').not('sale_cancelled_at', 'is', null).is('flag_reviewed_at', null).limit(50),
    db.from('spiff_achievements').select('id, user_id, spiff_program_id').not('sale_cancelled_at', 'is', null).is('flag_reviewed_at', null).limit(50),
    db.from('sisu_contest_entrants').select('id, user_id, contest_id, prize').eq('prize_status', 'awarded').limit(100),
    loadCompetitors(admin, orgId),
  ])
  const contestIds = Array.from(new Set([...((flagRes.data ?? []) as Array<{ contest_id: string }>), ...((prizeRes.data ?? []) as Array<{ contest_id: string }>)].map((r) => r.contest_id)))
  const heatIds = Array.from(new Set(((heatFlagRes.data ?? []) as Array<{ spiff_program_id: string }>).map((r) => r.spiff_program_id)))
  const [contestsRes, heatsRes] = await Promise.all([
    contestIds.length ? db.from('sisu_contests').select('id, name').in('id', contestIds) : Promise.resolve({ data: [] }),
    heatIds.length ? db.from('spiff_programs').select('id, name').in('id', heatIds) : Promise.resolve({ data: [] }),
  ])
  const cName = new Map(((contestsRes.data ?? []) as Array<{ id: string; name: string }>).map((c) => [c.id, c.name]))
  const hName = new Map(((heatsRes.data ?? []) as Array<{ id: string; name: string }>).map((c) => [c.id, c.name]))
  const who = (id: string) => comp.names.get(id) ?? 'Unknown'
  return {
    flags: [
      ...((flagRes.error ? [] : flagRes.data ?? []) as Array<{ id: string; user_id: string; contest_id: string; place: number | null }>).map((r) => ({ kind: 'contest' as const, id: r.id, who: who(r.user_id), what: `${r.place ? `${ordinal(r.place)} place — ` : ''}${cName.get(r.contest_id) ?? 'Contest'}` })),
      ...((heatFlagRes.error ? [] : heatFlagRes.data ?? []) as Array<{ id: string; user_id: string; spiff_program_id: string }>).map((r) => ({ kind: 'heat' as const, id: r.id, who: who(r.user_id), what: `Heat — ${hName.get(r.spiff_program_id) ?? 'Heat'}` })),
    ],
    prizes: ((prizeRes.error ? [] : prizeRes.data ?? []) as Array<{ id: string; user_id: string; contest_id: string; prize: string }>).map((r) => ({ id: r.id, who: who(r.user_id), prize: r.prize, contest: cName.get(r.contest_id) ?? 'Contest' })),
  }
}

type ActResult = { ok: true } | { ok: false; status: 403 | 404 | 409; error: string }

/** A contest prize was handed out (owner / admin). awarded → handed_out, once. */
export async function markPrizeHandedOut(admin: SupabaseClient, orgId: string, actor: ContestActor, entrantId: string, now = new Date()): Promise<ActResult> {
  if (!isContestAdmin(actor)) return { ok: false, status: 403, error: 'Only an owner or admin marks prizes handed out.' }
  const { data } = await orgDb(admin, orgId).from('sisu_contest_entrants').update({ prize_status: 'handed_out', prize_handed_out_at: now.toISOString(), prize_handed_out_by: actor.id }).eq('id', entrantId).eq('prize_status', 'awarded').select('id')
  if (!(data?.length ?? 0)) return { ok: false, status: 409, error: 'That prize is not waiting to be handed out.' }
  await writeSisuAudit(admin, orgId, actor.id, 'prize.handed_out', entrantId)
  return { ok: true }
}

/** The owner looked at a cancelled-sale flag (KR-97). Nothing is clawed back; the flag leaves the list. */
export async function reviewSaleFlag(admin: SupabaseClient, orgId: string, actor: ContestActor & { role: string | null }, kind: 'contest' | 'heat', id: string, now = new Date()): Promise<ActResult> {
  const { isOwnerProfile } = await import('@/lib/super-admin')
  if (!isOwnerProfile(actor)) return { ok: false, status: 403, error: 'Only an owner reviews these.' }
  const table = kind === 'contest' ? 'sisu_contest_entrants' : 'spiff_achievements'
  const { data } = await orgDb(admin, orgId).from(table).update({ flag_reviewed_at: now.toISOString(), flag_reviewed_by: actor.id }).eq('id', id).not('sale_cancelled_at', 'is', null).is('flag_reviewed_at', null).select('id')
  if (!(data?.length ?? 0)) return { ok: false, status: 409, error: 'Already reviewed.' }
  await writeSisuAudit(admin, orgId, actor.id, 'sale_flag.reviewed', id, { kind })
  return { ok: true }
}
