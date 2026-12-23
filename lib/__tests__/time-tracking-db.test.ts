/**
 * The time clock writer end to end on the in-memory database: crew taps (in / move / lunch / out for travel / out),
 * resends from the offline queue, who may tap for whom, forgot-to-clock-out + the next-morning answer, office edits with
 * a reason and the approved-week lock, and the two feeds (payroll hours, one labor line per job per week).
 */
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const saveHoursEntries = jest.fn(async (_c: unknown, _i: unknown) => ({ ok: true, saved: [] }))
jest.mock('@/lib/payroll-hours', () => ({
  saveHoursEntries: (c: unknown, i: unknown) => saveHoursEntries(c, i),
  loadPlanForWeek: async (_c: unknown, userId: string) => (userId === 'aaaaaaaa-0000-4000-8000-000000000003' ? null : { hourly_rate_override: 20, comp_plans: null }),
}))

import {
  addTimeEntry,
  applyClockTap,
  countClockNeedsLook,
  countLateTaps,
  decideLateTap,
  listLateTaps,
  autoCloseForgotten,
  editTimeEntry,
  loadClockState,
  loadOpenShiftsQueue,
  loadTimeWeek,
  removeTimeEntry,
  saveCrewSetup,
  type ClockActor,
} from '@/lib/time-tracking-db'
import { localTimeToInstant, parseClockTap, type ClockTap } from '@/lib/time-tracking'
import { LEGACY_PAY_WEEK, weekCutoffContaining } from '@/lib/payroll-week-schedule'

/** The company in these tests has no saved pay week: the legacy Thursday–Wednesday week in its own zone. */
const payWeekCutoffFor = (at: Date) => weekCutoffContaining(at, { ...LEGACY_PAY_WEEK, timeZone: DEFAULT_TIMEZONE })

const TZ = DEFAULT_TIMEZONE
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const U3 = 'aaaaaaaa-0000-4000-8000-000000000003'
const X1 = 'aaaaaaaa-0000-4000-8000-0000000000ff'
const T = (hm: string, ymd = '2026-06-10') => localTimeToInstant(ymd, hm, TZ)!
const WO1 = '11111111-1111-4111-8111-000000000001'
const WO2 = '11111111-1111-4111-8111-000000000002'
const JOB1 = '22222222-2222-4222-8222-000000000001'
const ITEM = '33333333-3333-4333-8333-000000000001'

function seed() {
  return createFakeDb({
    orgs: [{ id: 'org1', timezone: TZ }],
    users: [
      { id: U1, org_id: 'org1', full_name: 'Lead Larry', active: true },
      { id: U2, org_id: 'org1', full_name: 'Crew Carla', active: true },
      { id: U3, org_id: 'org1', full_name: 'No Rate Ned', active: true },
      { id: X1, org_id: 'org2', full_name: 'Other Company', active: true },
    ],
    sub_contractors: [
      { id: 's1', org_id: 'org1', company_name: 'Green Team', tracks_time: true, active: true },
      { id: 's2', org_id: 'org1', company_name: 'Sub Steve LLC', tracks_time: false, active: true },
    ],
    crew_members: [
      { id: 'cm1', org_id: 'org1', sub_id: 's1', user_id: U1, is_lead: true },
      { id: 'cm2', org_id: 'org1', sub_id: 's1', user_id: U2, is_lead: false },
    ],
    work_orders: [
      { id: WO1, org_id: 'org1', assigned_sub_id: 's1', job_id: null, status: 'scheduled', title: 'Mow — 12 Oak St' },
      { id: WO2, org_id: 'org1', assigned_sub_id: 's1', job_id: JOB1, status: 'scheduled', title: 'Grading' },
    ],
    production_jobs: [{ id: JOB1, org_id: 'org1', job_number: '26-0141', status: 'scheduled' }],
    pricebook_items: [{ id: ITEM, org_id: 'org1', name: 'Tractor', unit: 'hour', active: true }],
    time_entries: [],
    time_entry_changes: [],
    job_cost_lines: [],
    payroll_periods: [],
    payroll_rep_hours: [],
  })
}

let k = 0
function tap(action: ClockTap['action'], at: Date, extra: Record<string, unknown> = {}): ClockTap {
  // People actions always name who (the phone sends the ticked crew); default here = the two crew members.
  const people = ['clock_in', 'clock_out', 'break_start', 'break_end'].includes(action) && !('userIds' in extra) ? { userIds: [U1, U2] } : {}
  const p = parseClockTap({ tapId: `tap-${String(++k).padStart(8, '0')}`, action, at: at.toISOString(), deviceNow: at.toISOString(), ...people, ...extra })
  if ('error' in p) throw new Error(p.error)
  return p.tap
}
const crew: ClockActor = { via: 'crew_link', orgId: 'org1', subId: 's1' }
const open = (db: ReturnType<typeof seed>, kind = 'work') => db.tables.time_entries.filter((e) => e.kind === kind && !e.ended_at && !e.removed_at)

beforeEach(() => saveHoursEntries.mockClear())

