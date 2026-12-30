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
import { dayLedgerRows, groupWorkDays, priceAt, readVersions, SUGGESTED_CAPS, SUGGESTED_VALUES, withVersion, type PointsVersion } from '@/lib/sisu-work-points'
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
  (fetchPeriodMetricRows as jest.Mock).mockImplementation(async (_c: unknown, a: { startIso: string; endIso: string; only?: string[] }) => {
    const inside = <T extends { at: string }>(k: string, l: T[]) => (a.only && !a.only.includes(k) ? [] : l.filter((r) => r.at >= a.startIso && r.at < a.endIso))
    return { doors: inside('doors', work.doors), sets: inside('sets', work.sets), sits: inside('sits', work.sits), sales: inside('sales', work.sales), calendar: [] }
  })
const door = (id: string, at: string, disposition: string | null = 'not_home') => ({ user_id: id, disposition, at })
const sit = (opp: string, at: string, who = closer.id) => ({ opportunity_id: opp, setter_user_id: setter.id, closer_user_id: who, at })
const sale = (opp: string, at: string) => ({ key: opp, opportunity_id: opp, setter_user_id: setter.id, closer_user_id: closer.id, at })

const OUTCOMES = { inspection_outcomes: [{ id: 'sold', counts_as_sit: true, active: true }, { id: 'not_home' }] }
const appt = (id: string, created_at: string, over: Record<string, unknown> = {}) => ({ id, org_id: ORG, opportunity_id: 'deal1', lead_id: 'lead1', canvasser_user_id: setter.id, created_at, appointment_type: 'inspection', status: 'scheduled', ...over })
const setRow = (id: string, at: string) => ({ id, setter_user_id: setter.id, closer_user_id: closer.id, at })

function world(extra: Record<string, unknown> = {}, opts: { ready?: boolean } = {}) {
  let n = 0
  let stamp = 0
  const settings = { ...OUTCOMES, ...extra }
  const person = (p: { id: string; role: string }, org = ORG) => ({ id: p.id, role: p.role, full_name: p.role, org_id: org, active: true, is_super_admin: false, manager_user_id: null, show_in_reports: true, custom_role_id: null })
  const db = createFakeDb(
    {
      orgs: [{ id: ORG, timezone: TZ, settings, updated_at: 'v0' }, { id: OTHER, timezone: TZ, settings: {}, updated_at: 'v0' }],
      scheduled_appointments: [], order_form_contracts: [],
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
          org.updated_at = `merge-${++stamp}` // the database trigger moves it on every update
          return null
        },
      },
    }
  )
  // The database trigger stamps a fresh updated_at on every direct update of the company row too.
  const plain = db.client as unknown as { from: (t: string) => { update: (p: object) => unknown } }
  const stamped = { ...(db.client as object), from: (t: string) => { const q = plain.from(t); return t === 'orgs' ? { ...q, update: (p: object) => q.update({ ...p, updated_at: `direct-${++stamp}` }) } : q } } as never
  if (opts.ready !== false) return { ...db, client: stamped }
  // Migration 202612300100 not applied: reading the new column fails, as PostgREST answers.
  const inner = stamped as unknown as { from: (t: string) => { select: (c?: string, o?: unknown) => unknown } }
  const failed: any = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => ok({ data: null, error: { code: '42703', message: 'column work_day does not exist' } }) : () => failed) })
  const from = (t: string) => ({ ...inner.from(t), select: (c?: string, o?: unknown) => (c === 'work_day' ? failed : inner.from(t).select(c, o)) })
  return { ...db, client: { ...(stamped as object), from } as never }
}
type World = ReturnType<typeof world>
const setOf = (db: World) => db.tables.orgs[0].settings as { sisu?: { points?: { versions: PointsVersion[] }; pointsSettledThrough?: string } }
const current = (db: World) => readVersions(setOf(db)).slice(-1)[0]?.from ?? null
const turnOn = (db: World, at: string, over: Record<string, unknown> = {}) => savePointValues(db.client, ORG, owner, { on: true, values: VALUES, caps: CAPS, version: current(db), ...over }, new Date(at))
const endFocus = (db: World, at: string, over: Record<string, unknown> = {}) => endPointsFocus(db.client, ORG, owner, { metrics: ['sat'], startsOn: '2027-01-05', endsOn: '2027-01-10', version: current(db), ...over }, new Date(at))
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
    const db = world({ sisu: { points: { versions: [{ from: '2027-01-01T00:00:00.000Z', on: true, values: VALUES, caps: CAPS, focuses: [] }] } } }, { ready: false })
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
    expect(setOf(db).sisu).toBeUndefined()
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
    const versions: PointsVersion[] = [{ from: '2027-01-01T00:00:00.000Z', on: true, values: VALUES, caps: { ...CAPS, doors: 3, set: 1 }, focuses: [] }]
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

