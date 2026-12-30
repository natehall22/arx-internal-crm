/**
 * Sisu points for the work itself: values, focus boundaries, paid once, no back pay, refusals, company scope, off by
 * default, clock changes. Settings are read, versioned and paid through the real functions on the in-memory database.
 */
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
jest.mock('@/lib/reporting/period-metrics', () => ({ ...jest.requireActual('@/lib/reporting/period-metrics'), fetchPeriodMetricRows: jest.fn() }))

import { readFileSync } from 'fs'
import { join } from 'path'

import { mergeSettingsAt } from '@/lib/org-settings'
import { creditedRows, fetchPeriodMetricRows, summarizePeriodRows, type PeriodMetricRows } from '@/lib/reporting/period-metrics'
import { loadStore } from '@/lib/sisu-store-db'
import { dayLedgerRows, priceAt, readVersions, SUGGESTED_CAPS, SUGGESTED_VALUES, withVersion, type PointsVersion } from '@/lib/sisu-work-points'
import { endPointsFocus, loadEarnInfo, loadPointsSettings, savePointsFocus, savePointValues, settleWorkPoints, WORK_POINTS_NOT_READY } from '@/lib/sisu-work-points-db'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
const OTHER = 'org-2'
const TZ = 'America/New_York'
const u = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`
const owner = { id: u(1), role: 'owner' }
const admin = { id: u(2), role: 'admin' }
const closer = { id: u(3), role: 'sales_rep' }
const setter = { id: u(4), role: 'setter' }
const manager = { id: u(5), role: 'sales_manager' }
const ops = { id: u(6), role: 'operations' }
const VALUES = { doors: 1, contacts: 2, set: 10, sat: 20, sales: 50 }
const CAPS = { doors: 100, contacts: 25, set: 5, sat: 5, sales: 3 }

const NONE: PeriodMetricRows = { doors: [], sets: [], sits: [], sales: [], calendar: [] }
let work: PeriodMetricRows = NONE
/** The reader as the database answers it: only this window. */
const serve = () =>
  (fetchPeriodMetricRows as jest.Mock).mockImplementation(async (_c: unknown, a: { startIso: string; endIso: string }) => {
    const inside = <T extends { at: string }>(l: T[]) => l.filter((r) => r.at >= a.startIso && r.at < a.endIso)
    return { doors: inside(work.doors), sets: inside(work.sets), sits: inside(work.sits), sales: inside(work.sales), calendar: [] }
  })
const door = (id: string, at: string, disposition: string | null = 'not_home') => ({ user_id: id, disposition, at })
const sit = (opp: string, at: string, who = closer.id) => ({ opportunity_id: opp, setter_user_id: setter.id, closer_user_id: who, at })
const sale = (opp: string, at: string) => ({ key: opp, opportunity_id: opp, setter_user_id: setter.id, closer_user_id: closer.id, at })

function world(settings: Record<string, unknown> = {}, opts: { ready?: boolean } = {}) {
  let n = 0
  const person = (p: { id: string; role: string }, org = ORG) => ({ id: p.id, role: p.role, full_name: p.role, org_id: org, active: true, is_super_admin: false, manager_user_id: null, show_in_reports: true, custom_role_id: null })
  const db = createFakeDb(
    {
      orgs: [{ id: ORG, timezone: TZ, settings }, { id: OTHER, timezone: TZ, settings: {} }],
      users: [owner, admin, closer, setter, manager, ops].map((p) => person(p)).concat([person({ id: u(90), role: 'sales_rep' }, OTHER)]),
      custom_roles: [], sisu_contests: [], sisu_contest_entrants: [], sisu_store_items: [], sisu_prize_redemptions: [], sisu_points_ledger: [], sisu_audit_log: [], notifications: [],
    },
    {
      unique: { sisu_points_ledger: [['org_id', 'source_key']] },
      idFactory: () => `bbbbbbbb-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      rpc: {
        merge_org_settings: (a, t) => {
          const org = t.orgs.find((o) => o.id === a.p_org_id)!
          org.settings = mergeSettingsAt(org.settings, a.p_path as string[], a.p_set as Record<string, unknown>, a.p_remove as string[])
          return null
        },
      },
    }
  )
  if (opts.ready !== false) return db
  // Migration 202612300100 not applied: reading the new column fails, as PostgREST answers.
  const inner = db.client as unknown as { from: (t: string) => { select: (c?: string, o?: unknown) => unknown } }
  const failed: any = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => ok({ data: null, error: { code: '42703', message: 'column work_day does not exist' } }) : () => failed) })
  const from = (t: string) => ({ ...inner.from(t), select: (c?: string, o?: unknown) => (c === 'work_day' ? failed : inner.from(t).select(c, o)) })
  return { ...db, client: { ...(db.client as object), from } as never }
}
type World = ReturnType<typeof world>
const setOf = (db: World) => db.tables.orgs[0].settings as { sisu?: { points?: { versions: PointsVersion[] }; pointsSettledThrough?: string } }
const current = (db: World) => readVersions(setOf(db)).slice(-1)[0]?.from ?? null
const turnOn = (db: World, at: string, over: Record<string, unknown> = {}) => savePointValues(db.client, ORG, owner, { on: true, values: VALUES, caps: CAPS, version: current(db), ...over }, new Date(at))
const focus = (db: World, at: string, over: Record<string, unknown> = {}) => savePointsFocus(db.client, ORG, owner, { metrics: ['sat'], times: 2, startsOn: '2027-01-05', endsOn: '2027-01-10', version: current(db), ...over }, new Date(at))
const ledger = (db: World) => db.tables.sisu_points_ledger.map((r) => [r.user_id === closer.id ? 'closer' : r.user_id === setter.id ? 'setter' : r.user_id, r.delta, r.source_key])
const total = (db: World, id: string) => db.tables.sisu_points_ledger.filter((r) => r.user_id === id).reduce((s, r) => s + Number(r.delta), 0)