describe('crew taps', () => {
  it('clock in → move → lunch → out for the next stop → in → out: one open clock per person, travel paid', async () => {
    const db = seed()
    expect(await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderId: WO1 }), T('07:00'))).toEqual({ ok: true, done: 2 })
    expect(open(db).map((e) => e.user_id).sort()).toEqual([U1, U2])
    expect(open(db)[0]).toMatchObject({ source: 'lead_tap', tapped_via: 'crew_link', sub_id: 's1', start_lat: null })

    // "Move crew to this stop?" = clock in at the next stop: closes the first, opens the second, job filled from the WO.
    await applyClockTap(db.client, crew, tap('clock_in', T('09:00'), { workOrderId: WO2, tappedBy: U1 }), T('09:00'))
    expect(open(db).every((e) => e.work_order_id === WO2 && e.production_job_id === JOB1 && e.tapped_by_user_id === U1)).toBe(true)
    expect(db.tables.time_entries.filter((e) => e.work_order_id === WO1).every((e) => e.ended_at === T('09:00').toISOString())).toBe(true)

    await applyClockTap(db.client, crew, tap('break_start', T('12:00')), T('12:00'))
    expect(open(db, 'break')).toHaveLength(2)
    await applyClockTap(db.client, crew, tap('break_end', T('12:30')), T('12:30'))
    expect(open(db, 'break')).toHaveLength(0)

    await applyClockTap(db.client, crew, tap('clock_out', T('14:00'), { forTravel: true }), T('14:00'))
    expect(open(db)).toHaveLength(0)
    const state = await loadClockState(db.client, crew, T('14:10'))
    expect(state.people.map((p) => p.travelling)).toEqual([true, true])

    await applyClockTap(db.client, crew, tap('clock_in', T('14:20'), { workOrderId: WO1 }), T('14:20'))
    await applyClockTap(db.client, crew, tap('clock_out', T('16:00')), T('16:00'))

    // Payroll got (7:00–16:00) − 30 min lunch = 8.5 h each (the 20-minute drive is paid).
    const last = saveHoursEntries.mock.calls.at(-1)![1] as { entries: Array<{ user_id: string; regular_hours: number; overtime_hours: number; reason: string }> }
    expect(last.entries[0]).toMatchObject({ regular_hours: 8.5, overtime_hours: 0, reason: 'Time clock' })
    // One labor line for the job this week: 5 h on job (09:00–14:00) − 0.5 h lunch = 4.5 h × 2 people × $20.
    expect(db.tables.job_cost_lines).toHaveLength(1)
    expect(db.tables.job_cost_lines[0]).toMatchObject({ job_id: JOB1, amount: 180, cost_type: 'labor', source: 'time_entries', approved: false, deduct_from_commission_base: false, org_id: 'org1' })
  })

  it('a tap resent by the offline queue changes nothing the second time', async () => {
    const db = seed()
    const t = tap('clock_in', T('07:00'), { workOrderId: WO1 })
    await applyClockTap(db.client, crew, t, T('07:01'))
    expect(await applyClockTap(db.client, crew, t, T('07:05'))).toEqual({ ok: true, done: 0 })
    expect(db.tables.time_entries).toHaveLength(2)
  })

  it('unticked people stay off; a sub crew gets no clock; someone else’s stop is refused', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderId: WO1, userIds: [U1] }), T('07:00'))
    expect(open(db).map((e) => e.user_id)).toEqual([U1])
    const sub = await applyClockTap(db.client, { via: 'crew_link', orgId: 'org1', subId: 's2' }, tap('clock_in', T('07:00'), { workOrderId: WO1 }), T('07:00'))
    expect(sub).toMatchObject({ ok: false, status: 403 })
    db.tables.work_orders[0].assigned_sub_id = 's2'
    expect(await applyClockTap(db.client, crew, tap('clock_in', T('08:00'), { workOrderId: WO1 }), T('08:00'))).toMatchObject({ ok: false, status: 404 })
    // A person from another company can't be named as the tapper.
    expect(await applyClockTap(db.client, crew, tap('clock_out', T('09:00'), { tappedBy: '99999999-9999-4999-8999-999999999999' }), T('09:00'))).toMatchObject({ ok: false, status: 400 })
  })

  it('signed in: a non-lead clocks only themselves (self_tap) on a job — on a crew with no lead; with a lead they are refused', async () => {
    const withLead = seed()
    const me0: ClockActor = { via: 'signed_in', orgId: 'org1', userId: U2 }
    expect(await applyClockTap(withLead.client, me0, tap('clock_in', T('07:00'), { jobId: JOB1, userIds: [U2] }), T('07:00'))).toMatchObject({ ok: false, status: 403 })
    expect(open(withLead)).toEqual([])
    const db = seed()
    db.tables.crew_members.forEach((m) => { m.is_lead = false })
    const me: ClockActor = { via: 'signed_in', orgId: 'org1', userId: U2 }
    await applyClockTap(db.client, me, tap('clock_in', T('07:00'), { jobId: JOB1, userIds: [U2, U1] }), T('07:00'))
    expect(open(db).map((e) => [e.user_id, e.source, e.tapped_via])).toEqual([[U2, 'lead_tap', 'signed_in']])
    const db2 = seed()
    db2.tables.crew_members.forEach((m) => { m.is_lead = false })
    await applyClockTap(db2.client, me, tap('clock_in', T('07:00'), { jobId: JOB1, userIds: [U2] }), T('07:00'))
    expect(open(db2)[0]).toMatchObject({ source: 'self_tap', sub_id: 's1', production_job_id: JOB1 }) // filed under their crew
  })

  it('equipment runs on the crew’s stop and stops when the crew leaves', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderId: WO2 }), T('07:00'))
    await applyClockTap(db.client, crew, tap('equipment_start', T('07:30'), { pricebookItemId: ITEM }), T('07:30'))
    expect(open(db, 'equipment')).toHaveLength(1)
    expect(open(db, 'equipment')[0]).toMatchObject({ user_id: null, work_order_id: WO2, pricebook_item_id: ITEM })
    await applyClockTap(db.client, crew, tap('clock_out', T('11:00')), T('11:00'))
    expect(open(db, 'equipment')).toHaveLength(0)
  })

  it('a tap for an approved week is kept, flagged, never changes that week, and is paid on the next open week', async () => {
    const db = seed()
    const cutoff = payWeekCutoffFor(T('07:00'))
    db.tables.payroll_periods.push({ id: 'p1', org_id: 'org1', cutoff_at: cutoff.toISOString(), status: 'locked', locked_at: cutoff.toISOString() })
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderId: WO1 }), T('07:00'))
    await applyClockTap(db.client, crew, tap('clock_out', T('09:00')), T('09:00'))
    expect(db.tables.time_entries.every((e) => e.needs_review === true)).toBe(true)
    const calls = saveHoursEntries.mock.calls.map((c) => c[1] as { periodId: string; source: string; entries: Array<{ regular_hours: number; reason: string }> })
    expect(calls.some((c) => c.periodId === 'p1')).toBe(false)
    const last = calls.at(-1)!
    expect(last).toMatchObject({ source: 'clock' })
    expect(last.entries[0].regular_hours).toBe(2)
    expect(last.entries[0].reason).toMatch(/from the approved week before/)
  })

  it('a shift open across the cutoff while that week is approved: the approved part lands on the next week', async () => {
    const db = seed()
    // Wednesday cutoff week: clock in Wed 9pm, out Thu 1am (2 h before the cutoff, 1 h after).
    const wed = T('21:00', '2026-06-10')
    const cutoff = payWeekCutoffFor(wed)
    db.tables.payroll_periods.push({ id: 'p1', org_id: 'org1', cutoff_at: cutoff.toISOString(), status: 'open', locked_at: null })
    await applyClockTap(db.client, crew, tap('clock_in', wed, { workOrderId: WO1, userIds: [U1] }), wed)
    // The week is approved while the shift is still open.
    Object.assign(db.tables.payroll_periods[0], { status: 'locked', locked_at: new Date(Date.now() - 60_000).toISOString() })
    const thu = T('01:00', '2026-06-11')
    await applyClockTap(db.client, crew, tap('clock_out', thu, { userIds: [U1] }), thu)
    const last = saveHoursEntries.mock.calls.at(-1)![1] as { periodId: string; entries: Array<{ regular_hours: number }> }
    expect(last.periodId).not.toBe('p1')
    expect(last.entries[0].regular_hours).toBeCloseTo(4, 6) // 1 h this week + the ~3 h carried from the approved week
  })

  it('an empty "who" list never means everyone', async () => {
    expect(parseClockTap({ tapId: 'tap-99999999', action: 'clock_out', at: T('09:00').toISOString(), deviceNow: T('09:00').toISOString() })).toEqual({ error: 'Pick who' })
    const db = seed()
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderId: WO1 }), T('07:00'))
    // Only someone not on this crew named: refused, nobody clocked out.
    expect(await applyClockTap(db.client, crew, tap('clock_out', T('09:00'), { userIds: [X1] }), T('09:00'))).toMatchObject({ ok: false, status: 400 })
    expect(open(db)).toHaveLength(2)
  })

  it('captures location only when the company turned it on', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderId: WO1, lat: 30.1, lng: -84.3 }), T('07:00'))
    expect(open(db)[0].start_lat).toBeNull()
    const db2 = seed()
    db2.tables.orgs[0].tt = { captureLocation: true }
    await applyClockTap(db2.client, crew, tap('clock_in', T('07:00'), { workOrderId: WO1, lat: 30.1, lng: -84.3 }), T('07:00'))
    expect(open(db2)[0]).toMatchObject({ start_lat: 30.1, start_lng: -84.3 })
  })
})

