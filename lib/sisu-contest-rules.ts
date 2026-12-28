/**
 * Sisu contests (Phase 2) — the pure rules: input, who may create, winners and ties, points balance, the prize-store
 * steps, "someone passed you" and season weeks. No database here (lib/sisu-contests-db.ts does the reads and writes),
 * so every rule is unit-tested directly.
 *
 * Owner decisions (Nathan, 2026-12-15/16):
 *  - Formats: blitz (short window, e.g. 4–7pm), rep vs rep (a day or a week), team vs team (manager-chain teams),
 *    season (weekly heats feeding a monthly champion). Alongside the threshold heats, which are unchanged.
 *  - Metrics: doors, contacts, appointments set, appointments sat, sales — the ONE ranking function's counts
 *    (lib/reporting/rankings.ts), never a second definition. No revenue.
 *  - Creators: a sales manager makes small contests for their OWN manager-chain team; multi-team (team vs team, or
 *    anyone outside their team) needs an admin; cash on any contest needs an owner/admin (`mayPutMoneyOnHeat`).
 *  - Rewards: cash (a pending payroll line an owner approves), a prize (awarded → handed out), points (only from
 *    contests: placing). The prize store spends points; the owner approves and hands out; points come off at hand-out.
 *
 * THE TIE RULE (documented; the owner may change it): ties share a place (competition ranking, the board's own
 * `assignRanks`: 1, 1, 3 — so the place after a tie is skipped). Points and a prize go to each tied winner in full; a
 * place's CASH is split evenly between the tied people (team: between the tied teams), so a contest never pays more
 * cash per place than it was set up with. Team vs team: cash is PER MEMBER who counted, so it can cost up to the
 * per-member amount × the team's size (the create form shows that ceiling). Nobody places with a count of 0. Team
 * rewards go to members who counted at least 1.
 * Season: champion = most season points (1st = 3, 2nd = 2, 3rd = 1 per weekly heat); a tie on points goes to the
 * higher season total of the metric; still tied → shared place.
 */
import { addDays } from 'date-fns'
import { fromZonedTime, toZonedTime, formatInTimeZone } from 'date-fns-tz'

import { splitCents } from '@/lib/crew-incentives'
export { teamCashCeiling } from '@/lib/sisu-cash'
import { resolveScopeMembers, type OrgPerson } from '@/lib/dashboard-member-scope'
import { assignRanks, RANK_METRICS, type RankMetric } from '@/lib/reporting/rankings'
import { mayPutMoneyOnHeat } from '@/lib/sisu-heat-input'

// ---------------------------------------------------------------------------------------------------------------------
// Formats, metrics, labels
// ---------------------------------------------------------------------------------------------------------------------

export const CONTEST_FORMATS = ['blitz', 'h2h', 'team', 'season'] as const
export type ContestFormat = (typeof CONTEST_FORMATS)[number]
export const isContestFormat = (v: unknown): v is ContestFormat => typeof v === 'string' && (CONTEST_FORMATS as readonly string[]).includes(v)

export const CONTEST_FORMAT_LABELS: Record<ContestFormat, string> = {
  blitz: 'Blitz',
  h2h: 'Rep vs rep',
  team: 'Team vs team',
  season: 'Season',
}

/** The contest metrics ARE the board's metrics (one list). */
export const CONTEST_METRICS = RANK_METRICS
export const isContestMetric = (v: unknown): v is RankMetric => typeof v === 'string' && (RANK_METRICS as readonly string[]).includes(v)
export const CONTEST_METRIC_LABELS: Record<RankMetric, string> = {
  doors: 'Doors',
  contacts: 'Contacts',
  set: 'Appointments set',
  sat: 'Appointments sat',
  sales: 'Sales',
}