beforeEach(() => {
  work = NONE
  serve()
})

describe('off by default', () => {
  it('no company earns until an owner turns it on; the box says contests only', async () => {
    const db = world()
    work = { ...NONE, doors: [door(setter.id, '2027-01-04T15:00:00.000Z')] }
    expect(await settleWorkPoints(db.client, ORG, new Date('2027-01-20T12:00:00Z'))).toEqual({ days: 0 })
    expect(fetchPeriodMetricRows).not.toHaveBeenCalled()
    expect(db.tables.sisu_points_ledger).toHaveLength(0)
    expect(await loadEarnInfo(db.client, ORG, closer)).toMatchObject({ on: false, actions: [], canEdit: false })
    expect(await loadPointsSettings(db.client, ORG, owner)).toMatchObject({ on: false, values: SUGGESTED_VALUES, caps: SUGGESTED_CAPS, version: null })
    const store = await loadStore(db.client, ORG, closer)
    expect(store).toMatchObject({ available: true, work: { on: false } })
  })
  it('before the database update: nothing saves, nothing is awarded, nobody sees it as on', async () => {
    const db = world({ sisu: { points: { versions: [{ from: '2027-01-01T00:00:00.000Z', on: true, values: VALUES, caps: CAPS, focus: null }] } } }, { ready: false })
    work = { ...NONE, doors: [door(setter.id, '2027-01-04T15:00:00.000Z')] }
    expect(await turnOn(db, '2027-01-04T12:00:00Z')).toEqual({ ok: false, status: 409, error: WORK_POINTS_NOT_READY })
    expect(await settleWorkPoints(db.client, ORG, new Date('2027-01-20T12:00:00Z'))).toEqual({ days: 0 })
    expect(await loadEarnInfo(db.client, ORG, closer)).toMatchObject({ on: false })
    expect(await loadPointsSettings(db.client, ORG, owner)).toMatchObject({ ready: false, message: WORK_POINTS_NOT_READY })
    expect(db.tables.sisu_points_ledger).toHaveLength(0)
  })
})