describe('forgot to clock out', () => {
  it('a queued Tuesday tap never closes Monday’s forgotten clock at Tuesday: Monday stops at its last tap, flagged', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00', '2026-06-08'), { workOrderId: WO1, userIds: [U1] }), T('07:00', '2026-06-08'))
    // Monday's 4pm clock-out sat in the phone queue; it arrives Tuesday morning together with Tuesday's clock-in.
    const tue = T('07:05', '2026-06-09')
    // The queue stamps deviceNow when it SENDS (Tuesday), so the phone clock is right and Monday's time is kept.
    await applyClockTap(db.client, crew, tap('clock_out', T('16:00', '2026-06-08'), { userIds: [U1], deviceNow: tue.toISOString() }), tue)
    const mon = db.tables.time_entries.find((e) => e.started_at === T('07:00', '2026-06-08').toISOString())!
    expect(mon).toMatchObject({ ended_at: T('16:00', '2026-06-08').toISOString(), end_source: 'lead_tap' }) // inside the limit: closed normally

    // Now a forgotten one: Tuesday in, never out; Wednesday's clock-in arrives.
    await applyClockTap(db.client, crew, tap('clock_in', tue, { workOrderId: WO1, userIds: [U1] }), tue)
    const wed = T('07:00', '2026-06-10')
    await applyClockTap(db.client, crew, tap('clock_in', wed, { workOrderId: WO2, userIds: [U1] }), wed)
    const tueEntry = db.tables.time_entries.find((e) => e.started_at === tue.toISOString())!
    expect(tueEntry).toMatchObject({ ended_at: tue.toISOString(), end_source: 'auto_closed', needs_review: true })
    expect(String(tueEntry.review_note)).toMatch(/pays 0 h until a finish time/)
    expect(open(db).map((e) => e.work_order_id)).toEqual([WO2])
  })

  it('stops at the last tap after the limit, flags it, and takes the lead’s answer next morning', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderId: WO1, userIds: [U1] }), T('07:00'))
    await applyClockTap(db.client, crew, tap('break_start', T('12:00')), T('12:00'))
    await applyClockTap(db.client, crew, tap('break_end', T('12:30')), T('12:30'))
    // Nobody taps out. Next morning (past 12 h):
    const morning = T('06:30', '2026-06-11')
    expect(await autoCloseForgotten(db.client, 'org1', { now: morning })).toBe(1)
    const e = db.tables.time_entries.find((x) => x.kind === 'work')!
    expect(e).toMatchObject({ ended_at: T('12:30').toISOString(), end_source: 'auto_closed', needs_review: true })
    expect(db.tables.time_entry_changes.map((c) => c.action)).toEqual(['auto_closed'])

    e.id = 'bbbbbbbb-0000-4000-8000-000000000001' // the fake database's ids aren't uuids; the real ones are
    for (const c of db.tables.time_entry_changes) c.time_entry_id = e.id
    const state = await loadClockState(db.client, crew, morning)
    expect(state.finishQuestions).toHaveLength(1)
    const q = state.finishQuestions[0]
    expect(await applyClockTap(db.client, crew, tap('finish_answer', morning, { entryId: q.entryId, finishTime: '16:15', tappedBy: U1 }), morning)).toEqual({ ok: true, done: 1 })
    expect(e).toMatchObject({ ended_at: T('16:15').toISOString(), end_source: 'typed', needs_review: false, ended_by_user_id: U1 })
    expect(db.tables.time_entry_changes.map((c) => c.action)).toEqual(['auto_closed', 'finish_answered'])
  })
})

describe('authorization (signed in)', () => {
  it('only crew members (or a role the owner allowed) clock themselves; field roles never; nobody by job id alone', async () => {
    const db = seed()
    db.tables.users.push({ id: 'aaaaaaaa-0000-4000-8000-000000000010', org_id: 'org1', full_name: 'Office Olga', role: 'operations', active: true })
    db.tables.users.push({ id: 'aaaaaaaa-0000-4000-8000-000000000011', org_id: 'org1', full_name: 'Setter Sam', role: 'setter', active: true })
    const office: ClockActor = { via: 'signed_in', orgId: 'org1', userId: 'aaaaaaaa-0000-4000-8000-000000000010' }
    const setter: ClockActor = { via: 'signed_in', orgId: 'org1', userId: 'aaaaaaaa-0000-4000-8000-000000000011' }
    expect(await applyClockTap(db.client, office, tap('clock_in', T('07:00'), { jobId: JOB1, userIds: [office.userId] }), T('07:00'))).toMatchObject({ ok: false, status: 403 })
    // The owner allows the operations role (and, by mistake, setters — still refused).
    db.tables.orgs[0].tt = { selfClockRoles: ['operations', 'setter'] }
    expect(await applyClockTap(db.client, office, tap('clock_in', T('07:00'), { jobId: JOB1, userIds: [office.userId] }), T('07:00'))).toMatchObject({ ok: true, done: 1 })
    expect(await applyClockTap(db.client, setter, tap('clock_in', T('07:00'), { jobId: JOB1, userIds: [setter.userId] }), T('07:00'))).toMatchObject({ ok: false, status: 403 })
    expect(open(db).map((e) => [e.user_id, e.source])).toEqual([[office.userId, 'self_tap']])
  })
})