/** Longest window per format (ms). Blitz is "short": one day at most. */
const HOUR = 3_600_000
const DAY = 24 * HOUR
export const FORMAT_MAX_MS: Record<ContestFormat, number> = { blitz: DAY, h2h: 8 * DAY, team: 32 * DAY, season: 63 * DAY }
export const SEASON_MIN_MS = 7 * DAY - 2 * HOUR // a week, allowing for a clock change
export const MAX_ENTRANTS = 200
export const MAX_TEAMS = 6
export const MAX_PLACES = 5
export const MAX_CONTEST_CASH = 10_000
export const MAX_CONTEST_POINTS = 100_000
/** Season points for a weekly heat's places. */
export const SEASON_PLACE_POINTS: Record<number, number> = { 1: 3, 2: 2, 3: 1 }

// ---------------------------------------------------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------------------------------------------------

export type RewardTier = { place: number; cash: number | null; points: number | null; prize: string | null }

export type ContestInput = {
  name: string
  format: ContestFormat
  metric: RankMetric
  startsAt: string
  endsAt: string
  /** h2h: exactly two; blitz / season: chosen people, or none = everyone the creator may include. */
  entrantIds: string[]
  /** team: the managers whose chain teams compete. */
  teamManagerIds: string[]
  rewards: RewardTier[]
}

const LOCAL_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A "YYYY-MM-DDTHH:mm" wall-clock time in the company zone → the instant (the zone database; right on clock-change days). */
export function localToInstant(local: string, timeZone: string): Date | null {
  if (!LOCAL_DT.test(local)) return null
  const [y, mo, d, h, mi] = local.split(/[-T:]/).map(Number)
  // Impossible wall times (Feb 30, 25:00) are refused; a time skipped by the spring clock change is moved by the zone.
  const probe = new Date(Date.UTC(y, mo - 1, d, h, mi))
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d || probe.getUTCHours() !== h || probe.getUTCMinutes() !== mi) return null
  const at = fromZonedTime(`${local}:00`, timeZone)
  return Number.isNaN(at.getTime()) ? null : at
}

/** An instant as the company's wall clock ("YYYY-MM-DDTHH:mm"), for the edit/create form. */
export const instantToLocal = (iso: string, timeZone: string): string => formatInTimeZone(new Date(iso), timeZone, "yyyy-MM-dd'T'HH:mm")

function cleanMoney(v: unknown): number | null | 'bad' {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 0 || n > MAX_CONTEST_CASH) return 'bad'
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return 'bad'
  return n === 0 ? null : Math.round(n * 100) / 100
}

function cleanPoints(v: unknown): number | null | 'bad' {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isInteger(n) || n < 0 || n > MAX_CONTEST_POINTS) return 'bad'
  return n === 0 ? null : n
}

const plainText = (v: unknown, max: number): string =>
  String(v ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, max)

