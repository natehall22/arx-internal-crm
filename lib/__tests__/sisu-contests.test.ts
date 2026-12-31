/**
 * Sisu Phase 2 (contests, points, prize store). Pure rules first (creators, winners and ties, input, DST, points,
 * store steps, "passed you"), then the database side on the in-memory client: settle is idempotent under interleaved
 * runs, cash becomes pending payroll lines once (source_key), points once, the KR-97 flag, the redemption flow, and
 * the fallback before migration 202612160100.
 */
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
jest.mock('@/lib/reporting/period-metrics', () => {
  const actual = jest.requireActual('@/lib/reporting/period-metrics')
  return { ...actual, fetchPeriodMetricRows: jest.fn() }
})

import { sendPushToUserBackground } from '@/lib/push-apns'
import { fetchPeriodMetricRows, type PeriodMetricRows } from '@/lib/reporting/period-metrics'
import { RANK_METRICS, rankReps } from '@/lib/reporting/rankings'
import {
  CONTEST_METRICS,
  cleanContestInput,
  decideContestCreate,
  initialRedemptionStatus,
  localToInstant,
  nextRedemptionStatus,
  passedAlerts,
  PASSED_ALERT_GAP_MS,
  placeIndividual,
  placeSeason,
  placeTeams,
  pointsSummary,
  resolveEntrants,
  seasonWeeks,
  type RewardTier,
} from '@/lib/sisu-contest-rules'
import { contestsAvailable, createContest, flagCancelledSales, placeSisuCash, settleEndedContests, contestCashLines, listContests, loadContestBoard } from '@/lib/sisu-contests-db'
import { actOnRedemption, loadStore, requestRedemption } from '@/lib/sisu-store-db'
import type { OrgPerson } from '@/lib/dashboard-member-scope'
import { createFakeDb, missingRpc } from '@/lib/test-helpers/fake-db'
import { heatWinOwedByHand, teamCashCeiling } from '@/lib/sisu-cash'
import { readPayWeekSchedule, weekCutoffContaining } from '@/lib/payroll-week-schedule'