describe('Field Tech (crew member, signed in)', () => {
  const FT = 'aaaaaaaa-0000-4000-8000-000000000020'
  const ftActor: ClockActor = { via: 'signed_in', orgId: 'org1', userId: FT }
  function withFieldTech(onCrew: boolean) {
    const db = seed()
    db.tables.crew_members.forEach((m) => { m.is_lead = false }) // scope tests: a crew with no lead (members self-clock)
    db.tables.users.push({ id: FT, org_id: 'org1', full_name: 'Field Fran', role: 'field_tech', active: true })
    if (onCrew) db.tables.crew_members.push({ id: 'cm9', org_id: 'org1', sub_id: 's1', user_id: FT, is_lead: false })
    db.tables.work_orders.push({ id: '11111111-1111-4111-8111-000000000003', org_id: 'org1', assigned_sub_id: 's2', job_id: '22222222-2222-4222-8222-000000000002', status: 'scheduled', title: 'Other crew' })
    db.tables.production_jobs.push({ id: '22222222-2222-4222-8222-000000000002', org_id: 'org1', job_number: '26-0142', status: 'scheduled' })
    return db
  }

  it('a Field Tech on a time-tracked crew clocks themselves in on their own crew\u2019s stop or job', async () => {
    const db = withFieldTech(true)
    expect(await applyClockTap(db.client, ftActor, tap('clock_in', T('07:00'), { workOrderId: WO1, userIds: [FT] }), T('07:00'))).toMatchObject({ ok: true, done: 1 })
    expect(open(db).map((e) => [e.user_id, e.source])).toEqual([[FT, 'self_tap']])
    expect(await applyClockTap(db.client, ftActor, tap('clock_out', T('09:00'), { userIds: [FT] }), T('09:00'))).toMatchObject({ ok: true })
    expect(await applyClockTap(db.client, ftActor, tap('clock_in', T('10:00'), { jobId: JOB1, userIds: [FT] }), T('10:00'))).toMatchObject({ ok: true, done: 1 })
  })

  it('never on another crew\u2019s stop or job (they are limited to their own crew, unlike office staff)', async () => {
    const db = withFieldTech(true)
    expect(await applyClockTap(db.client, ftActor, tap('clock_in', T('07:00'), { workOrderId: '11111111-1111-4111-8111-000000000003', userIds: [FT] }), T('07:00'))).toMatchObject({ ok: false, status: 404 })
    expect(await applyClockTap(db.client, ftActor, tap('clock_in', T('07:00'), { jobId: '22222222-2222-4222-8222-000000000002', userIds: [FT] }), T('07:00'))).toMatchObject({ ok: false, status: 404 })
    expect(open(db)).toEqual([])
  })

  it('a custom role named Field Technician is scoped the same way, and hours are filed under the stop\u2019s crew', async () => {
    const db = withFieldTech(true)
    db.tables.custom_roles = [{ id: 'cr1', org_id: 'org1', name: 'Field Technician', display_name: 'Field Technician' }]
    Object.assign(db.tables.users.find((u) => u.id === FT)!, { role: 'custom', custom_role_id: 'cr1' })
    db.tables.crew_members.push({ id: 'cm10', org_id: 'org1', sub_id: 's2', user_id: FT, is_lead: false }) // s2 does not track time
    expect(await applyClockTap(db.client, ftActor, tap('clock_in', T('07:00'), { workOrderId: '11111111-1111-4111-8111-000000000003', userIds: [FT] }), T('07:00'))).toMatchObject({ ok: false, status: 404 })
    expect(await applyClockTap(db.client, ftActor, tap('clock_in', T('07:00'), { workOrderId: WO1, userIds: [FT] }), T('07:00'))).toMatchObject({ ok: true, done: 1 })
    expect(open(db).map((e) => [e.user_id, e.sub_id])).toEqual([[FT, 's1']])
  })

  it('an inactive crew is not in scope', async () => {
    const db = withFieldTech(true)
    db.tables.sub_contractors[0].active = false
    expect(await applyClockTap(db.client, ftActor, tap('clock_in', T('07:00'), { workOrderId: WO1, userIds: [FT] }), T('07:00'))).toMatchObject({ ok: false })
  })

  it('a Field Tech who is on no crew has no clock', async () => {
    const db = withFieldTech(false)
    expect(await applyClockTap(db.client, ftActor, tap('clock_in', T('07:00'), { workOrderId: WO1, userIds: [FT] }), T('07:00'))).toMatchObject({ ok: false, status: 403 })
  })
})

describe('office', () => {
  it('adds, edits and removes with a reason; history kept; an approved week refuses', async () => {
    const db = seed()
    const add = await addTimeEntry(db.client, 'org1', U1, { userId: U2, kind: 'work', startedAt: T('07:00').toISOString(), endedAt: T('15:00').toISOString(), jobId: JOB1 }, 'Phone was dead')
    expect(add).toMatchObject({ ok: true })
    const id = (add as { id: string }).id
    expect(db.tables.time_entries[0]).toMatchObject({ source: 'typed', tapped_via: 'office', production_job_id: JOB1 })
    expect(db.tables.job_cost_lines[0]).toMatchObject({ amount: 160 })

    expect(await editTimeEntry(db.client, 'org1', U1, id, { endedAt: T('16:00').toISOString() }, 'Stayed late')).toEqual({ ok: true })
    expect(db.tables.job_cost_lines).toHaveLength(1)
    expect(db.tables.job_cost_lines[0]).toMatchObject({ amount: 180 })
    const log = db.tables.time_entry_changes.find((c) => c.action === 'updated')!
    expect(log).toMatchObject({ reason: 'Stayed late', changed_by: U1 })
    expect((log.changes as Array<{ field: string }>).map((c) => c.field)).toEqual(['ended_at'])

    expect(await removeTimeEntry(db.client, 'org1', U1, id, 'Duplicate')).toEqual({ ok: true })
    expect(db.tables.job_cost_lines[0].deleted_at).toBeTruthy()
    expect(db.tables.time_entries[0].removed_at).toBeTruthy() // kept, never deleted

    // Approve the week: nothing in it can change.
    const db2 = seed()
    const add2 = await addTimeEntry(db2.client, 'org1', U1, { userId: U2, kind: 'work', startedAt: T('07:00').toISOString(), endedAt: T('15:00').toISOString(), jobId: JOB1 }, 'Phone was dead')
    const period = db2.tables.payroll_periods[0]
    period.status = 'locked'
    expect(await editTimeEntry(db2.client, 'org1', U1, (add2 as { id: string }).id, { endedAt: T('16:00').toISOString() }, 'Stayed late')).toMatchObject({ ok: false, status: 409 })
    // Overlapping the same person's other work is refused.
    const db3 = seed()
    await addTimeEntry(db3.client, 'org1', U1, { userId: U2, kind: 'work', startedAt: T('07:00').toISOString(), endedAt: T('15:00').toISOString(), jobId: JOB1 }, 'Phone was dead')
    expect(await addTimeEntry(db3.client, 'org1', U1, { userId: U2, kind: 'work', startedAt: T('14:00').toISOString(), endedAt: T('16:00').toISOString(), jobId: JOB1 }, 'Second stop')).toMatchObject({ ok: false, status: 409 })
    // Another company's person can't be given time.
    expect(await addTimeEntry(db2.client, 'org1', U1, { userId: X1, kind: 'work', startedAt: T('07:00', '2026-06-20').toISOString(), endedAt: T('08:00', '2026-06-20').toISOString(), jobId: JOB1 }, 'Test it')).toMatchObject({ ok: false, status: 404 })
  })

  it('the week list: paid totals, warnings, what payroll has; a person with no pay rate is named on the job line', async () => {
    const db = seed()
    db.tables.crew_members.push({ id: 'cm3', org_id: 'org1', sub_id: 's1', user_id: U3, is_lead: false })
    await applyClockTap(db.client, crew, tap('clock_in', T('06:00'), { workOrderId: WO2, userIds: [U1, U2, U3] }), T('06:00'))
    await applyClockTap(db.client, crew, tap('clock_out', T('14:00'), { userIds: [U1, U2, U3] }), T('14:00'))
    const week = await loadTimeWeek(db.client, 'org1', T('06:00'), T('18:00'))
    expect(week.people.map((p) => [p.name, p.paidSeconds / 3600])).toEqual([
      ['Crew Carla', 8],
      ['Lead Larry', 8],
      ['No Rate Ned', 8],
    ])
    expect(week.people[0].warnings.map((w) => w.code)).toEqual(['no_break'])
    expect(week.people[0].entries[0].where).toBe('Grading')
    expect(db.tables.job_cost_lines[0].description).toMatch(/8 h not costed: no pay rate/)
    expect(db.tables.job_cost_lines[0].amount).toBe(320)
  })
})