describe('an appointment moved to another time (the old row is cancelled, a new one with a new id is made)', () => {
  const key = `work:set:deal1:${setter.id}`
  it('pays once when it is moved after it was paid', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    db.tables.scheduled_appointments.push(appt('a1', '2027-01-04T15:00:00.000Z'))
    work = { ...NONE, sets: [setRow('a1', '2027-01-04T15:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    db.tables.scheduled_appointments[0].status = 'cancelled'
    db.tables.scheduled_appointments.push(appt('a2', '2027-01-09T15:00:00.000Z'))
    work = { ...NONE, sets: [setRow('a2', '2027-01-09T15:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-13T05:30:00Z'))
    expect(ledger(db)).toEqual([['setter', 10, key]])
  })
  it('moved before it was paid: still pays once, on the new row', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    db.tables.scheduled_appointments.push(appt('a1', '2027-01-04T15:00:00.000Z', { status: 'cancelled' }), appt('a2', '2027-01-05T15:00:00.000Z'))
    work = { ...NONE, sets: [setRow('a2', '2027-01-05T15:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-09T05:30:00Z'))
    expect(ledger(db)).toEqual([['setter', 10, key]])
  })
  it('booked before points were on, moved after: pays nothing', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    db.tables.scheduled_appointments.push(appt('a1', '2027-01-02T15:00:00.000Z', { status: 'cancelled' }), appt('a2', '2027-01-04T15:00:00.000Z'))
    work = { ...NONE, sets: [setRow('a2', '2027-01-04T15:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    expect(db.tables.sisu_points_ledger).toHaveLength(0)
  })
  it('paid while it had only a lead, moved once it had a deal: once; another deal on that lead is another set', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    db.tables.scheduled_appointments.push(appt('a1', '2027-01-04T15:00:00.000Z', { opportunity_id: null }))
    work = { ...NONE, sets: [setRow('a1', '2027-01-04T15:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    db.tables.scheduled_appointments.push(appt('a2', '2027-01-05T15:00:00.000Z'))
    work = { ...NONE, sets: [setRow('a2', '2027-01-05T15:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-09T05:30:00Z'))
    expect(ledger(db)).toEqual([['setter', 10, `work:set:lead1:${setter.id}`]])
  })
})

describe('the daily limit and what was already paid', () => {
  it('one paid for another day does not use up a place; a second run of the same day never pays past the limit', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z', { caps: { ...CAPS, sat: 1 } })
    work = { ...NONE, sits: [sit('o1', '2027-01-04T18:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    work = { ...NONE, sits: [sit('o1', '2027-01-05T10:00:00.000Z'), sit('o2', '2027-01-05T18:00:00.000Z'), sit('o3', '2027-01-05T19:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-09T05:30:00Z'))
    setOf(db).sisu!.pointsSettledThrough = '2027-01-04'
    await settleWorkPoints(db.client, ORG, new Date('2027-01-09T06:30:00Z'))
    expect(ledger(db).filter((r) => r[0] === 'closer').map((r) => r[2])).toEqual([`work:sat:o1:${closer.id}`, `work:sat:o2:${closer.id}`])
  })
})

describe('a paper agreement uploaded days after it was signed', () => {
  const start = async () => {
    const db = world()
    await turnOn(db, '2027-01-04T17:00:00Z', { caps: { ...CAPS, sales: 2 } })
    await settleWorkPoints(db.client, ORG, new Date('2027-01-12T05:30:00Z')) // paid through Jan 8
    await turnOn(db, '2027-01-12T12:00:00Z', { values: { ...VALUES, sales: 500 } })
    return db
  }
  it('pays at the value of the day it was signed, within that day\'s limit; signed before the start pays nothing', async () => {
    const db = await start()
    work = { ...NONE, sales: [sale('early', '2027-01-04T16:00:00.000Z'), ...['a', 'b', 'c'].map((o, i) => sale(o, `2027-01-06T1${5 + i}:00:00.000Z`))] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-13T05:30:00Z'))
    await settleWorkPoints(db.client, ORG, new Date('2027-01-14T05:30:00Z'))
    expect(db.tables.sisu_points_ledger.filter((r) => r.user_id === closer.id).map((r) => [r.delta, r.work_day, r.source_key])).toEqual([[50, '2027-01-06', `work:sales:a:${closer.id}`], [50, '2027-01-06', `work:sales:b:${closer.id}`]])
  })
  it('a paid sale whose deal moves to another person is not paid again', async () => {
    const db = await start()
    work = { ...NONE, sales: [sale('a', '2027-01-06T15:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-13T05:30:00Z'))
    work = { ...NONE, sales: [{ ...sale('a', '2027-01-06T15:00:00.000Z'), closer_user_id: manager.id }] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-14T05:30:00Z'))
    expect(total(db, manager.id)).toBe(0)
  })
})

describe('a mistaken or late paper upload', () => {
  const contract = (opp: string, created_at: string) => ({ id: `c-${opp}`, org_id: ORG, opportunity_id: opp, status: 'completed', agreement_type: 'installation', created_at })
  it('waits the full 3 days from the upload, on the first pass and the later one; voided in between pays nothing', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    db.tables.order_form_contracts.push(contract('kept', '2027-01-07T15:00:00.000Z'), contract('oops', '2027-01-07T15:00:00.000Z'))
    work = { ...NONE, sales: [sale('kept', '2027-01-04T15:00:00.000Z'), sale('oops', '2027-01-04T15:30:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z')) // Jan 4 is due, the upload is a day old
    await settleWorkPoints(db.client, ORG, new Date('2027-01-10T05:30:00Z'))
    expect(db.tables.sisu_points_ledger).toHaveLength(0)
    work = { ...NONE, sales: [sale('kept', '2027-01-04T15:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-11T05:30:00Z'))
    expect(ledger(db).map((r) => r[2]).sort()).toEqual([`work:sales:kept:${closer.id}`, `work:sales:kept:${setter.id}`].sort())
    expect(db.tables.sisu_points_ledger.every((r) => r.work_day === '2027-01-04')).toBe(true)
  })
})

describe('what the ledger holds decides', () => {
  it('a paid sale cancelled later does not free its place in that day\'s limit', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z', { caps: { ...CAPS, sales: 1 } })
    work = { ...NONE, sales: [sale('a', '2027-01-04T15:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    work = { ...NONE, sales: [sale('b', '2027-01-04T16:00:00.000Z')] } // a cancelled, b uploaded late for the same day
    await settleWorkPoints(db.client, ORG, new Date('2027-01-09T05:30:00Z'))
    expect(total(db, closer.id)).toBe(50)
  })
  it('two rows for one booking on one day, one with only the lead: one payment, whichever came first', async () => {
    for (const first of [{ opportunity_id: null }, {}]) {
      const db = world()
      await turnOn(db, '2027-01-03T12:00:00Z')
      db.tables.scheduled_appointments.push(appt('a1', '2027-01-04T15:00:00.000Z', first), appt('a2', '2027-01-04T16:00:00.000Z', first.opportunity_id === null ? {} : { opportunity_id: null }))
      work = { ...NONE, sets: [setRow('a1', '2027-01-04T15:00:00.000Z'), setRow('a2', '2027-01-04T16:00:00.000Z')] }
      await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
      expect(total(db, setter.id)).toBe(10)
    }
  })
  it('two deals on one lead are two sets', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    db.tables.scheduled_appointments.push(appt('a1', '2027-01-04T15:00:00.000Z'), appt('a2', '2027-01-04T16:00:00.000Z', { opportunity_id: 'deal2' }))
    work = { ...NONE, sets: [setRow('a1', '2027-01-04T15:00:00.000Z'), setRow('a2', '2027-01-04T16:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    expect(total(db, setter.id)).toBe(20)
  })
  it('a visit that paid for one day pays nobody for another, a new closer included', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    work = { ...NONE, sits: [sit('o1', '2027-01-04T18:00:00.000Z')] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T05:30:00Z'))
    work = { ...NONE, sits: [sit('o1', '2027-01-06T18:00:00.000Z', manager.id)] }
    await settleWorkPoints(db.client, ORG, new Date('2027-01-10T05:30:00Z'))
    expect(ledger(db).map((r) => r[0]).sort()).toEqual(['closer', 'setter'])
  })
})

describe('a company whose visits have no saved outcome that counts as sat', () => {
  it.each([['never saved', {}], ['saved empty', { inspection_outcomes: [] }], ['none counts', { inspection_outcomes: [{ id: 'done' }, { id: 'old', counts_as_sit: true, active: false }] }]])('%s: sat is hidden, refused, and the owner is told why', async (_n, over) => {
    const db = world()
    db.tables.orgs[0].settings = over
    const s = (await loadPointsSettings(db.client, ORG, owner))!
    expect(s.metrics).toEqual(['doors', 'contacts', 'set', 'sales'])
    expect([s.values.sat, s.noSat]).toEqual([0, expect.stringMatching(/Appointment sat can't earn points yet/)])
    expect(await turnOn(db, '2027-01-03T12:00:00Z')).toMatchObject({ ok: false, status: 400, error: s.noSat })
    expect(await turnOn(db, '2027-01-03T12:00:00Z', { values: s.values })).toEqual({ ok: true })
    expect((await loadEarnInfo(db.client, ORG, closer, new Date('2027-01-04T12:00:00Z'))).actions.map((a) => a.metric)).toEqual(['doors', 'contacts', 'set', 'sales'])
  })
  it('has the line for nobody else', async () => {
    expect((await loadPointsSettings(world().client, ORG, owner))!.noSat).toBeNull()
  })
})

describe('two owners at once', () => {
  it('both press Save from the same screen: one is kept, the other is told', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    const version = current(db)
    const save = (who: typeof owner, doors: number) => savePointValues(db.client, ORG, who, { on: true, values: { ...VALUES, doors }, caps: CAPS, version }, new Date('2027-01-04T12:00:00Z'))
    const answers = await Promise.all([save(owner, 7), save(admin, 9)])
    expect(answers.filter((a) => a.ok)).toHaveLength(1)
    expect(answers.find((a) => !a.ok)).toMatchObject({ status: 409, error: expect.stringMatching(/Changed by someone else/) })
    expect(readVersions(setOf(db))).toHaveLength(2)
    expect(readVersions(setOf(db))[1].values.doors).toBe(answers[0].ok ? 7 : 9)
  })
  it('another setting saved in the middle is kept, and the save still goes through', async () => {
    const db = world()
    ;(fetchPeriodMetricRows as jest.Mock).mockImplementationOnce(async () => {
      Object.assign(db.tables.orgs[0], { settings: { ...(db.tables.orgs[0].settings as object), company_phone: '555' }, updated_at: 'someone' })
      return NONE
    })
    expect(await turnOn(db, '2027-01-03T12:00:00Z')).toEqual({ ok: true })
    expect(setOf(db)).toMatchObject({ company_phone: '555', sisu: { points: { versions: [expect.objectContaining({ on: true })] } } })
  })
  it('the start is never before the list of earlier work was read', async () => {
    const db = world()
    ;(fetchPeriodMetricRows as jest.Mock).mockImplementationOnce(async () => new Promise((ok) => setTimeout(() => ok(NONE), 60)))
    await turnOn(db, '2027-01-03T12:00:00Z')
    expect(Date.parse(current(db)!) - Date.parse('2027-01-03T12:00:00Z')).toBeGreaterThanOrEqual(55)
    expect((db.tables.sisu_audit_log.find((r) => r.action === 'points.worked_before')!.detail as { at: string }).at).toBe(current(db))
  })
})

describe('what the owner and people see', () => {
  it('days that did not get in are named, and gone once they are in', async () => {
    const db = world()
    await turnOn(db, '2027-01-04T12:00:00Z')
    const late = async (at: string) => (await loadPointsSettings(db.client, ORG, owner, new Date(at)))!.lateSince
    expect(await late('2027-01-08T05:30:00Z')).toBeNull() // the newest day gets a few hours
    expect(await late('2027-01-08T09:00:00Z')).toBe('Mon, Jan 4')
    await settleWorkPoints(db.client, ORG, new Date('2027-01-08T09:00:00Z'))
    expect(await late('2027-01-08T09:00:00Z')).toBeNull()
    expect(await late('2027-01-10T12:00:00Z')).toBe('Tue, Jan 5')
  })
  it('days given up on are written down once, even when the run after it keeps failing', async () => {
    const db = world()
    await turnOn(db, '2027-01-04T12:00:00Z')
    ;(fetchPeriodMetricRows as jest.Mock).mockRejectedValue(new Error('timeout'))
    for (const h of ['12', '13', '14']) await expect(settleWorkPoints(db.client, ORG, new Date(`2027-02-10T${h}:00:00Z`))).rejects.toThrow('timeout')
    expect(db.tables.sisu_audit_log.filter((r) => r.action === 'points.days_not_paid')).toHaveLength(1)
  })
  it('owners and office staff are told they do not earn; managers and reps on a board are not', async () => {
    const db = world()
    const earns = await Promise.all([owner, admin, ops, manager, closer, setter].map(async (p) => (await loadEarnInfo(db.client, ORG, p)).earns))
    expect(earns).toEqual([false, false, false, true, true, true])
  })
  it('a failed read never tells a rep they earn nothing', async () => {
    const db = world()
    const inner = db.client as unknown as { from: (t: string) => object }
    const bad: any = new Proxy({}, { get: (_t, k) => (k === 'maybeSingle' ? async () => ({ data: null, error: { message: 'timeout' } }) : () => bad) })
    const client = { ...(db.client as object), from: (t: string) => (t === 'users' ? { select: () => bad } : inner.from(t)) } as never
    expect((await loadEarnInfo(client, ORG, closer)).earns).toBe(true)
  })
  it('a hidden action never counts as the one that pays', async () => {
    const db = world({ features: { canvassing: false } })
    expect(await turnOn(db, '2027-01-03T12:00:00Z', { values: { doors: 5, contacts: 5, set: 0, sat: 0, sales: 0 } })).toMatchObject({ ok: false, status: 400 })
  })
  it('history shows a day of work as one line; other rows stay as they are', () => {
    const w = (id: string, delta: number, reason: string, user_id = 'a') => ({ id, user_id, delta, reason, created_at: '2027-01-08T05:00:00Z', source: 'work' })
    const other = { id: 'p', user_id: 'a', delta: 300, reason: '1st place · Friday blitz', created_at: '2027-01-08T06:00:00Z', source: 'contest_place' }
    expect(groupWorkDays([other, w('1', 42, '42 doors · Mon, Jan 4'), w('2', 50, 'Sale · Mon, Jan 4'), w('3', 50, 'Sale · Mon, Jan 4'), w('4', 1, 'Door knocked · Sun, Jan 3'), w('5', 9, '9 doors · Mon, Jan 4', 'b')]).map((r) => [r.id, r.delta, r.reason])).toEqual([
      ['p', 300, '1st place · Friday blitz'], ['1', 142, 'Mon, Jan 4: 42 doors, Sale ×2'], ['4', 1, 'Sun, Jan 3: Door knocked'], ['5', 9, 'Mon, Jan 4: 9 doors'],
    ])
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
    expect(setOf(db).sisu).toBeUndefined()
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
    await endFocus(db, '2027-01-07T18:00:00Z')
    expect([at(db, '2027-01-05T17:00:00Z'), at(db, '2027-01-05T19:00:00Z'), at(db, '2027-01-07T19:00:00Z')]).toEqual([20, 40, 20])
    expect(db.tables.sisu_audit_log.map((r) => r.action)).toEqual(expect.arrayContaining(['points.focus_saved', 'points.focus_ended']))
  })
  it('people read it in words with the day it ends, and the usual value beside it; over = gone', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    await focus(db, '2027-01-03T13:00:00Z')
    const during = await loadEarnInfo(db.client, ORG, closer, new Date('2027-01-07T12:00:00Z'))
    expect(during).toMatchObject({ on: true, focus: ['Appointments sat are worth double through Sun, Jan 10.'], earns: true })
    expect(during.actions.find((a) => a.metric === 'sat')).toMatchObject({ label: 'Appointment sat', points: 40, usual: 20 })
    for (const day of ['2027-01-04T12:00:00Z', '2027-01-11T05:00:00Z']) expect(await loadEarnInfo(db.client, ORG, closer, new Date(day))).toMatchObject({ focus: [] })
  })
  it('a company without canvassing sees no doors or contacts, for reps or in the settings', async () => {
    const db = world({ features: { canvassing: false } })
    await turnOn(db, '2027-01-03T12:00:00Z')
    expect((await loadEarnInfo(db.client, ORG, closer, new Date('2027-01-04T12:00:00Z'))).actions.map((a) => a.metric)).toEqual(['set', 'sat', 'sales'])
    expect((await loadPointsSettings(db.client, ORG, owner))!.metrics).toEqual(['set', 'sat', 'sales'])
  })
  it('two at once: this week\'s keeps running while next week\'s is lined up; the same action on the same days is refused; one ended leaves the other', async () => {
    const db = world()
    await turnOn(db, '2027-01-03T12:00:00Z')
    await focus(db, '2027-01-05T12:00:00Z')
    expect(await focus(db, '2027-01-07T12:00:00Z', { startsOn: '2027-01-11', endsOn: '2027-01-17', times: 3 })).toEqual({ ok: true })
    expect([at(db, '2027-01-08T12:00:00Z'), at(db, '2027-01-12T12:00:00Z'), at(db, '2027-01-18T12:00:00Z')]).toEqual([40, 60, 20])
    expect(await focus(db, '2027-01-07T12:01:00Z', { startsOn: '2027-01-10', endsOn: '2027-01-12' })).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/already has a focus from Tue, Jan 5 to Sun, Jan 10/) })
    expect(await focus(db, '2027-01-07T12:02:00Z', { metrics: ['doors'], startsOn: '2027-01-10', endsOn: '2027-01-12' })).toEqual({ ok: true })
    const count = readVersions(setOf(db)).length
    expect(await focus(db, '2027-01-07T12:03:00Z', { startsOn: '2027-01-11', endsOn: '2027-01-17', times: 3 })).toEqual({ ok: true }) // sent again
    expect(readVersions(setOf(db))).toHaveLength(count)
    await endFocus(db, '2027-01-07T13:00:00Z')
    expect([at(db, '2027-01-08T12:00:00Z'), at(db, '2027-01-12T12:00:00Z')]).toEqual([20, 60])
    expect((await loadPointsSettings(db.client, ORG, owner, new Date('2027-01-08T12:00:00Z')))!.focuses.map((f) => [f.metrics, f.live])).toEqual([[['doors'], false], [['sat'], false]])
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
    const v = (from: string) => ({ from, on: true, values: VALUES, caps: CAPS, focuses: [] })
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