describe('who may change points', () => {
  it('owner and admin only: rep, setter, manager and operations are refused every action, and nothing is written', async () => {
    const db = world()
    await turnOn(db, '2027-01-04T12:00:00Z')
    const before = JSON.stringify(db.tables)
    for (const a of [closer, setter, manager, ops]) {
      for (const run of [savePointValues, savePointsFocus, endPointsFocus]) expect(await run(db.client, ORG, a, { on: false, values: VALUES, caps: CAPS, metrics: ['sat'], times: 2, startsOn: '2027-01-05', endsOn: '2027-01-06', version: current(db) })).toMatchObject({ ok: false, status: 403 })
      expect(await loadPointsSettings(db.client, ORG, a)).toBeNull()
    }
    expect(JSON.stringify(db.tables)).toBe(before)
    expect(await savePointValues(db.client, ORG, admin, { on: true, values: { ...VALUES, doors: 0 }, caps: CAPS, version: current(db) })).toEqual({ ok: true })
  })
  it('each save is one version and one audit row; the same save again adds neither; a stale screen is refused', async () => {
    const db = world()
    await turnOn(db, '2027-01-04T12:00:00Z')
    expect(await savePointValues(db.client, ORG, owner, { on: true, values: VALUES, caps: CAPS, version: null }, new Date('2027-01-04T12:00:05Z'))).toEqual({ ok: true }) // the lost answer, sent again
    expect(readVersions(setOf(db))).toHaveLength(1)
    expect(db.tables.sisu_audit_log.filter((r) => r.action === 'points.values_saved')).toHaveLength(1)
    expect(await savePointValues(db.client, ORG, admin, { on: false, values: VALUES, caps: CAPS, version: null })).toMatchObject({ ok: false, status: 409 })
  })
  it.each([
    [{ values: { ...VALUES, doors: -1 } }], [{ values: { ...VALUES, doors: 1.5 } }], [{ values: { doors: 1 } }], [{ caps: { ...CAPS, doors: 0 } }], [{ on: 'yes' }], [{ values: { doors: 0, contacts: 0, set: 0, sat: 0, sales: 0 } }],
  ])('refuses %j', async (over) => {
    const db = world()
    expect(await turnOn(db, '2027-01-04T12:00:00Z', over)).toMatchObject({ ok: false, status: 400 })
    expect(setOf(db)).toEqual({})
  })
  it('a focus needs points on, an action that pays, real days in order, not over, 62 days at most', async () => {
    const db = world()
    expect(await focus(db, '2027-01-04T12:00:00Z')).toMatchObject({ ok: false, status: 400 })
    await turnOn(db, '2027-01-04T12:00:00Z', { values: { ...VALUES, sales: 0 } })
    for (const over of [{ metrics: [] }, { metrics: ['revenue'] }, { metrics: ['sales'] }, { times: 1 }, { endsOn: '2027-01-04' }, { startsOn: '2026-12-01', endsOn: '2026-12-09' }, { startsOn: '2027-02-30' }, { endsOn: '2027-06-01' }]) expect(await focus(db, '2027-01-04T12:00:00Z', over)).toMatchObject({ ok: false, status: 400 })
  })
})

