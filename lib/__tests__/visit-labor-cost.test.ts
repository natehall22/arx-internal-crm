/**
 * Crew labor cost by work day (syncTimeFeeds, the ONE writer): visits with no job get a visit_labor_costs row, jobs get one
 * job_cost_lines row per work day, shared day-clock time reaches visits, no-rate hours are counted (never a silent $0), days
 * follow the company time zone across both clock changes and a quarter end, re-syncs are idempotent, pre-daily weekly lines are
 * replaced, and the old weekly shape is kept byte-for-byte until the migration is applied.
 */
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const saveHoursEntries = jest.fn(async (_c: unknown, _i: unknown) => ({ ok: true, saved: [] }))
const NO_RATE = 'aaaaaaaa-0000-4000-8000-000000000002'
jest.mock('@/lib/payroll-hours', () => ({
  saveHoursEntries: (c: unknown, i: unknown) => saveHoursEntries(c, i),
  // U1 earns $20 an hour; U2 has no pay rate.
  loadPlanForWeek: async (_a: unknown, userId: string) => (userId === NO_RATE ? null : { hourly_rate_override: 20, comp_plans: null }),
}))

import { addTimeEntry, applyClockTap, editTimeEntry, removeTimeEntry, resyncPreDailyClockLines, syncTimeFeeds, type ClockActor } from '@/lib/time-tracking-db'
import { localDayWindows, localTimeToInstant, parseClockTap, type ClockTap } from '@/lib/time-tracking'

const TZ = DEFAULT_TIMEZONE
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const U2 = NO_RATE
const OFFICE = 'aaaaaaaa-0000-4000-8000-000000000009'
const VISIT = '11111111-1111-4111-8111-000000000003' // a plan visit with no job
const VISIT2 = '11111111-1111-4111-8111-000000000004' // another visit with no job
const ON_JOB = '11111111-1111-4111-8111-000000000001' // a visit that belongs to JOB1
const JOB1 = '22222222-2222-4222-8222-000000000001'
const T = (hm: string, ymd = '2026-06-10') => localTimeToInstant(ymd, hm, TZ)!
const H = 3_600_000

function seed(extra: Record<string, unknown[]> = {}) {
  return createFakeDb(
    {
      orgs: [{ id: 'org1', timezone: TZ }],
      users: [
        { id: U1, org_id: 'org1', full_name: 'Lead Larry', active: true },
        { id: U2, org_id: 'org1', full_name: 'Crew Carla', active: true },
        { id: OFFICE, org_id: 'org1', full_name: 'Office', active: true },
      ],
      sub_contractors: [{ id: 's1', org_id: 'org1', company_name: 'Green Team', tracks_time: true, active: true }],
      crew_members: [
        { id: 'cm1', org_id: 'org1', sub_id: 's1', user_id: U1, is_lead: true },
        { id: 'cm2', org_id: 'org1', sub_id: 's1', user_id: U2, is_lead: false },
      ],
      work_orders: [
        { id: VISIT, org_id: 'org1', assigned_sub_id: 's1', job_id: null, status: 'scheduled', title: 'Mow' },
        { id: VISIT2, org_id: 'org1', assigned_sub_id: 's1', job_id: null, status: 'scheduled', title: 'Edge' },
        { id: ON_JOB, org_id: 'org1', assigned_sub_id: 's1', job_id: JOB1, status: 'scheduled', title: 'Mulch' },
      ],
      production_jobs: [{ id: JOB1, org_id: 'org1', job_number: '26-0141', status: 'scheduled', estimated_duration_hours: null }],
      time_entries: [],
      time_entry_changes: [],
      job_cost_lines: [],
      visit_labor_costs: [],
      payroll_periods: [],
      payroll_rep_hours: [],
      ...extra,
    },
    {
      unique: {
        time_entries: [{ name: 'time_entries_tap_once', cols: ['org_id', 'client_tap_id', 'kind', 'user_id'] }],
        job_cost_lines: [{ name: 'job_cost_lines_time_day_once', cols: ['job_id', 'time_week_ending', 'incurred_on'] }],
      },
    }
  )
}
type Db = ReturnType<typeof seed>