/** The ONE validator for a new contest (web form and the AI connector's prepare). Pure. */
export function cleanContestInput(body: unknown, timeZone: string, now: Date = new Date()): { value: ContestInput } | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const name = plainText(b.name, 80)
  if (!name) return { error: 'Give the contest a name.' }
  if (!isContestFormat(b.format)) return { error: 'Pick a format.' }
  if (!isContestMetric(b.metric)) return { error: 'Pick what counts: doors, contacts, appointments set, appointments sat or sales.' }
  const start = localToInstant(String(b.starts_at ?? ''), timeZone)
  const end = localToInstant(String(b.ends_at ?? ''), timeZone)
  if (!start || !end) return { error: 'Give a start and an end time.' }
  if (end.getTime() <= start.getTime()) return { error: 'The end must be after the start.' }
  if (end.getTime() <= now.getTime()) return { error: 'That window is already over.' }
  const length = end.getTime() - start.getTime()
  if (length > FORMAT_MAX_MS[b.format]) return { error: `${CONTEST_FORMAT_LABELS[b.format]} can run at most ${Math.round(FORMAT_MAX_MS[b.format] / DAY)} day(s).` }
  if (b.format === 'season' && length < SEASON_MIN_MS) return { error: 'A season runs at least one week.' }

  const ids = (v: unknown): string[] | null => {
    if (v === undefined || v === null) return []
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !UUID.test(x))) return null
    return Array.from(new Set(v as string[]))
  }
  const entrantIds = ids(b.entrant_ids)
  const teamManagerIds = ids(b.team_manager_ids)
  if (!entrantIds || !teamManagerIds) return { error: 'Pick people from the list.' }
  if (entrantIds.length > MAX_ENTRANTS) return { error: `At most ${MAX_ENTRANTS} people.` }
  if (b.format === 'h2h' && entrantIds.length !== 2) return { error: 'Rep vs rep needs exactly two people.' }
  if (b.format === 'team' && (teamManagerIds.length < 2 || teamManagerIds.length > MAX_TEAMS)) return { error: `Team vs team needs 2 to ${MAX_TEAMS} teams.` }
  if (b.format !== 'team' && teamManagerIds.length) return { error: 'Teams are only for team vs team.' }
  if (b.format === 'team' && entrantIds.length) return { error: 'Team vs team takes teams, not people.' }

  const rawTiers = Array.isArray(b.rewards) ? b.rewards : []
  if (rawTiers.length > MAX_PLACES) return { error: `Rewards for at most ${MAX_PLACES} places.` }
  const rewards: RewardTier[] = []
  const seen = new Set<number>()
  for (const t of rawTiers as Array<Record<string, unknown>>) {
    const place = Number(t?.place)
    if (!Number.isInteger(place) || place < 1 || place > MAX_PLACES || seen.has(place)) return { error: 'Each reward needs its own place (1st to 5th).' }
    seen.add(place)
    const cash = cleanMoney(t.cash)
    const points = cleanPoints(t.points)
    if (cash === 'bad') return { error: `Cash is whole dollars and cents, up to $${MAX_CONTEST_CASH.toLocaleString('en-US')}.` }
    if (points === 'bad') return { error: `Points are a whole number up to ${MAX_CONTEST_POINTS.toLocaleString('en-US')}.` }
    const prize = plainText(t.prize, 80) || null
    if (cash === null && points === null && prize === null) continue
    rewards.push({ place, cash, points, prize })
  }
  rewards.sort((a, b2) => a.place - b2.place)
  if (b.format === 'h2h' && rewards.some((r) => r.place > 1)) return { error: 'Rep vs rep has one winner: reward 1st place only.' }
  return { value: { name, format: b.format, metric: b.metric, startsAt: start.toISOString(), endsAt: end.toISOString(), entrantIds, teamManagerIds, rewards } }
}

export const hasCash = (rewards: readonly RewardTier[]): boolean => rewards.some((r) => (r.cash ?? 0) > 0)

/** Stored rewards (jsonb) read back tolerantly; a malformed tier is dropped. */
export function readRewards(stored: unknown): RewardTier[] {
  if (!Array.isArray(stored)) return []
  const out: RewardTier[] = []
  for (const t of stored as Array<Record<string, unknown>>) {
    const place = Number(t?.place)
    if (!Number.isInteger(place) || place < 1 || place > MAX_PLACES) continue
    const cash = cleanMoney(t.cash)
    const points = cleanPoints(t.points)
    out.push({ place, cash: cash === 'bad' ? null : cash, points: points === 'bad' ? null : points, prize: typeof t.prize === 'string' && t.prize ? t.prize.slice(0, 80) : null })
  }
  return out.sort((a, b) => a.place - b.place)
}

// ---------------------------------------------------------------------------------------------------------------------
// Who may create — ONE decision, enforced on the server
// ---------------------------------------------------------------------------------------------------------------------

/** Roles that may create contests for their own manager-chain team. */
export const CONTEST_MANAGER_ROLES = new Set(['sales_manager', 'setter_manager', 'regional_manager', 'regional_setter_manager', 'manager'])

export type ContestActor = { id: string; role: string | null; is_super_admin?: boolean | null; active?: boolean | null }

/** Owner / admin (the same people who may put money on a heat). */
export const isContestAdmin = (actor: ContestActor): boolean => mayPutMoneyOnHeat(actor)