const ORG = 'org-1'
const TZ = 'America/New_York'
const u = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`
const OWNER = u(1)
const ADMIN = u(2)
const MGR_A = u(3)
const MGR_B = u(4)
const R1 = u(11)
const R2 = u(12)
const R3 = u(13)
const R4 = u(14)
const OPS = u(5)

const person = (id: string, role: string, manager: string | null, name = id.slice(-2)): OrgPerson => ({ id, full_name: `Rep ${name}`, role, manager_user_id: manager, show_in_reports: true, active: true, custom_role_id: null })
const PEOPLE: OrgPerson[] = [
  person(OWNER, 'owner', null, 'Owner'),
  person(ADMIN, 'admin', null, 'Admin'),
  person(OPS, 'operations', null, 'Ops'),
  person(MGR_A, 'sales_manager', OWNER, 'MgrA'),
  person(MGR_B, 'setter_manager', OWNER, 'MgrB'),
  person(R1, 'sales_rep', MGR_A, 'Ana'),
  person(R2, 'sales_rep', MGR_A, 'Ben'),
  person(R3, 'setter', MGR_B, 'Cal'),
  person(R4, 'setter', MGR_B, 'Dee'),
]
const actor = (id: string, role: string, extra: Record<string, unknown> = {}) => ({ id, role, ...extra })
const cash: RewardTier[] = [{ place: 1, cash: 50, points: null, prize: null }]
const pts: RewardTier[] = [{ place: 1, cash: null, points: 100, prize: 'Yeti cup' }]

describe('creator rules (THE one decision)', () => {
  const blitz = (entrantIds: string[], rewards = pts) => ({ format: 'blitz' as const, entrantIds, teamManagerIds: [], rewards })
  it('owner and admin may create anything, cash included', () => {
    expect(decideContestCreate(actor(OWNER, 'owner'), PEOPLE, blitz([R1, R3], cash)).ok).toBe(true)
    expect(decideContestCreate(actor(ADMIN, 'admin'), PEOPLE, { format: 'team', entrantIds: [R1, R3], teamManagerIds: [MGR_A, MGR_B], rewards: cash }).ok).toBe(true)
    expect(decideContestCreate(actor(OPS, 'operations', { is_super_admin: true }), PEOPLE, blitz([R1], cash)).ok).toBe(true)
  })
  it('a sales manager: own team only, never cash, never team vs team', () => {
    expect(decideContestCreate(actor(MGR_A, 'sales_manager'), PEOPLE, blitz([R1, R2])).ok).toBe(true)
    expect(decideContestCreate(actor(MGR_A, 'sales_manager'), PEOPLE, blitz([R1, R3]))).toMatchObject({ ok: false, error: expect.stringMatching(/not on your team/) })
    expect(decideContestCreate(actor(MGR_A, 'sales_manager'), PEOPLE, blitz([R1, R2], cash))).toMatchObject({ ok: false, error: expect.stringMatching(/cash/) })
    expect(decideContestCreate(actor(MGR_A, 'sales_manager'), PEOPLE, { format: 'team', entrantIds: [R1], teamManagerIds: [MGR_A, MGR_B], rewards: pts }).ok).toBe(false)
    expect(decideContestCreate(actor(MGR_A, 'sales_manager'), PEOPLE, { format: 'h2h', entrantIds: [R1, R3], teamManagerIds: [], rewards: pts }).ok).toBe(false)
  })
  it('a manager with nobody under them, operations and reps are refused', () => {
    const lone = [...PEOPLE, person(u(30), 'sales_manager', OWNER, 'Lone')]
    expect(decideContestCreate(actor(u(30), 'sales_manager'), lone, blitz([R1])).ok).toBe(false)
    expect(decideContestCreate(actor(OPS, 'operations'), PEOPLE, blitz([R1])).ok).toBe(false)
    expect(decideContestCreate(actor(R1, 'sales_rep'), PEOPLE, blitz([R1, R2])).ok).toBe(false)
    expect(decideContestCreate(actor(R3, 'setter'), PEOPLE, blitz([R3, R4])).ok).toBe(false)
    expect(decideContestCreate(actor(MGR_A, 'sales_manager', { active: false }), PEOPLE, blitz([R1])).ok).toBe(false)
  })
  it('entrants: nobody picked = an admin\'s whole company / a manager\'s own team; team vs team refuses overlapping teams', () => {
    const comp = (id: string) => [R1, R2, R3, R4].includes(id)
    expect(resolveEntrants(PEOPLE, actor(ADMIN, 'admin'), { format: 'blitz', entrantIds: [], teamManagerIds: [] }, comp)).toEqual({ entrants: [R1, R2, R3, R4].map((userId) => ({ userId, teamManagerId: null })) })
    expect(resolveEntrants(PEOPLE, actor(MGR_A, 'sales_manager'), { format: 'blitz', entrantIds: [], teamManagerIds: [] }, comp)).toEqual({ entrants: [R1, R2].map((userId) => ({ userId, teamManagerId: null })) })
    expect(resolveEntrants(PEOPLE, actor(ADMIN, 'admin'), { format: 'team', entrantIds: [], teamManagerIds: [MGR_A, MGR_B] }, comp)).toEqual({ entrants: [{ userId: R1, teamManagerId: MGR_A }, { userId: R2, teamManagerId: MGR_A }, { userId: R3, teamManagerId: MGR_B }, { userId: R4, teamManagerId: MGR_B }] })
    expect(resolveEntrants(PEOPLE, actor(ADMIN, 'admin'), { format: 'team', entrantIds: [], teamManagerIds: [OWNER, MGR_A] }, comp)).toMatchObject({ error: expect.stringMatching(/overlap/) })
    expect(resolveEntrants(PEOPLE, actor(ADMIN, 'admin'), { format: 'h2h', entrantIds: [R1, u(99)], teamManagerIds: [] }, comp)).toMatchObject({ error: expect.any(String) })
    expect(resolveEntrants(PEOPLE, actor(ADMIN, 'admin'), { format: 'h2h', entrantIds: [R1, OPS], teamManagerIds: [] }, comp)).toMatchObject({ error: expect.any(String) })
  })
})

describe('winners and the tie rule', () => {
  const s = (userId: string, value: number, extra: Record<string, unknown> = {}) => ({ userId, name: userId.slice(-2), value, ...extra })
  const three: RewardTier[] = [{ place: 1, cash: 100, points: 300, prize: 'Grill' }, { place: 2, cash: 50, points: 200, prize: null }, { place: 3, cash: 20, points: 100, prize: null }]
  it('blitz: ties share a place (1, 1, 3), points and prizes in full, cash split, place 2 skipped, 0 never places', () => {
    const a = placeIndividual([s(R1, 9), s(R2, 9), s(R3, 4), s(R4, 0)], three)
    const by = new Map(a.map((x) => [x.userId, x]))
    expect([by.get(R1)!.rank, by.get(R2)!.rank, by.get(R3)!.rank]).toEqual([1, 1, 3])
    expect(by.get(R1)).toMatchObject({ place: 1, points: 300, prize: 'Grill', cashCents: 5000 })
    expect(by.get(R2)).toMatchObject({ place: 1, points: 300, prize: 'Grill', cashCents: 5000 })
    expect(by.get(R3)).toMatchObject({ place: 3, points: 100, cashCents: 2000 })
    expect(by.get(R4)).toMatchObject({ place: null, points: 0, cashCents: 0 })
    expect(a.reduce((t, x) => t + x.cashCents, 0)).toBeLessThanOrEqual(17000)
  })
  it('an odd cash split adds up exactly', () => {
    const a = placeIndividual([s(R1, 5), s(R2, 5), s(R3, 5)], [{ place: 1, cash: 100, points: null, prize: null }])
    expect(a.map((x) => x.cashCents).sort()).toEqual([3333, 3333, 3334])
  })
  it('rep vs rep: a win, and a tie is a shared 1st with the cash split', () => {
    expect(placeIndividual([s(R1, 3), s(R2, 7)], cash).find((x) => x.place === 1)?.userId).toBe(R2)
    expect(placeIndividual([s(R1, 4), s(R2, 4)], cash).map((x) => [x.place, x.cashCents])).toEqual([[1, 2500], [1, 2500]])
    expect(placeIndividual([s(R1, 0), s(R2, 0)], cash).every((x) => x.place === null)).toBe(true)
  })
  it('team vs team: team totals decide; members who counted get it (cash per member); tied teams split cash', () => {
    const names = new Map([[MGR_A, 'A'], [MGR_B, 'B']])
    const win = placeTeams([s(R1, 5, { teamManagerId: MGR_A }), s(R2, 0, { teamManagerId: MGR_A }), s(R3, 3, { teamManagerId: MGR_B }), s(R4, 1, { teamManagerId: MGR_B })], cash, names)
    expect(win.find((x) => x.userId === R1)).toMatchObject({ place: 1, cashCents: 5000 })
    expect(win.find((x) => x.userId === R2)).toMatchObject({ place: null, cashCents: 0 }) // counted 0
    expect(win.filter((x) => x.userId === R3 || x.userId === R4).every((x) => x.place === null)).toBe(true)
    const tie = placeTeams([s(R1, 2, { teamManagerId: MGR_A }), s(R3, 2, { teamManagerId: MGR_B })], cash, names)
    expect(tie.map((x) => [x.place, x.cashCents])).toEqual([[1, 2500], [1, 2500]])
    // Tied teams: the per-member amount splits like splitCents (the extra cent to the lowest team id; nothing lost).
    const odd = placeTeams([s(R1, 2, { teamManagerId: MGR_A }), s(R3, 2, { teamManagerId: MGR_B })], [{ place: 1, cash: 1.01, points: null, prize: null }], names)
    expect(odd.map((x) => x.cashCents).sort()).toEqual([50, 51])
    expect(odd.find((x) => x.userId === R1)?.cashCents).toBe(MGR_A < MGR_B ? 51 : 50)
  })
  it('the team cash ceiling is the per-member cash for every place × the biggest picked team', () => {
    expect(teamCashCeiling([{ cash: 50 }, { cash: 20 }, { cash: null }], [3, 5])).toBe(350)
    expect(teamCashCeiling([{ cash: 50 }], [])).toBe(0)
  })
  it('season: most season points; a points tie goes to the higher season total; still tied = shared', () => {
    const a = placeSeason([{ userId: R1, name: 'a', seasonPoints: 6, total: 40 }, { userId: R2, name: 'b', seasonPoints: 6, total: 55 }, { userId: R3, name: 'c', seasonPoints: 0, total: 99 }], three)
    expect(a.find((x) => x.userId === R2)?.place).toBe(1)
    expect(a.find((x) => x.userId === R1)?.place).toBe(2)
    expect(a.find((x) => x.userId === R3)?.place).toBeNull()
    expect(a.find((x) => x.userId === R2)?.value).toBe(55)
    const shared = placeSeason([{ userId: R1, name: 'a', seasonPoints: 3, total: 10 }, { userId: R2, name: 'b', seasonPoints: 3, total: 10 }], three)
    expect(shared.map((x) => x.place)).toEqual([1, 1])
  })
  it('sales behind a placed result are kept (KR-97); none for an unplaced one', () => {
    const a = placeIndividual([s(R1, 2, { saleIds: ['o1', 'o2'] }), s(R2, 1, { saleIds: ['o3'] })], cash, { keepSales: true })
    expect(a.find((x) => x.userId === R1)?.countedSaleIds).toEqual(['o1', 'o2'])
    expect(a.find((x) => x.userId === R2)?.countedSaleIds).toEqual([])
  })
})

describe('input', () => {
  const NOW = new Date('2026-12-16T15:00:00Z')
  const base = { name: 'Blitz', format: 'blitz', metric: 'doors', starts_at: '2026-12-16T16:00', ends_at: '2026-12-16T19:00' }
  it('contest metrics ARE the board metrics (one list)', () => expect(CONTEST_METRICS).toBe(RANK_METRICS))
  it('a 4–7pm blitz in the company zone', () => {
    const r = cleanContestInput(base, TZ, NOW)
    expect(r).toMatchObject({ value: { startsAt: '2026-12-16T21:00:00.000Z', endsAt: '2026-12-17T00:00:00.000Z' } })
  })
  it('refusals: too long, over, wrong people count, cash format, h2h extra places, revenue', () => {
    expect(cleanContestInput({ ...base, ends_at: '2026-12-18T19:00' }, TZ, NOW)).toHaveProperty('error')
    expect(cleanContestInput({ ...base, starts_at: '2026-12-15T16:00', ends_at: '2026-12-15T19:00' }, TZ, NOW)).toHaveProperty('error')
    expect(cleanContestInput({ ...base, format: 'h2h', entrant_ids: [R1] }, TZ, NOW)).toHaveProperty('error')
    expect(cleanContestInput({ ...base, rewards: [{ place: 1, cash: 10.555 }] }, TZ, NOW)).toHaveProperty('error')
    expect(cleanContestInput({ ...base, format: 'h2h', entrant_ids: [R1, R2], rewards: [{ place: 2, points: 5 }] }, TZ, NOW)).toHaveProperty('error')
    expect(cleanContestInput({ ...base, metric: 'revenue' }, TZ, NOW)).toHaveProperty('error')
    expect(cleanContestInput({ ...base, format: 'season', ends_at: '2026-12-20T19:00' }, TZ, NOW)).toHaveProperty('error')
    expect(cleanContestInput({ ...base, starts_at: '2026-02-30T16:00' }, TZ, NOW)).toHaveProperty('error')
  })
  it('the name is plain text', () => {
    expect(cleanContestInput({ ...base, name: '<b>Big</b> week' }, TZ, NOW)).toMatchObject({ value: { name: 'bBig/b week' } })
  })
})

describe('DST windows (company zone)', () => {
  it('a blitz on the March and November clock-change days keeps its wall-clock times', () => {
    expect(localToInstant('2026-03-08T16:00', TZ)?.toISOString()).toBe('2026-03-08T20:00:00.000Z') // EDT
    expect(localToInstant('2026-03-07T16:00', TZ)?.toISOString()).toBe('2026-03-07T21:00:00.000Z') // EST
    expect(localToInstant('2026-11-01T16:00', TZ)?.toISOString()).toBe('2026-11-01T21:00:00.000Z') // EST again
    expect(localToInstant('2026-10-31T16:00', TZ)?.toISOString()).toBe('2026-10-31T20:00:00.000Z')
  })
  it('season weeks start at local midnight across both clock changes', () => {
    for (const [start, end] of [['2026-03-02T00:00', '2026-03-30T00:00'], ['2026-10-26T00:00', '2026-11-23T00:00']]) {
      const weeks = seasonWeeks(localToInstant(start, TZ)!.toISOString(), localToInstant(end, TZ)!.toISOString(), TZ)
      expect(weeks).toHaveLength(4)
      for (const w of weeks) expect(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(w.startsAt))).toBe('00:00')
      expect(weeks[3].endsAt).toBe(localToInstant(end, TZ)!.toISOString())
    }
  })
  it('a season that does not end on a week boundary gets a short last week', () => {
    const w = seasonWeeks('2026-12-01T05:00:00.000Z', '2026-12-31T05:00:00.000Z', TZ)
    expect(w).toHaveLength(5)
    expect(w[4]).toEqual({ startsAt: '2026-12-29T05:00:00.000Z', endsAt: '2026-12-31T05:00:00.000Z' })
  })
})

describe('points ledger and the store steps', () => {
  it('balance = sum of the ledger; held = open requests; available = balance - held', () => {
    expect(pointsSummary([{ delta: 300 }, { delta: '100' }, { delta: -150 }], [{ points: 50, status: 'requested' }, { points: 20, status: 'approved' }, { points: 999, status: 'declined' }, { points: 999, status: 'handed_out' }])).toEqual({ balance: 250, held: 70, available: 180 })
  })
  it('requested → approved → handed_out; decline; the rep cancels only while requested', () => {
    expect(nextRedemptionStatus('requested', 'approve')).toBe('approved')
    expect(nextRedemptionStatus('approved', 'hand_out')).toBe('handed_out')
    expect(nextRedemptionStatus('requested', 'hand_out')).toBeNull()
    expect(nextRedemptionStatus('handed_out', 'decline')).toBeNull()
    expect(nextRedemptionStatus('approved', 'decline')).toBe('declined')
    expect(nextRedemptionStatus('approved', 'cancel')).toBeNull()
    expect(nextRedemptionStatus('handed_out', 'hand_out')).toBeNull()
  })
  it('the approval step is one switch (owner approves today)', () => {
    expect(initialRedemptionStatus(undefined)).toBe('requested')
    expect(initialRedemptionStatus({ storeAutoApprove: 'yes' })).toBe('requested')
    expect(initialRedemptionStatus({ storeAutoApprove: true })).toBe('approved')
  })
})

describe('"someone passed you" and its rate limit', () => {
  const NOW = new Date('2026-12-16T22:00:00Z')
  const prev = new Map<string, number | null>([[R1, 1], [R2, 2], [R3, 3]])
  const next = [{ userId: R2, name: 'Ben', rank: 1, value: 9 }, { userId: R1, name: 'Ana', rank: 2, value: 8 }, { userId: R3, name: 'Cal', rank: 3, value: 2 }]
  it('the one who dropped hears who passed them; nobody else', () => {
    expect(passedAlerts(prev, next, new Map(), NOW)).toEqual([{ userId: R1, passerName: 'Ben' }])
  })
  it('not again within the gap; again after it', () => {
    expect(passedAlerts(prev, next, new Map([[R1, new Date(NOW.getTime() - 60_000).toISOString()]]), NOW)).toEqual([])
    expect(passedAlerts(prev, next, new Map([[R1, new Date(NOW.getTime() - PASSED_ALERT_GAP_MS - 1).toISOString()]]), NOW)).toHaveLength(1)
  })
  it('no previous rank (first look) or a tie (no one strictly ahead) sends nothing', () => {
    expect(passedAlerts(new Map(), next, new Map(), NOW)).toEqual([])
    expect(passedAlerts(prev, [{ userId: R2, name: 'Ben', rank: 1, value: 8 }, { userId: R1, name: 'Ana', rank: 1, value: 8 }], new Map(), NOW)).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// Database side
// ---------------------------------------------------------------------------------------------------------------------

const C1 = 'cccccccc-0000-4000-8000-000000000001'
const END = '2026-12-16T00:00:00.000Z'
const NOW = new Date('2026-12-16T01:05:00.000Z')
const sched = readPayWeekSchedule({}, TZ)

function rows(over: Partial<PeriodMetricRows> = {}): PeriodMetricRows {
  return { doors: [], sets: [], sits: [], sales: [], calendar: [], ...over }
}
const door = (user: string, n: number) => Array.from({ length: n }, (_, i) => ({ user_id: user, disposition: null, at: `2026-12-15T21:0${i % 10}:00.000Z` }))

function world(over: Record<string, Array<Record<string, unknown>>> = {}) {
  let n = 0
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: TZ, settings: {} }],
      users: PEOPLE.map((p) => ({ ...p, org_id: ORG, is_super_admin: p.id === OWNER })),
      custom_roles: [],
      sisu_contests: [{ id: C1, org_id: ORG, created_by: ADMIN, name: 'Monday blitz', format: 'blitz', metric: 'doors', starts_at: '2026-12-15T21:00:00.000Z', ends_at: END, parent_id: null, rewards: [{ place: 1, cash: 50, points: 100, prize: 'Yeti cup' }, { place: 2, cash: null, points: 40, prize: null }], status: 'open', start_alerted_at: END, settle_claimed_at: null, placed_at: null, settled_at: null, refreshed_at: null, created_at: '2026-12-15T12:00:00.000Z' }],
      sisu_contest_entrants: [R1, R2, R3].map((id, i) => ({ id: `e-${i + 1}`, org_id: ORG, contest_id: C1, user_id: id, team_manager_id: null, value: null, rank: null, passed_alert_at: null, place: null, points_awarded: null, cash_amount: null, prize: null, prize_status: null, counted_sale_ids: null, sale_cancelled_at: null, created_at: '2026-12-15T12:00:00.000Z' })),
      sisu_points_ledger: [],
      sisu_prize_redemptions: [],
      sisu_store_items: [],
      sisu_audit_log: [],
      notifications: [],
      payroll_periods: [{ id: 'P0', org_id: ORG, period_label: 'Approved week', cutoff_at: '2026-12-05T05:00:00.000Z', lock_at: '2026-12-05T05:00:00.000Z', scheduled_pay_date: '2026-12-12', status: 'locked', locked_at: '2026-12-06T00:00:00Z', lock_claimed_at: null, created_at: '2026-11-25T00:00:00Z' }, { id: 'P1', org_id: ORG, period_label: 'Week', cutoff_at: weekCutoffContaining(new Date(END), sched).toISOString(), lock_at: weekCutoffContaining(new Date(END), sched).toISOString(), scheduled_pay_date: '2026-12-26', status: 'open', locked_at: null, lock_claimed_at: null, created_at: '2026-12-01T00:00:00Z' }],
      payroll_bonus_lines: [],
      spiff_programs: [],
      spiff_achievements: [],
      ...over,
    },
    {
      unique: {
        payroll_bonus_lines: [{ name: 'payroll_bonus_lines_source_key_uniq', cols: ['org_id', 'source_key'] }],
        sisu_points_ledger: [['org_id', 'source_key']],
      },
      idFactory: () => `bbbbbbbb-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      // Migration 202612230100 (the store functions) not applied: the app's fallback path.
      rpc: missingRpc('sisu_request_prize', 'sisu_deliver_prize'),
    }
  )
}

