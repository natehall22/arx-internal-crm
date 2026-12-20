/**
 * "Start on several lots" (sod crews on 2–3 adjacent lots): ONE open work entry per person carries the lots; job time is split
 * evenly over them for every job-time reader (job labor cost, dashboard seconds, crew incentives' time on site), payroll hours
 * are exactly what one ordinary clock gives, and "Done with this lot" re-splits the rest from that moment.
 */
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const saveHoursEntries = jest.fn(async (_c: unknown, _i: unknown) => ({ ok: true, saved: [] }))
jest.mock('@/lib/payroll-hours', () => ({
  saveHoursEntries: (c: unknown, i: unknown) => saveHoursEntries(c, i),
  loadPlanForWeek: async () => ({ hourly_rate_override: 20, comp_plans: null }),
}))

import { applyClockTap, loadClockState, loadTimeWeek, loadWorkSecondsByJob, loadWorkSecondsByStop, readOnStops, type ClockActor } from '@/lib/time-tracking-db'
import { allocateShiftTime, entryFromRow, entryStops, localTimeToInstant, parseClockTap, stopShareSeconds, type ClockTap, type TimeEntry } from '@/lib/time-tracking'
import { timeOnSite } from '@/lib/crew-incentives'
import { averageHoursPerUnit, summarizeJobLabor } from '@/lib/job-labor'
import { optimistic } from '@/components/time/useClock'
import { loadJobLabor } from '@/lib/job-labor-db'

const TZ = DEFAULT_TIMEZONE
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const WO = (n: number) => `11111111-1111-4111-8111-00000000000${n}`
const JOB = (n: number) => `22222222-2222-4222-8222-00000000000${n}`
const T = (hm: string, ymd = '2026-06-10') => localTimeToInstant(ymd, hm, TZ)!
const crew: ClockActor = { via: 'crew_link', orgId: 'org1', subId: 's1' }

function seed() {
  return createFakeDb({
    orgs: [{ id: 'org1', timezone: TZ }],
    users: [
      { id: U1, org_id: 'org1', full_name: 'Lead Larry', active: true },
      { id: U2, org_id: 'org1', full_name: 'Crew Carla', active: true },
    ],
    sub_contractors: [{ id: 's1', org_id: 'org1', company_name: 'Sod Team', tracks_time: true, active: true }],
    crew_members: [
      { id: 'cm1', org_id: 'org1', sub_id: 's1', user_id: U1, is_lead: true },
      { id: 'cm2', org_id: 'org1', sub_id: 's1', user_id: U2, is_lead: false },
    ],
    work_orders: [
      { id: WO(1), org_id: 'org1', assigned_sub_id: 's1', job_id: JOB(1), status: 'scheduled', title: 'Sod — Lot 1' },
      { id: WO(2), org_id: 'org1', assigned_sub_id: 's1', job_id: JOB(2), status: 'scheduled', title: 'Sod — Lot 2' },
      { id: WO(3), org_id: 'org1', assigned_sub_id: 's1', job_id: JOB(3), status: 'scheduled', title: 'Sod — Lot 3' },
      { id: WO(4), org_id: 'org1', assigned_sub_id: 's1', job_id: null, status: 'scheduled', title: 'Mow — no job' },
      { id: WO(5), org_id: 'org1', assigned_sub_id: 's1', job_id: JOB(5), status: 'scheduled', title: 'T&M' },
    ],
    production_jobs: [1, 2, 3].map((n) => ({ id: JOB(n), org_id: 'org1', job_number: `26-01${n}`, status: 'scheduled', billing_mode: 'fixed' })).concat([{ id: JOB(5), org_id: 'org1', job_number: '26-0105', status: 'scheduled', billing_mode: 'time_materials' }]),
    time_entries: [],
    time_entry_changes: [],
    job_cost_lines: [],
    payroll_periods: [],
    payroll_rep_hours: [],
  })
}

let k = 0
function tap(action: ClockTap['action'], at: Date, extra: Record<string, unknown> = {}): ClockTap {
  const people = ['clock_in', 'clock_out'].includes(action) && !('userIds' in extra) ? { userIds: [U1, U2] } : {}
  const p = parseClockTap({ tapId: `lot-${String(++k).padStart(8, '0')}`, action, at: at.toISOString(), deviceNow: at.toISOString(), ...people, ...extra })
  if ('error' in p) throw new Error(p.error)
  return p.tap
}
const openWork = (db: ReturnType<typeof seed>) => db.tables.time_entries.filter((e) => e.kind === 'work' && !e.ended_at && !e.removed_at)
const costOf = (db: ReturnType<typeof seed>, jobId: string) => db.tables.job_cost_lines.filter((l) => l.job_id === jobId && l.status !== 'archived').reduce((s, l) => s + Number(l.amount), 0)
const lastHours = () => (saveHoursEntries.mock.calls.at(-1)![1] as { entries: Array<{ regular_hours: number }> }).entries[0].regular_hours

