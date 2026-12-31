/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { FEDERAL_HOLIDAY_KEYS } from '@/lib/company-holidays'
import { autoRollTargetDay } from '@/lib/work-order-rolls'
import { DEFAULT_NIGHTLY_SETTINGS, inRunWindow, parseNightlyPatch, readNightlySettings } from '@/lib/schedule-nightly'

jest.mock('@/lib/supplier-orders', () => ({ refreshMaterialsOrderedFromSuppliers: jest.fn(async () => undefined) }))
jest.mock('@/lib/calendar/connection', () => {
  const actual = jest.requireActual('@/lib/calendar/connection')
  return { ...actual, getCalendarClient: jest.fn(async () => ({ provider: 'google', accessToken: 't', createEvent: async () => ({ id: 'e1' }), updateEvent: async () => ({}), deleteEvent: async () => undefined })) }
})
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
const failNextRoll = { on: false }
jest.mock('@/lib/work-order-roll', () => {
  const actual = jest.requireActual('@/lib/work-order-roll')
  return { ...actual, rollWorkOrder: (...a: unknown[]) => { if (failNextRoll.on) { failNextRoll.on = false; throw new Error('boom') } return actual.rollWorkOrder(...a) } }
})
const mockVisits = jest.fn()
jest.mock('@/lib/service-plans-db', () => ({ ...jest.requireActual('@/lib/service-plans-db'), loadVisits: (...a: unknown[]) => mockVisits(...a) }))

const ORG = 'org-1'
let fakeNow = '' // the SQL gives moved_at its own default (now()); the fake stamps the run's time
const TZ = 'America/New_York'
const on = { scheduling: { autoRoll: { enabled: true, hour: 1 }, endOfDay: { enabled: true, hour: 18 } } }
const org = (settings: Record<string, unknown> | null = on) => ({ id: ORG, settings, timezone: TZ })

const visit = (id: string, over: Record<string, unknown> = {}) => ({ id, org_id: ORG, work_order_type: 'service_visit', visit_step: 'service', service_plan_id: 'p1', service_planned_date: '2026-11-13', status: 'scheduled', scheduled_date: '2026-11-13', updated_at: '2026-11-01T00:00:00Z', assigned_sub_id: 's1', trade: null, job_id: null, ...over })

function seed(over: Record<string, unknown> = {}) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, phone: null, install_scheduling_user_id: null, install_scheduling_calendar_id: null, settings: {}, timezone: TZ }],
      org_trades: [{ org_id: ORG, slug: 'grading', label: 'Grading', sort: 1, active: true, match_keywords: [] }],
      production_jobs: [{ id: 'j1', org_id: ORG, project_id: 'pr1', job_number: '26-0201', customer_id: 'c1', job_type: 'grading', status: 'scheduled', address_text: '9 Lot Ln', scheduled_date: '2026-11-13', install_days: 1, assigned_sub_id: 's1', cancelled_at: null }],
      projects: [{ id: 'pr1', org_id: ORG, opportunity_id: null }],
      work_orders: [visit('w1')],
      service_plans: [{ id: 'p1', org_id: ORG, status: 'active', start_date: null, end_date: null, one_off: false }],
      sub_contractors: [{ id: 's1', org_id: ORG, company_name: 'Grade Crew', scheduling_email: 'g@example.test', active: true }],
      customers: [{ id: 'c1', name: 'Builder Co' }],
      time_entries: [],
      work_order_moves: [],
      notifications: [],
      crew_members: [],
      users: [],
      ...over,
    },
    {
      rpc: {
        record_work_order_moves: (args, t) => {
          for (const m of args.p_moves as Array<Record<string, unknown>>) (t.work_order_moves ??= []).push({ org_id: args.p_org_id, moved_at: fakeNow || new Date().toISOString(), ...m })
          return 1
        },
      },
    }
  )
}