describe('crew setup', () => {
  it('only active people of this company, and a lead is required', async () => {
    const db = seed()
    expect(await saveCrewSetup(db.client, 'org1', 's2', U1, { tracksTime: true, members: [{ userId: X1, isLead: true }] })).toMatchObject({ ok: false, status: 400 })
    expect(await saveCrewSetup(db.client, 'org1', 's2', U1, { tracksTime: true, members: [{ userId: U3, isLead: true }] })).toEqual({ ok: true })
    expect(db.tables.sub_contractors[1].tracks_time).toBe(true)
    expect(db.tables.crew_members.filter((m) => m.sub_id === 's2')).toEqual([expect.objectContaining({ user_id: U3, is_lead: true, org_id: 'org1' })])
    expect(await saveCrewSetup(db.client, 'org1', 'nope', U1, { tracksTime: true, members: [] })).toMatchObject({ ok: false, status: 404 })
  })
})

describe('open shifts on Today / morning email + the feed lock', () => {
  it('lists shifts the system stopped with no finish time, loudly when they pay 0 h', async () => {
    const db = seed()
    const mon = T('07:00', '2026-06-08')
    await applyClockTap(db.client, crew, tap('clock_in', mon, { workOrderId: WO1, userIds: [U1] }), mon)
    await autoCloseForgotten(db.client, 'org1', { now: T('08:00', '2026-06-09') })
    const q = await loadOpenShiftsQueue(db.client, 'org1', T('08:00', '2026-06-09'))
    expect(q).toMatchObject({ id: 'open-shifts', title: '1 shift needs a finish time', count: 1, items: [{ title: 'Lead Larry', href: '/admin/time' }] })
    expect(q!.items[0].note).toMatch(/paying 0 h until fixed/)
  })

  it('each payroll recompute takes the person’s lease and gives it back', async () => {
    const calls: string[] = []
    const db = createFakeDb(
      { orgs: [{ id: 'org1', timezone: TZ }], users: [{ id: U1, org_id: 'org1', full_name: 'L', active: true }], sub_contractors: [{ id: 's1', org_id: 'org1', company_name: 'G', tracks_time: true, active: true }], crew_members: [{ id: 'c', org_id: 'org1', sub_id: 's1', user_id: U1, is_lead: true }], work_orders: [{ id: WO1, org_id: 'org1', assigned_sub_id: 's1', job_id: null, status: 'scheduled' }], time_entries: [], payroll_periods: [] },
      { rpc: { time_feed_try_lock: () => { calls.push('lock'); return true }, time_feed_unlock: () => { calls.push('unlock'); return null } } }
    )
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00'), { workOrderId: WO1, userIds: [U1] }), T('07:00'))
    await applyClockTap(db.client, crew, tap('clock_out', T('09:00'), { userIds: [U1] }), T('09:00'))
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.filter((c) => c === 'lock').length).toBe(calls.filter((c) => c === 'unlock').length)
  })
})

describe('pay week = the company schedule, and weeks already stored win (payroll-solid merge)', () => {
  // The owner moved the pay week from Thursday–Wednesday to Monday–Sunday; the old week ending Wed Nov 4 is approved.
  const MON_SUN = { weekStartDay: 1, cutoffTime: '23:59', paydayWeekday: 5, lateFunding: null }
  const oldCutoff = localTimeToInstant('2026-11-04', '23:59', TZ)!
  function withSchedule(lockedAt: string) {
    const db = seed()
    Object.assign(db.tables.orgs[0], { settings: { payWeek: MON_SUN, timeTracking: {} } })
    db.tables.payroll_periods.push({ id: 'p-old', org_id: 'org1', cutoff_at: new Date(oldCutoff.getTime() + 59_999).toISOString(), status: 'locked', locked_at: lockedAt, created_at: '2026-10-29T00:00:00Z' })
    return db
  }
  const weekEnding = (db: ReturnType<typeof seed>, periodId: string) => db.tables.payroll_periods.find((p) => p.id === periodId)?.cutoff_at as string

  it('time in the old approved week, tapped after approval, is paid once on the first new-schedule week (ends Sun Nov 8)', async () => {
    const db = withSchedule(new Date(Date.now() - 60_000).toISOString())
    const tue = T('09:00', '2026-11-03')
    await applyClockTap(db.client, crew, tap('clock_in', tue, { workOrderId: WO1, userIds: [U1] }), tue)
    await applyClockTap(db.client, crew, tap('clock_out', T('11:00', '2026-11-03'), { userIds: [U1] }), T('11:00', '2026-11-03'))
    const calls = saveHoursEntries.mock.calls.map((c) => c[1] as { periodId: string; clock?: { timeZone?: string }; entries: Array<{ regular_hours: number; reason: string }> })
    expect(calls.some((c) => c.periodId === 'p-old')).toBe(false)
    const last = calls.at(-1)!
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(weekEnding(db, last.periodId)))).toBe('2026-11-08')
    expect(last.entries[0].regular_hours).toBe(2)
    expect(last.entries[0].reason).toMatch(/from the approved week before/)
    expect(last.clock?.timeZone).toBe(TZ)
    // No new week was made for the old week's own days (a Sunday Nov 1 week would overlap the approved one).
    expect(db.tables.payroll_periods.map((p) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(p.cutoff_at as string))).sort()).toEqual(['2026-11-04', '2026-11-08'])
  })

  it('time already paid in the approved week is not paid again: the new week starts right after the old cutoff', async () => {
    const db = withSchedule(new Date(Date.now() + 3_600_000).toISOString()) // approval "after" every tap below
    await applyClockTap(db.client, crew, tap('clock_in', T('09:00', '2026-11-03'), { workOrderId: WO1, userIds: [U1] }), T('09:00', '2026-11-03'))
    await applyClockTap(db.client, crew, tap('clock_out', T('11:00', '2026-11-03'), { userIds: [U1] }), T('11:00', '2026-11-03'))
    saveHoursEntries.mockClear()
    // Thursday Nov 5 is in the new Sunday week (Nov 5–8): only its own hour is paid there.
    await applyClockTap(db.client, crew, tap('clock_in', T('09:00', '2026-11-05'), { workOrderId: WO1, userIds: [U1] }), T('09:00', '2026-11-05'))
    await applyClockTap(db.client, crew, tap('clock_out', T('10:00', '2026-11-05'), { userIds: [U1] }), T('10:00', '2026-11-05'))
    const last = saveHoursEntries.mock.calls.at(-1)![1] as { periodId: string; entries: Array<{ regular_hours: number }> }
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(weekEnding(db, last.periodId)))).toBe('2026-11-08')
    expect(last.entries[0].regular_hours).toBe(1)
  })

  it('the office week list for a day in the new schedule runs from the old cutoff to Sunday', async () => {
    const db = withSchedule(new Date(Date.now() - 60_000).toISOString())
    const week = await loadTimeWeek(db.client, 'org1', '2026-11-06', T('12:00', '2026-11-06'))
    expect([week.weekStart, week.weekEnd]).toEqual(['2026-11-05', '2026-11-08'])
    const old = await loadTimeWeek(db.client, 'org1', '2026-11-02', T('12:00', '2026-11-06'))
    expect([old.weekEnd, old.editable]).toEqual(['2026-11-04', false])
  })
})