let k = 0
function tap(action: ClockTap['action'], at: Date, extra: Record<string, unknown> = {}): ClockTap {
  const p = parseClockTap({ tapId: `tap-${String(++k).padStart(8, '0')}`, action, at: at.toISOString(), deviceNow: at.toISOString(), ...extra })
  if ('error' in p) throw new Error(p.error)
  return p.tap
}
const crew: ClockActor = { via: 'crew_link', orgId: 'org1', subId: 's1' }
const work = (db: Db, userId: string, where: { workOrderId?: string; jobId?: string }, from: Date, to: Date) =>
  addTimeEntry(db.client, 'org1', OFFICE, { userId, kind: 'work', ...where, startedAt: from.toISOString(), endedAt: to.toISOString() }, 'typed')
const visits = (db: Db) => db.tables.visit_labor_costs.map((r) => ({ wo: r.work_order_id, day: r.work_date, week: r.week_ending, amount: r.amount, seconds: r.seconds, allocated: r.allocated_seconds, unpriced: r.unpriced_seconds }))
const liveJobLines = (db: Db) => db.tables.job_cost_lines.filter((l) => !l.deleted_at)

let errors: jest.SpyInstance
beforeEach(() => {
  saveHoursEntries.mockClear()
  errors = jest.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  // The feed's failures are caught and logged by its callers: a logged error here is a failed feed.
  expect(errors).not.toHaveBeenCalled()
  errors.mockRestore()
})

describe('visit with no job', () => {
  it('is costed on its own row: clocked time × rate, dated the work day, with its pay week; no job line', async () => {
    const db = seed()
    expect(await work(db, U1, { workOrderId: VISIT }, T('07:00'), T('09:30'))).toMatchObject({ ok: true })
    // Legacy Thu–Wed pay week: Wed 10 June closes the week.
    expect(visits(db)).toEqual([{ wo: VISIT, day: '2026-06-10', week: '2026-06-10', amount: 50, seconds: 9000, allocated: 0, unpriced: 0 }])
    expect(db.tables.job_cost_lines).toHaveLength(0)
    expect(db.tables.visit_labor_costs[0].org_id).toBe('org1')
  })

  it('a visit that belongs to a job costs to the job only, never both', async () => {
    const db = seed()
    await work(db, U1, { workOrderId: ON_JOB }, T('07:00'), T('09:00'))
    expect(visits(db)).toEqual([])
    expect(liveJobLines(db).map((l) => [l.job_id, l.amount, l.incurred_on, l.time_week_ending])).toEqual([[JOB1, 40, '2026-06-10', '2026-06-10']])
  })

  it('breaks come off (same rules as jobs)', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderId: VISIT, userIds: [U1] }), T('07:00'))
    await applyClockTap(db.client, crew, tap('break_start', T('08:00'), { userIds: [U1] }), T('08:00'))
    await applyClockTap(db.client, crew, tap('break_end', T('08:30'), { userIds: [U1] }), T('08:30'))
    await applyClockTap(db.client, crew, tap('clock_out', T('10:00'), { userIds: [U1] }), T('10:00'))
    expect(visits(db)).toEqual([expect.objectContaining({ wo: VISIT, amount: 50, seconds: 9000 })])
  })

  it('day-clock time no stop covers is shared over the day’s stops, visits included', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, tap('day_start', T('06:00'), { userIds: [U1] }), T('06:00'))
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderId: VISIT, userIds: [U1] }), T('07:00'))
    await applyClockTap(db.client, crew, tap('clock_out', T('09:00'), { userIds: [U1] }), T('09:00'))
    await applyClockTap(db.client, crew, tap('clock_in', T('13:00'), { workOrderId: ON_JOB, userIds: [U1] }), T('13:00'))
    await applyClockTap(db.client, crew, tap('clock_out', T('15:00'), { userIds: [U1] }), T('15:00'))
    await applyClockTap(db.client, crew, tap('day_end', T('16:00'), { userIds: [U1] }), T('16:00'))
    // 10 h day, 4 h on stops → 6 h shared: 3 h each. Visit = 2 + 3 h, job = 2 + 3 h, × $20.
    expect(visits(db)).toEqual([{ wo: VISIT, day: '2026-06-10', week: '2026-06-10', amount: 100, seconds: 5 * 3600, allocated: 3 * 3600, unpriced: 0 }])
    expect(liveJobLines(db).map((l) => l.amount)).toEqual([100])
    // Everything paid is costed exactly once: 10 h × $20 = $200.
    expect(Number(db.tables.visit_labor_costs[0].amount) + Number(liveJobLines(db)[0].amount)).toBe(200)
  })

  it('removing the entry takes the visit cost off; editing it follows', async () => {
    const db = seed()
    const r = await work(db, U1, { workOrderId: VISIT }, T('07:00'), T('09:00'))
    const id = (r as { id: string }).id
    expect(await editTimeEntry(db.client, 'org1', OFFICE, id, { endedAt: T('10:00').toISOString() }, 'Later')).toEqual({ ok: true })
    expect(visits(db)).toEqual([expect.objectContaining({ amount: 60 })])
    // moved to another visit: the old one drops, the new one gets it
    expect(await editTimeEntry(db.client, 'org1', OFFICE, id, { workOrderId: VISIT2 }, 'Wrong stop')).toEqual({ ok: true })
    expect(visits(db)).toEqual([expect.objectContaining({ wo: VISIT2, amount: 60 })])
    expect(await removeTimeEntry(db.client, 'org1', OFFICE, id, 'Mistake')).toEqual({ ok: true })
    expect(visits(db)).toEqual([])
  })
})