describe('pure rules', () => {
  it.each([
    ['a Friday morning stays Friday (it is a workday)', '2026-11-13', '2026-11-13'],
    ['Saturday → Monday (Fri work lands Monday)', '2026-11-14', '2026-11-16'],
    ['Sunday → Monday', '2026-11-15', '2026-11-16'],
    ['March: Monday after spring-forward', '2026-03-09', '2026-03-09'],
    ['March: Sunday of the change → Monday', '2026-03-08', '2026-03-09'],
    ['November: Sunday of fall-back → Monday', '2026-11-01', '2026-11-02'],
  ])('%s', (_n, today, want) => expect(autoRollTargetDay(today, { off: FEDERAL_HOLIDAY_KEYS.map((h) => h.key), extra: [] })).toBe(want))

  it('settings default OFF; a bad hour is refused; the window is the hour plus two', () => {
    expect(readNightlySettings(undefined)).toEqual(DEFAULT_NIGHTLY_SETTINGS)
    expect(readNightlySettings({ autoRoll: { enabled: true, hour: 99 } }).autoRoll).toEqual({ enabled: true, hour: 1 })
    expect(parseNightlyPatch({ scheduling: { autoRoll: { enabled: true, hour: 24 } } })).toEqual({ error: 'Pick an hour from 0 to 23' })
    expect(parseNightlyPatch({ scheduling: { endOfDay: { enabled: true, hour: 17 } } })).toEqual({ set: { endOfDay: { enabled: true, hour: 17 } } })
    expect([0, 1, 3, 4].map((h) => inRunWindow(h, 1))).toEqual([false, true, true, false])
  })

  it('the company midnight is DST-correct (March and November)', async () => {
    const { dayStartInstant } = await import('@/lib/schedule-nightly-db')
    expect(dayStartInstant('2026-03-08', TZ).toISOString()).toBe('2026-03-08T05:00:00.000Z')
    expect(dayStartInstant('2026-03-09', TZ).toISOString()).toBe('2026-03-09T04:00:00.000Z')
    expect(dayStartInstant('2026-11-01', TZ).toISOString()).toBe('2026-11-01T04:00:00.000Z')
    expect(dayStartInstant('2026-11-02', TZ).toISOString()).toBe('2026-11-02T05:00:00.000Z')
  })
})

