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
import { loadPersonPhotos, photoHref, safePhotoUrl, STORE_ITEM_PHOTO } from '@/lib/entity-photo'
import { loadOrgFeatures } from '@/lib/org-features'
import { loadOrgProfile } from '@/lib/org-profile'
import { loadPayWeekSchedule } from '@/lib/payroll-week-schedule-server'
import { fetchPeriodMetricRows, getContactDispositionIdSet, loadCountsSoftWash, saleOpportunityIds, withoutSoftWashSales } from '@/lib/reporting/period-metrics'
import { laneForPerson, loadCustomRoleNames, rankReps, type RankMetric } from '@/lib/reporting/rankings'
import {
  CASH_ASK_OFFICE,
  CONTEST_FORMAT_LABELS,
  CONTEST_METRIC_LABELS,
  cleanContestInput,
  contestCashKey,
  contestPointsKey,
  decideContestCreate,
  hasCash,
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
import { latestGain, type LiveGain } from '@/lib/sisu-live'
import { bannerFor, type BannerKey } from '@/lib/sisu-look'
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
  /** Settled, but a cash line could not go on a pay week yet (retried hourly; shown to the owner). */
  cash_waiting_at: string | null
}
const CONTEST_COLS = 'id, org_id, created_by, name, format, metric, starts_at, ends_at, parent_id, rewards, status, start_alerted_at, settle_claimed_at, placed_at, settled_at, refreshed_at, cash_waiting_at'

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
  result_notified_at?: string | null
}
const ENTRANT_COLS = 'id, contest_id, user_id, team_manager_id, value, rank, passed_alert_at, place, points_awarded, cash_amount, prize, prize_status, counted_sale_ids, sale_cancelled_at, result_notified_at'

/** Thrown when a run is out of time: the contest's claim is released and the next hour carries on. */
class OutOfTime extends Error {}
const checkBudget = (deadline: number) => {
  if (Date.now() > deadline) throw new OutOfTime('sisu settle out of time')
}

const SETTLE_CLAIM_STALE_MS = 10 * 60_000
const REFRESH_EVERY_MS = 60_000
const FLAG_LOOKBACK_DAYS = 180

/** Owners / admins: what to do. Everyone else: nothing to do (and the buttons are hidden for them). Plain words. */
export const CONTESTS_UNAVAILABLE = 'Contests and the prize store are not switched on yet. They need one database update that is waiting for the owner to approve.'
export const CONTESTS_NOT_OPEN = 'Contests are not open yet.'
export const contestsUnavailableFor = (actor: ContestActor): string => (isContestAdmin(actor) ? CONTESTS_UNAVAILABLE : CONTESTS_NOT_OPEN)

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

/**
 * Does this company run its payroll in the CRM? Yes only when it has APPROVED a pay week here in the last 120 days (status
 * `locked` or `paid`; a `cancelled` week proves nothing). Open weeks don't count: placement paths create those themselves (review M3), so they
 * would prove nothing. Sisu cash (a pending payroll line) is offered only when this is true; otherwise contests use
 * points and prizes, and heat cash stays paid by hand. A read error is "no" (fail closed: no week is ever created).
 * Also no when payroll is off or not in the plan, whatever was approved before: nobody could open the line to approve it.
 */
export async function companyUsesCrmPayroll(admin: SupabaseClient, orgId: string, now = new Date()): Promise<boolean> {
  if (!(await loadOrgFeatures(admin, orgId)).payroll) return false
  const since = new Date(now.getTime() - 120 * 86_400_000).toISOString()
  const { data, error } = await orgDb(admin, orgId).from('payroll_periods').select('id').in('status', ['locked', 'paid']).gte('cutoff_at', since).limit(1)
  return !error && (data?.length ?? 0) > 0
}

export const CASH_NEEDS_PAYROLL = 'Cash rewards go on payroll, and this company does not run payroll here yet. Use points or a prize.'

// ---------------------------------------------------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------------------------------------------------