describe('no pay rate: hours are counted, never a silent $0', () => {
  it('visit: the priced person is costed, the other person’s seconds are kept as unpriced', async () => {
    const db = seed()
    await work(db, U1, { workOrderId: VISIT }, T('07:00'), T('09:00'))
    await work(db, U2, { workOrderId: VISIT }, T('07:00'), T('10:00'))
    expect(visits(db)).toEqual([expect.objectContaining({ amount: 40, seconds: 7200, unpriced: 3 * 3600 })])
  })

  it('a visit worked only by someone with no rate still gets a $0 row with the hours', async () => {
    const db = seed()
    await work(db, U2, { workOrderId: VISIT }, T('07:00'), T('09:00'))
    expect(visits(db)).toEqual([expect.objectContaining({ amount: 0, seconds: 0, unpriced: 7200 })])
  })

  it('job: a $0 day line carries the hours (time_unpriced_seconds) and says so', async () => {
    const db = seed()
    await work(db, U2, { jobId: JOB1 }, T('07:00'), T('09:00'))
    expect(liveJobLines(db)).toEqual([expect.objectContaining({ amount: 0, time_unpriced_seconds: 7200, incurred_on: '2026-06-10' })])
    expect(String(liveJobLines(db)[0].description)).toMatch(/2 h not costed: no pay rate/)
  })
})