beforeEach(() => saveHoursEntries.mockClear())

describe('split math (pure)', () => {
  const e = (n: number) => ({ workOrderId: WO(1), jobId: JOB(1), sharedStops: Array.from({ length: n }, (_, i) => ({ workOrderId: WO(i + 1), jobId: JOB(i + 1) })) })
  it('2 and 3 lots: even parts that add up to the stretch exactly (no second lost or doubled)', () => {
    for (const secs of [3600, 3601, 10_799, 1]) {
      for (const n of [2, 3]) {
        const parts = Array.from({ length: n }, (_, i) => stopShareSeconds(e(n), secs, (s) => s.jobId === JOB(i + 1)))
        expect(parts.reduce((a, b) => a + b, 0)).toBe(secs)
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1)
      }
    }
    expect(stopShareSeconds(e(3), 10_800, (s) => s.jobId === JOB(2))).toBe(3600)
  })
  it('an ordinary entry is whole on its stop and 0 elsewhere', () => {
    const one = { workOrderId: WO(1), jobId: JOB(1), sharedStops: null }
    expect(entryStops(one)).toEqual([{ workOrderId: WO(1), jobId: JOB(1) }])
    expect(stopShareSeconds(one, 777, (s) => s.jobId === JOB(1))).toBe(777)
    expect(stopShareSeconds(one, 777, (s) => s.jobId === JOB(2))).toBe(0)
  })
  it('parseClockTap: several lots only on clock_in, ids checked, one id = ordinary', () => {
    const base = { tapId: 'abcdefgh1', at: T('07:00').toISOString(), deviceNow: T('07:00').toISOString(), userIds: [U1] }
    expect(parseClockTap({ ...base, action: 'clock_in', workOrderIds: [WO(1), WO(2), WO(1)] })).toMatchObject({ tap: { workOrderId: WO(1), workOrderIds: [WO(1), WO(2)] } })
    expect(parseClockTap({ ...base, action: 'clock_in', workOrderIds: [WO(2)] })).toMatchObject({ tap: { workOrderId: WO(2), workOrderIds: [] } })
    expect(parseClockTap({ ...base, action: 'clock_out', workOrderIds: [WO(1), WO(2)] })).toEqual({ error: 'Bad stop list' })
    expect(parseClockTap({ ...base, action: 'clock_in', workOrderIds: ['nope', WO(2)] })).toEqual({ error: 'Bad stop list' })
    expect(parseClockTap({ ...base, action: 'clock_in', workOrderId: WO(3) })).toMatchObject({ tap: { workOrderId: WO(3), workOrderIds: [] } })
  })
})