describe('what a day pays', () => {
  it('counts are the boards\' own: one row a day for doors and contacts, one per appointment and sale; both sides of a sale', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    work = {
      ...NONE,
      doors: [door(setter.id, '2027-01-04T15:00:00.000Z'), door(setter.id, '2027-01-04T15:10:00.000Z', 'go_back'), door(owner.id, '2027-01-04T15:20:00.000Z')],
      sets: [{ id: 'ap1', setter_user_id: setter.id, closer_user_id: closer.id, at: '2027-01-04T15:30:00.000Z' }],
      sits: [sit('o1', '2027-01-04T18:00:00.000Z')],
      sales: [sale('o1', '2027-01-04T19:00:00.000Z')],
    }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    const day = '2027-01-04'
    expect(ledger(db).sort()).toEqual([
      ['closer', 20, `work:sat:o1:${closer.id}`], ['closer', 50, `work:sales:o1:${closer.id}`],
      ['setter', 2, `work:contacts:${day}:${setter.id}`], ['setter', 2, `work:doors:${day}:${setter.id}`], ['setter', 10, `work:set:ap1:${setter.id}`], ['setter', 20, `work:sat:o1:${setter.id}`], ['setter', 50, `work:sales:o1:${setter.id}`],
    ].sort())
    expect(db.tables.sisu_points_ledger.map((r) => r.reason)).toEqual(expect.arrayContaining(['2 doors · Mon, Jan 4', 'Contact made · Mon, Jan 4', 'Appointment sat · Mon, Jan 4', 'Sale · Mon, Jan 4']))
    expect(db.tables.sisu_points_ledger.every((r) => r.org_id === ORG && r.source === 'work' && r.work_day === day)).toBe(true)
  })
  it('creditedRows are exactly what the boards count', () => {
    const rows: PeriodMetricRows = { ...NONE, doors: [door(setter.id, 'x', 'interested'), door(closer.id, 'x')], sets: [{ setter_user_id: setter.id, closer_user_id: closer.id, at: 'x' }], sits: [sit('o1', 'x')], sales: [sale('o1', 'x'), sale('o1', 'y')] }
    for (const setterLane of [true, false]) for (const scope of [null, new Set([setter.id]), new Set([closer.id])]) {
      const opts = { setterLane, contactDispositionIdSet: new Set(['interested']) }
      const [c, s] = [creditedRows(rows, scope, opts), summarizePeriodRows(rows, scope, opts)]
      expect([c.doors.length, c.contacts.length, c.set.length, c.sat.length, c.sales.length]).toEqual([s.doors, s.contacts, s.inspectionsSet, s.sits, s.sales])
    }
  })
  it('the daily limit counts the first ones, and says so', () => {
    const versions: PointsVersion[] = [{ from: '2027-01-01T00:00:00.000Z', on: true, values: VALUES, caps: { ...CAPS, doors: 3, set: 1 }, focus: null }]
    const rows = { ...NONE, doors: [1, 2, 3, 4, 5].map((i) => door(setter.id, `2027-01-04T15:0${i}:00.000Z`)), sets: ['b', 'a'].map((id, i) => ({ id, setter_user_id: setter.id, closer_user_id: null, at: `2027-01-04T1${7 - i}:00:00.000Z` })) }
    const out = dayLedgerRows({ day: '2027-01-04', rows, people: [{ user_id: setter.id, lane: 'setters' }], versions, timeZone: TZ, contactDispositionIdSet: new Set() })
    expect(out.map((r) => [r.delta, r.reason, r.source_key])).toEqual([[3, '3 of 5 doors (daily limit) · Mon, Jan 4', `work:doors:2027-01-04:${setter.id}`], [10, 'Appointment set · Mon, Jan 4', `work:set:a:${setter.id}`]])
  })
  it('another company is never read or paid', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    work = { ...NONE, doors: [door(u(90), '2027-01-04T15:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    await settleWorkPoints(db.client, OTHER, new Date('2027-01-08T05:30:00Z'))
    expect(db.tables.sisu_points_ledger).toHaveLength(0)
    expect((fetchPeriodMetricRows as jest.Mock).mock.calls.every(([, a]) => a.orgId === ORG)).toBe(true)
    expect(db.tables.orgs[1].settings).toEqual({})
  })
})

describe('once only, and after the wait', () => {
  const settled = async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    work = { ...NONE, doors: [door(setter.id, '2027-01-04T15:00:00.000Z')], sits: [sit('o1', '2027-01-04T18:00:00.000Z')] }
    return db
  }
  it('waits three full days, so work cancelled in between never pays', async () => {
    const db = await settled()
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T04:59:00Z')) // Thu 11:59pm
    expect(db.tables.sisu_points_ledger).toHaveLength(0)
    work = { ...work, sits: [] } // cancelled before the wait ends
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:01:00Z'))
    expect(ledger(db)).toEqual([['setter', 1, `work:doors:2027-01-04:${setter.id}`]])
  })
  it('two runners at once, the next hour, and a day run again after its mark is lost: one payment', async () => {
    const db = await settled()
    const at = new Date('2027-01-08T05:30:00Z')
    await Promise.all([settleWorkPoints(db.client, ORG, at), settleWorkPoints(db.client, ORG, at)])
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T06:30:00Z'))
    delete setOf(db).sisu!.pointsSettledThrough
    await settleWorkPoints(db.client, ORG, at)
    expect(db.tables.sisu_points_ledger).toHaveLength(3)
    expect([total(db, setter.id), total(db, closer.id)]).toEqual([21, 20])
  })
  it('a paid day is closed: a later cancel takes nothing back, a later door on that day adds nothing', async () => {
    const db = await settled()
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    work = { ...NONE, doors: [door(setter.id, '2027-01-04T15:00:00.000Z'), door(setter.id, '2027-01-04T16:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-12T05:30:00Z'))
    expect([total(db, setter.id), total(db, closer.id)]).toEqual([21, 20])
    expect(db.tables.sisu_points_ledger.every((r) => Number(r.delta) > 0)).toBe(true)
  })
  it('an outcome saved again or an agreement signed again on another day never pays the same person twice', async () => {
    const db = await settled()
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    work = { ...NONE, sits: [sit('o1', '2027-01-06T18:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-10T05:30:00Z'))
    expect(total(db, closer.id)).toBe(20)
  })
  it('a failed read or write leaves the day for the next hour', async () => {
    const db = await settled()
    ;(fetchPeriodMetricRows as jest.Mock).mockRejectedValueOnce(new Error('timeout'))
    await expect(settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))).rejects.toThrow('timeout')
    expect(setOf(db).sisu!.pointsSettledThrough).toBeUndefined()
    ;(fetchPeriodMetricRows as jest.Mock).mockReset()
    serve()
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T06:30:00Z'))
    expect(total(db, closer.id)).toBe(20)
  })
  it('a gap longer than two weeks is not paid late, and that is written down', async () => {
    const db = await settled()
    await settleWorkPoints(db.client, ORG, new Date('2027-03-01T12:00:00Z'))
    expect(db.tables.sisu_points_ledger).toHaveLength(0)
    expect(db.tables.sisu_audit_log.filter((r) => r.action === 'points.days_not_paid')).toHaveLength(1)
  })
})