/** The same database, but a select that `fails(table, columns)` picks answers with an error, as a timeout does. */
function withFailedReads(db: ReturnType<typeof world>, fails: (table: string, cols?: string) => boolean) {
  const inner = db.client as unknown as { from: (t: string) => { select: (c?: string, o?: unknown) => unknown } }
  const failed: any = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => ok({ data: null, error: { message: 'timeout' } }) : () => failed) })
  const from = (t: string) => {
    const q = inner.from(t)
    return { ...q, select: (c?: string, o?: unknown) => (fails(t, c) ? failed : q.select(c, o)) }
  }
  return { ...(db.client as object), from } as never
}

describe('settle (idempotent)', () => {
  beforeEach(() => {
    ;(fetchPeriodMetricRows as jest.Mock).mockResolvedValue(rows({ doors: [...door(R1, 7), ...door(R2, 3), ...door(R3, 3)] }))
  })

  it('places, writes one pending payroll line, one points row each, notifies once — even with two runs interleaved and a third after', async () => {
    const db = world()
    const [a, b] = await Promise.all([settleEndedContests(db.client, ORG, NOW), settleEndedContests(db.client, ORG, NOW)])
    expect(a.settled + b.settled).toBe(1)
    await settleEndedContests(db.client, ORG, new Date(NOW.getTime() + 3_600_000))
    const e = new Map(db.tables.sisu_contest_entrants.map((r) => [r.user_id, r]))
    expect(e.get(R1)).toMatchObject({ place: 1, rank: 1, value: 7, points_awarded: 100, cash_amount: 50, prize: 'Yeti cup', prize_status: 'awarded' })
    expect(e.get(R2)).toMatchObject({ place: 2, rank: 2, points_awarded: 40, cash_amount: null })
    expect(e.get(R3)).toMatchObject({ place: 2, rank: 2, points_awarded: 40 }) // tie for 2nd: both get the points
    expect(db.tables.payroll_bonus_lines).toHaveLength(1)
    expect(db.tables.payroll_bonus_lines[0]).toMatchObject({ user_id: R1, bonus_type: 'sisu_contest', amount: 50, status: 'pending_approval', source_key: `sisu:contest:${C1}:${R1}`, payroll_period_id: 'P1', created_by: null })
    expect(db.tables.sisu_points_ledger.map((r) => [r.user_id, r.delta]).sort()).toEqual([[R1, 100], [R2, 40], [R3, 40]].sort())
    expect(db.tables.notifications).toHaveLength(3)
    expect(db.tables.sisu_contests[0]).toMatchObject({ status: 'settled' })
  })

  it('a contest that is still open is not touched; a cancelled one never pays', async () => {
    const db = world()
    db.tables.sisu_contests[0].ends_at = '2026-12-16T03:00:00.000Z'
    await settleEndedContests(db.client, ORG, NOW)
    expect(db.tables.sisu_contests[0].status).toBe('open')
    db.tables.sisu_contests[0].status = 'cancelled'
    await settleEndedContests(db.client, ORG, new Date('2026-12-17T00:00:00Z'))
    expect(db.tables.payroll_bonus_lines).toHaveLength(0)
    expect(db.tables.sisu_points_ledger).toHaveLength(0)
  })

  it('a refused line (e.g. the bonus-type check before the migration) never holds the settle queue: settled as "cash waiting", placed once a week takes it', async () => {
    const db = world()
    let refuse = true
    const inner = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    const client = {
      from: (t: string) => {
        const q = inner.from(t)
        if (t !== 'payroll_bonus_lines' || !refuse) return q
        return { ...q, insert: () => Promise.resolve({ data: null, error: { code: '23514', message: 'violates check constraint "payroll_bonus_lines_bonus_type_check"' } }) }
      },
    }
    const first = await settleEndedContests(client as never, ORG, NOW)
    expect(first).toMatchObject({ settled: 0, cashDeferred: 1 })
    expect(db.tables.sisu_contests[0]).toMatchObject({ status: 'settled', settle_claimed_at: null, cash_waiting_at: NOW.toISOString() })
    const { loadOwnerReview, runContestHour } = await import('@/lib/sisu-contests-db')
    expect((await loadOwnerReview(client as never, ORG)).cashWaiting).toEqual([{ id: C1, contest: 'Monday blitz' }])
    refuse = false
    ;(fetchPeriodMetricRows as jest.Mock).mockResolvedValue(rows({ doors: door(R3, 9) })) // late activity never moves a placed result
    await runContestHour(client as never, ORG, new Date(NOW.getTime() + 3_600_000))
    expect(db.tables.sisu_contests[0]).toMatchObject({ status: 'settled', cash_waiting_at: null })
    expect(db.tables.payroll_bonus_lines).toHaveLength(1)
    expect(db.tables.payroll_bonus_lines[0]).toMatchObject({ user_id: R1, status: 'pending_approval' })
    expect(db.tables.sisu_points_ledger).toHaveLength(3)
    expect(db.tables.notifications).toHaveLength(3)
  })

  it('contacts: when the company\'s contact list cannot be read nobody is placed; the contest opens again and the next run names the right winner', async () => {
    const db = world({
      orgs: [{ id: ORG, timezone: TZ, settings: { canvass_dispositions: [{ id: 'talked', active: true, counts_as_contact: true }, { id: 'go_back', active: true, counts_as_contact: false }] } }],
    })
    db.tables.sisu_contests[0].metric = 'contacts'
    // Ana talked to three people. By the default list only Ben's "go back" would be a contact, and he would win.
    const met = (user: string, disposition: string, n: number) => door(user, n).map((d) => ({ ...d, disposition }))
    ;(fetchPeriodMetricRows as jest.Mock).mockResolvedValue(rows({ doors: [...met(R1, 'talked', 3), ...met(R2, 'go_back', 1)] }))
    let down = true
    const client = withFailedReads(db, (t, cols) => down && t === 'orgs' && cols === 'settings')
    await expect(rankReps(client, { orgId: ORG, viewer: { id: ADMIN, role: 'admin' }, period: { start: new Date('2026-12-15T21:00:00Z'), end: new Date(END) }, timeZone: TZ, roster: 'competitors', rankBy: 'contacts' })).rejects.toThrow('settings not readable')
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    expect((await settleEndedContests(client, ORG, NOW)).settled).toBe(0)
    expect(log).toHaveBeenCalledWith('[sisu] contest settle failed:', C1, expect.objectContaining({ message: expect.stringContaining('settings not readable') }))
    log.mockRestore()
    expect(db.tables.sisu_contests[0]).toMatchObject({ status: 'open', settle_claimed_at: null, placed_at: null })
    expect(db.tables.sisu_contest_entrants.every((e) => e.place === null)).toBe(true)
    expect([db.tables.payroll_bonus_lines, db.tables.sisu_points_ledger, db.tables.notifications]).toEqual([[], [], []])
    down = false
    expect((await settleEndedContests(client, ORG, new Date(NOW.getTime() + 3_600_000))).settled).toBe(1)
    const e = new Map(db.tables.sisu_contest_entrants.map((r) => [r.user_id, r]))
    expect(e.get(R1)).toMatchObject({ place: 1, value: 3, cash_amount: 50 })
    expect(e.get(R2)).toMatchObject({ value: 0, cash_amount: null })
  })

  it('sat: when the custom roles cannot be read nobody is placed; the next run credits the inside sales person', async () => {
    const db = world({ custom_roles: [{ id: 'cr1', org_id: ORG, name: 'inside_sales', display_name: 'Inside Sales' }] })
    db.tables.sisu_contests[0].metric = 'sat'
    db.tables.users.find((p) => p.id === R2)!.custom_role_id = 'cr1'
    // Ben (inside sales) booked three that sat; Ana ran two. Without his role name Ben counts as a closer: 0, and Ana wins.
    const sat = (setter: string | null, closer: string, n: number) => Array.from({ length: n }, (_, i) => ({ opportunity_id: `${closer}-${i}`, setter_user_id: setter, closer_user_id: closer, at: '2026-12-15T22:00:00.000Z' }))
    ;(fetchPeriodMetricRows as jest.Mock).mockResolvedValue(rows({ sits: [...sat(R2, MGR_A, 3), ...sat(null, R1, 2)] }))
    // Read 1 is the people list (loadCompetitors); read 2 is the ranking's own, inside the settle.
    let n = 0
    const client = withFailedReads(db, (t) => t === 'custom_roles' && ++n === 2)
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    await settleEndedContests(client, ORG, NOW)
    expect(db.tables.sisu_contest_entrants.filter((e) => e.place === 1).map((e) => e.user_id)).toEqual([])
    expect(log).toHaveBeenCalledWith('[sisu] contest settle failed:', C1, expect.objectContaining({ message: expect.stringContaining('custom roles not readable') }))
    log.mockRestore()
    expect(db.tables.sisu_contests[0]).toMatchObject({ status: 'open', settle_claimed_at: null, placed_at: null })
    expect([db.tables.payroll_bonus_lines, db.tables.sisu_points_ledger, db.tables.notifications]).toEqual([[], [], []])
    expect((await settleEndedContests(client, ORG, new Date(NOW.getTime() + 3_600_000))).settled).toBe(1)
    expect(db.tables.payroll_bonus_lines.map((l) => [l.user_id, l.amount])).toEqual([[R2, 50]])
  })

  // Read 1 = "is a week still open?" (settleContest); read 2 = the weeks the points come from (seasonRows).
  it.each([
    { read: 1, week2: 'settling', was: 'settled before week 2 was in, and paid Ben' },
    { read: 2, week2: 'settled', was: 'settled with no winner and paid nobody' },
  ])('season: weeks not readable (read $read; it $was) places nobody; the next run pays the right winner', async ({ read, week2 }) => {
    const db = world()
    const W = ['cccccccc-0000-4000-8000-0000000000a1', 'cccccccc-0000-4000-8000-0000000000a2']
    const [season] = db.tables.sisu_contests
    season.format = 'season'
    const week = (id: string, status: string) => ({ ...season, id, format: 'blitz', parent_id: C1, rewards: [], status, settle_claimed_at: status === 'settling' ? new Date(NOW.getTime() - 60_000).toISOString() : null })
    db.tables.sisu_contests.push(week(W[0], 'settled'), week(W[1], week2))
    const [base] = db.tables.sisu_contest_entrants
    const placed = (id: string, contest: string, user: string, place: number | null) => ({ ...base, id, contest_id: contest, user_id: user, place })
    // Week 1: Ben second. Week 2: Ana first, so Ana wins the season.
    db.tables.sisu_contest_entrants.push(placed('w1', W[0], R2, 2), placed('w2', W[1], R1, week2 === 'settled' ? 1 : null))
    let n = 0
    const client = withFailedReads(db, (t, cols) => t === 'sisu_contests' && cols === 'id, status' && ++n === read)
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    await settleEndedContests(client, ORG, NOW)
    expect({ status: season.status, claim: season.settle_claimed_at, placedAt: season.placed_at, paid: db.tables.payroll_bonus_lines.map((l) => l.user_id) }).toEqual({ status: 'open', claim: null, placedAt: null, paid: [] })
    expect(log).toHaveBeenCalledWith('[sisu] contest settle failed:', C1, expect.objectContaining({ message: expect.stringContaining('season weeks not readable') }))
    log.mockRestore()
    expect([db.tables.sisu_points_ledger, db.tables.notifications]).toEqual([[], []])
    // The other run finishes week 2; an hour later the season settles.
    Object.assign(db.tables.sisu_contests.find((c) => c.id === W[1])!, { status: 'settled', settle_claimed_at: null })
    db.tables.sisu_contest_entrants.find((e) => e.id === 'w2')!.place = 1
    expect((await settleEndedContests(client, ORG, new Date(NOW.getTime() + 3_600_000))).settled).toBe(1)
    expect(db.tables.payroll_bonus_lines.map((l) => [l.user_id, l.amount])).toEqual([[R1, 50]])
  })

  it('a failure after placing keeps the contest settling (never open again); the retry finishes and pays once', async () => {
    const db = world()
    const inner = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    let refuse = true
    const client = { ...(db.client as object), from: (t: string) => (t === 'sisu_points_ledger' && refuse ? { ...inner.from(t), insert: () => Promise.resolve({ data: null, error: { message: 'timeout' } }) } : inner.from(t)) } as never
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    expect((await settleEndedContests(client, ORG, NOW)).settled).toBe(0)
    expect(log).toHaveBeenCalledWith('[sisu] contest settle failed:', C1, expect.objectContaining({ message: 'timeout' }))
    log.mockRestore()
    expect(db.tables.sisu_contests[0]).toMatchObject({ status: 'settling', settle_claimed_at: null, placed_at: NOW.toISOString() })
    expect(db.tables.payroll_bonus_lines).toEqual([])
    refuse = false
    for (const h of [1, 2]) await settleEndedContests(client, ORG, new Date(NOW.getTime() + h * 3_600_000))
    expect(db.tables.sisu_contests[0]).toMatchObject({ status: 'settled', placed_at: NOW.toISOString() })
    expect(db.tables.payroll_bonus_lines.map((l) => [l.user_id, l.amount])).toEqual([[R1, 50]])
    expect(db.tables.sisu_points_ledger).toHaveLength(3)
    expect(db.tables.notifications).toHaveLength(3)
  })

  it('out of time: nothing is half-held (the next run carries on); results messages resume per entrant, never twice', async () => {
    const db = world()
    expect((await settleEndedContests(db.client, ORG, NOW, 0)).settled).toBe(0)
    expect(db.tables.sisu_contests[0]).toMatchObject({ status: 'open', settle_claimed_at: null })
    // A placed contest whose run stopped after one message: the next run sends the other two only.
    db.tables.sisu_contest_entrants[0].result_notified_at = END
    await settleEndedContests(db.client, ORG, NOW)
    expect(db.tables.notifications.map((n) => n.recipient_user_id).sort()).toEqual([R2, R3].sort())
    expect(db.tables.sisu_contest_entrants.every((e) => e.result_notified_at)).toBe(true)
  })

  it('a waiting contest never blocks newer ones in the settle queue', async () => {
    const db = world()
    db.tables.sisu_contests[0] = { ...db.tables.sisu_contests[0], status: 'settled', cash_waiting_at: END, placed_at: END }
    const C2 = 'cccccccc-0000-4000-8000-000000000002'
    db.tables.sisu_contests.push({ ...db.tables.sisu_contests[0], id: C2, status: 'open', cash_waiting_at: null, placed_at: null, name: 'Newer' })
    db.tables.sisu_contest_entrants.push(...[R1, R2].map((id, i) => ({ id: `n-${i}`, org_id: ORG, contest_id: C2, user_id: id, team_manager_id: null, place: null, created_at: END })))
    const r = await settleEndedContests(db.client, ORG, NOW)
    expect(r.settled).toBe(1)
    expect(db.tables.sisu_contests.find((c) => c.id === C2)?.status).toBe('settled')
  })

  it('a company that does not run payroll here: no cash contest, no heat cash placed, and never a payroll week made', async () => {
    const { placeHeatCash, companyUsesCrmPayroll } = await import('@/lib/sisu-contests-db')
    const db = world({ payroll_periods: [], sisu_contests: [], sisu_contest_entrants: [], spiff_programs: [{ id: 'h', org_id: ORG, name: 'H', reward_type: 'cash', status: 'completed', ends_at: '2026-12-16T04:59:59.999Z' }], spiff_achievements: [] })
    expect(await companyUsesCrmPayroll(db.client, ORG, NOW)).toBe(false)
    const body = { name: 'Cash blitz', format: 'blitz', metric: 'doors', starts_at: '2026-12-16T16:00', ends_at: '2026-12-16T19:00', rewards: [{ place: 1, cash: 50 }] }
    expect(await createContest(db.client, ORG, actor(OWNER, 'owner'), body, new Date('2026-12-16T15:00:00Z'))).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/payroll/) })
    const { heatCashOnPayroll } = await import('@/lib/sisu-heats')
    expect(await heatCashOnPayroll(db.client, ORG, [{ reward_type: 'cash' }])).toBe(false) // a win there stays paid by hand
    await placeHeatCash(db.client, ORG, NOW)
    expect(db.tables.payroll_bonus_lines).toHaveLength(0)
    expect(db.tables.payroll_periods).toHaveLength(0)
  })

  it('payroll taken out of the plan after weeks were approved here: no cash offered, placed or promised', async () => {
    const { companyUsesCrmPayroll } = await import('@/lib/sisu-contests-db')
    const { heatCashOnPayroll } = await import('@/lib/sisu-heats')
    const { rewardWords } = await import('@/lib/sisu-contest-rules')
    const db = world()
    expect(await companyUsesCrmPayroll(db.client, ORG, NOW)).toBe(true)
    db.tables.orgs[0] = { ...db.tables.orgs[0], plan_entitlements: { incentives: true, payroll: false } }
    expect(await companyUsesCrmPayroll(db.client, ORG, NOW)).toBe(false)
    expect(await heatCashOnPayroll(db.client, ORG, [{ reward_type: 'cash' }])).toBe(false)
    const body = { name: 'Cash blitz', format: 'blitz', metric: 'doors', starts_at: '2026-12-16T16:00', ends_at: '2026-12-16T19:00', rewards: [{ place: 1, cash: 50 }] }
    expect(await createContest(db.client, ORG, actor(OWNER, 'owner'), body, new Date('2026-12-16T15:00:00Z'))).toMatchObject({ ok: false, status: 400 })
    await settleEndedContests(db.client, ORG, NOW) // made while payroll was on: settles, the cash waits, nobody is told it is on its way
    expect(db.tables.payroll_bonus_lines).toHaveLength(0)
    expect(JSON.stringify(db.tables.notifications ?? [])).not.toMatch(/payroll approval/)
    expect(rewardWords({ cashCents: 5000, points: 10 }, { showCash: true, payrollOff: true })).toBe('Cash: ask the office · 10 points')
  })

  it('cash lines are deduped by source_key (a retry adds nothing)', async () => {
    const db = world()
    const entrants = [{ id: 'e-1', contest_id: C1, user_id: R1, team_manager_id: null, value: 7, rank: 1, passed_alert_at: null, place: 1, points_awarded: 100, cash_amount: 50, prize: null, prize_status: null, counted_sale_ids: null, sale_cancelled_at: null }]
    const lines = contestCashLines({ id: C1, name: 'Monday blitz', ends_at: END }, entrants as never)
    const one = await placeSisuCash(db.client, ORG, lines, NOW)
    const two = await placeSisuCash(db.client, ORG, lines, NOW)
    expect([one.proposed, two.proposed, two.existing]).toEqual([1, 0, 1])
    expect(db.tables.payroll_bonus_lines).toHaveLength(1)
  })
})

