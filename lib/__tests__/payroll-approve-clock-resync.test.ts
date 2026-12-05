/**
 * Approve re-syncs the time clock's payroll hours for the week FIRST (resyncPayWeekClockHours): a recompute that failed at a
 * tap (only logged there) can never let a week be approved short. Hours that change → the shown total no longer matches →
 * nothing is paid ("changed", the screen reloads). Hours that can't be refreshed → nothing is paid (clock_hours_stale).
 * A week already up to date approves exactly as before; the clock off (ARX) reads no clock data at all.
 */
jest.mock('@/lib/payroll-statement-email', () => ({ sendPayrollStatementEmail: jest.fn() }))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { fakePayrollRpcs } from '@/lib/test-helpers/fake-payroll-rpc'
import { approvePayWeek } from '@/lib/payroll-approve'
import { loadPayWeek } from '@/lib/payroll-pay-week'
import { syncTimeFeeds } from '@/lib/time-tracking-db'

const ORG = 'org1'
const TZ = 'America/New_York' // hardcode-ok: test fixture
const NOW = new Date('2026-10-22T20:00:00Z') // Thu: the Thu–Wed week ending Wed 21 Oct has ended
const CREW = 'aaaaaaaa-0000-4000-8000-0000000000c1'
const NO_RATE = 'aaaaaaaa-0000-4000-8000-0000000000c2'

function build(opts: { clockOn: boolean; extraEntries?: Array<Record<string, unknown>>; rpc?: Record<string, (a: Record<string, unknown>, t: Record<string, Array<Record<string, unknown>>>) => unknown>; reads?: string[] }) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: TZ, settings: { features: { timeTracking: opts.clockOn } } }],
      payroll_periods: [],
      users: [
        { id: 'admin', org_id: ORG, full_name: 'Owner B', role: 'admin', active: true, is_super_admin: true },
        { id: CREW, org_id: ORG, full_name: 'Casey Crew', role: 'field_tech', active: true },
        { id: NO_RATE, org_id: ORG, full_name: 'Nola Norate', role: 'field_tech', active: true },
      ],
      comp_plans: [{ id: 'plan-hourly', name: 'Hourly', plan_type: 'hourly', hourly_rate: 20, is_active: true, org_id: ORG }],
      user_comp_plans: [{ user_id: CREW, org_id: ORG, comp_plan_id: 'plan-hourly', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: 20 }],
      // Tue 20 Oct 08:00–16:00 local, closed: 8 h on the clock.
      time_entries: [{ id: 'e1', org_id: ORG, user_id: CREW, kind: 'work', production_job_id: 'j9', started_at: '2026-10-20T12:00:00.000Z', ended_at: '2026-10-20T20:00:00.000Z', source: 'typed', end_source: 'typed' }, ...(opts.extraEntries ?? [])],
      payroll_rep_hours: [],
      job_cost_lines: [],
      production_jobs: [{ id: 'j9', org_id: ORG, job_number: '26-0900', status: 'scheduled' }],
    },
    {
      relations: { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } } },
      rpc: { ...fakePayrollRpcs, ...(opts.rpc ?? {}) },
      onSelect: (table) => opts.reads?.push(table),
    }
  )
}

const hoursOf = (db: ReturnType<typeof build>) => db.tables.payroll_rep_hours.filter((h) => h.user_id === CREW).map((h) => Number(h.regular_hours))

