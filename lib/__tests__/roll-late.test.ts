/** @jest-environment node */
/** Roll a late crew (days left), "Change" to a later day counting as a roll, and "Rolled N×" per job. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { autoRollTargetDay, autoRollTradeTargetDay, canRollTrade, daysLeftOptions, needsDaysLeft, personMoveKind, rollTargetDay, rolledBucket } from '@/lib/work-order-rolls'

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

  it('the one rule for a person’s date change', () => {
    expect(personMoveKind('2026-12-28', '2027-01-04', today)).toBe('roll')
    expect(personMoveKind('2026-12-31', '2027-01-01', today)).toBe('roll')
    expect(personMoveKind('2027-01-04', '2027-01-05', today)).toBe('move') // a future day
    expect(personMoveKind('2026-12-28', '2026-12-24', today)).toBe('move') // earlier
    expect(personMoveKind('2026-12-28', '2026-12-29', today)).toBe('move') // past to past: a correction
    expect(personMoveKind('2026-12-28', '2026-12-31', today)).toBe('roll') // late to today
    expect([0, 1, 2, 3, 4].map(rolledBucket)).toEqual(['none', 'few', 'few', 'many', 'many'])
  })
})

type Over = { late?: boolean; plans?: boolean; wo?: Record<string, unknown>; job?: Record<string, unknown> }
function seed({ late = true, plans = true, wo = {}, job = {} }: Over = {}) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, phone: null, install_scheduling_user_id: null, install_scheduling_calendar_id: null, settings: { features: { servicePlans: plans, lateRolls: late } }, timezone: 'America/New_York' }],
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
    expect(await roll(db, { daysLeft: 1 })).toEqual({ ok: true, from: '2026-12-28', to: '2027-01-04', rolls: 1 })
    expect(db.tables.work_orders[0]).toMatchObject({ scheduled_date: '2027-01-04', install_days: 1 })
    expect(db.tables.production_jobs[0]).toMatchObject({ scheduled_date: '2027-01-04', install_days: 1 })
    expect(await roll(db, { daysLeft: 1 })).toEqual({ ok: false, status: 409, error: 'Already moved' })
    expect(db.tables.work_order_moves).toHaveLength(1)
  })

  it.each([
    ['without the days left', {}, {}, 409],
    ['with more days than booked', { wo: { install_days: 1.5 } }, { daysLeft: 2 }, 400],
    ['on a finished job', { job: { status: 'complete' } }, { daysLeft: 1 }, 409],
    ['from a crew’s phone link', {}, { daysLeft: 1, by: { userId: null, subId: 's1' }, onlySubId: 's1' }, 409],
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

describe('company holidays (New Year’s Day is Friday, 1 January 2027)', () => {
  const none = { off: [] as string[], extra: [] as Array<{ date: string; name: string }> }
  const off = { off: ['new_year'], extra: [] }
  const added = { off: ['new_year'], extra: [{ date: '2027-01-01', name: 'Shop closed' }, { date: '2027-01-04', name: 'Shop closed' }] }
  it.each([
    ['the federal list', none, '2027-01-04'],
    ['a holiday the owner turned off', off, '2027-01-01'],
    ['days the company added', added, '2027-01-05'],
  ])('%s', (_, holidays, want) => {
    expect(rollTargetDay('2026-12-31', '2026-12-31', holidays)).toBe(want)
    expect(autoRollTradeTargetDay('2026-12-31', holidays)).toBe(want)
    expect(autoRollTargetDay('2027-01-01', holidays)).toBe(want)
  })
  it('New Year observed on the Friday before, in the old year', () => {
    expect(rollTargetDay('2027-12-30', '2027-12-30', none)).toBe('2028-01-03')
  })
  it('the roll writes the day the company’s own list gives', async () => {
    const db = seed({ wo: { scheduled_date: '2026-12-31', install_days: 1 } })
    ;(db.tables.orgs[0].settings as Record<string, unknown>).scheduling = { holidays: off }
    expect(await roll(db, { expectFrom: '2026-12-31' })).toMatchObject({ ok: true, to: '2027-01-01' })
  })
})

describe('a change put straight back counts neither way round', () => {
  const run = async (from: string, days: string[]) => {
    const db = seed({ wo: { scheduled_date: from, install_days: 1 } })
    const { assignInstallTrade } = await import('@/lib/install-schedule-assign')
    for (const scheduledDate of days) expect((await assignInstallTrade(db.client, { orgId: ORG, schedulingUserId: '', by: office, now: NOW }, { workOrderId: 'w1', subId: 's1', scheduledDate })).status).toBe(200)
    const { loadWorkOrderRollCounts } = await import('@/lib/work-order-moves-db')
    return (await loadWorkOrderRollCounts(db.client, ORG, ['w1'])).get('w1') ?? 0
  }
  it.each([
    ['a future day pulled to today by mistake, then Undo', '2027-01-05', ['2026-12-31', '2027-01-05'], 0],
    ['a roll, then Undo', '2026-12-31', ['2027-01-05', '2026-12-31'], 0],
    ['roll, Undo, roll, Undo', '2026-12-31', ['2027-01-05', '2026-12-31', '2027-01-05', '2026-12-31'], 0],
    ['roll, Undo, roll again', '2026-12-31', ['2027-01-05', '2026-12-31', '2027-01-05'], 1],
    ['one past day corrected to another', '2026-12-28', ['2026-12-29'], 0],
  ])('%s', async (_, from, days, want) => {
    expect(await run(from, days)).toBe(want)
  })

  it('6,000 moves are counted quickly', async () => {
    const db = seed()
    for (let i = 0; i < 6000; i++) {
      const back = i % 2 === 1
      db.tables.work_order_moves.push({ id: `x${i}`, org_id: ORG, work_order_id: `o${i % 20}`, kind: back && i % 4 === 1 ? 'move' : 'roll', from_date: '2026-12-01', to_date: '2026-12-02', moved_at: new Date(NOW.getTime() + i * 1000).toISOString() })
    }
    const { loadWorkOrderRollCounts } = await import('@/lib/work-order-moves-db')
    const started = Date.now()
    await loadWorkOrderRollCounts(db.client, ORG, Array.from({ length: 20 }, (_, i) => `o${i}`))
    expect(Date.now() - started).toBeLessThan(3000)
  })
})

describe('the history agrees with the number', () => {
  const move = (n: number, kind: string, from_date: string, to_date: string, at: string) => ({ id: `h${n}`, org_id: ORG, work_order_id: 'w1', kind, from_date, to_date, reason: null, moved_by: null, moved_by_sub_id: null, moved_at: at })
  it('marks the counted rolls, keeps an old one past the cut, and says it cut', async () => {
    const db = seed()
    db.tables.work_order_moves.push(
      move(0, 'roll', '2026-01-02', '2026-01-05', '2026-01-02T10:00:00Z'),
      ...Array.from({ length: 4 }, (_, i) => move(i + 1, 'move', '2027-02-01', `2027-02-0${i + 2}`, `2026-02-0${i + 1}T10:00:00Z`)),
      move(5, 'roll', '2026-03-02', '2026-03-03', '2026-03-02T10:00:00Z'),
      move(6, 'move', '2026-03-03', '2026-03-02', '2026-03-02T10:01:00Z')
    )
    const { loadMoveHistory, loadWorkOrderRollCounts } = await import('@/lib/work-order-moves-db')
    const history = await loadMoveHistory(db.client, ORG, 'w1', 3)
    expect(history?.cut).toBe(true)
    expect(history?.moves.filter((m) => m.counted).map((m) => m.id)).toEqual(['h0'])
    expect((await loadWorkOrderRollCounts(db.client, ORG, ['w1'])).get('w1')).toBe(1)
    expect(history?.moves.map((m) => m.id)).toEqual(['h6', 'h5', 'h4', 'h0'])
  })
  it('a failed read is not an empty history', async () => {
    const broken = { from: () => { const q: Record<string, unknown> = {}; for (const k of ['select', 'eq', 'in', 'order']) q[k] = () => q; q.limit = async () => ({ data: null, error: { message: 'down' } }); return q } }
    const { loadMoveHistory } = await import('@/lib/work-order-moves-db')
    expect(await loadMoveHistory(broken as never, ORG, 'w1')).toBeNull()
  })
})

describe('switch off (`lateRolls`), service plans on: as before it', () => {
  it('a roll and the nightly run are Mon–Fri only: New Year’s Day is not skipped', async () => {
    for (const extra of [{}, { auto: true }]) {
      const db = seed({ late: false, wo: { scheduled_date: '2026-12-30', install_days: 1 } })
      expect(await roll(db, { expectFrom: '2026-12-30', ...extra })).toMatchObject({ ok: true, to: '2027-01-01' })
    }
  })
  it('a late 2-day crew is refused with the old words, days left or not', async () => {
    const db = seed({ late: false })
    expect(await roll(db, { daysLeft: 1 })).toEqual({ ok: false, status: 409, error: 'This crew already started — ask the office to move it' })
    expect(db.tables.work_order_moves).toHaveLength(0)
  })
  it('a later move is a plain move, and a roll put back still counts', async () => {
    const db = seed({ late: false, wo: { scheduled_date: '2026-12-31', install_days: 1 } })
    const { assignInstallTrade } = await import('@/lib/install-schedule-assign')
    const ctx = { orgId: ORG, schedulingUserId: '', by: office, now: NOW }
    await assignInstallTrade(db.client, ctx, { workOrderId: 'w1', subId: 's1', scheduledDate: '2027-01-05' })
    expect(db.tables.work_order_moves.map((m) => m.kind)).toEqual(['move'])
    db.tables.work_order_moves.push(
      { id: 'r', org_id: ORG, work_order_id: 'w1', kind: 'roll', from_date: '2027-01-05', to_date: '2027-01-06', moved_at: '2026-12-31T16:00:00Z' },
      { id: 'u', org_id: ORG, work_order_id: 'w1', kind: 'move', from_date: '2027-01-06', to_date: '2027-01-05', moved_at: '2026-12-31T16:01:00Z' }
    )
    const { loadWorkOrderRollCounts } = await import('@/lib/work-order-moves-db')
    expect((await loadWorkOrderRollCounts(db.client, ORG, ['w1'])).get('w1')).toBe(1)
  })
  it('a company never switched on is off', async () => {
    const { resolveOrgFeatures } = await import('@/lib/org-features')
    expect(resolveOrgFeatures({ features: { servicePlans: true } }).lateRolls).toBe(false)
    expect(resolveOrgFeatures({ features: { lateRolls: true } }).lateRolls).toBe(false)
    expect(resolveOrgFeatures({ features: { servicePlans: true, lateRolls: true } }, { servicePlans: true, lateRolls: true }).lateRolls).toBe(true)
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