describe('backdated taps (security audit M1)', () => {
  // A forged tap: deviceNow = the real now (no skew), at = days earlier. Before the fix this wrote a clean, unflagged shift.
  const forged = (action: ClockTap['action'], at: Date, now: Date, extra: Record<string, unknown> = {}) => ({ ...tap(action, at, extra), deviceNow: now.toISOString() })

  it('crew link: a tap stated more than 36 h before it arrives is held for the office: nothing counts until applied', async () => {
    const db = seed()
    db.tables.time_tap_holds = []
    const now = T('09:00', '2026-06-12')
    const t = forged('clock_in', T('07:00', '2026-06-10'), now, { workOrderId: WO1 })
    expect(await applyClockTap(db.client, crew, t, now)).toEqual({ ok: true, done: 0, held: true })
    expect(db.tables.time_entries).toHaveLength(0)
    expect(db.tables.time_tap_holds).toHaveLength(1)
    expect(db.tables.time_tap_holds[0]).toMatchObject({ org_id: 'org1', sub_id: 's1', tap_id: t.tapId, status: 'waiting', stated_at: T('07:00', '2026-06-10').toISOString() })
    // The phone resends (lost answer): a no-op, never a second hold or an error.
    expect(await applyClockTap(db.client, crew, t, T('09:05', '2026-06-12'))).toEqual({ ok: true, done: 0 })
    expect(db.tables.time_tap_holds).toHaveLength(1)
    expect(await countLateTaps(db.client, 'org1')).toBe(1)
    const listed = await listLateTaps(db.client, 'org1')
    expect(listed[0]).toMatchObject({ action: 'clock_in', crew: 'Green Team', people: ['Lead Larry', 'Crew Carla'] })

    // Applied alone, a held clock-in is refused and stays waiting (an open entry from days ago would only auto-close at 0 h).
    const OFFICE = 'aaaaaaaa-0000-4000-8000-000000000010'
    const inId = String(db.tables.time_tap_holds[0].id)
    expect(await decideLateTap(db.client, 'org1', inId, 'apply', OFFICE, T('10:00', '2026-06-12'))).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/needs its clock-out/) })
    expect(db.tables.time_entries).toHaveLength(0)
    expect(db.tables.time_tap_holds[0]).toMatchObject({ status: 'waiting' })
    // Its clock-out comes in late too: applying EITHER one applies the pair, oldest first → one closed, flagged entry each.
    const out = forged('clock_out', T('16:00', '2026-06-10'), T('09:30', '2026-06-12'))
    expect(await applyClockTap(db.client, crew, out, T('09:30', '2026-06-12'))).toEqual({ ok: true, done: 0, held: true })
    const outId = String(db.tables.time_tap_holds[1].id)
    expect(await decideLateTap(db.client, 'org1', outId, 'apply', OFFICE, T('10:00', '2026-06-12'))).toEqual({ ok: true })
    const made = db.tables.time_entries.filter((e) => e.kind === 'work')
    expect(made).toHaveLength(2)
    expect(made.every((e) => e.started_at === T('07:00', '2026-06-10').toISOString() && e.ended_at === T('16:00', '2026-06-10').toISOString() && e.needs_review === true && /Late crew tap applied by the office/.test(String(e.review_note)))).toBe(true)
    expect(db.tables.time_tap_holds.map((h) => [h.status, h.decided_by])).toEqual([['applied', OFFICE], ['applied', OFFICE]])
    expect(await decideLateTap(db.client, 'org1', inId, 'dismiss', OFFICE)).toMatchObject({ ok: false, status: 409 })
    // A resend after it was applied: still a no-op.
    expect(await applyClockTap(db.client, crew, t, T('11:00', '2026-06-12'))).toEqual({ ok: true, done: 0 })
    expect(db.tables.time_entries.filter((e) => e.kind === 'work')).toHaveLength(2)
  })

  it("Friday's held clock-out applied Monday sets Friday's finish and never touches Monday's live clock", async () => {
    const db = seed()
    db.tables.time_tap_holds = []
    const OFFICE = 'aaaaaaaa-0000-4000-8000-000000000010'
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00', '2026-06-12'), { workOrderId: WO1 }), T('07:00', '2026-06-12')) // Friday, live
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00', '2026-06-15'), { workOrderId: WO2 }), T('07:00', '2026-06-15')) // Monday, live (Friday auto-closed)
    const monday = open(db)
    expect(monday).toHaveLength(2)
    const friOut = forged('clock_out', T('16:00', '2026-06-12'), T('09:00', '2026-06-15'))
    expect(await applyClockTap(db.client, crew, friOut, T('09:00', '2026-06-15'))).toEqual({ ok: true, done: 0, held: true })
    expect(open(db).map((e) => e.id)).toEqual(monday.map((e) => e.id)) // holding it changed nothing
    expect(await decideLateTap(db.client, 'org1', String(db.tables.time_tap_holds[0].id), 'apply', OFFICE, T('10:00', '2026-06-15'))).toEqual({ ok: true })
    const friday = db.tables.time_entries.filter((e) => e.work_order_id === WO1)
    expect(friday.map((e) => e.ended_at)).toEqual([T('16:00', '2026-06-12').toISOString(), T('16:00', '2026-06-12').toISOString()])
    // Monday's entries: still open, same start, untouched.
    expect(open(db).map((e) => [e.id, e.started_at, e.ended_at ?? null])).toEqual(monday.map((e) => [e.id, T('07:00', '2026-06-15').toISOString(), null]))
  })

  it('a held clock-out with nothing before it is refused and left waiting', async () => {
    const db = seed()
    db.tables.time_tap_holds = []
    await applyClockTap(db.client, crew, tap('clock_in', T('07:00', '2026-06-15'), { workOrderId: WO2 }), T('07:00', '2026-06-15'))
    await applyClockTap(db.client, crew, forged('clock_out', T('16:00', '2026-06-12'), T('09:00', '2026-06-15')), T('09:00', '2026-06-15'))
    expect(await decideLateTap(db.client, 'org1', String(db.tables.time_tap_holds[0].id), 'apply', U1, T('10:00', '2026-06-15'))).toMatchObject({ ok: false, status: 409 })
    expect(db.tables.time_tap_holds[0]).toMatchObject({ status: 'waiting' })
    expect(open(db).every((e) => e.ended_at == null && e.started_at === T('07:00', '2026-06-15').toISOString())).toBe(true)
  })

  it('a pair applies all or nothing: one person overlapping refuses before anyone is written; a part-done retry finishes the rest', async () => {
    const db = seed()
    db.tables.time_tap_holds = []
    const received = T('09:00', '2026-06-12')
    await applyClockTap(db.client, crew, forged('clock_in', T('07:00'), received, { workOrderId: WO1 }), received)
    await applyClockTap(db.client, crew, forged('clock_out', T('16:00'), received), received)
    // Carla already has time the office typed over 12:00–13:00: the whole pair is refused, Larry gets nothing either.
    db.tables.time_entries.push({ id: 'typed1', org_id: 'org1', user_id: U2, kind: 'work', started_at: T('12:00').toISOString(), ended_at: T('13:00').toISOString(), removed_at: null, work_order_id: WO1 })
    const inId = String(db.tables.time_tap_holds[0].id)
    expect(await decideLateTap(db.client, 'org1', inId, 'apply', U1, received)).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/^Crew Carla: That overlaps/) })
    expect(db.tables.time_entries.filter((e) => e.id !== 'typed1')).toHaveLength(0)
    expect(db.tables.time_tap_holds.map((h) => h.status)).toEqual(['waiting', 'waiting'])
    // Fixed, and Larry was already written by an earlier try that died part-way: Apply adds only Carla.
    db.tables.time_entries = db.tables.time_entries.filter((e) => e.id !== 'typed1')
    // (…and the office has since touched it: end moved to 15:45, flag cleared. It is still Larry's entry for this pair, never an overlap.)
    const inTapId = String((db.tables.time_tap_holds[0].tap as { tapId: string }).tapId)
    db.tables.time_entries.push({ id: 'done-larry', org_id: 'org1', user_id: U1, kind: 'work', started_at: T('07:00').toISOString(), ended_at: T('15:45').toISOString(), removed_at: null, review_note: null, needs_review: false, client_tap_id: inTapId, work_order_id: WO1 })
    expect(await decideLateTap(db.client, 'org1', inId, 'apply', U1, received)).toEqual({ ok: true })
    const work = db.tables.time_entries.filter((e) => e.kind === 'work' && !e.removed_at)
    expect(work.map((e) => e.user_id).sort()).toEqual([U1, U2].sort())
    expect(work.find((e) => e.user_id === U2)).toMatchObject({ client_tap_id: inTapId, started_at: T('07:00').toISOString(), ended_at: T('16:00').toISOString() })
    expect(work.find((e) => e.user_id === U1)).toMatchObject({ id: 'done-larry', ended_at: T('15:45').toISOString() }) // never rewritten
  })

  it("a person whose pair entry the office removed is not re-created on Apply again, and is named back", async () => {
    const db = seed()
    db.tables.time_tap_holds = []
    const received = T('09:00', '2026-06-12')
    await applyClockTap(db.client, crew, forged('clock_in', T('07:00'), received, { workOrderId: WO1 }), received)
    await applyClockTap(db.client, crew, forged('clock_out', T('16:00'), received), received)
    const inTapId = String((db.tables.time_tap_holds[0].tap as { tapId: string }).tapId)
    // An earlier try added Carla, then the office removed her entry (soft delete keeps the row, and the tap-once index sees it).
    db.tables.time_entries.push({ id: 'carla-removed', org_id: 'org1', user_id: U2, kind: 'work', started_at: T('07:00').toISOString(), ended_at: T('16:00').toISOString(), removed_at: T('10:00', '2026-06-12').toISOString(), client_tap_id: inTapId, work_order_id: WO1 })
    const r = await decideLateTap(db.client, 'org1', String(db.tables.time_tap_holds[0].id), 'apply', U1, received)
    expect(r).toEqual({ ok: true, note: 'Not added again (removed on the Time page): Crew Carla' })
    const carla = db.tables.time_entries.filter((e) => e.user_id === U2)
    expect(carla.map((e) => e.id)).toEqual(['carla-removed']) // never a second row (the live index would refuse it with a 500)
    expect(db.tables.time_entries.filter((e) => e.user_id === U1 && !e.removed_at)).toHaveLength(1)
  })

  it('a held tap from an approved week: marked on the list, left out of the Pay this week count, never applied', async () => {
    const db = seed()
    db.tables.time_tap_holds = []
    const received = T('09:00', '2026-06-12')
    await applyClockTap(db.client, crew, forged('clock_in', T('07:00'), received, { workOrderId: WO1 }), received)
    expect(await countLateTaps(db.client, 'org1')).toBe(1)
    const cutoff = payWeekCutoffFor(T('07:00'))
    db.tables.payroll_periods.push({ id: 'p1', org_id: 'org1', cutoff_at: cutoff.toISOString(), status: 'locked', locked_at: cutoff.toISOString() })
    expect(await countLateTaps(db.client, 'org1')).toBe(0)
    expect((await listLateTaps(db.client, 'org1'))[0]).toMatchObject({ weekApproved: true })
    await applyClockTap(db.client, crew, forged('clock_out', T('16:00'), received), received)
    expect(await decideLateTap(db.client, 'org1', String(db.tables.time_tap_holds[0].id), 'apply', U1, received)).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/Week already approved/) })
    expect(db.tables.time_entries).toHaveLength(0)
  })

  it.each([
    ['an ordinary week', '2026-06-10'],
    ['the March clock change week', '2026-03-11'],
    ['the November clock change week', '2026-11-04'],
  ])('"week already approved" is decided per hold from its corrected time around the company cutoff (%s)', async (_n, wedYmd) => {
    const db = seed()
    db.tables.time_tap_holds = []
    // The company's cutoff (legacy: Wednesday 11:59 PM, company zone) falls inside one UTC day.
    const cutoff = payWeekCutoffFor(T('12:00', wedYmd))
    const before = new Date(cutoff.getTime() - 30 * 60_000)
    const after = new Date(cutoff.getTime() + 30 * 60_000)
    expect(before.toISOString().slice(0, 10)).toBe(after.toISOString().slice(0, 10))
    db.tables.payroll_periods.push({ id: 'p1', org_id: 'org1', cutoff_at: cutoff.toISOString(), status: 'locked', locked_at: cutoff.toISOString() })
    const received = new Date(cutoff.getTime() + 3 * 86_400_000)
    const hold = (id: string, at: Date, deviceNow: Date) => ({ id, org_id: 'org1', sub_id: 's1', tap_id: id, status: 'waiting', stated_at: at.toISOString(), received_at: received.toISOString(), tap: { ...tap('clock_in', at, { workOrderId: WO1 }), tapId: id, deviceNow: deviceNow.toISOString() } })
    db.tables.time_tap_holds.push(
      hold('h-before', before, received),
      hold('h-after', after, received),
      // The phone said 30 min after the cutoff, but its clock was 2 h fast: really 90 min before it (approved week).
      hold('h-skewed', after, new Date(received.getTime() + 2 * 3_600_000))
    )
    const list = await listLateTaps(db.client, 'org1')
    const approved = Object.fromEntries(list.map((t) => [t.id, t.weekApproved]))
    expect(approved).toEqual({ 'h-before': true, 'h-after': false, 'h-skewed': true })
    expect(await countLateTaps(db.client, 'org1')).toBe(1)
  })

  it('people on only one tap of a held pair are named on the hold', async () => {
    const db = seed()
    db.tables.time_tap_holds = []
    const received = T('09:00', '2026-06-12')
    await applyClockTap(db.client, crew, forged('clock_in', T('07:00'), received, { workOrderId: WO1 }), received) // Larry + Carla
    await applyClockTap(db.client, crew, forged('clock_out', T('16:00'), received, { userIds: [U1] }), received) // Larry only
    const list = await listLateTaps(db.client, 'org1')
    expect(list.find((t) => t.action === 'clock_in')).toMatchObject({ note: 'Not on the clock-out: Crew Carla' })
    expect(list.find((t) => t.action === 'clock_out')).toMatchObject({ note: null })
  })

  it.each([
    ['March (clocks go forward)', '2026-03-07', '2026-03-08', '2026-03-10T12:00:00Z', 7],
    ['November (clocks go back)', '2026-10-31', '2026-11-01', '2026-11-03T12:00:00Z', 9],
  ])('a held overnight pair across the %s change is paid its real hours', async (_n, d1, d2, appliedIso, hours) => {
    const db = seed()
    db.tables.time_tap_holds = []
    const received = new Date(appliedIso)
    await applyClockTap(db.client, crew, forged('clock_in', T('22:00', d1), received, { workOrderId: WO1 }), received)
    await applyClockTap(db.client, crew, forged('clock_out', T('06:00', d2), received), received)
    expect(db.tables.time_tap_holds).toHaveLength(2)
    expect(await decideLateTap(db.client, 'org1', String(db.tables.time_tap_holds[0].id), 'apply', U1, received)).toEqual({ ok: true })
    const e = db.tables.time_entries.filter((x) => x.kind === 'work')
    expect(e).toHaveLength(2)
    expect(e.every((x) => (Date.parse(String(x.ended_at)) - Date.parse(String(x.started_at))) / 3_600_000 === hours)).toBe(true)
  })

  it('before migration 202612220400 (no holds table) a late crew tap is written the pre-S4 way, flagged, never refused and lost', async () => {
    const db = seed()
    // The holds table does not exist yet: every call on it answers PostgREST's "not in the schema cache".
    const missing = { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.time_tap_holds' in the schema cache" } }
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'insert', 'update', 'eq', 'is', 'in', 'gt', 'lt', 'order', 'limit']) chain[m] = () => chain
    chain.then = (res: (v: unknown) => unknown) => Promise.resolve(missing).then(res)
    const realFrom = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => (t === 'time_tap_holds' ? chain : realFrom(t))
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const now = T('09:00', '2026-06-12')
    const t = forged('clock_in', T('07:00', '2026-06-10'), now, { workOrderId: WO1 })
    expect(await applyClockTap(db.client, crew, t, now)).toMatchObject({ ok: true, done: 2 })
    expect(open(db).every((e) => e.started_at === T('07:00', '2026-06-10').toISOString() && e.needs_review === true && /Came in 50 h after its time/.test(String(e.review_note)))).toBe(true)
    expect(warn.mock.calls.some((c) => /LATE CREW TAP NOT HELD: time_tap_holds missing/.test(String(c[0])))).toBe(true)
    // The phone resends: a no-op (the entry carries the tap id).
    expect(await applyClockTap(db.client, crew, t, T('09:05', '2026-06-12'))).toEqual({ ok: true, done: 0 })
    expect(open(db)).toHaveLength(2)
    // Past the 7-day limit is still refused, exactly as before S4.
    expect(await applyClockTap(db.client, crew, forged('clock_in', T('07:00', '2026-06-01'), now, { workOrderId: WO1 }), now)).toMatchObject({ ok: false, status: 400, permanent: true })
    warn.mockRestore()
  })

  it('a dismissed late tap is never counted; another company cannot decide it', async () => {
    const db = seed()
    db.tables.time_tap_holds = []
    const now = T('09:00', '2026-06-12')
    await applyClockTap(db.client, crew, forged('clock_in', T('07:00', '2026-06-10'), now, { workOrderId: WO1 }), now)
    const id = String(db.tables.time_tap_holds[0].id)
    expect(await decideLateTap(db.client, 'org2', id, 'apply', X1)).toMatchObject({ ok: false, status: 409 })
    expect(await decideLateTap(db.client, 'org1', id, 'dismiss', U1)).toEqual({ ok: true })
    expect(db.tables.time_entries).toHaveLength(0)
    expect(await countLateTaps(db.client, 'org1')).toBe(0)
  })

  it('crew link: an honest offline replay inside the cap goes in, flagged "came in late"', async () => {
    const db = seed()
    const now = T('07:00', '2026-06-11') // a day later, inside 36 h
    expect(await applyClockTap(db.client, crew, forged('clock_in', T('07:00'), now, { workOrderId: WO1 }), now)).toMatchObject({ ok: true })
    const rows = open(db)
    expect(rows).toHaveLength(2)
    expect(rows.every((e) => e.started_at === T('07:00').toISOString() && e.needs_review === true && /Came in 24 h after its time/.test(String(e.review_note)))).toBe(true)
  })

  it('a tap that arrives within 15 minutes is not flagged; the company can change both limits', async () => {
    const db = seed()
    await applyClockTap(db.client, crew, forged('clock_in', T('07:00'), T('07:10'), { workOrderId: WO1 }), T('07:10'))
    expect(open(db).every((e) => !e.needs_review)).toBe(true)

    const strict = seed()
    strict.tables.orgs[0].settings = { timeTracking: { crewLinkMaxBackdateHours: 4, lateTapFlagMinutes: 60 } }
    strict.tables.time_tap_holds = []
    const fiveHours = await applyClockTap(strict.client, crew, forged('clock_in', T('07:00'), T('12:00'), { workOrderId: WO1 }), T('12:00'))
    expect(fiveHours).toEqual({ ok: true, done: 0, held: true }) // past the company's 4 h: held, not written
    expect(open(strict)).toHaveLength(0)
    await applyClockTap(strict.client, crew, forged('clock_in', T('07:00'), T('07:45'), { workOrderId: WO1 }), T('07:45'))
    expect(open(strict).every((e) => !e.needs_review)).toBe(true) // 45 min < the company's 60
  })

  it('signed in (the job card): no 36 h cap (the 7-day limit stays), but the late tap is flagged and counted for Approve', async () => {
    const db = seed()
    const me: ClockActor = { via: 'signed_in', orgId: 'org1', userId: U1 }
    const now = T('09:00', '2026-06-12')
    expect(await applyClockTap(db.client, me, forged('clock_in', T('07:00'), now, { jobId: JOB1, userIds: [U1] }), now)).toMatchObject({ ok: true })
    expect(open(db)[0]).toMatchObject({ needs_review: true, review_note: expect.stringMatching(/Came in 50 h after its time/) })
    // Pay this week counts it ("N clock times are flagged") for a company with the clock on; none with it off.
    const week = { fromIso: T('00:00', '2026-06-08').toISOString(), toIso: T('23:59', '2026-06-14').toISOString() }
    expect(await countClockNeedsLook(db.client, 'org1', week)).toBe(0)
    db.tables.orgs[0].settings = { features: { timeTracking: true } }
    expect(await countClockNeedsLook(db.client, 'org1', week)).toBe(1)
  })
})