describe('dated by work day (company time zone)', () => {
  it('a week of work gives one job line per day, all on the same pay week; the sum is the week', async () => {
    const db = seed()
    await work(db, U1, { jobId: JOB1 }, T('07:00', '2026-06-08'), T('09:00', '2026-06-08'))
    await work(db, U1, { jobId: JOB1 }, T('07:00', '2026-06-09'), T('08:00', '2026-06-09'))
    await work(db, U1, { workOrderId: VISIT }, T('09:00', '2026-06-09'), T('09:30', '2026-06-09'))
    expect(liveJobLines(db).map((l) => [l.incurred_on, l.amount, l.time_week_ending]).sort()).toEqual([['2026-06-08', 40, '2026-06-10'], ['2026-06-09', 20, '2026-06-10']])
    expect(String(liveJobLines(db)[0].description)).toMatch(/^Crew time — 2026-06-0[89] \(/)
    expect(visits(db)).toEqual([expect.objectContaining({ day: '2026-06-09', amount: 10 })])
  })

  it('an evening stop is its local day, not the UTC day', async () => {
    const db = seed()
    await work(db, U1, { workOrderId: VISIT }, T('21:00', '2026-06-08'), T('22:30', '2026-06-08')) // 01:00–02:30 UTC on the 9th
    expect(visits(db)).toEqual([expect.objectContaining({ day: '2026-06-08', amount: 30 })])
  })

  it('March clock change: a night stop 22:00 Sat → 04:00 Sun is 2 h on the 7th and 3 h on the 8th', async () => {
    const db = seed()
    await work(db, U1, { workOrderId: VISIT }, T('22:00', '2026-03-07'), T('04:00', '2026-03-08'))
    expect(visits(db).map((v) => [v.day, v.seconds, v.amount]).sort()).toEqual([['2026-03-07', 7200, 40], ['2026-03-08', 3 * 3600, 60]])
  })

  it('November clock change: 22:00 Sat → 04:00 Sun is 2 h on Oct 31 and 5 h on Nov 1', async () => {
    const db = seed()
    await work(db, U1, { jobId: JOB1 }, T('22:00', '2026-10-31'), T('04:00', '2026-11-01'))
    expect(liveJobLines(db).map((l) => [l.incurred_on, l.amount]).sort()).toEqual([['2026-10-31', 40], ['2026-11-01', 100]])
  })

  it('a quarter-end pay week (Thu 26 Mar – Wed 1 Apr) splits at the quarter: March work stays in Q1, April in Q2', async () => {
    const db = seed()
    await work(db, U1, { jobId: JOB1 }, T('08:00', '2026-03-31'), T('12:00', '2026-03-31'))
    await work(db, U1, { jobId: JOB1 }, T('08:00', '2026-04-01'), T('10:00', '2026-04-01'))
    await work(db, U1, { workOrderId: VISIT }, T('13:00', '2026-03-31'), T('14:00', '2026-03-31'))
    await work(db, U1, { workOrderId: VISIT }, T('13:00', '2026-04-01'), T('15:00', '2026-04-01'))
    const q1 = [...liveJobLines(db).filter((l) => String(l.incurred_on) <= '2026-03-31').map((l) => Number(l.amount)), ...visits(db).filter((v) => String(v.day) <= '2026-03-31').map((v) => Number(v.amount))]
    const q2 = [...liveJobLines(db).filter((l) => String(l.incurred_on) >= '2026-04-01').map((l) => Number(l.amount)), ...visits(db).filter((v) => String(v.day) >= '2026-04-01').map((v) => Number(v.amount))]
    expect(q1.reduce((a, b) => a + b, 0)).toBe(80 + 20)
    expect(q2.reduce((a, b) => a + b, 0)).toBe(40 + 40)
    expect(new Set([...liveJobLines(db).map((l) => l.time_week_ending), ...visits(db).map((v) => v.week)])).toEqual(new Set(['2026-04-01']))
  })

  it('localDayWindows: consecutive, no gap, 23 h in March and 25 h in November', () => {
    const mar = localDayWindows(T('00:00', '2026-03-07').getTime(), T('00:00', '2026-03-09').getTime(), TZ)
    expect(mar.map((w) => [w.day, (w.end - w.start) / H])).toEqual([['2026-03-07', 24], ['2026-03-08', 23]])
    const nov = localDayWindows(T('12:00', '2026-10-31').getTime(), T('12:00', '2026-11-02').getTime(), TZ)
    expect(nov.map((w) => [w.day, (w.end - w.start) / H])).toEqual([['2026-10-31', 12], ['2026-11-01', 25], ['2026-11-02', 12]])
    for (let i = 1; i < nov.length; i++) expect(nov[i].start).toBe(nov[i - 1].end)
  })
})

describe('a 20:00–02:00 day clock with stops only before midnight', () => {
  it('the after-midnight part is shared to those stops and dated the next day; the whole shift is costed once', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, tap('day_start', T('20:00', '2026-06-08'), { userIds: [U1] }), T('20:00', '2026-06-08'))
    await applyClockTap(db.client, crew, tap('clock_in', T('20:30', '2026-06-08'), { workOrderId: VISIT, userIds: [U1] }), T('20:30', '2026-06-08'))
    await applyClockTap(db.client, crew, tap('clock_out', T('22:00', '2026-06-08'), { userIds: [U1] }), T('22:00', '2026-06-08'))
    await applyClockTap(db.client, crew, tap('day_end', T('02:00', '2026-06-09'), { userIds: [U1] }), T('02:00', '2026-06-09'))
    // Mon: 1.5 h measured + 2.5 h of the shift before midnight; Tue: the 2 h after midnight, all allocated.
    expect(visits(db).map((v) => [v.day, Number(v.seconds) / 3600, Number(v.allocated) / 3600, v.amount]).sort()).toEqual([['2026-06-08', 4, 2.5, 80], ['2026-06-09', 2, 2, 40]])
    expect(visits(db).reduce((a, v) => a + Number(v.amount), 0)).toBe(6 * 20)
  })
})