describe('crew taps on several lots', () => {
  it('3 lots, 3 hours, 2 people: one open entry each, each job costs 1 h × 2 × $20, payroll 3 h each', async () => {
    const db = seed()
    expect(await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderIds: [WO(1), WO(2), WO(3)] }), T('07:00'))).toEqual({ ok: true, done: 2 })
    expect(openWork(db)).toHaveLength(2)
    expect(openWork(db)[0]).toMatchObject({ work_order_id: WO(1), production_job_id: JOB(1), shared_work_order_ids: [WO(1), WO(2), WO(3)], shared_job_ids: [JOB(1), JOB(2), JOB(3)] })
    const state = await loadClockState(db.client, crew, T('08:00'))
    expect(state.people[0].open).toMatchObject({ workOrderId: WO(1), workOrderIds: [WO(1), WO(2), WO(3)] })
    // The same set again = already here (nothing closes or opens).
    expect(await applyClockTap(db.client, crew, tap('clock_in', T('08:00'), { workOrderIds: [WO(3), WO(1), WO(2)] }), T('08:00'))).toEqual({ ok: true, done: 0 })
    await applyClockTap(db.client, crew, tap('clock_out', T('10:00')), T('10:00'))
    expect(openWork(db)).toHaveLength(0)
    expect(lastHours()).toBe(3)
    for (const n of [1, 2, 3]) expect(costOf(db, JOB(n))).toBeCloseTo(40, 6)
    const byJob = await loadWorkSecondsByJob(db.client, 'org1', { fromIso: T('00:00').toISOString(), toIso: T('23:59').toISOString(), jobIds: [JOB(1), JOB(2), JOB(3)] })
    expect(Array.from(byJob!.values()).reduce((a, b) => a + b, 0)).toBe(2 * 3 * 3600)
    expect(byJob!.get(JOB(2))).toBe(2 * 3600)
    const byStop = await loadWorkSecondsByStop(db.client, 'org1', { fromIso: T('00:00').toISOString(), toIso: T('23:59').toISOString(), workOrderIds: [WO(3)] })
    expect(byStop!.get(WO(3))).toBe(2 * 3600)
    const week = await loadTimeWeek(db.client, 'org1', T('10:00'), T('10:05'))
    expect(week.people[0].entries.find((x) => x.kind === 'work')!.where).toBe('Sod — Lot 1 + Sod — Lot 2 + Sod — Lot 3 (split evenly)')
  })

  it('"Done with this lot" re-splits the rest from that moment; totals and pay unchanged', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderIds: [WO(1), WO(2), WO(3)] }), T('07:00'))
    await applyClockTap(db.client, crew, tap('clock_in', T('08:30'), { workOrderIds: [WO(1), WO(2)] }), T('08:30'))
    expect(openWork(db)).toHaveLength(2) // still one per person
    await applyClockTap(db.client, crew, tap('clock_in', T('09:30'), { workOrderId: WO(1) }), T('09:30'))
    expect(openWork(db).every((e) => e.shared_work_order_ids == null && e.work_order_id === WO(1))).toBe(true)
    await applyClockTap(db.client, crew, tap('clock_out', T('10:00')), T('10:00'))
    // Lot 1: 0.5 + 0.5 + 0.5 h; lot 2: 0.5 + 0.5 h; lot 3: 0.5 h — per person, × 2 people × $20.
    expect(costOf(db, JOB(1))).toBeCloseTo(60, 6)
    expect(costOf(db, JOB(2))).toBeCloseTo(40, 6)
    expect(costOf(db, JOB(3))).toBeCloseTo(20, 6)
    expect(costOf(db, JOB(1)) + costOf(db, JOB(2)) + costOf(db, JOB(3))).toBeCloseTo(3 * 2 * 20, 6)
    expect(lastHours()).toBe(3)
  })

  it('2 lots: half each; refused for a stop with no job and for an hourly (T&M) job', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderIds: [WO(1), WO(2)] }), T('07:00'))
    await applyClockTap(db.client, crew, tap('clock_out', T('08:00')), T('08:00'))
    expect(costOf(db, JOB(1))).toBeCloseTo(20, 6)
    expect(costOf(db, JOB(2))).toBeCloseTo(20, 6)
    expect(await applyClockTap(db.client, crew, tap('clock_in', T('09:00'), { workOrderIds: [WO(1), WO(4)] }), T('09:00'))).toMatchObject({ ok: false, status: 400 })
    expect(await applyClockTap(db.client, crew, tap('clock_in', T('09:00'), { workOrderIds: [WO(1), WO(5)] }), T('09:00'))).toMatchObject({ ok: false, status: 400 })
    db.tables.work_orders[1].assigned_sub_id = 's9'
    expect(await applyClockTap(db.client, crew, tap('clock_in', T('09:00'), { workOrderIds: [WO(1), WO(2)] }), T('09:00'))).toMatchObject({ ok: false, status: 404 })
    expect(openWork(db)).toHaveLength(0)
  })

  it('an ordinary one-stop clock writes no shared columns (rows unchanged)', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderId: WO(1) }), T('07:00'))
    expect(openWork(db).every((e) => !('shared_work_order_ids' in e) && !('shared_job_ids' in e))).toBe(true)
  })

  it('before migration 202612190110: a several-lots tap is refused with a plain sentence, nothing left open twice', async () => {
    const db = seed()
    const c = db.client as unknown as { from: (t: string) => unknown }
    const realFrom = c.from.bind(c)
    c.from = (t: string) => {
      const b = realFrom(t) as unknown as Record<string, unknown>
      if (t !== 'time_entries') return b
      const ins = (b.insert as (r: Record<string, unknown>) => unknown).bind(b)
      b.insert = (r: Record<string, unknown>) => ('shared_job_ids' in r ? Promise.resolve({ data: null, error: { code: 'PGRST204', message: "Could not find the 'shared_job_ids' column of 'time_entries' in the schema cache" } }) : ins(r))
      return b
    }
    const r = await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderIds: [WO(1), WO(2)] }), T('07:00'))
    expect(r).toMatchObject({ ok: false, status: 503, permanent: true })
    expect((r as { error: string }).error).toMatch(/several lots/)
  })
})