describe('KR-97: a counted sale cancelled after the win is flagged, never clawed back', () => {
  it('flags when the sale left rpt_sales or its project job is cancelled; once; a read error flags nothing', async () => {
    const db = world({
      sisu_contest_entrants: [
        { id: 'e-1', org_id: ORG, contest_id: C1, user_id: R1, place: 1, counted_sale_ids: ['opp-1', 'opp-2'], sale_cancelled_at: null, created_at: '2026-12-15T12:00:00.000Z' },
        { id: 'e-2', org_id: ORG, contest_id: C1, user_id: R2, place: 2, counted_sale_ids: ['opp-3'], sale_cancelled_at: null, created_at: '2026-12-15T12:00:00.000Z' },
        { id: 'e-3', org_id: ORG, contest_id: C1, user_id: R3, place: 3, counted_sale_ids: ['opp-4'], sale_cancelled_at: null, created_at: '2026-12-15T12:00:00.000Z' },
      ],
      rpt_sales: [{ org_id: ORG, opportunity_id: 'opp-1' }, { org_id: ORG, opportunity_id: 'opp-3' }, { org_id: ORG, opportunity_id: 'opp-4' }],
      projects: [{ id: 'pr-4', org_id: ORG, opportunity_id: 'opp-4' }],
      production_jobs: [{ id: 'j-4', org_id: ORG, project_id: 'pr-4', status: 'cancelled' }],
      payroll_bonus_lines: [{ id: 'l1', org_id: ORG, user_id: R1, amount: 50, status: 'approved', source_key: `sisu:contest:${C1}:${R1}` }],
    })
    expect(await flagCancelledSales(db.client, ORG, NOW)).toBe(2) // opp-2 voided (gone from rpt_sales), opp-4 job cancelled
    expect(db.tables.sisu_contest_entrants.filter((e) => e.sale_cancelled_at).map((e) => e.id).sort()).toEqual(['e-1', 'e-3'])
    expect(await flagCancelledSales(db.client, ORG, NOW)).toBe(0)
    expect(db.tables.payroll_bonus_lines[0]).toMatchObject({ status: 'approved', amount: 50 }) // nothing clawed back
  })
  it('a failed rpt_sales read flags nothing (absence is not evidence)', async () => {
    const db = world({ sisu_contest_entrants: [{ id: 'e-1', org_id: ORG, contest_id: C1, user_id: R1, counted_sale_ids: ['opp-9'], sale_cancelled_at: null, created_at: '2026-12-15T12:00:00.000Z' }] })
    const client = db.client as unknown as { from: (t: string) => unknown }
    const broken = { from: (t: string) => (t === 'rpt_sales' ? { select: () => ({ eq: () => ({ in: async () => ({ data: null, error: { message: 'boom' } }) }) }) } : client.from(t)) }
    expect(await flagCancelledSales(broken as never, ORG, NOW)).toBe(0)
    expect(db.tables.sisu_contest_entrants[0].sale_cancelled_at).toBeNull()
  })
})