describe('auto-roll', () => {
  const SAT_1AM = new Date('2026-11-14T06:00:00Z') // 01:00 EST, Saturday

  it('is off with nothing saved (any company that never turned it on): nothing moves', async () => {
    const db = seed()
    const { runAutoRollForOrg } = await import('@/lib/schedule-nightly-db')
    expect(await runAutoRollForOrg(db.client, org(null), SAT_1AM)).toEqual({ skipped: 'off' })
    expect(await runAutoRollForOrg(db.client, org({ scheduling: { autoRoll: { enabled: false, hour: 1 } } }), SAT_1AM)).toEqual({ skipped: 'off' })
    expect(db.tables.work_orders[0].scheduled_date).toBe('2026-11-13')
    expect(db.tables.work_order_moves).toHaveLength(0)
  })

  it('only runs inside the company-local hour window (00:30 local is too early; DST day included)', async () => {
    const db = seed()
    const { runAutoRollForOrg } = await import('@/lib/schedule-nightly-db')
    expect(await runAutoRollForOrg(db.client, org(), new Date('2026-11-14T05:30:00Z'))).toEqual({ skipped: 'not_time' }) // 00:30 EST
    expect(await runAutoRollForOrg(db.client, org(), new Date('2026-11-14T10:00:00Z'))).toEqual({ skipped: 'not_time' }) // 05:00 EST
  })

  it('Friday work rolls to Monday over the weekend; logged as auto_roll and NOT counted as a "Not ready" roll; a second run is a no-op', async () => {
    const db = seed()
    const { runAutoRollForOrg } = await import('@/lib/schedule-nightly-db')
    const { loadWorkOrderRollCounts } = await import('@/lib/work-order-moves-db')
    expect(await runAutoRollForOrg(db.client, org(), SAT_1AM)).toEqual({ candidates: 1, rolled: 1, left: 0, failed: 0 })
    expect(db.tables.work_orders[0].scheduled_date).toBe('2026-11-16')
    expect(db.tables.work_order_moves).toEqual([expect.objectContaining({ work_order_id: 'w1', kind: 'auto_roll', reason: null, from_date: '2026-11-13', to_date: '2026-11-16', moved_by: null, moved_by_sub_id: null })])
    expect(await runAutoRollForOrg(db.client, org(), SAT_1AM)).toEqual({ candidates: 0, rolled: 0, left: 0, failed: 0 })
    expect(db.tables.work_order_moves).toHaveLength(1)
    // The counter reads kind 'roll' only: the same fake table, queried the way the job page does.
    db.tables.work_order_moves.push({ org_id: ORG, work_order_id: 'w1', kind: 'roll', reason: 'builder_asked', id: 'm-roll' })
    expect((await loadWorkOrderRollCounts(db.client, ORG, ['w1'])).get('w1')).toBe(1)
  })

  it('a Monday-morning run lands Friday work on TODAY (Monday), in March and November across the clock change', async () => {
    const { runAutoRollForOrg } = await import('@/lib/schedule-nightly-db')
    for (const [now, from, to] of [
      ['2026-03-09T05:30:00Z', '2026-03-06', '2026-03-09'], // 01:30 EDT, the morning after spring-forward
      ['2026-11-02T06:30:00Z', '2026-10-30', '2026-11-02'], // 01:30 EST, the morning after fall-back
    ] as const) {
      const db = seed({ work_orders: [visit('w1', { scheduled_date: from })] })
      expect(await runAutoRollForOrg(db.client, org(), new Date(now))).toMatchObject({ rolled: 1 })
      expect(db.tables.work_orders[0].scheduled_date).toBe(to)
    }
  })

  it('leaves started work (clock time), work a person moved today, and work dated today or later', async () => {
    const db = seed({
      time_entries: [{ id: 't1', org_id: ORG, work_order_id: 'w1', removed_at: null }],
      work_orders: [
        visit('w1', { scheduled_date: '2026-11-12' }), // clocked
        visit('w2', { scheduled_date: '2026-11-12' }), // moved by a person today
        visit('w4', { scheduled_date: '2026-11-14' }), // today
        visit('w5', { scheduled_date: '2026-11-12', status: 'completed' }),
        visit('w6', { scheduled_date: '2026-11-12', status: 'cancelled' }),
      ],
      work_order_moves: [{ id: 'm1', org_id: ORG, work_order_id: 'w2', kind: 'move', moved_at: '2026-11-14T05:30:00Z' }],
    })
    const { runAutoRollForOrg } = await import('@/lib/schedule-nightly-db')
    const res = await runAutoRollForOrg(db.client, org(), SAT_1AM)
    expect(res).toMatchObject({ candidates: 2, rolled: 0, left: 2, failed: 0 })
    expect(db.tables.work_orders.map((w) => w.scheduled_date)).toEqual(['2026-11-12', '2026-11-12', '2026-11-14', '2026-11-12', '2026-11-12'])
  })

  describe('a job’s trade work orders (install)', () => {
    const trade = (id: string, over: Record<string, unknown> = {}) => ({ id, org_id: ORG, job_id: 'j1', trade: 'grading', trade_source: 'manual', work_order_type: 'install', status: 'scheduled', assigned_sub_id: 's1', scheduled_date: '2026-11-12', scheduled_time_start: null, install_days: 1, crew_link_token: 'tok', install_google_event_id: null, ...over })
    const run = async (db: ReturnType<typeof seed>, o = org(), now = SAT_1AM) => ((fakeNow = now.toISOString()), await import('@/lib/schedule-nightly-db')).runAutoRollForOrg(db.client, o, now)

    it('a past unfinished trade rolls to the next working day, through the install writer: job schedule follows, crew link kept, logged auto_roll, job status untouched; a second run is a no-op', async () => {
      const db = seed({ work_orders: [trade('w1')] })
      expect(await run(db)).toEqual({ candidates: 1, rolled: 1, left: 0, failed: 0 })
      expect(db.tables.work_orders[0]).toMatchObject({ scheduled_date: '2026-11-16', install_days: 1, assigned_sub_id: 's1', crew_link_token: 'tok' })
      expect(db.tables.production_jobs[0]).toMatchObject({ scheduled_date: '2026-11-16', status: 'scheduled' })
      expect(db.tables.work_order_moves).toEqual([expect.objectContaining({ work_order_id: 'w1', kind: 'auto_roll', from_date: '2026-11-12', to_date: '2026-11-16', reason: null })])
      expect(await run(db)).toEqual({ candidates: 0, rolled: 0, left: 0, failed: 0 })
      expect(db.tables.work_order_moves).toHaveLength(1)
    })

    it('a multi-day crew waits for its LAST day, then moves with its length kept', async () => {
      const db = seed({ work_orders: [trade('w1', { install_days: 2, scheduled_date: '2026-11-13' })] }) // Fri + Sat; it is Saturday 1 AM, so Saturday is still its last day
      expect(await run(db)).toMatchObject({ rolled: 0, left: 1 })
      expect(db.tables.work_orders[0].scheduled_date).toBe('2026-11-13')
      const later = new Date('2026-11-15T06:00:00Z') // Sunday 01:00: last day (Sat) has passed
      expect(await run(db, org(), later)).toMatchObject({ rolled: 1 })
      expect(db.tables.work_orders[0]).toMatchObject({ scheduled_date: '2026-11-16', install_days: 2 })
    })

    it('skips done / cancelled work, a trade with no crew or no day, and cancelled / on-hold jobs', async () => {
      const db = seed({
        production_jobs: [
          { id: 'j1', org_id: ORG, job_number: '26-0201', status: 'scheduled', cancelled_at: null, scheduled_date: '2026-11-12', install_days: 1, assigned_sub_id: 's1' },
          { id: 'j2', org_id: ORG, job_number: '26-0202', status: 'on_hold', cancelled_at: null },
          { id: 'j3', org_id: ORG, job_number: '26-0203', status: 'cancelled', cancelled_at: '2026-11-01T00:00:00Z' },
        ],
        work_orders: [
          trade('a', { status: 'completed' }),
          trade('b', { status: 'cancelled' }),
          trade('c', { assigned_sub_id: null }),
          trade('d', { scheduled_date: null }),
          trade('e', { job_id: 'j2' }),
          trade('f', { job_id: 'j3' }),
        ],
      })
      expect(await run(db)).toMatchObject({ rolled: 0, failed: 0, left: 2 })
      expect(db.tables.work_orders.map((w) => w.scheduled_date)).toEqual(['2026-11-12', '2026-11-12', '2026-11-12', null, '2026-11-12', '2026-11-12'])
      expect(db.tables.work_order_moves).toHaveLength(0)
    })

    it('a trade a person moved today stays put; one booked today or later is not touched', async () => {
      const db = seed({
        work_orders: [trade('w1'), trade('w2', { scheduled_date: '2026-11-14' }), trade('w3', { scheduled_date: '2026-11-20' })],
        work_order_moves: [{ id: 'm1', org_id: ORG, work_order_id: 'w1', kind: 'move', moved_at: '2026-11-14T05:30:00Z' }],
      })
      expect(await run(db)).toMatchObject({ rolled: 0, left: 1 })
      expect(db.tables.work_orders.map((w) => w.scheduled_date)).toEqual(['2026-11-12', '2026-11-14', '2026-11-20'])
    })

    it('a calendar failure keeps the move and leaves the existing note on the job', async () => {
      const { getCalendarClient } = jest.requireMock('@/lib/calendar/connection') as { getCalendarClient: jest.Mock }
      getCalendarClient.mockRejectedValueOnce(new Error('calendar down'))
      const db = seed({ work_orders: [trade('w1', { install_google_event_id: 'ev-old' })] })
      expect(await run(db)).toMatchObject({ rolled: 1, failed: 0 })
      expect(db.tables.work_orders[0].scheduled_date).toBe('2026-11-16')
      // The calendar write is batched (lib/schedule-calendar-batch.ts); a failure there leaves the same note.
      getCalendarClient.mockRejectedValueOnce(new Error('calendar down'))
      await (await import('@/lib/schedule-calendar-batch')).flushScheduleCalendars(db.client, ORG, new Date(SAT_1AM.getTime() + 3 * 60_000))
      expect(JSON.stringify(db.tables)).toContain('Calendar invite still shows the old day')
    })

    it('lands on the next working day AFTER today, never today (Monday 1 AM run, Friday crew → Tuesday); visits still land today', async () => {
      const mon = new Date('2026-11-16T06:00:00Z') // Monday 01:00 EST
      const db = seed({ work_orders: [trade('w1', { scheduled_date: '2026-11-13' }), visit('v1', { scheduled_date: '2026-11-13' })] })
      expect(await run(db, org(), mon)).toMatchObject({ rolled: 2 })
      expect(db.tables.work_orders.map((w) => w.scheduled_date)).toEqual(['2026-11-17', '2026-11-16'])
    })

    it('rolls at most ONCE: after an auto_roll with no later person move it stays put; a person move re-arms it', async () => {
      const db = seed({ work_orders: [trade('w1'), visit('v1', { scheduled_date: '2026-11-12' })] })
      expect(await run(db)).toMatchObject({ rolled: 2 })
      // Two days later both are in the past again (the Monday date passed).
      const wed = new Date('2026-11-18T06:00:00Z')
      expect(await run(db, org(), wed)).toMatchObject({ rolled: 0, left: 2 })
      expect(db.tables.work_order_moves.filter((m) => m.kind === 'auto_roll')).toHaveLength(2)
      // The office moves the crew work (a person move after the auto roll): it may be carried over again later.
      db.tables.work_orders.find((w) => w.id === 'w1')!.scheduled_date = '2026-11-12'
      db.tables.work_order_moves.push({ id: 'pm', org_id: ORG, work_order_id: 'w1', kind: 'move', moved_at: '2026-11-17T15:00:00Z' })
      expect(await run(db, org(), wed)).toMatchObject({ rolled: 1 })
    })

    it('only jobs in sold / materials / scheduled / in_progress move: complete, collected, on hold, cancelled and unknown never do', async () => {
      const mk = (id: string, status: string) => ({ id, org_id: ORG, job_number: `26-${id}`, status, cancelled_at: null })
      const statuses = ['sold', 'materials', 'scheduled', 'in_progress', 'complete', 'collected', 'on_hold', 'cancelled', 'weird']
      const db = seed({ production_jobs: statuses.map((st) => mk(st, st)), work_orders: statuses.map((st) => trade(`w-${st}`, { job_id: st })) })
      expect(await run(db)).toMatchObject({ rolled: 4, left: 5 })
      expect(db.tables.work_orders.filter((w) => w.scheduled_date === '2026-11-16').map((w) => w.job_id)).toEqual(['sold', 'materials', 'scheduled', 'in_progress'])
    })

    it('setting off: nothing moves', async () => {
      const db = seed({ work_orders: [trade('w1')] })
      expect(await run(db, org(null))).toEqual({ skipped: 'off' })
      expect(db.tables.work_orders[0].scheduled_date).toBe('2026-11-12')
    })

    it('fails closed when the job lookup errors', async () => {
      const db = seed({ work_orders: [trade('w1')] })
      const base = db.client as unknown as { from: (t: string) => Record<string, unknown> }
      const client = {
        ...base,
        from: (t: string) => {
          if (t !== 'production_jobs') return base.from(t)
          const chain: Record<string, unknown> = {}
          for (const m of ['select', 'in', 'eq']) chain[m] = () => chain
          chain.then = (res: (v: unknown) => unknown) => res({ data: null, error: { code: '57014', message: 'timeout' } })
          return chain
        },
      } as unknown as typeof db.client
      const { runAutoRollForOrg } = await import('@/lib/schedule-nightly-db')
      expect(await runAutoRollForOrg(client, org(), SAT_1AM)).toMatchObject({ error: true, rolled: 0 })
      expect(db.tables.work_orders[0].scheduled_date).toBe('2026-11-12')
    })
  })

  it('fails closed: a clock-time or move-log lookup error (not "table missing") skips the company', async () => {
    for (const bad of ['time_entries', 'work_order_moves']) {
      const db = seed()
      const base = db.client as unknown as { from: (t: string) => Record<string, unknown> }
      const client = {
        ...base,
        from: (t: string) => {
          if (t !== bad) return base.from(t)
          const chain: Record<string, unknown> = {}
          for (const m of ['select', 'in', 'or', 'is', 'neq', 'gte', 'eq']) chain[m] = () => chain
          chain.then = (res: (v: unknown) => unknown) => res({ data: null, error: { code: '57014', message: 'timeout' } })
          return chain
        },
      } as unknown as typeof db.client
      const { runAutoRollForOrg } = await import('@/lib/schedule-nightly-db')
      expect(await runAutoRollForOrg(client, org(), SAT_1AM)).toMatchObject({ error: true, rolled: 0 })
      expect(db.tables.work_orders[0].scheduled_date).toBe('2026-11-13')
    }
  })

  it('old skipped rows cannot starve newer ones: the run pages past them until the cap of ROLLED rows', async () => {
    const old = Array.from({ length: 205 }, (_, i) => visit(`a${String(i).padStart(3, '0')}`, { scheduled_date: '2026-11-01' }))
    const db = seed({
      work_orders: [...old, visit('z1', { scheduled_date: '2026-11-12' })],
      time_entries: old.map((o, i) => ({ id: `t${i}`, org_id: ORG, work_order_id: o.id, removed_at: null })),
    })
    const { runAutoRollForOrg } = await import('@/lib/schedule-nightly-db')
    expect(await runAutoRollForOrg(db.client, org(), SAT_1AM)).toMatchObject({ rolled: 1, left: 205 })
    expect(db.tables.work_orders.find((w) => w.id === 'z1')?.scheduled_date).toBe('2026-11-16')
  })

  it('one bad row never stops the rest, and the cap bounds a run', async () => {
    const db = seed()
    failNextRoll.on = true
    db.tables.work_orders.push(visit('w9', { scheduled_date: '2026-11-12' }))
    const { runAutoRollForOrg } = await import('@/lib/schedule-nightly-db')
    expect(await runAutoRollForOrg(db.client, org(), SAT_1AM, 5)).toMatchObject({ candidates: 2, rolled: 1, failed: 1 })
    expect(await runAutoRollForOrg(db.client, org(), SAT_1AM, 1)).toMatchObject({ rolled: 1 })
  })
})