describe('other readers', () => {
  it('readOnStops falls back to the plain filter when the shared column is missing', async () => {
    const calls: Array<string | null> = []
    const res = await readOnStops('production_job_id', [JOB(1)], async (f) => {
      calls.push(f)
      return f ? { data: null, error: { code: '42703', message: 'column time_entries.shared_job_ids does not exist' } } : { data: [1], error: null }
    })
    expect(calls).toEqual([`production_job_id.in.(${JOB(1)}),shared_job_ids.ov.{${JOB(1)}}`, null])
    expect(res.data).toEqual([1])
  })

  it('crew incentives: the crew’s stretch on 3 lots counts a third on each; ordinary entries unchanged', () => {
    const row = (u: string, s: string, e: string, shared: boolean): TimeEntry =>
      entryFromRow({ id: `${u}${s}`, user_id: u, work_order_id: WO(1), production_job_id: JOB(1), kind: 'work', started_at: s, ended_at: e, source: 'lead_tap', ...(shared ? { shared_work_order_ids: [WO(1), WO(2), WO(3)], shared_job_ids: [JOB(1), JOB(2), JOB(3)] } : {}) })
    const s = T('07:00').toISOString()
    const e = T('10:00').toISOString()
    expect(timeOnSite([row(U1, s, e, true), row(U2, s, e, true)], WO(2)).hours).toBeCloseTo(1, 6)
    expect(timeOnSite([row(U1, s, e, false), row(U2, s, e, false)], WO(1)).hours).toBeCloseTo(3, 6)
    expect(timeOnSite([row(U1, s, e, false)], WO(2)).hours).toBeNull()
  })

  it('day-clock time no stop covers is shared over every lot of a several-lots entry', () => {
    const base = { user_id: U1, source: 'lead_tap' }
    const entries = [
      entryFromRow({ ...base, id: 'sh', kind: 'shift', started_at: T('06:00').toISOString(), ended_at: T('11:00').toISOString() }),
      entryFromRow({ ...base, id: 'w', kind: 'work', work_order_id: WO(1), production_job_id: JOB(1), started_at: T('07:00').toISOString(), ended_at: T('10:00').toISOString(), shared_work_order_ids: [WO(1), WO(2)], shared_job_ids: [JOB(1), JOB(2)] }),
    ]
    const { stops } = allocateShiftTime(entries, {})
    expect(stops.map((x) => x.allocatedSeconds).sort()).toEqual([3600, 3600]) // 2 h uncovered, 1 h to each lot
  })

  it('DST: a shared stretch over the March and November clock changes splits the REAL elapsed time', async () => {
    for (const [ymd, from, to, realHours] of [['2026-03-08', '01:00', '05:00', 3], ['2026-11-01', '00:30', '02:30', 3]] as const) {
      const db = seed()
      await applyClockTap(db.client, crew, tap('clock_in', T(from, ymd), { workOrderIds: [WO(1), WO(2)], userIds: [U1] }), T(from, ymd))
      await applyClockTap(db.client, crew, tap('clock_out', T(to, ymd), { userIds: [U1] }), T(to, ymd))
      expect((T(to, ymd).getTime() - T(from, ymd).getTime()) / 3_600_000).toBe(realHours)
      expect(lastHours()).toBe(realHours)
      expect(costOf(db, JOB(1))).toBeCloseTo((realHours / 2) * 20, 6)
      expect(costOf(db, JOB(2))).toBeCloseTo((realHours / 2) * 20, 6)
    }
  })
})