describe('prize store: request, owner approves, handed out takes the points off once', () => {
  const ITEM = 'dddddddd-0000-4000-8000-000000000001'
  const store = () =>
    world({
      sisu_store_items: [{ id: ITEM, org_id: ORG, name: 'Yeti cup', points: 80, active: true }],
      sisu_points_ledger: [{ id: 'l1', org_id: ORG, user_id: R1, delta: 100, reason: '1st', source: 'contest_place', source_key: 'contest:x:r1', created_at: '2026-12-15T00:00:00Z' }],
    })
  it('the full flow, with refusals at every wrong step', async () => {
    ;(sendPushToUserBackground as jest.Mock).mockClear()
    const db = store()
    const req = await requestRedemption(db.client, ORG, actor(R1, 'sales_rep'), ITEM)
    expect(req).toMatchObject({ ok: true, status: 'requested' })
    const id = (req as { id: string }).id
    // 100 - 80 held = 20: a second request can't be covered.
    expect(await requestRedemption(db.client, ORG, actor(R1, 'sales_rep'), ITEM)).toMatchObject({ ok: false, status: 409 })
    // Only the owner approves; an admin who is not an owner cannot.
    expect(await actOnRedemption(db.client, ORG, actor(ADMIN, 'admin'), id, 'approve')).toMatchObject({ ok: false, status: 403 })
    expect(await actOnRedemption(db.client, ORG, actor(R1, 'sales_rep'), id, 'approve')).toMatchObject({ ok: false, status: 403 })
    expect(await actOnRedemption(db.client, ORG, actor(OWNER, 'owner'), id, 'hand_out')).toMatchObject({ ok: false, status: 409 })
    expect(await actOnRedemption(db.client, ORG, actor(OWNER, 'owner'), id, 'approve')).toMatchObject({ ok: true, status: 'approved' })
    expect(db.tables.sisu_points_ledger).toHaveLength(1) // nothing comes off at approval
    // The rep is pushed once, to the Sisu tab, when the owner approves.
    const approvedPushes = (sendPushToUserBackground as jest.Mock).mock.calls.filter((c) => c[3]?.type === 'sisu_prize')
    expect(approvedPushes).toHaveLength(1)
    expect(approvedPushes[0][0]).toBe(R1)
    expect(await actOnRedemption(db.client, ORG, actor(OWNER, 'owner'), id, 'hand_out')).toMatchObject({ ok: true, status: 'handed_out' })
    // A re-tap (the first answer lost) finishes as done without a second deduction.
    expect(await actOnRedemption(db.client, ORG, actor(OWNER, 'owner'), id, 'hand_out')).toMatchObject({ ok: true, status: 'handed_out' })
    db.tables.sisu_points_ledger = db.tables.sisu_points_ledger.filter((r) => r.delta !== -80) // the lost write: the flip happened, the ledger row did not
    expect(await actOnRedemption(db.client, ORG, actor(OWNER, 'owner'), id, 'hand_out')).toMatchObject({ ok: true, status: 'handed_out' })
    expect(await actOnRedemption(db.client, ORG, actor(OWNER, 'owner'), id, 'hand_out')).toMatchObject({ ok: true })
    expect(db.tables.sisu_points_ledger.map((r) => r.delta)).toEqual([100, -80])
    expect(db.tables.sisu_audit_log.map((r) => r.action)).toEqual(['redemption.requested', 'redemption.approve', 'redemption.hand_out'])
    expect(await actOnRedemption(db.client, ORG, actor(OWNER, 'owner'), id, 'decline')).toMatchObject({ ok: false, status: 409 })
    const view = await loadStore(db.client, ORG, actor(R1, 'sales_rep'))
    expect(view).toMatchObject({ available: true, points: { balance: 20, held: 0, available: 20 }, canRunStore: false, queue: [] })
  })
  it('a retry with the same request key returns the same request (no second one, no second hold)', async () => {
    const db = store()
    const a = (await requestRedemption(db.client, ORG, actor(R1, 'sales_rep'), ITEM, 'key-aaaaaaaa-1')) as { id: string }
    const b = (await requestRedemption(db.client, ORG, actor(R1, 'sales_rep'), ITEM, 'key-aaaaaaaa-1')) as { id: string; ok: boolean }
    expect(b).toMatchObject({ ok: true, id: a.id })
    expect(db.tables.sisu_prize_redemptions).toHaveLength(1)
    // A different key is a new tap: refused only because 100 - 80 held cannot cover another.
    expect(await requestRedemption(db.client, ORG, actor(R1, 'sales_rep'), ITEM, 'key-bbbbbbbb-2')).toMatchObject({ ok: false, status: 409 })
    // Someone else's key never returns my request.
    expect(await requestRedemption(db.client, ORG, actor(R2, 'sales_rep'), ITEM, 'key-aaaaaaaa-1')).toMatchObject({ ok: false })
  })
  it('without the request_key column (migration not applied) the insert falls back and still works', async () => {
    const db = store()
    const anyClient = db.client as unknown as { from: (t: string) => unknown }
    const real = anyClient.from.bind(db.client)
    let first = true
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      const q = real(t) as { insert: (r: Record<string, unknown>) => unknown }
      if (t !== 'sisu_prize_redemptions') return q
      const ins = q.insert.bind(q)
      q.insert = (r: Record<string, unknown>) => {
        if ('request_key' in r && first) {
          first = false
          return { select: () => ({ single: async () => ({ data: null, error: { code: '42703', message: 'column "request_key" of relation "sisu_prize_redemptions" does not exist' } }) }) }
        }
        return ins(r)
      }
      return q
    }
    expect(await requestRedemption(db.client, ORG, actor(R1, 'sales_rep'), ITEM, 'key-cccccccc-3')).toMatchObject({ ok: true, status: 'requested' })
    expect(db.tables.sisu_prize_redemptions).toHaveLength(1)
  })
  it('the rep cancels their own request (not someone else\'s); held points come back', async () => {
    const db = store()
    const { id } = (await requestRedemption(db.client, ORG, actor(R1, 'sales_rep'), ITEM)) as { id: string }
    expect(await actOnRedemption(db.client, ORG, actor(R2, 'sales_rep'), id, 'cancel')).toMatchObject({ ok: false, status: 403 })
    expect(await actOnRedemption(db.client, ORG, actor(R1, 'sales_rep'), id, 'cancel')).toMatchObject({ ok: true, status: 'cancelled' })
    expect(((await loadStore(db.client, ORG, actor(R1, 'sales_rep'))) as { points: { available: number } }).points.available).toBe(100)
  })
})

