/** @jest-environment node */
/** The points board (Nathan, 2026-12-31): ranked by points EARNED in the period, inside the one ranking function. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { getCustomDateRange } from '@/lib/date-ranges'
import { isRankMetric, rankReps, RANK_METRICS, type RankArgs } from '@/lib/reporting/rankings'
import { pointsInUse } from '@/lib/sisu-work-points-db'
import { cleanFocus } from '@/lib/sisu-work-points'
import { isContestMetric } from '@/lib/sisu-contest-rules'

const NY = 'America/New_York'
const ORG = 'org-a'
type Row = Record<string, unknown>
const person = (id: string, role: string, over: Row = {}) => ({ id, org_id: ORG, full_name: `Name ${id}`, role, manager_user_id: null, show_in_reports: true, active: true, custom_role_id: null, ...over })
const PEOPLE = [person('ann', 'setter'), person('bob', 'sales_rep'), person('cy', 'sales_rep'), person('own', 'owner'), person('gone', 'setter', { active: false }), person('hid', 'setter', { show_in_reports: false }), { ...person('foe', 'setter'), org_id: 'org-b' }]
let n = 0
const pts = (user_id: string, delta: number, over: Row = {}) => ({ id: `l${String(++n).padStart(6, '0')}`, org_id: ORG, user_id, delta, reason: '', source: 'contest_place', source_key: `k${n}`, work_day: null, created_at: '2026-12-08T17:00:00Z', ...over })
const db = (ledger: Row[], opts = {}) => createFakeDb({ orgs: [{ id: ORG, timezone: NY, settings: {} }], users: PEOPLE, custom_roles: [], sisu_points_ledger: ledger }, opts)
const WEEK = getCustomDateRange('2026-12-06', '2026-12-12', NY)
const rank = (d: { client: never }, over: Partial<RankArgs> = {}) =>
  rankReps(d.client, { orgId: ORG, viewer: { id: 'own', role: 'owner' }, scope: 'national', period: WEEK, timeZone: NY, rankBy: 'points', roster: 'competitors', now: new Date('2026-12-20T12:00:00Z'), ...over })
const shown = async (ledger: Row[], over: Partial<RankArgs> = {}) => (await rank(db(ledger) as never, over)).all?.map((r) => [r.user_id, r.points, r.rank])

it('one board for setters and closers; the lane boards rank by points too; ties share a rank; office staff and other companies are not on it', async () => {
  const r = await rank(db([pts('ann', 50), pts('bob', 50), pts('cy', 20), pts('own', 900), pts('foe', 900), { ...pts('ann', 900), org_id: 'org-b' }]) as never)
  expect(r.all?.map((x) => [x.user_id, x.primary_metric, x.rank])).toEqual([['ann', 50, 1], ['bob', 50, 1], ['cy', 20, 3]])
  expect(r.setters.map((x) => [x.user_id, x.points])).toEqual([['ann', 50]])
  expect(r.closers.map((x) => [x.user_id, x.rank])).toEqual([['bob', 1], ['cy', 2]])
})

it('spending, a delivered prize and points given back never move anyone', async () => {
  const earned = [pts('ann', 100), pts('bob', 60)]
  expect(await shown([...earned, pts('ann', -100, { source: 'redemption' }), pts('bob', 80, { source: 'redemption' })])).toEqual(await shown(earned))
})

it('a correction lowers the total; one that was undone counts for nothing, even across the end of the period', async () => {
  const fix = (key: string, delta: number, over: Row = {}) => pts('ann', delta, { source: 'adjustment', source_key: key, ...over })
  expect(await shown([pts('ann', 100), pts('bob', 80), fix('adjust:a', -30)])).toEqual([['bob', 80, 1], ['ann', 70, 2], ['cy', 0, 3]])
  expect(await shown([pts('ann', 100), fix('adjust:b', -30), fix('adjust:b:undone', 30)])).toEqual([['ann', 100, 1], ['bob', 0, 2], ['cy', 0, 2]])
  const late = [pts('ann', 100), fix('adjust:c', -30, { created_at: '2026-12-13T04:59:59Z' }), fix('adjust:c:undone', 30, { created_at: '2026-12-13T05:00:01Z' })]
  expect((await shown(late))?.[0]).toEqual(['ann', 100, 1])
  expect((await shown(late, { period: getCustomDateRange('2026-12-13', '2026-12-19', NY) }))?.every((r) => r[1] === 0)).toBe(true)
})

it('nobody shows below 0: a correction for more than was earned in the period shows 0 and ties there', async () => {
  const r = await rank(db([pts('ann', 10), pts('ann', -60, { source: 'adjustment', source_key: 'adjust:z' }), pts('cy', 5)]) as never)
  expect(r.all?.map((x) => [x.user_id, x.points, x.primary_metric, x.rank])).toEqual([['cy', 5, 5, 1], ['ann', 0, 0, 2], ['bob', 0, 0, 2]])
  expect(r.all?.every((x) => (x.primary_metric_previous ?? 0) >= 0)).toBe(true)
})

it('work counts on the day it was done, not the day it was added', async () => {
  const work = (work_day: string, created_at: string) => pts('ann', 7, { source: 'work', work_day, created_at })
  expect((await shown([work('2026-12-12', '2026-12-16T08:00:00Z')]))?.[0]).toEqual(['ann', 7, 1]) // last day of the week, added the next one
  expect((await shown([work('2026-12-05', '2026-12-09T08:00:00Z')]))?.[0]).toEqual(['ann', 0, 1]) // the week before, added in this one
})

it.each([
  ['March', '2026-03-08', '2026-03-08T05:00:00Z', '2026-03-09T04:00:00Z'],
  ['November', '2026-11-01', '2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z'],
])('the company day of the %s clock change starts and ends right', async (_m, day, first, next) => {
  const at = (iso: string, ms = 0) => pts('ann', 1, { created_at: new Date(Date.parse(iso) + ms).toISOString() })
  const period = getCustomDateRange(day, day, NY)
  expect((await shown([at(first), at(next, -1), at(first, -1), at(next)], { period }))?.[0]).toEqual(['ann', 2, 1])
})

it('where you stood this morning: only what was already added before the last day', async () => {
  const now = new Date('2026-12-09T20:00:00Z')
  const r = await rank(db([pts('ann', 30), pts('bob', 20), pts('bob', 25, { source: 'work', work_day: '2026-12-06', created_at: '2026-12-09T14:00:00Z' })]) as never, { now })
  expect(r.all?.map((x) => [x.user_id, x.rank, x.previous_rank, x.rank_change, x.primary_metric_previous])).toEqual([['bob', 1, 2, 1, 20], ['ann', 1 + 1, 1, -1, 30], ['cy', 3, 3, 0, 0]])
})

it('a period that is over compares with the days before its last one, by the day worked, not the day added', async () => {
  const work = (who: string, delta: number, work_day: string) => pts(who, delta, { source: 'work', work_day, created_at: '2026-12-16T08:00:00Z' }) // all added after the week ended
  const r = await rank(db([work('ann', 30, '2026-12-10'), work('bob', 20, '2026-12-11'), work('bob', 25, '2026-12-12'), pts('cy', 5, { created_at: '2026-12-12T04:59:59Z' }), pts('cy', 1, { created_at: '2026-12-12T05:00:00Z' })]) as never)
  expect(r.movementWindow).toBe('last_day')
  expect(r.all?.map((x) => [x.user_id, x.points, x.rank, x.previous_rank, x.primary_metric_previous])).toEqual([['bob', 45, 1, 2, 20], ['ann', 30, 2, 1, 30], ['cy', 6, 3, 3, 5]])
})

describe('is the Points tab offered (pointsInUse)', () => {
  const use = (over: Record<string, Row[]> = {}, settings: Row = {}) => pointsInUse(createFakeDb({ orgs: [{ id: ORG, timezone: NY, settings, updated_at: 'x' }], sisu_points_ledger: [], sisu_contests: [], ...over }).client, ORG)
  const contest = (over: Row) => ({ id: 'c', org_id: ORG, status: 'open', rewards: [{ place: 1, points: 100 }], ...over })
  it('no points anywhere, another company’s points, a contest that pays none or is over: no', async () => {
    expect(await use()).toBe(false)
    expect(await use({ sisu_points_ledger: [{ ...pts('foe', 5), org_id: 'org-b' }, pts('ann', 50, { source: 'redemption' })], sisu_contests: [contest({ org_id: 'org-b' }), contest({ id: 'd', status: 'settled' }), contest({ id: 'e', rewards: [{ place: 1, cash: 50 }] })] })).toBe(false)
  })
  it('points for work on, points earned, or an open contest that pays points: yes', async () => {
    const version = (on: boolean) => ({ sisu: { points: { versions: [{ from: '2026-12-01T00:00:00.000Z', on, values: { doors: 1, contacts: 0, set: 0, sat: 0, sales: 0 }, caps: { doors: 9, contacts: 9, set: 9, sat: 9, sales: 9 }, focuses: [] }] } } })
    expect([await use({}, version(true)), await use({}, version(false))]).toEqual([true, false])
    expect(await use({ sisu_points_ledger: [pts('ann', 5)] })).toBe(true)
    expect(await use({ sisu_contests: [contest({})] })).toBe(true)
  })
  it('not readable: shown', async () => {
    const down: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'down' } }).then(ok) }
    for (const m of ['select', 'eq', 'in', 'gt', 'limit', 'maybeSingle']) down[m] = () => down
    const real = createFakeDb({ orgs: [{ id: ORG, timezone: NY, settings: {}, updated_at: 'x' }], sisu_points_ledger: [], sisu_contests: [] }).client as unknown as { from: (t: string) => unknown }
    for (const broken of ['orgs', 'sisu_points_ledger', 'sisu_contests']) expect(await pointsInUse({ from: (t: string) => (t === broken ? down : real.from(t)) } as never, ORG)).toBe(true)
    expect(await use({ orgs: [] })).toBe(true)
  })
})

it('same people as today’s board: hidden and inactive people do not come on for points alone', async () => {
  const d = db([pts('gone', 500), pts('hid', 500), pts('ann', 1)])
  const ids = (r: Awaited<ReturnType<typeof rank>>) => [...r.setters, ...r.closers].map((x) => x.user_id).sort()
  expect(ids(await rank(d as never))).toEqual(ids(await rank(d as never, { rankBy: null })))
  expect((await rank(d as never)).all?.map((r) => r.user_id).sort()).toEqual(['ann', 'bob', 'cy'])
})

it('more than 1,000 rows all count', async () => {
  const d = db(Array.from({ length: 2300 }, () => pts('ann', 1)), { maxRows: 1000 })
  expect((await rank(d as never)).all?.[0]).toMatchObject({ user_id: 'ann', points: 2300 })
})

it('a failed read is an error, never zeros; without the work_day column the rest still counts', async () => {
  const breaking = (error: Row, when: (col: string) => boolean) => {
    const d = db([pts('ann', 9)])
    const c = d.client as unknown as { from: (t: string) => Record<string, unknown> }
    const from = (t: string) => {
      const q = c.from(t)
      if (t !== 'sisu_points_ledger') return q
      let bad = when('')
      for (const m of ['is', 'gte']) { const f = q[m] as (...a: unknown[]) => unknown; q[m] = (col: string, v: unknown) => { bad ||= when(col); return f(col, v) } }
      const then = q.then as (a: unknown, b: unknown) => unknown
      q.then = (ok: (v: unknown) => unknown, no: unknown) => (bad ? Promise.resolve({ data: null, error }).then(ok) : then(ok, no))
      return q
    }
    return { client: { ...c, from } as never }
  }
  await expect(rank(breaking({ message: 'timeout', code: '57014' }, () => true) as never)).rejects.toThrow('timeout')
  const r = await rank(breaking({ message: 'column sisu_points_ledger.work_day does not exist', code: '42703' }, (c) => c === 'work_day') as never)
  expect(r.all?.[0]).toMatchObject({ user_id: 'ann', points: 9 })
})

it('points are for the board only: a contest and points for work still refuse them', () => {
  expect(RANK_METRICS).toEqual(['doors', 'contacts', 'set', 'sat', 'sales'])
  expect([isRankMetric('points'), isContestMetric('points')]).toEqual([false, false])
  expect(cleanFocus({ metrics: ['points'], times: 2, startsOn: '2026-12-08', endsOn: '2026-12-09' }, { doors: 1, contacts: 1, set: 1, sat: 1, sales: 1 }, '2026-12-08')).toHaveProperty('error')
})

it('the other boards never read the ledger and carry no points', async () => {
  const d = db([pts('ann', 500)])
  const read: string[] = []
  const c = d.client as unknown as { from: (t: string) => unknown }
  const r = await rank({ client: { ...c, from: (t: string) => (read.push(t), c.from(t)) } } as never, { rankBy: null })
  expect(read).not.toContain('sisu_points_ledger')
  expect([r.all, r.setters[0].primary_metric, 'points' in r.setters[0]]).toEqual([undefined, 0, false])
})