describe('no back pay; the value of the moment is the value paid', () => {
  it('work before the minute it was turned on pays nothing; after it was turned off, nothing', async () => {
    const db = world()
    await turnOn(db, '2027-01-04T17:00:00Z')
    await savePointValues(db.client, ORG, owner, { on: false, values: VALUES, caps: CAPS, version: current(db) }, new Date('2027-01-04T19:00:00Z'))
    work = { ...NONE, doors: ['16:59', '17:01', '18:59', '19:01'].map((t) => door(setter.id, `2027-01-04T${t}:00.000Z`)) }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-09T12:00:00Z'))
    expect(total(db, setter.id)).toBe(2) // switched off since, still paid for what was earned while on
  })
  it('an old appointment or sale saved again after the start does not pay as new', async () => {
    const db = world()
    work = { ...NONE, sits: [sit('old', '2026-11-04T18:00:00.000Z')], sales: [sale('old', '2026-11-05T18:00:00.000Z')] }
    await turnOn(db, '2027-01-03T12:00:00Z')
    work = { ...NONE, sits: [sit('old', '2027-01-04T18:00:00.000Z'), sit('new', '2027-01-04T18:00:00.000Z')], sales: [sale('old', '2027-01-04T18:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    expect(ledger(db).map((r) => r[2]).sort()).toEqual([`work:sat:new:${closer.id}`, `work:sat:new:${setter.id}`].sort())
  })
  it('if the earlier work cannot be written down, it is not turned on', async () => {
    const db = world()
    ;(fetchPeriodMetricRows as jest.Mock).mockRejectedValueOnce(new Error('timeout'))
    expect(await turnOn(db, '2027-01-03T12:00:00Z')).toMatchObject({ ok: false, status: 500 })
    expect(setOf(db)).toEqual({})
  })
  it('values changed during a day and again before it is paid: each door at its own value', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    await turnOn(db, '2027-01-04T17:00:00Z', { values: { ...VALUES, doors: 5 } })
    await turnOn(db, '2027-01-06T17:00:00Z', { values: { ...VALUES, doors: 100 } })
    work = { ...NONE, doors: [door(setter.id, '2027-01-04T16:00:00.000Z'), door(setter.id, '2027-01-04T18:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    expect(total(db, setter.id)).toBe(6)
  })
})

describe('focus', () => {
  const at = (db: World, iso: string, m: 'sat' | 'sales' = 'sat') => priceAt(readVersions(setOf(db)), m, Date.parse(iso), TZ).points
  it('is worth more from local midnight of the first day to local midnight after the last, only for its action', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    expect(await focus(db, '2027-01-03T13:00:00Z')).toEqual({ ok: true })
    expect([at(db, '2027-01-05T04:59:59Z'), at(db, '2027-01-05T05:00:00Z'), at(db, '2027-01-11T04:59:59Z'), at(db, '2027-01-11T05:00:00Z')]).toEqual([20, 40, 40, 20])
    expect(at(db, '2027-01-07T12:00:00Z', 'sales')).toBe(50)
  })
  it('starting today counts from the save, not from this morning; ending it now keeps what was done', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    await focus(db, '2027-01-05T18:00:00Z')
    await endPointsFocus(db.client, ORG, owner, { version: current(db) }, new Date('2027-01-07T18:00:00Z'))
    expect([at(db, '2027-01-05T17:00:00Z'), at(db, '2027-01-05T19:00:00Z'), at(db, '2027-01-07T19:00:00Z')]).toEqual([20, 40, 20])
    expect(db.tables.sisu_audit_log.map((r) => r.action)).toEqual(expect.arrayContaining(['points.focus_saved', 'points.focus_ended']))
  })
  it('people read it in words with the day it ends, and the usual value beside it; over = gone', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    await focus(db, '2027-01-03T13:00:00Z')
    const during = await loadEarnInfo(db.client, ORG, closer, new Date('2027-01-07T12:00:00Z'))
    expect(during).toMatchObject({ on: true, focus: 'Appointments sat are worth double through Sun, Jan 10.' })
    expect(during.actions.find((a) => a.metric === 'sat')).toMatchObject({ label: 'Appointment sat', points: 40, usual: 20 })
    for (const day of ['2027-01-04T12:00:00Z', '2027-01-11T05:00:00Z']) expect(await loadEarnInfo(db.client, ORG, closer, new Date(day))).toMatchObject({ focus: null })
  })
  it('a company without canvassing sees no doors or contacts, for reps or in the settings', async () => {
    const db = world({ features: { canvassing: false } })
    await turnOn(db, '2027-01-03T12:00:00Z')
    expect((await loadEarnInfo(db.client, ORG, closer, new Date('2027-01-04T12:00:00Z'))).actions.map((a) => a.metric)).toEqual(['set', 'sat', 'sales'])
    expect((await loadPointsSettings(db.client, ORG, owner))!.metrics).toEqual(['set', 'sat', 'sales'])
  })
  it('a service company reads its own word for an appointment', async () => {
    const db = world({ profile: { id: 'lawn_landscape', version: 1 } })
    await turnOn(db, '2027-01-03T12:00:00Z')
    const labels = (await loadEarnInfo(db.client, ORG, closer, new Date('2027-01-04T12:00:00Z'))).actions.map((a) => a.label).join(' ')
    expect(labels).not.toMatch(/inspection|roof/i)
    expect(labels).toMatch(/ set/)
  })
})

describe('clock changes', () => {
  it.each([
    ['March, 23 hours', '2027-03-14', '2027-03-14T05:00:00.000Z', '2027-03-15T04:00:00.000Z', '2027-03-18T04:01:00Z'],
    ['November, 25 hours', '2027-11-07', '2027-11-07T04:00:00.000Z', '2027-11-08T05:00:00.000Z', '2027-11-11T05:01:00Z'],
  ])('%s: the day is read from local midnight to local midnight and doubles for exactly that day', async (_n, day, start, end, due) => {
    const db = world()
    await turnOn(db, `${day.slice(0, 8)}05T12:00:00Z`)
    await focus(db, `${day.slice(0, 8)}05T13:00:00Z`, { metrics: ['doors'], startsOn: day, endsOn: day })
    const ms = (iso: string, d: number) => new Date(Date.parse(iso) + d).toISOString()
    work = { ...NONE, doors: [ms(start, -1), start, ms(end, -1), end].map((t) => door(setter.id, t)) }
    await settleWorkPoints(db.client, ORG, new Date(due))
    expect((fetchPeriodMetricRows as jest.Mock).mock.calls.map(([, a]) => [a.startIso, a.endIso, a.timeBasis])).toContainEqual([start, end, 'receipt'])
    expect(db.tables.sisu_points_ledger.find((r) => r.work_day === day)).toMatchObject({ delta: 4 })
    expect(setOf(db).sisu!.pointsSettledThrough).toBe(day)
  })
})

describe('versions and migration', () => {
  it('old versions go, but the one still in force at the cutoff stays; garbage never pays', () => {
    const v = (from: string) => ({ from, on: true, values: VALUES, caps: CAPS, focus: null })
    const kept = withVersion([v('2026-01-01T00:00:00.000Z'), v('2026-02-01T00:00:00.000Z'), v('2027-01-01T00:00:00.000Z')], v(''), new Date('2027-01-10T00:00:00Z'))
    expect(kept.map((x) => x.from)).toEqual(['2026-02-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', '2027-01-10T00:00:00.000Z'])
    expect(readVersions({ sisu: { points: { versions: [{ from: 'x', on: true }, { from: '2027-01-01', on: true, values: { doors: 'lots' }, caps: CAPS }] } } })).toEqual([])
  })
  it('the migration keeps every earlier source, adds only a nullable column, and refuses the wrong order', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/202612300100_sisu_work_points.sql'), 'utf8')
    expect(sql).toMatch(/'contest_place', 'redemption', 'adjustment', 'work'/)
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS work_day date NULL/)
    expect(sql).toMatch(/sisu_prize_costs'\) IS NULL[\s\S]*RAISE EXCEPTION/)
    expect(sql.replace(/--.*$/gm, '')).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/)
  })
})