/** May this person open the create form at all (the form hides what the route would refuse)? */
export const mayCreateContests = (actor: ContestActor): boolean => isContestAdmin(actor) || CONTEST_MANAGER_ROLES.has(String(actor.role ?? '').toLowerCase().trim())

/** The people in a manager's own chain team, or null when they manage nobody (not a team of their own). */
export function ownTeamOf(people: OrgPerson[], managerId: string): Set<string> | null {
  const r = resolveScopeMembers(people, managerId, 'team')
  return r.rootId === managerId && r.memberIds.size > 1 ? new Set(r.memberIds) : null
}

export type CreateDecision = { ok: true } | { ok: false; error: string }

/**
 * THE creator rule. `entrantIds` are the resolved people (after "everyone" is expanded); `teamManagerIds` the teams.
 *  - owner / admin: anything;
 *  - a manager: their own chain team only, never team vs team, never cash;
 *  - anyone else: no.
 */
export function decideContestCreate(actor: ContestActor, people: OrgPerson[], c: { format: ContestFormat; entrantIds: readonly string[]; teamManagerIds: readonly string[]; rewards: readonly RewardTier[] }): CreateDecision {
  if (actor.active === false) return { ok: false, error: 'Your account is not active.' }
  const admin = isContestAdmin(actor)
  if (hasCash(c.rewards) && !admin) return { ok: false, error: 'Only an owner or admin can put cash on a contest.' }
  if (admin) return { ok: true }
  if (!CONTEST_MANAGER_ROLES.has(String(actor.role ?? '').toLowerCase().trim())) return { ok: false, error: 'Only managers and admins create contests.' }
  if (c.format === 'team') return { ok: false, error: 'Team vs team spans more than one team: an admin creates it.' }
  const team = ownTeamOf(people, actor.id)
  if (!team) return { ok: false, error: 'You can create contests for your own team, and nobody reports to you yet.' }
  if (c.entrantIds.length === 0) return { ok: false, error: 'Nobody on your team can enter.' }
  if (c.entrantIds.some((id) => !team.has(id))) return { ok: false, error: 'Someone you picked is not on your team. Contests across teams need an admin.' }
  return { ok: true }
}

/**
 * Who enters (frozen at creation). Only `isCompetitor` people (active, on a Sisu board) of THIS company.
 *  - picked people: each must be a competitor;
 *  - nobody picked (blitz / season): an admin's = every competitor; a manager's = the competitors on their own team;
 *  - team vs team: each manager's chain team; a person in two picked teams (one team inside another) is refused.
 */
export function resolveEntrants(
  people: OrgPerson[],
  actor: ContestActor,
  input: Pick<ContestInput, 'format' | 'entrantIds' | 'teamManagerIds'>,
  isCompetitor: (id: string) => boolean
): { entrants: Array<{ userId: string; teamManagerId: string | null }> } | { error: string } {
  const inCompany = new Set(people.map((p) => p.id))
  if (input.format === 'team') {
    const owner = new Map<string, string>()
    for (const mgr of input.teamManagerIds) {
      if (!inCompany.has(mgr)) return { error: 'Pick teams from the list.' }
      const team = ownTeamOf(people, mgr)
      if (!team) return { error: 'One of those managers has nobody reporting to them.' }
      for (const id of Array.from(team)) {
        if (!isCompetitor(id)) continue
        if (owner.has(id)) return { error: 'Two of those teams overlap (one sits inside the other). Pick teams side by side.' }
        owner.set(id, mgr)
      }
    }
    const counts = new Set(owner.values())
    if (counts.size < input.teamManagerIds.length) return { error: 'Every team needs at least one rep who can compete.' }
    return { entrants: Array.from(owner.entries()).map(([userId, teamManagerId]) => ({ userId, teamManagerId })) }
  }
  if (input.entrantIds.length) {
    if (input.entrantIds.some((id) => !inCompany.has(id) || !isCompetitor(id))) return { error: 'Pick active reps from the list.' }
    return { entrants: input.entrantIds.map((userId) => ({ userId, teamManagerId: null })) }
  }
  const pool = isContestAdmin(actor) ? people.map((p) => p.id) : Array.from(ownTeamOf(people, actor.id) ?? [])
  const entrants = pool.filter(isCompetitor).map((userId) => ({ userId, teamManagerId: null }))
  if (!entrants.length) return { error: 'Nobody can enter this contest.' }
  return { entrants }
}