describe('before migration 202612160100: hidden with a clear message, never a 500', () => {
  const missing = { from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: null, error: { code: '42P01', message: 'relation "sisu_contests" does not exist' } }) }) }) }) }
  it('contestsAvailable is false; create answers 409 with the message; the store says so', async () => {
    expect(await contestsAvailable(missing as never, ORG)).toBe(false)
    expect(await createContest(missing as never, ORG, actor(OWNER, 'owner'), {})).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/waiting for the owner/) })
    expect(await loadStore(missing as never, ORG, actor(R1, 'sales_rep'))).toMatchObject({ available: false })
  })
})

describe('create (one function: rules + audit)', () => {
  it('a manager makes a contest for their own team: entrants frozen, audit row; a rep is refused', async () => {
    const db = world({ sisu_contests: [], sisu_contest_entrants: [] })
    const body = { name: 'Team doors', format: 'blitz', metric: 'doors', starts_at: '2026-12-16T16:00', ends_at: '2026-12-16T19:00', rewards: [{ place: 1, points: 50 }] }
    const r = await createContest(db.client, ORG, actor(MGR_A, 'sales_manager'), body, new Date('2026-12-16T15:00:00Z'))
    expect(r).toMatchObject({ ok: true, entrants: 3 }) // MgrA (a closer-lane competitor) + Ana + Ben
    expect(db.tables.sisu_contest_entrants.map((e) => e.user_id).sort()).toEqual([MGR_A, R1, R2].sort())
    expect(db.tables.sisu_audit_log[0]).toMatchObject({ action: 'contest.created', actor_user_id: MGR_A })
    expect(await createContest(db.client, ORG, actor(R1, 'sales_rep'), body, new Date('2026-12-16T15:00:00Z'))).toMatchObject({ ok: false, status: 403 })
    expect(await createContest(db.client, ORG, actor(MGR_A, 'sales_manager'), { ...body, rewards: [{ place: 1, cash: 25 }] }, new Date('2026-12-16T15:00:00Z'))).toMatchObject({ ok: false, status: 403 })
  })
  it('when the custom roles cannot be read no contest is made; before, the inside sales person was left out without a word', async () => {
    const db = world({ sisu_contests: [], sisu_contest_entrants: [], custom_roles: [{ id: 'cr1', org_id: ORG, name: 'inside_sales', display_name: 'Inside Sales' }] })
    Object.assign(db.tables.users.find((p) => p.id === R2)!, { role: 'staff', custom_role_id: 'cr1' }) // on the board only through the custom role
    let down = true
    const client = withFailedReads(db, (t) => down && t === 'custom_roles')
    const create = () => createContest(client, ORG, actor(MGR_A, 'sales_manager'), { name: 'Team doors', format: 'blitz', metric: 'doors', starts_at: '2026-12-16T16:00', ends_at: '2026-12-16T19:00', rewards: [{ place: 1, points: 50 }] }, new Date('2026-12-16T15:00:00Z'))
    const first = await create().catch((e: Error) => e.message)
    expect(first).toMatch(/custom roles not readable/)
    expect([db.tables.sisu_contests, db.tables.sisu_contest_entrants]).toEqual([[], []])
    down = false
    expect(await create()).toMatchObject({ ok: true, entrants: 3 })
    expect(db.tables.sisu_contest_entrants.map((e) => e.user_id).sort()).toEqual([MGR_A, R1, R2].sort())
  })
  it('a season makes its weekly heats with the same entrants', async () => {
    const db = world({ sisu_contests: [], sisu_contest_entrants: [] })
    const r = await createContest(db.client, ORG, actor(ADMIN, 'admin'), { name: 'December', format: 'season', metric: 'sales', starts_at: '2026-12-21T00:00', ends_at: '2027-01-18T00:00', entrant_ids: [R1, R2] }, new Date('2026-12-16T15:00:00Z'))
    expect(r).toMatchObject({ ok: true })
    expect(db.tables.sisu_contests.filter((c) => c.parent_id)).toHaveLength(4)
    expect(db.tables.sisu_contest_entrants).toHaveLength(10)
  })
})