describe('job labor (hours per job / per person, averages per pallet)', () => {
  const shared = (u: string, from: string, to: string) =>
    entryFromRow({ id: `${u}-${from}`, user_id: u, sub_id: 's1', work_order_id: WO(1), production_job_id: JOB(1), kind: 'work', started_at: T(from).toISOString(), ended_at: T(to).toISOString(), source: 'lead_tap', shared_work_order_ids: [WO(1), WO(2)], shared_job_ids: [JOB(1), JOB(2)] })
  const base = { names: new Map([[U1, 'Larry'], [U2, 'Carla']]), timeZone: TZ, dayFirst: false, tradeOfStop: (w: string) => (w === WO(2) ? 'landscaping' : 'sod'), jobTrade: null, tradeLabel: (x: string) => x, personEntries: new Map() }

  it('2 lots: each lot gets half of every person’s hours and of the on-site time; trade read from THIS lot’s stop', () => {
    const work = [shared(U1, '07:00', '11:00'), shared(U2, '07:00', '11:00')]
    for (const [jobId, trade] of [[JOB(1), 'sod'], [JOB(2), 'landscaping']] as const) {
      const s = summarizeJobLabor({ ...base, jobWork: work, jobId })
      expect(s.crewSeconds).toBe(2 * 2 * 3600)
      expect(s.people.map((p) => p.seconds)).toEqual([2 * 3600, 2 * 3600])
      expect(s.onSiteSeconds).toBe(2 * 3600)
      expect(s.byWorkType).toEqual([expect.objectContaining({ trade, seconds: 4 * 3600 })])
    }
    // Without a job id (old callers) an entry counts whole, exactly as before.
    expect(summarizeJobLabor({ ...base, jobWork: work }).crewSeconds).toBe(2 * 4 * 3600)
  })

  it('loadJobLabor reads the shared entries for each lot (readOnStops) and the per-pallet average reflects the split', async () => {
    const db = seed()
    db.tables.sub_contractors[0].name = 'Sod Team'
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderIds: [WO(1), WO(2)] }), T('07:00'))
    await applyClockTap(db.client, crew, tap('clock_out', T('11:00')), T('11:00'))
    const res = await loadJobLabor(db.client, 'org1', [JOB(1), JOB(2)], { trades: [] })
    expect(res!.byJob.get(JOB(1))!.crewSeconds).toBe(2 * 2 * 3600)
    expect(res!.byJob.get(JOB(2))!.crewSeconds).toBe(2 * 2 * 3600)
    // Lot 1: 4 pallets, lot 2: 4 pallets → 8 crew hours over 8 pallets = 1 h per pallet (not 2: the time is not counted twice).
    const avg = averageHoursPerUnit([JOB(1), JOB(2)].map((jobId) => ({ jobId, crewSeconds: res!.byJob.get(jobId)!.crewSeconds, crewSize: 2, units: 4, unitSource: 'used' as const, crewKey: 's1', crewName: 'Sod Team' })))
    expect(avg.crewHours).toBe(8)
    expect(avg.hoursPerUnit).toBe(1)
  })
})

describe('review fixes', () => {
  it('readOnStops refuses more than 100 ids in one read (each id is sent twice)', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `id${i}`)
    await expect(readOnStops('production_job_id', ids, async () => ({ data: [], error: null }))).rejects.toThrow(/at most 100/)
  })

  it('on-site time merges overlapping several-lots stretches (union), then takes this lot’s share', () => {
    const row = (u: string, from: string, to: string): TimeEntry =>
      entryFromRow({ id: `${u}${from}`, user_id: u, sub_id: 's1', work_order_id: WO(1), production_job_id: JOB(1), kind: 'work', started_at: T(from).toISOString(), ended_at: T(to).toISOString(), source: 'lead_tap', shared_work_order_ids: [WO(1), WO(2)], shared_job_ids: [JOB(1), JOB(2)] })
    // Larry 7–10, Carla 8–11 on the same two lots: on site 7–11 = 4 h, half on each lot = 2 h (not 3 h).
    const work = [row(U1, '07:00', '10:00'), row(U2, '08:00', '11:00')]
    expect(timeOnSite(work, WO(2)).hours).toBeCloseTo(2, 6)
    const s = summarizeJobLabor({ names: new Map(), timeZone: TZ, dayFirst: false, tradeOfStop: () => null, jobTrade: null, tradeLabel: (x: string) => x, personEntries: new Map(), jobWork: work, jobId: JOB(2) })
    expect(s.onSiteSeconds).toBe(2 * 3600)
    expect(s.crewSeconds).toBe(3 * 3600) // 1.5 h each
  })

  it('the phone’s optimistic picture for a several-lots tap: one clock on every lot, machines on those lots kept', () => {
    const at = T('07:00').toISOString()
    const base = { ready: true, people: [{ userId: U1, name: 'Larry', isLead: true, open: null, onBreak: false, travelling: false }], equipment: [{ entryId: 'm1', name: 'Tractor', workOrderId: WO(2), startedAt: at }, { entryId: 'm2', name: 'Skid', workOrderId: WO(4), startedAt: at }], equipmentChoices: [], finishQuestions: [], captureLocation: false, timeZone: TZ } as unknown as Parameters<typeof optimistic>[0]
    const s = optimistic(base, 'clock_in', { workOrderIds: [WO(1), WO(2)], userIds: [U1] }, at)
    expect(s.people[0].open).toMatchObject({ workOrderId: WO(1), workOrderIds: [WO(1), WO(2)] })
    expect(s.equipment.map((e) => e.entryId)).toEqual(['m1'])
  })
})