describe('the cost lease (one recompute per job / visit and pay week)', () => {
  it('waits while another sync holds the key, then recomputes and writes; every lease taken is given back', async () => {
    const calls: string[] = []
    let busy = 2
    const db = createFakeDb(seed().tables as never, {
      rpc: {
        time_cost_try_lock: (a) => { calls.push(`lock ${a.p_key}`); return busy-- > 0 ? false : true },
        time_cost_unlock: (a) => { calls.push(`unlock ${a.p_key}`); return null },
      },
    })
    expect(await work(db, U1, { workOrderId: VISIT }, T('07:00'), T('09:00'))).toMatchObject({ ok: true })
    expect(db.tables.visit_labor_costs).toEqual([expect.objectContaining({ amount: 40 })])
    const key = `visit:${VISIT}:2026-06-10`
    expect(calls.filter((c) => c === `lock ${key}`).length).toBe(3) // two refusals, then held
    expect(calls).toContain(`unlock ${key}`)
    expect(calls.filter((c) => c.startsWith('lock')).length - 2).toBe(calls.filter((c) => c.startsWith('unlock')).length)
  })

  it('reads the people’s entries again under the lease (a cache filled earlier in the same sync is never used for the write)', async () => {
    const db = seed()
    await work(db, U1, { workOrderId: VISIT }, T('07:00'), T('09:00'))
    let breakAdded = false
    const real = (db.client as unknown as { rpc: (n: string, a: Record<string, unknown>) => unknown }).rpc.bind(db.client)
    ;(db.client as unknown as { rpc: (n: string, a: Record<string, unknown>) => unknown }).rpc = (name: string, args: Record<string, unknown>) => {
      // Another request records a break while this sync waits for the visit's lease.
      if (name === 'time_cost_try_lock' && String(args.p_key).startsWith('visit:') && !breakAdded) {
        breakAdded = true
        db.tables.time_entries.push({ id: 'brk', org_id: 'org1', user_id: U1, kind: 'break', started_at: T('08:00').toISOString(), ended_at: T('08:30').toISOString(), source: 'typed' })
      }
      return real(name, args)
    }
    await syncTimeFeeds(db.client, 'org1', { userIds: [U1], instants: [T('07:00').toISOString()], jobIds: [], workOrderIds: [VISIT], actorUserId: null })
    expect(visits(db)).toEqual([expect.objectContaining({ amount: 30, seconds: 5400 })])
  })
})

describe('the daily-rows probe never stands in front of payroll hours', () => {
  it('a failing probe still lets the hours reach payroll (the cost part fails and is logged)', async () => {
    const db = seed()
    const real = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    const failing: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'in', 'is', 'limit']) failing[m] = () => failing
    failing.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }).then(res)
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => (t === 'visit_labor_costs' ? failing : real(t))
    await work(db, U1, { workOrderId: VISIT }, T('07:00'), T('09:00'))
    expect(saveHoursEntries).toHaveBeenCalled()
    expect((saveHoursEntries.mock.calls.at(-1)![1] as { entries: Array<{ regular_hours: number }> }).entries[0].regular_hours).toBe(2)
    expect(errors).toHaveBeenCalledWith('[time-clock] feed sync failed', expect.anything())
    errors.mockClear()
  })
})

