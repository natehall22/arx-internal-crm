/** @jest-environment node */
/** Roll a late crew (days left), "Change" to a later day counting as a roll, and "Rolled N×" per job. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { LATE_ROLL_FOR_EVERY_COMPANY, canRollTrade, daysLeftOptions, needsDaysLeft, personMoveKind, rollOffered, rolledBucket } from '@/lib/work-order-rolls'

jest.mock('@/lib/supplier-orders', () => ({ refreshMaterialsOrderedFromSuppliers: jest.fn(async () => undefined) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))

const ORG = 'org-1'
const NOW = new Date('2026-12-31T15:00:00Z') // Thursday

const crew = (over: Record<string, unknown> = {}) => ({ status: 'scheduled', scheduled_date: '2026-12-28', install_days: 1, ...over })

describe('who can be rolled', () => {
  const today = '2026-12-31'
  it.each([
    ['1 day, passed', {}, true, false],
    ['½ day, passed', { install_days: 0.5 }, true, false],
    ['1½ days, last day passed', { install_days: 1.5 }, true, true],
    ['2 days, last day passed', { install_days: 2 }, true, true],
    ['2 days, in the middle (last day is today)', { install_days: 2, scheduled_date: '2026-12-30' }, false, false],
    ['1½ days, in the middle', { install_days: 1.5, scheduled_date: '2026-12-30' }, false, false],
    ['2 days, starts today', { install_days: 2, scheduled_date: '2026-12-31' }, true, false],
    ['2 days, ahead', { install_days: 2, scheduled_date: '2027-01-05' }, true, false],
    ['in progress', { status: 'in_progress' }, false, false],
    ['on hold', { status: 'on_hold' }, false, false],
    ['cancelled', { status: 'cancelled' }, false, false],
    ['done', { status: 'completed' }, false, false],
    ['no day', { scheduled_date: null }, false, false],
  ])('%s', (_, over, can, asksDays) => {
    expect(canRollTrade(crew(over), today)).toBe(can)
    if (can) expect(needsDaysLeft(crew(over), today)).toBe(asksDays)
  })

  it('days left never exceed the booked length', () => {
    expect(daysLeftOptions(2)).toEqual([0.5, 1, 1.5, 2])
    expect(daysLeftOptions(1.5)).toEqual([0.5, 1, 1.5])
  })

  it('companies without service plans are not offered it, late or not (the switch is off)', () => {
    expect(LATE_ROLL_FOR_EVERY_COMPANY).toBe(false)
    expect(rollOffered(false, true)).toBe(false)
    expect(rollOffered(false, true, true)).toBe(true)
    expect(rollOffered(false, false, true)).toBe(false)
    expect(rollOffered(true, false)).toBe(true)
  })

  it('the one rule for a person’s date change', () => {
    expect(personMoveKind('2026-12-28', '2027-01-04', today)).toBe('roll')
    expect(personMoveKind('2026-12-31', '2027-01-01', today)).toBe('roll')
    expect(personMoveKind('2027-01-04', '2027-01-05', today)).toBe('move') // a future day
    expect(personMoveKind('2026-12-28', '2026-12-24', today)).toBe('move') // earlier
    expect([0, 1, 2, 3, 4].map(rolledBucket)).toEqual(['none', 'few', 'few', 'many', 'many'])
  })
})

type Over = { plans?: boolean; wo?: Record<string, unknown>; job?: Record<string, unknown> }
function seed({ plans = true, wo = {}, job = {} }: Over = {}) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, phone: null, install_scheduling_user_id: null, install_scheduling_calendar_id: null, settings: { features: { servicePlans: plans } }, timezone: 'America/New_York' }],
      org_trades: [{ org_id: ORG, slug: 'grading', label: 'Grading', sort: 1, active: true, match_keywords: [] }],
      production_jobs: [{ id: 'j1', org_id: ORG, project_id: 'p1', job_number: '26-0201', customer_id: 'c1', job_type: 'grading', status: 'in_progress', address_text: '9 Lot Ln', scheduled_date: '2026-12-28', install_days: 2, assigned_sub_id: 's1', cancelled_at: null, ...job }],
      projects: [{ id: 'p1', org_id: ORG, opportunity_id: null }],
      work_orders: [{ id: 'w1', org_id: ORG, job_id: 'j1', trade: 'grading', trade_source: 'manual', work_order_type: 'install', status: 'scheduled', assigned_sub_id: 's1', scheduled_date: '2026-12-28', scheduled_time_start: null, install_days: 2, crew_link_token: 'tok', ...wo }],
      sub_contractors: [{ id: 's1', org_id: ORG, company_name: 'Grade Crew', scheduling_email: null, active: true }],
      customers: [{ id: 'c1', name: 'Builder Co' }],
      photos: [],
      work_order_moves: [],
    },
    {
      rpc: {
        record_work_order_moves: (args, t) => {
          for (const m of args.p_moves as Array<Record<string, unknown>>) {
            const n = (t.work_order_moves ??= []).length
            t.work_order_moves.push({ id: `m${n}`, org_id: args.p_org_id, moved_at: new Date(NOW.getTime() + n * 1000).toISOString(), ...m })
          }
          return 1
        },
      },
    }
  )
}

const office = { userId: 'u1', subId: null }
const roll = async (db: ReturnType<typeof seed>, extra: Record<string, unknown> = {}) =>
  (await import('@/lib/work-order-roll')).rollWorkOrder(db.client, ORG, 'w1', { reason: 'weather', by: office, schedulingUserId: 'u1', expectFrom: '2026-12-28', now: NOW, ...extra })

describe('rolling a multi-day crew whose days have passed', () => {
  it('books the days left on the next working day, once', async () => {
    const db = seed()
    expect(await roll(db, { daysLeft: 1 })).toEqual({ ok: true, from: '2026-12-28', to: '2027-01-01', rolls: 1 })
    expect(db.tables.work_orders[0]).toMatchObject({ scheduled_date: '2027-01-01', install_days: 1 })
    expect(db.tables.production_jobs[0]).toMatchObject({ scheduled_date: '2027-01-01', install_days: 1 })
    expect(await roll(db, { daysLeft: 1 })).toEqual({ ok: false, status: 409, error: 'Already moved' })
    expect(db.tables.work_order_moves).toHaveLength(1)
  })

  it.each([
    ['without the days left', {}, {}, 409],
    ['with more days than booked', { wo: { install_days: 1.5 } }, { daysLeft: 2 }, 400],
    ['on a finished job', { job: { status: 'complete' } }, { daysLeft: 1 }, 409],
    ['from a crew’s phone link', {}, { daysLeft: 1, by: { userId: null, subId: 's1' }, onlySubId: 's1' }, 409],
    ['for a company offered late crews only, when it is not late', { wo: { scheduled_date: '2026-12-31', install_days: 1 } }, { lateOnly: true, expectFrom: '2026-12-31' }, 409],
  ])('refused %s', async (_, over, extra, status) => {
    const db = seed(over as Over)
    const before = { ...db.tables.work_orders[0] }
    expect(await roll(db, extra as Record<string, unknown>)).toMatchObject({ ok: false, status })
    expect(db.tables.work_orders[0]).toEqual(before)
  })
})

describe('Change (the assign writer, no kind sent)', () => {
  const change = async (db: ReturnType<typeof seed>, scheduledDate: string, reason: 'weather' | null = null) =>
    (await import('@/lib/install-schedule-assign')).assignInstallTrade(db.client, { orgId: ORG, schedulingUserId: '', by: office, now: NOW }, { workOrderId: 'w1', subId: 's1', scheduledDate, reason })
  const kinds = (db: ReturnType<typeof seed>) => db.tables.work_order_moves.map((m) => [m.kind, m.reason])

  it('a late crew moved later is a roll, with the reason picked', async () => {
    const db = seed()
    await change(db, '2027-01-05', 'weather')
    expect(kinds(db)).toEqual([['roll', 'weather']])
  })
  it('a future day changed is a plain move', async () => {
    const db = seed({ wo: { scheduled_date: '2027-01-04' } })
    await change(db, '2027-01-06')
    expect(kinds(db)).toEqual([['move', null]])
  })
  it('a company without rolls keeps plain moves', async () => {
    const db = seed({ plans: false })
    await change(db, '2027-01-05')
    expect(kinds(db)).toEqual([['move', null]])
  })
})

describe('Rolled N× per job', () => {
  const move = (id: string, work_order_id: string, kind: string, from_date: string, to_date: string, at: string) => ({ id, org_id: ORG, work_order_id, kind, from_date, to_date, reason: null, moved_at: at })
  it('adds up the job’s crews; not the nightly run, a visit, or a roll put straight back', async () => {
    const db = seed()
    db.tables.work_orders.push({ id: 'w2', org_id: ORG, job_id: 'j1', trade: 'grading', work_order_type: 'install', status: 'cancelled' }, { id: 'v1', org_id: ORG, job_id: 'j1', trade: 'grading', work_order_type: 'service_visit' })
    db.tables.work_order_moves.push(
      move('a', 'w1', 'roll', '2026-12-01', '2026-12-02', '2026-12-01T10:00:00Z'),
      move('b', 'w2', 'roll', '2026-12-03', '2026-12-04', '2026-12-03T10:00:00Z'),
      move('c', 'w1', 'auto_roll', '2026-12-04', '2026-12-07', '2026-12-05T06:00:00Z'),
      move('d', 'v1', 'roll', '2026-12-04', '2026-12-07', '2026-12-05T10:00:00Z'),
      move('e', 'w1', 'roll', '2026-12-08', '2026-12-09', '2026-12-08T10:00:00Z'),
      move('f', 'w1', 'move', '2026-12-09', '2026-12-08', '2026-12-08T10:05:00Z'), // Undo
      move('g', 'w1', 'roll', '2026-12-10', '2026-12-11', '2026-12-10T10:00:00Z'),
      move('h', 'w1', 'move', '2026-12-11', '2026-12-10', '2026-12-10T12:00:00Z') // moved back hours later: still a roll
    )
    const { loadJobRollCounts } = await import('@/lib/work-order-moves-db')
    expect(Array.from(await loadJobRollCounts(db.client, ORG, ['j1', 'none']))).toEqual([['j1', 3]])
    expect(Array.from(await loadJobRollCounts(db.client, 'other-org', ['j1']))).toEqual([])
  })
})