/** The company's people and who is on a Sisu board (active, shown, with a lane — custom roles included). */
export async function loadCompetitors(admin: SupabaseClient, orgId: string): Promise<{ people: OrgPerson[]; isCompetitor: (id: string) => boolean; names: Map<string, string> }> {
  const people = await loadOrgPeople(admin, orgId)
  const roles = await loadCustomRoleNames(admin, orgId, people)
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
  if (hasCash(input.rewards) && !(await companyUsesCrmPayroll(admin, orgId, now))) return { ok: false as const, status: 400 as const, error: CASH_NEEDS_PAYROLL }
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

/**
 * Cancel before it settles. Cancelling VOIDS everything it would award (no places, points, prizes or cash). Before the end:
 * an owner / admin, or the manager who made it. After the end (results not in yet): owners / admins only, since people may
 * already know they won. One function, audited.
 */
export async function cancelContest(admin: SupabaseClient, orgId: string, actor: ContestActor, contestId: string, now = new Date()): Promise<{ ok: true } | { ok: false; status: 403 | 404 | 409; error: string }> {
  const db = orgDb(admin, orgId)
  const { data } = await db.from('sisu_contests').select('id, created_by, status, parent_id, ends_at').eq('id', contestId).maybeSingle()
  const c = data as Pick<ContestRow, 'id' | 'created_by' | 'status' | 'parent_id' | 'ends_at'> | null
  if (!c) return { ok: false, status: 404, error: 'Not found' }
  if (!isContestAdmin(actor) && c.created_by !== actor.id) return { ok: false, status: 403, error: 'Only an admin or the person who made it can cancel it.' }
  if (!isContestAdmin(actor) && now.getTime() >= Date.parse(c.ends_at)) return { ok: false, status: 403, error: 'It has ended. Only an owner or admin can cancel it now (that voids its rewards).' }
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
export async function computeStandings(admin: SupabaseClient, contest: ContestRow, entrants: EntrantRow[], names: Map<string, string>, now: Date, live?: LiveSink): Promise<Standing[]> {
  const start = new Date(contest.starts_at)
  const end = new Date(contest.ends_at)
  const base = entrants.map((e) => ({ userId: e.user_id, name: names.get(e.user_id) ?? 'Unknown', value: 0, teamManagerId: e.team_manager_id, saleIds: [] as string[] }))
  if (now.getTime() < start.getTime() || !entrants.length) return base
  const [allRows, countsSoftWash] = await Promise.all([
    fetchPeriodMetricRows(admin, { orgId: contest.org_id, startIso: start.toISOString(), endIso: end.toISOString(), timeBasis: 'receipt' }),
    loadCountsSoftWash(admin, contest.org_id, 'sisu_contests', contest.id),
  ])
  // A contest already running when soft wash became a sale keeps the count it started with (migration 202612210100).
  const rows = countsSoftWash ? allRows : withoutSoftWashSales(allRows)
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
  if (live) live.gain = latestGain(rows, ranked.all ?? [], contest.metric, contest.metric === 'contacts' ? await loadContactIds(admin, contest.org_id) : new Set(), names, now)
  return base.map((b) => ({ ...b, value: value.get(b.userId) ?? 0, saleIds: contest.metric === 'sales' ? saleOpportunityIds(rows, new Set([b.userId])) : [] }))
}

/** Filled with the newest gain while the board is counted (live pages only). */
type LiveSink = { gain: LiveGain | null }

/** Which door results are a contact, for the live line only: unreadable = the default list. */
async function loadContactIds(admin: SupabaseClient, orgId: string): Promise<Set<string>> {
  const { data } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  return getContactDispositionIdSet((data as { settings?: { canvass_dispositions?: unknown[] } } | null)?.settings?.canvass_dispositions as never)
}

/** A season's weekly contests. A failed read throws: "no weeks" would settle the season early or without its points. */
async function loadSeasonWeeks(admin: SupabaseClient, orgId: string, seasonId: string): Promise<Array<{ id: string; status: string }>> {
  const { data, error } = await orgDb(admin, orgId).from('sisu_contests').select('id, status').eq('parent_id', seasonId)
  if (error) throw new Error(`season weeks not readable: ${error.message}`)
  return (data ?? []) as Array<{ id: string; status: string }>
}

/** Season: points from the settled weekly heats (their places) and the season total of the metric. */
async function seasonRows(admin: SupabaseClient, contest: ContestRow, entrants: EntrantRow[], names: Map<string, string>, now: Date, live?: LiveSink) {
  const settledIds = (await loadSeasonWeeks(admin, contest.org_id, contest.id)).filter((k) => k.status === 'settled').map((k) => k.id)
  const weekly = await loadEntrants(admin, contest.org_id, settledIds)
  const totals = await computeStandings(admin, contest, entrants, names, now, live)
  return totals.map((t) => ({
    userId: t.userId,
    name: t.name,
    total: t.value,
    saleIds: t.saleIds,
    seasonPoints: seasonPointsFor(weekly.filter((w) => w.user_id === t.userId).map((w) => w.place)),
  }))
}

async function awardsFor(admin: SupabaseClient, contest: ContestRow, entrants: EntrantRow[], names: Map<string, string>, now: Date, live?: LiveSink): Promise<Award[]> {
  const rewards = readRewards(contest.rewards)
  const keepSales = contest.metric === 'sales'
  if (contest.format === 'season') return placeSeason(await seasonRows(admin, contest, entrants, names, now, live), rewards, { keepSales })
  const standings = await computeStandings(admin, contest, entrants, names, now, live)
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

export type BoardRow = { userId: string; name: string; rank: number; value: number; place: number | null; isMe: boolean; team: string | null; /** App address of their photo (needs sign-in), or null. */ photoUrl?: string | null }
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
  teams: Array<TeamStanding & { photoUrl?: string | null }> | null
  /** The banner artwork for this contest (lib/sisu-look.ts `bannerFor`: format, length and the company's trade). */
  banner?: BannerKey
  /** 1st place's typed prize and, when a store prize of this company has the same name, its photo. */
  prize?: { name: string; imageUrl: string | null } | null
  /** Reward per place in words: points and prizes for everyone; cash amounts only for owners / admins. */
  rewards: Array<{ place: number; label: string }>
  /** The viewer's own result in words (their own cash included), once settled. */
  myReward: string | null
  /** Season: "season points" are the ranked value; the weekly heats are listed. */
  valueLabel: string
  weeks: Array<{ id: string; name: string; startsAt: string; endsAt: string; phase: ContestBoard['phase']; winners?: Array<{ name: string; photoUrl: string | null }> }>
  parent: { id: string; name: string } | null
  canCancel: boolean
  asOf: string
  /** Live only: the newest gain in the last 24 hours (first name, what, when), or null. */
  latest?: LiveGain | null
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

/**
 * The photo of the store prize a contest names (contest prizes are typed; a store prize with the same name lends its
 * picture). This company's prizes only. A picture is decoration: any failed read means no photo.
 */
async function prizePhotos(admin: SupabaseClient, orgId: string, names: string[]): Promise<Map<string, string>> {
  const key = (n: string) => n.trim().toLowerCase()
  const wanted = new Set(names.map(key))
  const out = new Map<string, string>()
  if (!wanted.size) return out
  try {
    const read = (cols: string) => orgDb(admin, orgId).from('sisu_store_items').select(cols)
    let { data, error } = await read('id, name, image_url, photo_path')
    if (error) ({ data, error } = await read('id, name, image_url'))
    if (error) return out
    for (const i of (data ?? []) as unknown as Array<{ id: string; name: string; image_url?: string | null; photo_path?: string | null }>) {
      if (!wanted.has(key(i.name ?? ''))) continue
      const url = photoHref(STORE_ITEM_PHOTO, orgId, i.id, i.photo_path) ?? safePhotoUrl(i.image_url)
      if (url) out.set(key(i.name), url)
    }
  } catch (e) {
    console.error('[sisu] prize photo not read:', e)
  }
  return out
}
const firstPrize = (rewards: ReturnType<typeof readRewards>): string | null => rewards.find((r) => r.place === 1)?.prize ?? null

export function rewardLabels(rewards: ReturnType<typeof readRewards>, showCash: boolean, payrollOff = false): Array<{ place: number; label: string }> {
  return rewards
    .map((r) => ({ place: r.place, label: [payrollOff && r.cash ? CASH_ASK_OFFICE : showCash && r.cash ? `$${r.cash}` : !showCash && r.cash ? 'Cash' : null, r.points ? `${r.points} points` : null, r.prize].filter(Boolean).join(' · ') }))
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
  const payrollOff = !(await loadOrgFeatures(admin, orgId)).payroll
  const admins = isContestAdmin(viewer)
  const mine = entrants.find((e) => e.user_id === viewer.id)

  let rows: BoardRow[]
  let teams: TeamStanding[] | null = null
  const live: LiveSink = { gain: null }
  if (contest.placed_at) {
    // Final: the stored result (late activity never moves a settled board).
    rows = entrants
      .map((e) => ({ userId: e.user_id, name: comp.names.get(e.user_id) ?? 'Unknown', rank: e.rank ?? entrants.length, value: Number(e.value ?? 0), place: e.place, isMe: e.user_id === viewer.id, team: e.team_manager_id ? `${comp.names.get(e.team_manager_id) ?? 'Team'}'s team` : null }))
      .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
    if (contest.format === 'team') teams = rankTeams(rows.map((r) => ({ userId: r.userId, name: r.name, value: r.value, teamManagerId: entrants.find((e) => e.user_id === r.userId)?.team_manager_id ?? null })), teamNamesOf(entrants, comp.names))
  } else if (phase === 'cancelled') {
    rows = []
  } else {
    const awards = await awardsFor(admin, contest, entrants, comp.names, now, phase === 'live' ? live : undefined)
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
  const weekWinners = await winnersOfWeeks(admin, orgId, ((kids ?? []) as Array<{ id: string; status: string }>).filter((k) => k.status === 'settled').map((k) => k.id))
  const prizeName = firstPrize(rewards)
  const [photos, prizeUrls, trade] = await Promise.all([
    loadPersonPhotos(admin, orgId, [...rows.map((r) => r.userId), ...(teams ?? []).map((t) => t.teamManagerId), ...Array.from(weekWinners.values()).flat()]),
    prizePhotos(admin, orgId, prizeName ? [prizeName] : []),
    loadOrgProfile(admin, orgId),
  ])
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
    rows: rows.map((r) => ({ ...r, photoUrl: photos.get(r.userId) ?? null })),
    teams: teams?.map((t) => ({ ...t, photoUrl: photos.get(t.teamManagerId) ?? null })) ?? null,
    banner: bannerFor(contest.format, trade.id, contest.starts_at, contest.ends_at),
    prize: prizeName ? { name: prizeName, imageUrl: prizeUrls.get(prizeName.trim().toLowerCase()) ?? null } : null,
    rewards: rewardLabels(rewards, admins, payrollOff),
    myReward: mine && contest.placed_at && mine.place ? rewardWords({ cashCents: Math.round(Number(mine.cash_amount ?? 0) * 100), points: mine.points_awarded, prize: mine.prize }, { showCash: true, payrollOff }) || null : null,
    // Season: the rank comes from season points (weekly places); the number shown is the season total.
    valueLabel: contest.format === 'season' ? `${CONTEST_METRIC_LABELS[contest.metric]} (season total)` : CONTEST_METRIC_LABELS[contest.metric],
    weeks: ((kids ?? []) as Array<Pick<ContestRow, 'id' | 'name' | 'starts_at' | 'ends_at' | 'status'>>).map((k) => ({ id: k.id, name: k.name, startsAt: k.starts_at, endsAt: k.ends_at, phase: phaseOf(k, now), winners: (weekWinners.get(k.id) ?? []).map((id) => ({ name: comp.names.get(id) ?? 'Unknown', photoUrl: photos.get(id) ?? null })) })),
    parent,
    canCancel: contest.status === 'open' && !contest.parent_id && (admins || (contest.created_by === viewer.id && now.getTime() < Date.parse(contest.ends_at))),
    asOf: now.toISOString(),
    latest: live.gain,
    timeZone: await loadOrgTimeZone(admin, orgId),
  }
}

/** Who placed first in each settled week. A failed read leaves the weeks without faces. */
async function winnersOfWeeks(admin: SupabaseClient, orgId: string, weekIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  try {
    for (const e of await loadEntrants(admin, orgId, weekIds)) if (e.place === 1) out.set(e.contest_id, [...(out.get(e.contest_id) ?? []), e.user_id])
  } catch (e) {
    console.error('[sisu] week winners not read:', e)
  }
  return out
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

export type ContestListItem = { id: string; name: string; formatLabel: string; metricLabel: string; startsAt: string; endsAt: string; phase: ContestBoard['phase']; entered: boolean; entrants: number; leader?: { userId?: string; name: string; value: number; photoUrl?: string | null } | null; /** What the leader's number counts. */ metric?: RankMetric; prize?: string | null; banner?: BannerKey; prizeImageUrl?: string | null }

/** Contests running, coming up, or settled in the last 14 days (weeks of a season are shown on the season's page). */
export async function listContests(admin: SupabaseClient, orgId: string, viewerId: string, now = new Date()): Promise<ContestListItem[]> {
  const db = orgDb(admin, orgId)
  const since = new Date(now.getTime() - 14 * 86_400_000).toISOString()
  const { data, error } = await db.from('sisu_contests').select(CONTEST_COLS).is('parent_id', null).neq('status', 'cancelled').gte('ends_at', since).order('ends_at', { ascending: true }).limit(50)
  if (error) throw new Error(error.message)
  const contests = (data ?? []) as ContestRow[]
  const entrants = await loadEntrants(admin, orgId, contests.map((c) => c.id))
  const leaders = await leadersOf(admin, orgId, contests, entrants, now)
  const [faces, prizeUrls, trade] = await Promise.all([
    loadPersonPhotos(admin, orgId, Array.from(leaders.values()).map((l) => l.userId)),
    prizePhotos(admin, orgId, contests.map((c) => firstPrize(readRewards(c.rewards))).filter(Boolean) as string[]),
    loadOrgProfile(admin, orgId),
  ])
  return contests.map((c) => ({
    metric: c.metric,
    leader: leaders.has(c.id) ? { userId: leaders.get(c.id)!.userId, name: leaders.get(c.id)!.name, value: leaders.get(c.id)!.value, photoUrl: faces.get(leaders.get(c.id)!.userId) ?? null } : null,
    banner: bannerFor(c.format, trade.id, c.starts_at, c.ends_at),
    prizeImageUrl: prizeUrls.get(firstPrize(readRewards(c.rewards))?.trim().toLowerCase() ?? '') ?? null,
    // First place in the board's own words; no dollar amounts on a list everyone sees.
    prize: rewardLabels(readRewards(c.rewards), false).find((r) => r.place === 1)?.label ?? null,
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

/** Who is in front on each started contest: the stored result once placed, else the board's own count. Nobody at 0 leads. */
async function leadersOf(admin: SupabaseClient, orgId: string, contests: ContestRow[], entrants: EntrantRow[], now: Date): Promise<Map<string, { userId: string; name: string; value: number }>> {
  const started = contests.filter((c) => c.format !== 'team' && phaseOf(c, now) !== 'upcoming')
  const out = new Map<string, { userId: string; name: string; value: number }>()
  if (!started.length) return out
  const { names } = await loadCompetitors(admin, orgId)
  await Promise.all(
    started.map(async (c) => {
      const mine = entrants.filter((e) => e.contest_id === c.id)
      try {
        const top = c.placed_at
          ? mine.map((e) => ({ userId: e.user_id, rank: e.rank ?? mine.length, value: Number(e.value ?? 0) })).sort((a, b) => a.rank - b.rank)[0]
          : (await awardsFor(admin, c, mine, names, now)).sort((a, b) => a.rank - b.rank)[0]
        const name = top ? names.get(top.userId) : null
        if (top && name && top.value > 0) out.set(c.id, { userId: top.userId, name: name.split(' ')[0], value: top.value })
      } catch (e) {
        console.error('[sisu] list leader failed:', e)
      }
    })
  )
  return out
}

/** What the create form may offer this person: the people they may pick and the teams (admins only). */
export async function contestFormOptions(admin: SupabaseClient, orgId: string, actor: ContestActor) {
  const { people, isCompetitor } = await loadCompetitors(admin, orgId)
  const adminActor = isContestAdmin(actor)
  const { ownTeamOf } = await import('@/lib/sisu-contest-rules')
  const pool = adminActor ? people.map((p) => p.id) : Array.from(ownTeamOf(people, actor.id) ?? [])
  const reps = people.filter((p) => pool.includes(p.id) && isCompetitor(p.id)).map((p) => ({ id: p.id, name: p.full_name || 'Unknown' })).sort((a, b) => a.name.localeCompare(b.name))
  const teams = adminActor
    ? people
        .filter((p) => p.active !== false && ownTeamOf(people, p.id))
        .map((p) => ({ id: p.id, name: `${p.full_name || 'Unknown'}'s team`, members: Array.from(ownTeamOf(people, p.id) ?? []).filter(isCompetitor).length }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : []
  return { canCreate: mayCreateContests(actor), canSetCash: adminActor && (await companyUsesCrmPayroll(admin, orgId)), reps, teams, timeZone: await loadOrgTimeZone(admin, orgId) }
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
export async function settleEndedContests(admin: SupabaseClient, orgId: string, now = new Date(), deadline = Infinity): Promise<SettleSummary> {
  const out: SettleSummary = { settled: 0, waiting: 0, cashDeferred: 0 }
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('sisu_contests').select(CONTEST_COLS).in('status', ['open', 'settling']).lte('ends_at', now.toISOString()).order('ends_at', { ascending: true }).limit(100)
  if (error) return out
  const due = ((data ?? []) as ContestRow[]).sort((a, b) => Date.parse(a.ends_at) - Date.parse(b.ends_at) || (a.parent_id ? 0 : 1) - (b.parent_id ? 0 : 1))
  if (!due.length) return out
  const comp = await loadCompetitors(admin, orgId)
  for (const c of due) {
    if (Date.now() > deadline) break // out of time: the next hour carries on
    const r = await settleContest(admin, c, comp.names, now, deadline)
    if (r === 'settled') out.settled += 1
    else if (r === 'waiting') out.waiting += 1
    else if (typeof r === 'number') out.cashDeferred += r
  }
  return out
}

/** One contest. Returns 'settled', 'waiting' (season with an open week / claimed elsewhere) or the deferred cash count. */
export async function settleContest(admin: SupabaseClient, contest: ContestRow, names: Map<string, string>, now: Date, deadline = Infinity): Promise<'settled' | 'waiting' | number> {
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
      const weeks = await loadSeasonWeeks(admin, mine.org_id, mine.id)
      if (weeks.some((k) => k.status !== 'settled' && k.status !== 'cancelled')) {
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
      mine.placed_at = nowIso // from here a failure releases to `settling`: a placed contest never opens again
      entrants = await loadEntrants(admin, mine.org_id, [mine.id])
    }
    // Results messages: once per entrant (a conditional flip on `result_notified_at`), so a run that stops part-way
    // (time budget, crash) is finished by the next one and nobody hears twice.
    await notifyResults(admin, mine, entrants, deadline)
    // 3. Awards (idempotent by source key).
    await writeContestPoints(admin, mine, entrants)
    const cash = await placeContestCash(admin, mine, entrants, now)
    // 4. Done. A line that could not go on a pay week yet never holds the contest in the settle queue (review M3): it
    // settles as "cash waiting", the owner sees it on Today, and `retryWaitingCash` places it once a week is open.
    const { data: done } = await db
      .from('sisu_contests')
      .update({ status: 'settled', settled_at: nowIso, settle_claimed_at: null, cash_waiting_at: cash.deferred > 0 ? nowIso : null })
      .eq('id', mine.id)
      .eq('status', 'settling')
      .eq('settle_claimed_at', nowIso)
      .select('id')
    if (!(done?.length ?? 0)) return 'waiting'
    return cash.deferred > 0 ? cash.deferred : 'settled'
  } catch (e) {
    if (!(e instanceof OutOfTime)) console.error('[sisu] contest settle failed:', mine.id, e)
    await release(mine.placed_at ? 'settling' : 'open').catch(() => undefined)
    return 'waiting'
  }
}

async function notifyResults(admin: SupabaseClient, contest: ContestRow, entrants: EntrantRow[], deadline: number) {
  if (contest.parent_id) return // a season week: the season's own result is the message
  const db = orgDb(admin, contest.org_id)
  const payrollOff = !(await loadOrgFeatures(admin, contest.org_id)).payroll
  for (const e of entrants) {
    if (e.result_notified_at) continue
    checkBudget(deadline)
    const { data: mine } = await db.from('sisu_contest_entrants').update({ result_notified_at: new Date().toISOString() }).eq('id', e.id).is('result_notified_at', null).select('id')
    if (!(mine?.length ?? 0)) continue
    const reward = rewardWords({ cashCents: Math.round(Number(e.cash_amount ?? 0) * 100), points: e.points_awarded, prize: e.prize }, { showCash: true, payrollOff })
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

/** A contest's cash lines, only for a company that runs payroll here (else nothing is placed and no week is made). */
async function placeContestCash(admin: SupabaseClient, contest: ContestRow, entrants: EntrantRow[], now: Date) {
  const lines = contestCashLines(contest, entrants)
  if (!lines.length) return { proposed: 0, existing: 0, deferred: 0 }
  if (!(await companyUsesCrmPayroll(admin, contest.org_id, now))) return { proposed: 0, existing: 0, deferred: lines.length }
  return placeSisuCash(admin, contest.org_id, lines, now)
}

/** Settled contests whose cash is waiting: place it (once ever, by source key) and clear the flag when nothing is left. */
export async function retryWaitingCash(admin: SupabaseClient, orgId: string, now = new Date()): Promise<number> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('sisu_contests').select(CONTEST_COLS).eq('status', 'settled').not('cash_waiting_at', 'is', null).order('cash_waiting_at', { ascending: true }).limit(50)
  if (error || !(data ?? []).length) return 0
  let cleared = 0
  for (const c of data as ContestRow[]) {
    const r = await placeContestCash(admin, c, await loadEntrants(admin, orgId, [c.id]), now)
    if (r.deferred > 0) continue
    const { data: done } = await db.from('sisu_contests').update({ cash_waiting_at: null }).eq('id', c.id).eq('cash_waiting_at', c.cash_waiting_at).select('id')
    cleared += done?.length ?? 0
  }
  return cleared
}

/** Cash wins → pending payroll lines through THE placement path (crew incentives' `placeLines`). An owner approves each. */
export async function placeSisuCash(admin: SupabaseClient, orgId: string, lines: PlaceableLine[], now: Date) {
  if (!lines.length) return { proposed: 0, existing: 0, deferred: 0 }
  const schedule = await loadPayWeekSchedule(admin, orgId)
  const r = await placeLines(admin, orgId, lines, schedule, now)
  return { proposed: r.proposed, existing: r.existing, deferred: r.deferred }
}

/**
 * Qualified CASH heats → pending payroll lines. Only wins marked `cash_on_payroll` when they qualified (migration applied
 * and the company running payroll here, decided in lib/sisu-heats.ts): never a win that might already have been paid by
 * hand. Completed heats, once ever per (heat, person). No time window (re-review L-b): a marked win is retried every hour
 * until a line takes it, so none can age out unpaid; the set is small (marked wins only). Reads are paged.
 */
export async function placeHeatCash(admin: SupabaseClient, orgId: string, now = new Date()) {
  const db = orgDb(admin, orgId)
  type WinRow = { id: string; spiff_program_id: string; user_id: string; payout_amount: number | string | null }
  const wins: WinRow[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('spiff_achievements').select('id, spiff_program_id, user_id, payout_amount').eq('qualified', true).eq('cash_on_payroll', true).order('id', { ascending: true }).range(from, from + 999)
    if (error) return { proposed: 0, existing: 0, deferred: 0 }
    wins.push(...((data ?? []) as WinRow[]))
    if ((data ?? []).length < 1000) break
  }
  if (!wins.length) return { proposed: 0, existing: 0, deferred: 0 }
  const heatIds = Array.from(new Set(wins.map((w) => w.spiff_program_id)))
  const byId = new Map<string, { id: string; name: string; ends_at: string }>()
  for (let i = 0; i < heatIds.length; i += 100) {
    const { data, error } = await db.from('spiff_programs').select('id, name, ends_at').eq('status', 'completed').eq('reward_type', 'cash').in('id', heatIds.slice(i, i + 100))
    if (error) return { proposed: 0, existing: 0, deferred: 0 }
    for (const h of (data ?? []) as Array<{ id: string; name: string; ends_at: string }>) byId.set(h.id, h)
  }
  const lines: PlaceableLine[] = wins
    .filter((w) => byId.has(w.spiff_program_id) && Number(w.payout_amount ?? 0) > 0)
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
    // An id is a deal (agreements) or a soft wash APPROVAL (`rpt_sales.contract_id` of a soft wash row; saleOpportunityIds).
    const [live, liveSoftWash, projects] = await Promise.all([
      db.from('rpt_sales').select('opportunity_id').in('opportunity_id', chunk),
      db.from('rpt_sales').select('contract_id').in('contract_id', chunk),
      db.from('projects').select('id, opportunity_id').in('opportunity_id', chunk),
    ])
    if (live.error || liveSoftWash.error || projects.error) return null
    const stillSold = new Set(((live.data ?? []) as Array<{ opportunity_id: string }>).map((r) => r.opportunity_id))
    for (const r of (liveSoftWash.data ?? []) as Array<{ contract_id: string }>) stillSold.add(r.contract_id)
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
export async function runContestHour(admin: SupabaseClient, orgId: string, now = new Date(), deadline = Infinity) {
  const result = { started: 0, settled: 0, waiting: 0, cashDeferred: 0, cashCleared: 0, heatCash: 0, flagged: 0 }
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
  const s = await step('settle', () => settleEndedContests(admin, orgId, now, deadline))
  if (Date.now() > deadline) return result
  if (s) Object.assign(result, { settled: s.settled, waiting: s.waiting, cashDeferred: s.cashDeferred })
  result.cashCleared = (await step('waiting cash', () => retryWaitingCash(admin, orgId, now))) ?? 0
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
  /** Settled contests whose cash is not on a pay week yet (retried every hour). */
  cashWaiting: Array<{ id: string; contest: string }>
}

/** What the owner has to look at: wins whose sale was cancelled (unreviewed) and contest prizes not handed out yet. */
export async function loadOwnerReview(admin: SupabaseClient, orgId: string): Promise<OwnerReview> {
  const db = orgDb(admin, orgId)
  const [flagRes, heatFlagRes, prizeRes, comp, waitingRes] = await Promise.all([
    db.from('sisu_contest_entrants').select('id, user_id, contest_id, place').not('sale_cancelled_at', 'is', null).is('flag_reviewed_at', null).limit(50),
    db.from('spiff_achievements').select('id, user_id, spiff_program_id').not('sale_cancelled_at', 'is', null).is('flag_reviewed_at', null).limit(50),
    db.from('sisu_contest_entrants').select('id, user_id, contest_id, prize').eq('prize_status', 'awarded').limit(100),
    loadCompetitors(admin, orgId),
    db.from('sisu_contests').select('id, name').eq('status', 'settled').not('cash_waiting_at', 'is', null).limit(50),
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
    cashWaiting: ((waitingRes.error ? [] : waitingRes.data ?? []) as Array<{ id: string; name: string }>).map((c) => ({ id: c.id, contest: c.name })),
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