describe('the payroll hours lease (time_feed_try_lock): only `true` is held', () => {
  const immediate = () => jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0 as never }) as never)
  const feedDb = (answers: unknown[], errorFor?: { code: string; message: string }) => {
    const calls: unknown[] = []
    const db = createFakeDb(seed().tables as never, {
      rpc: {
        time_feed_try_lock: () => {
          if (errorFor) throw Object.assign(new Error(errorFor.message), { code: errorFor.code })
          const a = answers.length ? answers.shift() : null
          calls.push(a)
          return a
        },
      },
    })
    return { db, calls }
  }
  const sync = (db: Db) => syncTimeFeeds(db.client, 'org1', { userIds: [U1], instants: [T('07:00').toISOString()], jobIds: [], workOrderIds: [], actorUserId: null })

  it('a NULL answer (someone else holds it — the SQL returns NULL, not false) waits, then proceeds once it is true', async () => {
    const t = immediate()
    const { db, calls } = feedDb([null, false, null, true])
    await sync(db)
    t.mockRestore()
    expect(calls).toEqual([null, false, null, true])
    expect(saveHoursEntries).toHaveBeenCalledTimes(1)
  })

  it('true proceeds at once', async () => {
    const { db, calls } = feedDb([true])
    await sync(db)
    expect(calls).toEqual([true])
    expect(saveHoursEntries).toHaveBeenCalledTimes(1)
  })

  it('still held after every retry: the "try again" error, and no hours written', async () => {
    const t = immediate()
    const { db, calls } = feedDb([])
    await expect(sync(db)).rejects.toThrow('Payroll hours are being updated for this person — try again')
    t.mockRestore()
    expect(calls).toHaveLength(74) // 74 × 300 ms ≈ 22 s, longer than the 20 s lease: a dead holder can't cause this
    expect(saveHoursEntries).not.toHaveBeenCalled()
  })

  it('missing function (code + its exact name) runs unlocked; a permission error naming it is a real error', async () => {
    const missing = feedDb([], { code: 'PGRST202', message: 'Could not find the function public.time_feed_try_lock(p_org, p_seconds, p_token, p_user) in the schema cache' })
    await sync(missing.db)
    expect(saveHoursEntries).toHaveBeenCalledTimes(1)
    saveHoursEntries.mockClear()
    const denied = feedDb([], { code: '42501', message: 'permission denied for function time_feed_try_lock' })
    await expect(sync(denied.db)).rejects.toMatchObject({ code: '42501' })
    const other = feedDb([], { code: 'PGRST202', message: 'Could not find the function public.time_feed_try_lock_v2 in the schema cache' })
    await expect(sync(other.db)).rejects.toMatchObject({ code: 'PGRST202' })
    expect(saveHoursEntries).not.toHaveBeenCalled()
  })
})

describe('one person’s held lease never drops the rest of the crew', () => {
  it('U1 stays locked: U2’s hours are still saved, U1 is noted in skipped, and the error is raised at the end', async () => {
    const t = jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0 as never }) as never)
    const db = createFakeDb(seed().tables as never, { rpc: { time_feed_try_lock: (a) => (a.p_user === U1 ? false : true), time_feed_unlock: () => null } })
    await expect(syncTimeFeeds(db.client, 'org1', { userIds: [U1, U2], instants: [T('07:00').toISOString()], jobIds: [], workOrderIds: [], actorUserId: null })).rejects.toThrow(/try again/)
    t.mockRestore()
    expect(saveHoursEntries.mock.calls.map((c) => (c[1] as { entries: Array<{ user_id: string }> }).entries[0].user_id)).toEqual([U2])
  })
})

describe('a cost failure never stops another week’s payroll hours', () => {
  it('the daily-rows probe failing in a two-week sync: both weeks’ hours are written, then the error is raised', async () => {
    const db = seed()
    await work(db, U1, { workOrderId: VISIT }, T('07:00', '2026-06-10'), T('09:00', '2026-06-10')) // week ending Wed 10 June
    await work(db, U1, { workOrderId: VISIT }, T('07:00', '2026-06-11'), T('10:00', '2026-06-11')) // week ending Wed 17 June
    saveHoursEntries.mockClear()
    const real = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    const failing: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'in', 'is', 'limit']) failing[m] = () => failing
    failing.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }).then(res)
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => (t === 'visit_labor_costs' ? failing : real(t))
    await expect(syncTimeFeeds(db.client, 'org1', { userIds: [U1], instants: [T('08:00', '2026-06-10').toISOString(), T('08:00', '2026-06-11').toISOString()], jobIds: [], workOrderIds: [VISIT], actorUserId: null })).rejects.toMatchObject({ code: '57014' })
    const hours = saveHoursEntries.mock.calls.map((c) => (c[1] as { entries: Array<{ regular_hours: number }> }).entries[0].regular_hours)
    expect(hours.sort()).toEqual([2, 3])
  })
})