// ---------------------------------------------------------------------------------------------------------------------
// Winners and places
// ---------------------------------------------------------------------------------------------------------------------

export type Standing = { userId: string; name: string; value: number; teamManagerId?: string | null; saleIds?: readonly string[] }

export type Award = {
  userId: string
  value: number
  /** Live / final board rank (everyone has one). */
  rank: number
  /** A reward place (null = no reward: a count of 0, or below the rewarded places). */
  place: number | null
  points: number
  cashCents: number
  prize: string | null
  countedSaleIds: string[]
}

const tierFor = (rewards: readonly RewardTier[], place: number) => rewards.find((r) => r.place === place) ?? null

/** Blitz, rep vs rep and each weekly heat of a season. */
export function placeIndividual(standings: readonly Standing[], rewards: readonly RewardTier[], opts: { keepSales?: boolean } = {}): Award[] {
  const ranked = assignRanks(standings.map((s) => ({ ...s, full_name: s.name, value: s.value })))
  const tiedCount = new Map<number, string[]>()
  for (const r of ranked) if (r.value > 0) tiedCount.set(r.rank, [...(tiedCount.get(r.rank) ?? []), r.userId])
  return ranked.map((r) => {
    const tier = r.value > 0 ? tierFor(rewards, r.rank) : null
    const cash = tier?.cash ? splitCents(Math.round(tier.cash * 100), tiedCount.get(r.rank) ?? [r.userId], 'even').get(r.userId) ?? 0 : 0
    return {
      userId: r.userId,
      value: r.value,
      rank: r.rank,
      place: tier ? r.rank : null,
      points: tier?.points ?? 0,
      cashCents: cash,
      prize: tier?.prize ?? null,
      countedSaleIds: tier && opts.keepSales ? [...(r.saleIds ?? [])] : [],
    }
  })
}

export type TeamStanding = { teamManagerId: string; name: string; value: number; rank: number; members: number }

/** Team totals (sum of members' counts), ranked with the same tie rule. */
export function rankTeams(standings: readonly Standing[], teamNames: ReadonlyMap<string, string>): TeamStanding[] {
  const totals = new Map<string, { value: number; members: number }>()
  for (const s of standings) {
    if (!s.teamManagerId) continue
    const t = totals.get(s.teamManagerId) ?? { value: 0, members: 0 }
    totals.set(s.teamManagerId, { value: t.value + s.value, members: t.members + 1 })
  }
  return assignRanks(Array.from(totals.entries()).map(([id, t]) => ({ teamManagerId: id, full_name: teamNames.get(id) ?? 'Team', name: teamNames.get(id) ?? 'Team', value: t.value, members: t.members }))).map((t) => ({
    teamManagerId: t.teamManagerId,
    name: t.name,
    value: t.value,
    rank: t.rank,
    members: t.members,
  }))
}

/**
 * Team vs team: a placed team's members who counted at least 1 get the place. Team cash is PER MEMBER who counted (the
 * form shows the most it can cost); when teams tie, the place's per-member amount is split between the tied teams the way
 * `splitCents` splits (whole cents, the extra cent to the lowest team id; nothing lost).
 */