describe('heats: cash wins become pending payroll lines; "a heat is starting" once', () => {
  const H = 'eeeeeeee-0000-4000-8000-000000000001'
  const heat = (over: Record<string, unknown> = {}) => ({ id: H, org_id: ORG, name: 'Ten doors', trigger_metric: 'doors_knocked', threshold: 10, reward_type: 'cash', reward_amount: 40, reward_note: null, eligible_roles: [], starts_at: '2026-12-15T05:00:00.000Z', ends_at: '2026-12-16T04:59:59.999Z', status: 'completed', ...over })
  it('a completed cash heat: one line per winner marked on payroll, once; an unmarked (by-hand) win is never placed', async () => {
    const { placeHeatCash } = await import('@/lib/sisu-contests-db')
    const db = world({
      spiff_programs: [heat()],
      spiff_achievements: [
        { id: 'a1', org_id: ORG, spiff_program_id: H, user_id: R3, qualified: true, qualified_at: '2026-12-16T02:00:00.000Z', payout_amount: 40, cash_on_payroll: true },
        { id: 'a2', org_id: ORG, spiff_program_id: H, user_id: R4, qualified: true, qualified_at: '2026-12-15T20:00:00.000Z', payout_amount: 40, cash_on_payroll: null },
        { id: 'a3', org_id: ORG, spiff_program_id: H, user_id: R1, qualified: false, qualified_at: null, payout_amount: null },
      ],
    })
    await placeHeatCash(db.client, ORG, NOW)
    await placeHeatCash(db.client, ORG, NOW)
    expect(db.tables.payroll_bonus_lines.map((l) => [l.user_id, l.bonus_type, l.amount, l.status, l.source_key])).toEqual([[R3, 'sisu_heat', 40, 'pending_approval', `sisu:heat:${H}:${R3}`]])
  })
  it('a gift-card or still-active heat places nothing', async () => {
    const { placeHeatCash } = await import('@/lib/sisu-contests-db')
    const db = world({ spiff_programs: [heat({ reward_type: 'gift_card' })], spiff_achievements: [{ id: 'a1', org_id: ORG, spiff_program_id: H, user_id: R3, qualified: true, qualified_at: '2026-12-16T02:00:00.000Z', payout_amount: null }] })
    await placeHeatCash(db.client, ORG, NOW)
    db.tables.spiff_programs[0] = heat({ status: 'active' })
    db.tables.spiff_achievements[0].payout_amount = 40
    db.tables.spiff_achievements[0].cash_on_payroll = true
    await placeHeatCash(db.client, ORG, NOW)
    expect(db.tables.payroll_bonus_lines).toHaveLength(0)
  })
  it('"has started" goes once to the people on a Sisu board it is open to', async () => {
    const { alertStartedHeats } = await import('@/lib/sisu-heats')
    const db = world({ spiff_programs: [heat({ status: 'active', ends_at: '2026-12-20T04:59:59.999Z', start_alerted_at: null, eligible_roles: ['setter'] })] })
    const both = await Promise.all([alertStartedHeats(db.client, ORG, NOW), alertStartedHeats(db.client, ORG, NOW)])
    expect(both.reduce((a, b) => a + b, 0)).toBe(2)
    expect(db.tables.notifications.map((n) => n.recipient_user_id).sort()).toEqual([R3, R4].sort())
  })
})

describe('review M2: a payroll win is never shown as payable by hand (the CSV export is retired)', () => {
  const heats: Record<string, { name: string; reward_type: string }> = { h1: { name: 'Cash heat', reward_type: 'cash' }, h2: { name: 'Card heat', reward_type: 'gift_card' } }
  const win = (onPayroll: boolean | null, amount: number | null) => ({ qualified: true, cash_on_payroll: onPayroll, payout_amount: amount })
  it('only an unmarked qualified cash or gift-card win is owed by hand', () => {
    expect(heatWinOwedByHand(win(true, 50), heats.h1)).toBe(false)
    expect(heatWinOwedByHand(win(true, 25), heats.h2)).toBe(false)
    expect(heatWinOwedByHand(win(null, 50), heats.h1)).toBe(true)
    expect(heatWinOwedByHand(win(false, null), heats.h2)).toBe(true)
    expect(heatWinOwedByHand({ ...win(null, 50), qualified: false }, heats.h1)).toBe(false)
  })
  it('the heats admin has no CSV export any more', () => {
    const fs = jest.requireActual('fs') as typeof import('fs')
    const src = fs.readFileSync('app/admin/sisu/incentives/AdminIncentivesClient.tsx', 'utf8')
    expect(src).not.toMatch(/Export CSV|text\/csv|exportCycleCSV/)
  })
})