describe('re-sync is idempotent', () => {
  it('running the feed again, or replaying the same taps, never doubles a row or changes a number', async () => {
    const db = seed()
    const a = tap('clock_in', T('07:00'), { workOrderId: VISIT, userIds: [U1] })
    const b = tap('clock_out', T('09:00'), { userIds: [U1] })
    await applyClockTap(db.client, crew, a, T('07:00'))
    await applyClockTap(db.client, crew, b, T('09:00'))
    await work(db, U1, { jobId: JOB1 }, T('10:00'), T('11:00'))
    const snap = JSON.stringify([db.tables.visit_labor_costs, db.tables.job_cost_lines])
    await applyClockTap(db.client, crew, a, T('09:01'))
    await applyClockTap(db.client, crew, b, T('09:01'))
    const input = { userIds: [U1], instants: [T('07:00').toISOString()], jobIds: [JOB1], workOrderIds: [VISIT], actorUserId: null }
    const [r1, r2] = await Promise.all([syncTimeFeeds(db.client, 'org1', input), syncTimeFeeds(db.client, 'org1', input)])
    expect(r1.costLines + r2.costLines).toBe(0)
    expect(JSON.stringify([db.tables.visit_labor_costs, db.tables.job_cost_lines])).toBe(snap)
    expect(db.tables.visit_labor_costs).toHaveLength(1)
    expect(db.tables.job_cost_lines).toHaveLength(1)
  })
})

describe('lines written before the daily change', () => {
  const weekly = { id: 'old-1', org_id: 'org1', job_id: JOB1, amount: 60, cost_type: 'labor', source: 'time_entries', status: 'active', time_week_ending: '2026-06-10', incurred_on: '2026-06-10', description: 'Crew time — week ending 2026-06-10 (3 h)', approved: true }

  it('are replaced by day lines on the first re-sync of their week: the week line is reused for its own day or archived', async () => {
    const db = seed({ job_cost_lines: [{ ...weekly }] })
    // the clock entries behind the old line: Mon 2 h, Tue 1 h (nothing on Wed, the week-ending day)
    db.tables.time_entries.push(
      { id: 'e1', org_id: 'org1', user_id: U1, kind: 'work', production_job_id: JOB1, started_at: T('07:00', '2026-06-08').toISOString(), ended_at: T('09:00', '2026-06-08').toISOString(), source: 'typed' },
      { id: 'e2', org_id: 'org1', user_id: U1, kind: 'work', production_job_id: JOB1, started_at: T('07:00', '2026-06-09').toISOString(), ended_at: T('08:00', '2026-06-09').toISOString(), source: 'typed' }
    )
    expect((await resyncPreDailyClockLines(db.client, 'org1', { apply: false })).weeks).toEqual([{ weekEnding: '2026-06-10', jobIds: [JOB1] }])
    expect(db.tables.job_cost_lines).toHaveLength(1) // preview writes nothing
    const res = await resyncPreDailyClockLines(db.client, 'org1', { apply: true })
    expect(res.costLines).toBeGreaterThan(0)
    expect(liveJobLines(db).map((l) => [l.incurred_on, l.amount]).sort()).toEqual([['2026-06-08', 40], ['2026-06-09', 20]])
    const old = db.tables.job_cost_lines.find((l) => l.id === 'old-1')!
    expect(old).toMatchObject({ status: 'archived' })
    expect(old.deleted_at).toBeTruthy()
    // the week total is unchanged (60), now spread on its days; nothing weekly is left
    expect((await resyncPreDailyClockLines(db.client, 'org1', { apply: false })).weeks).toEqual([])
    expect(saveHoursEntries).not.toHaveBeenCalled() // payroll hours are not touched by the data fix
  })

  it('the week line is taken off BEFORE any day line is written: a failure part-way never leaves both live', async () => {
    const db = seed({ job_cost_lines: [{ ...weekly }] })
    db.tables.time_entries.push(
      { id: 'e1', org_id: 'org1', user_id: U1, kind: 'work', production_job_id: JOB1, started_at: T('07:00', '2026-06-08').toISOString(), ended_at: T('09:00', '2026-06-08').toISOString(), source: 'typed' },
      { id: 'e2', org_id: 'org1', user_id: U1, kind: 'work', production_job_id: JOB1, started_at: T('07:00', '2026-06-09').toISOString(), ended_at: T('08:00', '2026-06-09').toISOString(), source: 'typed' }
    )
    // The second day line's insert fails.
    const real = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    let inserts = 0
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      const b = real(t) as Record<string, (...a: unknown[]) => unknown>
      if (t !== 'job_cost_lines') return b
      const insert = b.insert.bind(b)
      b.insert = (row: unknown) => (++inserts === 2 ? { then: (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '08006', message: 'connection lost' } }).then(res) } : insert(row))
      return b
    }
    await expect(resyncPreDailyClockLines(db.client, 'org1', { apply: true })).rejects.toMatchObject({ code: '08006' })
    const live = liveJobLines(db)
    expect(live.some((l) => String(l.description).startsWith('Crew time — week ending'))).toBe(false)
    expect(live.reduce((a, l) => a + Number(l.amount), 0)).toBeLessThanOrEqual(60) // short until the next sync, never doubled
    // the next sync completes it
    ;(db.client as unknown as { from: (t: string) => unknown }).from = real
    await resyncPreDailyClockLines(db.client, 'org1', { apply: false })
    await syncTimeFeeds(db.client, 'org1', { userIds: [], instants: [T('07:00', '2026-06-08').toISOString()], jobIds: [JOB1], actorUserId: null })
    expect(liveJobLines(db).map((l) => [l.incurred_on, l.amount]).sort()).toEqual([['2026-06-08', 40], ['2026-06-09', 20]])
  })

  it('a week line whose own day has work becomes that day’s line (approval cleared when the amount moves)', async () => {
    const db = seed({ job_cost_lines: [{ ...weekly }] })
    await work(db, U1, { jobId: JOB1 }, T('07:00'), T('08:00')) // Wed 10 June = the week-ending day
    expect(liveJobLines(db)).toEqual([expect.objectContaining({ id: 'old-1', amount: 20, incurred_on: '2026-06-10', approved: false })])
    expect(String(liveJobLines(db)[0].description)).toMatch(/^Crew time — 2026-06-10 /)
  })
})