export function placeTeams(standings: readonly Standing[], rewards: readonly RewardTier[], teamNames: ReadonlyMap<string, string>, opts: { keepSales?: boolean } = {}): Award[] {
  const teams = rankTeams(standings, teamNames)
  const byTeam = new Map(teams.map((t) => [t.teamManagerId, t]))
  const tiedTeams = new Map<number, string[]>()
  for (const t of teams) if (t.value > 0) tiedTeams.set(t.rank, [...(tiedTeams.get(t.rank) ?? []), t.teamManagerId])
  return standings.map((s) => {
    const team = s.teamManagerId ? byTeam.get(s.teamManagerId) : undefined
    const tier = team && team.value > 0 && s.value > 0 ? tierFor(rewards, team.rank) : null
    const cash = tier?.cash ? splitCents(Math.round(tier.cash * 100), tiedTeams.get(team!.rank) ?? [team!.teamManagerId], 'even').get(team!.teamManagerId) ?? 0 : 0
    return {
      userId: s.userId,
      value: s.value,
      rank: team?.rank ?? teams.length + 1,
      place: tier ? team!.rank : null,
      points: tier?.points ?? 0,
      cashCents: cash,
      prize: tier?.prize ?? null,
      countedSaleIds: tier && opts.keepSales ? [...(s.saleIds ?? [])] : [],
    }
  })
}


/** Season points a person earned from their weekly heats' places. */
export const seasonPointsFor = (weeklyPlaces: ReadonlyArray<number | null>): number => weeklyPlaces.reduce<number>((sum, p) => sum + (p ? SEASON_PLACE_POINTS[p] ?? 0 : 0), 0)

/** Season: most season points; a tie on points goes to the higher season total; then shared. */
export function placeSeason(rows: ReadonlyArray<{ userId: string; name: string; seasonPoints: number; total: number; saleIds?: readonly string[] }>, rewards: readonly RewardTier[], opts: { keepSales?: boolean } = {}): Award[] {
  // One ranking key, so the board's tie rule (assignRanks) applies: points first, the season total breaks a points tie.
  const key = (r: { seasonPoints: number; total: number }) => (r.seasonPoints > 0 ? r.seasonPoints * 1_000_000 + Math.min(Math.max(r.total, 0), 999_999) : 0)
  return placeIndividual(
    rows.map((r) => ({ userId: r.userId, name: r.name, value: key(r), saleIds: r.saleIds })),
    rewards,
    opts
  ).map((a) => ({ ...a, value: rows.find((r) => r.userId === a.userId)?.total ?? 0 }))
}

// ---------------------------------------------------------------------------------------------------------------------
// Season weeks (company zone; a week is 7 local days, so a clock change never shifts the boundary off midnight)
// ---------------------------------------------------------------------------------------------------------------------