describe('review M4 / L5: the migration hides money from user-token reads and keeps the ledger append-only', () => {
  const fs = jest.requireActual('fs') as typeof import('fs')
  const sql = fs.readFileSync('supabase/migrations/202612160100_sisu_contests.sql', 'utf8')
  const policy = (name: string) => sql.slice(sql.indexOf(`CREATE POLICY ${name}`), sql.indexOf(';', sql.indexOf(`CREATE POLICY ${name}`)))
  it('contests (cash per place) are readable only by owners / admins; entrants only own row or owners / admins', () => {
    expect(policy('sisu_contests_org_select')).toMatch(/sisu_is_org_admin\(org_id\)/)
    expect(policy('sisu_contest_entrants_select')).toMatch(/user_id = auth\.uid\(\) OR public\.sisu_is_org_admin\(org_id\)/)
    expect(policy('sisu_contests_org_select') + policy('sisu_contest_entrants_select')).not.toMatch(/is_admin_or_manager/)
    expect(sql).toMatch(/u\.role IN \('owner', 'admin'\) OR COALESCE\(u\.is_super_admin, false\)/)
  })
  it('no signed-in write policy on any Sisu table; the ledger cannot be truncated by users', () => {
    expect(sql).not.toMatch(/FOR (INSERT|UPDATE|DELETE|ALL)/)
    expect(sql).toMatch(/REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public\.sisu_points_ledger FROM anon, authenticated/)
  })
})

describe('review L4: the sisu settings key is protected like payWeek / crewIncentives', () => {
  it('a top-level merge cannot set or remove sisu (storeAutoApprove would skip the owner)', async () => {
    const { mergeOrgSettings } = await import('@/lib/org-settings')
    const db = world()
    expect(await mergeOrgSettings(db.client, ORG, { sisu: { storeAutoApprove: true } })).toEqual({ error: expect.stringMatching(/sisu/) })
    expect(await mergeOrgSettings(db.client, ORG, {}, { remove: ['sisu'] })).toEqual({ error: expect.stringMatching(/sisu/) })
  })
})

describe('review M2 / L7: a cash heat win is marked on payroll at the qualify flip (no date cutoff)', () => {
  it('a company running payroll here (migration applied): marked; then placed once', async () => {
    const { recordHeatProgress } = await import('@/lib/sisu-heats')
    const { placeHeatCash } = await import('@/lib/sisu-contests-db')
    const heat = { id: 'eeeeeeee-0000-4000-8000-000000000009', org_id: ORG, name: 'Ten doors', trigger_metric: 'doors_knocked', threshold: 10, reward_type: 'cash', reward_amount: 40, reward_note: null, eligible_roles: [], starts_at: '2026-12-15T05:00:00.000Z', ends_at: '2026-12-16T04:59:59.999Z', status: 'active' }
    const db = world({ spiff_programs: [heat], spiff_achievements: [] })
    await recordHeatProgress(db.client, heat as never, new Map([[R3, 12], [R4, 3]]), { nowIso: '2026-12-16T02:00:00.000Z', cashOnPayroll: true })
    expect(db.tables.spiff_achievements.find((a) => a.user_id === R3)).toMatchObject({ qualified: true, payout_amount: 40, cash_on_payroll: true })
    expect(db.tables.spiff_achievements.find((a) => a.user_id === R4)?.cash_on_payroll).toBeUndefined()
    db.tables.spiff_programs[0].status = 'completed'
    await placeHeatCash(db.client, ORG, NOW)
    await placeHeatCash(db.client, ORG, NOW)
    expect(db.tables.payroll_bonus_lines.map((l) => [l.user_id, l.bonus_type])).toEqual([[R3, 'sisu_heat']])
  })
  it('without the flag (by hand) the win is not marked and never placed', async () => {
    const { recordHeatProgress } = await import('@/lib/sisu-heats')
    const heat = { id: 'eeeeeeee-0000-4000-8000-000000000008', org_id: ORG, name: 'H', trigger_metric: 'doors_knocked', threshold: 1, reward_type: 'cash', reward_amount: 40, reward_note: null, eligible_roles: [], starts_at: '2026-12-15T05:00:00.000Z', ends_at: '2026-12-16T04:59:59.999Z', status: 'active' }
    const db = world({ spiff_programs: [heat], spiff_achievements: [] })
    await recordHeatProgress(db.client, heat as never, new Map([[R3, 2]]), { nowIso: '2026-12-16T02:00:00.000Z' })
    expect(db.tables.spiff_achievements[0].cash_on_payroll).toBeUndefined()
  })
})

describe('review L9: cancelling voids the rewards; after the end only owners / admins may', () => {
  it('the maker can cancel before the end, not after; an admin can after the end; settled cannot be cancelled', async () => {
    const { cancelContest } = await import('@/lib/sisu-contests-db')
    const db = world()
    db.tables.sisu_contests[0].created_by = MGR_A
    expect(await cancelContest(db.client, ORG, actor(MGR_A, 'sales_manager'), C1, NOW)).toMatchObject({ ok: false, status: 403 })
    expect(await cancelContest(db.client, ORG, actor(ADMIN, 'admin'), C1, NOW)).toEqual({ ok: true })
    await settleEndedContests(db.client, ORG, NOW)
    expect(db.tables.sisu_points_ledger).toHaveLength(0)
    expect(db.tables.payroll_bonus_lines).toHaveLength(0)
    const db2 = world()
    db2.tables.sisu_contests[0].created_by = MGR_A
    expect(await cancelContest(db2.client, ORG, actor(MGR_A, 'sales_manager'), C1, new Date('2026-12-15T22:00:00Z'))).toEqual({ ok: true })
    db2.tables.sisu_contests[0].status = 'settled'
    expect(await cancelContest(db2.client, ORG, actor(ADMIN, 'admin'), C1, NOW)).toMatchObject({ ok: false, status: 409 })
  })
})

describe('what the new board look is sent (banner and prize photo)', () => {
  const live = new Date('2026-12-15T22:00:00.000Z')
  const actor = { id: R1, role: 'setter' }
  const item = (id: string, org_id: string, name: string, path: string | null) => ({ id, org_id, name, image_url: null, photo_path: path })
  const mine = item('dddddddd-0000-4000-8000-000000000001', ORG, ' yeti CUP ', `${ORG}/prizes/dddddddd-0000-4000-8000-000000000001-a1.jpg`)
  const theirs = item('dddddddd-0000-4000-8000-000000000002', 'org-2', 'Yeti cup', 'org-2/prizes/dddddddd-0000-4000-8000-000000000002-a1.jpg')
  beforeEach(() => {
    ;(fetchPeriodMetricRows as jest.Mock).mockResolvedValue(rows({ doors: door(R1, 2) }))
  })

  it("a prize photo comes from this company's store prize of the same name, never another company's", async () => {
    const db = world({ sisu_store_items: [theirs, mine] })
    const board = await loadContestBoard(db.client, ORG, actor, C1, live)
    expect(board?.prize?.name).toBe('Yeti cup')
    expect(board?.prize?.imageUrl).toContain(mine.id)
    expect((await listContests(db.client, ORG, R1, live))[0].prizeImageUrl).toContain(mine.id)

    const only = await loadContestBoard(world({ sisu_store_items: [theirs] }).client, ORG, actor, C1, live)
    expect(only?.prize).toEqual({ name: 'Yeti cup', imageUrl: null })
  })

  it('a one-day contest wears the stopwatch; a longer one wears the trade, or neutral art', async () => {
    const db = world()
    expect((await loadContestBoard(db.client, ORG, actor, C1, live))?.banner).toBe('stopwatch')
    db.tables.sisu_contests[0].starts_at = '2026-12-10T21:00:00.000Z'
    db.tables.orgs[0].settings = { profile: { id: 'lawn_landscape', version: 1 } }
    expect((await loadContestBoard(db.client, ORG, actor, C1, live))?.banner).toBe('lawn')
    expect((await listContests(db.client, ORG, R1, live))[0].banner).toBe('lawn')
  })
})