describe('approve re-syncs clock hours first', () => {
  it('stale hours (the tap-time recompute was lost): the re-sync writes them, the shown total no longer matches, nothing is paid', async () => {
    const db = build({ clockOn: true })
    const shown = await loadPayWeek(db.client, ORG, NOW) // shown with NO hours: the lost recompute
    expect(hoursOf(db)).toEqual([])
    const res = await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: shown.period.id, expectedTotal: shown.totals.amount, now: NOW })
    expect(res.ok).toBe(false)
    expect(db.tables.payroll_periods.find((p) => p.id === shown.period.id)?.status).toBe('open')
    expect(hoursOf(db)).toEqual([8])
    // reloaded, the owner approves the right total: 8 h × $20
    const again = await loadPayWeek(db.client, ORG, NOW, shown.period.id)
    expect(again.totals.amount).toBe(160)
    const ok = await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: shown.period.id, expectedTotal: again.totals.amount, now: NOW })
    expect(ok).toMatchObject({ ok: true, total: 160 })
  })

  it('hours that can’t be refreshed (lease held throughout): nothing is paid, the person is named', async () => {
    const t = jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0 as never }) as never)
    const db = build({ clockOn: true, rpc: { time_feed_try_lock: () => false } })
    const shown = await loadPayWeek(db.client, ORG, NOW)
    const res = await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: shown.period.id, expectedTotal: shown.totals.amount, now: NOW })
    t.mockRestore()
    expect(res).toMatchObject({ ok: false, status: 409, body: { code: 'clock_hours_stale' } })
    if (res.ok) return
    expect(res.body.error).toBe("Couldn't refresh hours for Casey Crew. Nothing was paid — try Approve again.")
    expect(db.tables.payroll_periods.find((p) => p.id === shown.period.id)?.status).toBe('open')
  })

  it('a week already up to date approves exactly as before (same total, locked)', async () => {
    const db = build({ clockOn: true })
    const shown0 = await loadPayWeek(db.client, ORG, NOW)
    await syncTimeFeeds(db.client, ORG, { userIds: [CREW], instants: ['2026-10-20T13:00:00.000Z'], jobIds: [], actorUserId: null })
    const shown = await loadPayWeek(db.client, ORG, NOW, shown0.period.id)
    expect(shown.totals.amount).toBe(160)
    const res = await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: shown.period.id, expectedTotal: shown.totals.amount, now: NOW })
    expect(res).toMatchObject({ ok: true, total: 160 })
    expect(db.tables.payroll_periods.find((p) => p.id === shown.period.id)?.status).toBe('locked')
  })

  it('time clock off (ARX): no clock data is read and the approval is unchanged', async () => {
    const reads: string[] = []
    const db = build({ clockOn: false, reads })
    const shown0 = await loadPayWeek(db.client, ORG, NOW)
    // typed hours (5 h) on the week, and old clock entries (8 h) that must NOT replace them while the clock is off
    db.tables.payroll_rep_hours.push({ id: 'h1', org_id: ORG, payroll_period_id: shown0.period.id, user_id: CREW, regular_hours: 5, overtime_hours: 0, hourly_rate_snapshot: 20, hourly_earnings: 100, hours_source: 'typed' })
    const shown = await loadPayWeek(db.client, ORG, NOW, shown0.period.id)
    reads.length = 0
    const res = await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: shown.period.id, expectedTotal: shown.totals.amount, now: NOW })
    expect(res).toMatchObject({ ok: true, total: 100 })
    expect(reads).not.toContain('time_entries')
    expect(hoursOf(db)).toEqual([5])
  })

  it('a clocked person with NO pay rate does not block approval (their hours never reach payroll — unchanged rule)', async () => {
    const db = build({ clockOn: true, extraEntries: [{ id: 'e2', org_id: ORG, user_id: NO_RATE, kind: 'work', production_job_id: 'j9', started_at: '2026-10-19T12:00:00.000Z', ended_at: '2026-10-19T16:00:00.000Z', source: 'typed', end_source: 'typed' }] })
    const shown0 = await loadPayWeek(db.client, ORG, NOW)
    await syncTimeFeeds(db.client, ORG, { userIds: [CREW, NO_RATE], instants: ['2026-10-20T13:00:00.000Z'], jobIds: [], actorUserId: null })
    const shown = await loadPayWeek(db.client, ORG, NOW, shown0.period.id)
    // ...but they are never missed: a plain warning with their hours and where to set the rate (pay math unchanged: $160)
    expect(shown.warnings.filter((w) => w.code === 'clock_no_rate')).toEqual([
      { code: 'clock_no_rate', text: "Nola Norate — 4 h clocked, no pay rate set. These hours aren't paid or costed.", href: '/admin/comp-plans' },
    ])
    expect(shown.totals.amount).toBe(160)
    const res = await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: shown.period.id, expectedTotal: shown.totals.amount, now: NOW })
    expect(res).toMatchObject({ ok: true, total: 160 })
  })

  it('no warning when everyone clocked has a rate, and none for a company with no clock data', async () => {
    const db = build({ clockOn: true })
    const week = await loadPayWeek(db.client, ORG, NOW)
    expect(week.warnings.some((w) => w.code === 'clock_no_rate')).toBe(false)
    db.tables.time_entries.length = 0
    expect((await loadPayWeek(db.client, ORG, NOW, week.period.id)).warnings.some((w) => w.code === 'clock_no_rate')).toBe(false)
  })

  it('a failed settings read stops the approval (the guard is never skipped as "clock off")', async () => {
    const db = build({ clockOn: true })
    const shown = await loadPayWeek(db.client, ORG, NOW)
    const real = (db.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }).from.bind(db.client)
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      const b = real(t)
      if (t !== 'orgs') return b
      const select = b.select.bind(b)
      b.select = (cols: unknown, ...rest: unknown[]) => {
        if (!String(cols).includes('features:settings->features')) return select(cols, ...rest)
        const fail: Record<string, unknown> = {}
        fail.eq = () => fail
        fail.maybeSingle = async () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } })
        return fail
      }
      return b
    }
    await expect(approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: shown.period.id, expectedTotal: shown.totals.amount, now: NOW })).rejects.toBeTruthy()
    expect(db.tables.payroll_periods.find((p) => p.id === shown.period.id)?.status).toBe('open')
    expect(db.tables.payroll_payout_lines ?? []).toEqual([])
  })

  it('switch turned OFF after clock hours were fed: those people are still re-synced (time_entries of others is not read)', async () => {
    const reads: string[] = []
    const db = build({ clockOn: true, reads })
    const shown0 = await loadPayWeek(db.client, ORG, NOW)
    await syncTimeFeeds(db.client, ORG, { userIds: [CREW], instants: ['2026-10-20T13:00:00.000Z'], jobIds: [], actorUserId: null })
    expect(hoursOf(db)).toEqual([8])
    // the owner turns the clock off; then the office removes the entry (a correction the hours must follow)
    db.tables.orgs[0].settings = { features: { timeTracking: false } }
    db.tables.time_entries[0].removed_at = '2026-10-22T15:00:00.000Z'
    const res = await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: shown0.period.id, expectedTotal: 160, now: NOW })
    expect(res.ok).toBe(false) // hours dropped to 0 → the shown $160 no longer matches → nothing paid
    expect(hoursOf(db)).toEqual([0])
  })

  it('finds its people past the 1,000-row page (a busy week): the person on page 2 is re-synced too', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ id: `e0-${String(i).padStart(4, '0')}`, org_id: ORG, user_id: NO_RATE, kind: 'break', started_at: '2026-10-19T12:00:00.000Z', ended_at: '2026-10-19T12:00:01.000Z', source: 'typed' }))
    const db = build({ clockOn: true, extraEntries: many })
    db.tables.time_entries[0].id = 'z-last' // CREW's only entry sorts after the first 1,000
    const shown = await loadPayWeek(db.client, ORG, NOW)
    await approvePayWeek(db.client, { orgId: ORG, actorUserId: 'admin', periodId: shown.period.id, expectedTotal: shown.totals.amount, now: NOW })
    expect(hoursOf(db)).toEqual([8])
  })
})