export function seasonWeeks(startIso: string, endIso: string, timeZone: string): Array<{ startsAt: string; endsAt: string }> {
  const end = new Date(endIso).getTime()
  const out: Array<{ startsAt: string; endsAt: string }> = []
  let localStart = toZonedTime(new Date(startIso), timeZone)
  for (let i = 0; i < 10; i++) {
    const s = fromZonedTime(localStart, timeZone).getTime()
    if (s >= end) break
    const nextLocal = addDays(localStart, 7)
    const e = Math.min(fromZonedTime(nextLocal, timeZone).getTime(), end)
    out.push({ startsAt: new Date(s).toISOString(), endsAt: new Date(e).toISOString() })
    localStart = nextLocal
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------------
// Points ledger and the prize store
// ---------------------------------------------------------------------------------------------------------------------

/** Balance = the ledger's sum (append-only rows). Held = points on requests not yet handed out (so they can't be spent twice). */
export function pointsSummary(ledger: ReadonlyArray<{ delta: number | string }>, openRequests: ReadonlyArray<{ points: number | string; status: string }>): { balance: number; held: number; available: number } {
  const balance = ledger.reduce((s, r) => s + (Number(r.delta) || 0), 0)
  const held = openRequests.filter((r) => r.status === 'requested' || r.status === 'approved').reduce((s, r) => s + (Number(r.points) || 0), 0)
  return { balance, held, available: balance - held }
}

export const REDEMPTION_STATUSES = ['requested', 'approved', 'handed_out', 'declined', 'cancelled'] as const
export type RedemptionStatus = (typeof REDEMPTION_STATUSES)[number]
export type RedemptionAction = 'approve' | 'decline' | 'hand_out' | 'cancel'

/**
 * The prize-store steps: requested → approved → handed_out (points come off here, once); requested / approved →
 * declined (owner); requested → cancelled (the rep). Anything else is refused. Pure.
 */
export function nextRedemptionStatus(current: string, action: RedemptionAction): RedemptionStatus | null {
  if (action === 'approve') return current === 'requested' ? 'approved' : null
  if (action === 'decline') return current === 'requested' || current === 'approved' ? 'declined' : null
  if (action === 'hand_out') return current === 'approved' ? 'handed_out' : null
  if (action === 'cancel') return current === 'requested' ? 'cancelled' : null
  return null
}

/**
 * Where a new request starts. Today the owner approves every request; `orgs.settings.sisu.storeAutoApprove = true`
 * (the later, more automatic step) starts it approved — hand-out (and the points coming off) is still the owner's.
 */
export function initialRedemptionStatus(sisuSettings: unknown): RedemptionStatus {
  const s = (sisuSettings && typeof sisuSettings === 'object' ? sisuSettings : {}) as { storeAutoApprove?: unknown }
  return s.storeAutoApprove === true ? 'approved' : 'requested'
}

// ---------------------------------------------------------------------------------------------------------------------
// "Someone passed you"
// ---------------------------------------------------------------------------------------------------------------------

/** One "passed you" per person per contest at most this often. */
export const PASSED_ALERT_GAP_MS = 30 * 60_000

/**
 * Who was passed since the last look: someone who stood BELOW you now stands ABOVE you, and you dropped. Only people
 * with a previous rank; the passer named is the one now closest above. Rate-limited per person (`lastAlertAt`).
 */
export function passedAlerts(
  previous: ReadonlyMap<string, number | null>,
  next: ReadonlyArray<{ userId: string; name: string; rank: number; value: number }>,
  lastAlertAt: ReadonlyMap<string, string | null>,
  now: Date,
  gapMs: number = PASSED_ALERT_GAP_MS
): Array<{ userId: string; passerName: string }> {
  const out: Array<{ userId: string; passerName: string }> = []
  for (const me of next) {
    const before = previous.get(me.userId)
    if (before == null || me.rank <= before) continue
    const passers = next.filter((o) => o.userId !== me.userId && o.value > me.value && o.rank < me.rank && (previous.get(o.userId) ?? Infinity) > before)
    if (!passers.length) continue
    const last = lastAlertAt.get(me.userId)
    if (last && now.getTime() - Date.parse(last) < gapMs) continue
    const closest = passers.sort((a, b) => b.rank - a.rank)[0]
    out.push({ userId: me.userId, passerName: closest.name })
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------------
// Keys (once ever) and words
// ---------------------------------------------------------------------------------------------------------------------

export const contestCashKey = (contestId: string, userId: string) => `sisu:contest:${contestId}:${userId}`
export const heatCashKey = (heatId: string, userId: string) => `sisu:heat:${heatId}:${userId}`
export const contestPointsKey = (contestId: string, userId: string) => `contest:${contestId}:${userId}`
export const redemptionPointsKey = (redemptionId: string) => `redemption:${redemptionId}`

export const ordinal = (n: number): string => {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`
}

/** Said instead of a cash amount when payroll is off for the company: nobody there can approve cash, so no screen or message may promise it. */
export const CASH_ASK_OFFICE = 'Cash: ask the office'

/** The person's own reward in words ("$50 pending payroll approval · 100 points · Yeti cup"). Cash only for the person themself. */
export function rewardWords(a: { cashCents?: number | null; points?: number | null; prize?: string | null }, opts: { showCash: boolean; payrollOff?: boolean }): string {
  const parts: string[] = []
  if (opts.showCash && (a.cashCents ?? 0) > 0) parts.push(opts.payrollOff ? CASH_ASK_OFFICE : `$${((a.cashCents as number) / 100).toFixed(2).replace(/\.00$/, '')} pending payroll approval`)
  if ((a.points ?? 0) > 0) parts.push(`${a.points} points`)
  if (a.prize) parts.push(a.prize)
  return parts.join(' · ')
}