describe('typed labor line on the same job and pay week', () => {
  it('the clock day line still says CHECK', async () => {
    const db = seed({ job_cost_lines: [{ id: 'typed', org_id: 'org1', job_id: JOB1, amount: 300, cost_type: 'labor', source: 'manual', status: 'active', time_week_ending: null, incurred_on: '2026-06-05' }] })
    await work(db, U1, { jobId: JOB1 }, T('07:00'), T('08:00'))
    const clock = liveJobLines(db).find((l) => l.source === 'time_entries')!
    expect(String(clock.description)).toMatch(/CHECK: a typed labor line is also on this pay week/)
  })
})

describe('before migration 202612050110 (no visit_labor_costs table): the old weekly shape, exactly', () => {
  function legacy() {
    const db = seed()
    const real = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    const missing = { data: null, error: { code: '42P01', message: 'relation "visit_labor_costs" does not exist' } }
    const stub: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'in', 'is', 'limit', 'upsert', 'delete']) stub[m] = () => stub
    stub.then = (res: (v: unknown) => unknown) => Promise.resolve(missing).then(res)
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => (t === 'visit_labor_costs' ? stub : real(t))
    return db
  }

  it('one job line per pay week dated the week ending, the old description; visits skipped; no new column written', async () => {
    const db = legacy()
    await work(db, U1, { jobId: JOB1 }, T('07:00', '2026-06-08'), T('09:00', '2026-06-08'))
    await work(db, U1, { jobId: JOB1 }, T('07:00', '2026-06-09'), T('08:00', '2026-06-09'))
    await work(db, U1, { workOrderId: VISIT }, T('10:00', '2026-06-09'), T('11:00', '2026-06-09'))
    expect(liveJobLines(db)).toHaveLength(1)
    expect(liveJobLines(db)[0]).toMatchObject({ amount: 60, incurred_on: '2026-06-10', time_week_ending: '2026-06-10', description: 'Crew time — week ending 2026-06-10 (3 h)' })
    expect('time_unpriced_seconds' in liveJobLines(db)[0]).toBe(false)
    expect(db.tables.visit_labor_costs).toEqual([])
    await expect(resyncPreDailyClockLines(db.client, 'org1', { apply: true })).rejects.toThrow(/Apply migration 202612050110 first/)
  })
})

describe('a company with nothing clocked (ARX) is unchanged', () => {
  it('the feed and the data fix write nothing', async () => {
    const db = seed({ work_orders: [], production_jobs: [] })
    const before = JSON.stringify(db.tables)
    expect(await syncTimeFeeds(db.client, 'org1', { userIds: [], instants: [T('07:00').toISOString()], jobIds: [], workOrderIds: [], actorUserId: null })).toMatchObject({ costLines: 0 })
    expect(await resyncPreDailyClockLines(db.client, 'org1', { apply: true })).toEqual({ weeks: [], costLines: 0 })
    expect(JSON.stringify(db.tables)).toBe(before)
  })
})