describe('end-of-day nudge', () => {
  const SIX_PM = new Date('2026-11-10T23:30:00Z') // 18:30 EST, Tuesday
  const visits = [
    { id: 'v1', status: 'scheduled', workOrderNumber: 'WO-00012', subId: 's1' },
    { id: 'v2', status: 'scheduled', workOrderNumber: 'WO-00013', subId: 's2' },
    { id: 'v3', status: 'completed', workOrderNumber: 'WO-00014', subId: 's1' },
  ]
  function seedPeople() {
    return seed({
      users: [
        { id: 'owner', org_id: ORG, role: 'owner', is_super_admin: true, active: true },
        { id: 'lead1', org_id: ORG, role: 'field_tech', is_super_admin: false, active: true },
        { id: 'lead2', org_id: ORG, role: 'field_tech', is_super_admin: false, active: true },
        { id: 'rep', org_id: ORG, role: 'sales_rep', is_super_admin: false, active: true },
      ],
      crew_members: [
        { org_id: ORG, sub_id: 's1', user_id: 'lead1', is_lead: true },
        { org_id: ORG, sub_id: 's2', user_id: 'lead2', is_lead: true },
        { org_id: ORG, sub_id: 's2', user_id: 'rep', is_lead: false },
      ],
      time_entries: [{ id: 't1', org_id: ORG, user_id: 'rep', kind: 'work', ended_at: null, removed_at: null }],
    })
  }

  beforeEach(() => mockVisits.mockResolvedValue(visits))

  it('off by default, and outside its hour window: no bell', async () => {
    const db = seedPeople()
    const { runEndOfDayNudgeForOrg } = await import('@/lib/schedule-nightly-db')
    expect(await runEndOfDayNudgeForOrg(db.client, org(null), SIX_PM, { timeTracking: true })).toEqual({ skipped: 'off' })
    expect(await runEndOfDayNudgeForOrg(db.client, org(), new Date('2026-11-10T15:00:00Z'), { timeTracking: true })).toEqual({ skipped: 'not_time' })
    expect(db.tables.notifications).toHaveLength(0)
  })

  it('rings the office with everything and each crew lead with their own crew; work order numbers and counts only', async () => {
    const db = seedPeople()
    const { runEndOfDayNudgeForOrg } = await import('@/lib/schedule-nightly-db')
    expect(await runEndOfDayNudgeForOrg(db.client, org(), SIX_PM, { timeTracking: true })).toEqual({ rung: 3 })
    const by = Object.fromEntries(db.tables.notifications.map((n) => [n.recipient_user_id, n]))
    expect(Object.keys(by).sort()).toEqual(['lead1', 'lead2', 'owner'])
    expect(by.owner).toMatchObject({ type: 'eod_open_work', data: { day: '2026-11-10' }, body: '2 visits still open (WO-00012, WO-00013) · 1 still clocked in' })
    expect(by.lead1.body).toBe('1 visit still open (WO-00012)')
    expect(by.lead2.body).toBe('1 visit still open (WO-00013) · 1 still clocked in')
    expect(JSON.stringify(db.tables.notifications)).not.toMatch(/Lot Ln|Builder|@/)
  })

  it('one bell per person per day: a second run does not ring again (the unique index answers 23505)', async () => {
    const db = seedPeople()
    const seen = new Set<string>()
    const base = db.client as unknown as { from: (t: string) => unknown }
    const client = {
      ...base,
      from: (t: string) => {
        if (t !== 'notifications') return base.from(t)
        return {
          select: () => {
            const chain: Record<string, unknown> = { eq: () => chain, in: () => chain, then: (res: (v: unknown) => unknown) => res({ data: Array.from(seen).map((k) => ({ recipient_user_id: k.split('|')[0], data: { day: k.split('|')[1] } })), error: null }) }
            return chain
          },
          insert: async (row: { recipient_user_id: string; data: { day: string } }) => {
            const key = `${row.recipient_user_id}|${row.data.day}`
            if (seen.has(key)) return { error: { code: '23505', message: 'dup' } }
            seen.add(key)
            ;(db.tables.notifications ??= []).push(row)
            return { error: null }
          },
        }
      },
    } as unknown as typeof db.client
    const { runEndOfDayNudgeForOrg } = await import('@/lib/schedule-nightly-db')
    expect(await runEndOfDayNudgeForOrg(client, org(), SIX_PM, { timeTracking: true })).toEqual({ rung: 3 })
    expect(await runEndOfDayNudgeForOrg(client, org(), new Date('2026-11-11T00:20:00Z'), { timeTracking: true })).toEqual({ rung: 0 })
    expect(db.tables.notifications).toHaveLength(3)
  })

  it('job crew work still open today is listed by job number and trade only, and says it will roll when auto-roll is on', async () => {
    mockVisits.mockResolvedValue([])
    const db = seed({
      users: [{ id: 'owner', org_id: ORG, role: 'owner', is_super_admin: true, active: true }],
      work_orders: [{ id: 'w1', org_id: ORG, job_id: 'j1', trade: 'grading', work_order_type: 'install', status: 'scheduled', assigned_sub_id: 's1', scheduled_date: '2026-11-10', install_days: 1 }],
    })
    const { runEndOfDayNudgeForOrg } = await import('@/lib/schedule-nightly-db')
    expect(await runEndOfDayNudgeForOrg(db.client, org(), SIX_PM, { timeTracking: false })).toEqual({ rung: 1 })
    expect(db.tables.notifications[0].body).toBe('Rolls to the next working day if not done: Job 26-0201 · Grading')
    expect(JSON.stringify(db.tables.notifications)).not.toMatch(/Lot Ln|Builder/)
  })

  describe('job crew work in the bell', () => {
    const wo = (id: string, over: Record<string, unknown> = {}) => ({ id, org_id: ORG, job_id: 'j1', trade: 'grading', work_order_type: 'install', status: 'scheduled', assigned_sub_id: 's1', scheduled_date: '2026-11-10', install_days: 1, ...over })
    const owner = [{ id: 'owner', org_id: ORG, role: 'owner', is_super_admin: true, active: true }]
    beforeEach(() => mockVisits.mockResolvedValue([]))

    it('day 1 of a two-day crew is not listed as rolling; day 2 is; only crew-only work links to the Board', async () => {
      const { runEndOfDayNudgeForOrg } = await import('@/lib/schedule-nightly-db')
      const db1 = seed({ users: owner, work_orders: [wo('a', { install_days: 2 })] })
      expect(await runEndOfDayNudgeForOrg(db1.client, org(), SIX_PM, { timeTracking: false })).toEqual({ skipped: 'nothing_open' })
      const db2 = seed({ users: owner, work_orders: [wo('a', { install_days: 2, scheduled_date: '2026-11-09' })] })
      expect(await runEndOfDayNudgeForOrg(db2.client, org(), SIX_PM, { timeTracking: false })).toEqual({ rung: 1 })
      expect(db2.tables.notifications[0]).toMatchObject({ link_url: expect.stringMatching(/^\/ops\/schedule\?view=week&day=\d{4}-\d{2}-\d{2}$/), body: 'Rolls to the next working day if not done: Job 26-0201 · Grading' })
    })

    it('a job that is complete / on hold is not listed', async () => {
      const { runEndOfDayNudgeForOrg } = await import('@/lib/schedule-nightly-db')
      const db = seed({ users: owner, work_orders: [wo('a')] })
      db.tables.production_jobs[0].status = 'complete'
      expect(await runEndOfDayNudgeForOrg(db.client, org(), SIX_PM, { timeTracking: false })).toEqual({ skipped: 'nothing_open' })
    })

    it('crew work already carried over once and still not done is listed for the office, with its crew lead', async () => {
      const { runEndOfDayNudgeForOrg } = await import('@/lib/schedule-nightly-db')
      const db = seed({
        users: [...owner, { id: 'lead1', org_id: ORG, role: 'field_tech', is_super_admin: false, active: true }],
        crew_members: [{ org_id: ORG, sub_id: 's1', user_id: 'lead1', is_lead: true }],
        work_orders: [wo('a', { scheduled_date: '2026-11-05' })],
        work_order_moves: [{ id: 'm1', org_id: ORG, work_order_id: 'a', kind: 'auto_roll', moved_at: '2026-11-04T06:00:00Z' }],
      })
      expect(await runEndOfDayNudgeForOrg(db.client, org(), SIX_PM, { timeTracking: false })).toEqual({ rung: 2 })
      for (const n of db.tables.notifications) expect(n.body).toBe('Crew work not marked done: Job 26-0201 · Grading — mark done or move it')
    })

    it('a failed lookup is said out loud in the bell, never silently left out', async () => {
      const { runEndOfDayNudgeForOrg } = await import('@/lib/schedule-nightly-db')
      const db = seed({ users: owner, work_orders: [wo('a')] })
      const base = db.client as unknown as { from: (t: string) => Record<string, unknown> }
      const client = {
        ...base,
        from: (t: string) => {
          if (t !== 'production_jobs') return base.from(t)
          const chain: Record<string, unknown> = {}
          for (const m of ['select', 'in', 'eq']) chain[m] = () => chain
          chain.then = (res: (v: unknown) => unknown) => res({ data: null, error: { code: '57014', message: 'timeout' } })
          return chain
        },
      } as unknown as typeof db.client
      expect(await runEndOfDayNudgeForOrg(client, org(), SIX_PM, { timeTracking: false })).toEqual({ rung: 1 })
      expect(db.tables.notifications[0].body).toContain('Job crew work list couldn’t load')
    })

    it('Today’s "Crew work not marked done" list and the job lookup handles more than 200 jobs in chunks', async () => {
      const jobs = Array.from({ length: 250 }, (_, i) => ({ id: `j${i}`, org_id: ORG, job_number: `26-${i}`, status: 'scheduled', cancelled_at: null }))
      const work = jobs.map((j, i) => wo(`w${i}`, { job_id: j.id, scheduled_date: '2026-11-05' }))
      const moves = work.map((w, i) => ({ id: `m${i}`, org_id: ORG, work_order_id: w.id, kind: 'auto_roll', moved_at: '2026-11-04T06:00:00Z' }))
      const db = seed({ production_jobs: jobs, work_orders: work, work_order_moves: moves })
      let jobSelects = 0
      const base = db.client as unknown as { from: (t: string) => unknown }
      const client = { ...base, from: (t: string) => { if (t === 'production_jobs') jobSelects++; return base.from(t) } } as unknown as typeof db.client
      const { loadCrewNotDoneQueue } = await import('@/lib/today')
      const q = await loadCrewNotDoneQueue(client, ORG, SIX_PM)
      expect(q.count).toBe(250)
      expect(jobSelects).toBe(2) // 250 jobs → two lookups of ≤ 200 ids
    })
  })

  it('nothing open and nobody clocked in: no bell', async () => {
    mockVisits.mockResolvedValue([visits[2]])
    const db = seed({ users: [{ id: 'owner', org_id: ORG, role: 'owner', is_super_admin: true, active: true }] })
    const { runEndOfDayNudgeForOrg } = await import('@/lib/schedule-nightly-db')
    expect(await runEndOfDayNudgeForOrg(db.client, org(), SIX_PM, { timeTracking: true })).toEqual({ skipped: 'nothing_open' })
  })
})
