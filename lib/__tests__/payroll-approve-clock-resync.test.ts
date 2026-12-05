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

function build(opts: { clockOn: boolean; rpc?: Record<string, (a: Record<string, unknown>, t: Record<string, Array<Record<string, unknown>>>) => unknown>; reads?: string[] }) {
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: TZ, settings: { features: { timeTracking: opts.clockOn } } }],
      payroll_periods: [],
      users: [
        { id: 'admin', org_id: ORG, full_name: 'Owner B', role: 'admin', active: true, is_super_admin: true },
        { id: CREW, org_id: ORG, full_name: 'Casey Crew', role: 'field_tech', active: true },
      ],
      comp_plans: [{ id: 'plan-hourly', name: 'Hourly', plan_type: 'hourly', hourly_rate: 20, is_active: true, org_id: ORG }],
      user_comp_plans: [{ user_id: CREW, org_id: ORG, comp_plan_id: 'plan-hourly', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: 20 }],
      // Tue 20 Oct 08:00–16:00 local, closed: 8 h on the clock.
      time_entries: [{ id: 'e1', org_id: ORG, user_id: CREW, kind: 'work', production_job_id: 'j9', started_at: '2026-10-20T12:00:00.000Z', ended_at: '2026-10-20T20:00:00.000Z', source: 'typed', end_source: 'typed' }],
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
    expect(res.body.error).toMatch(/^Hours are out of date for Casey Crew — /)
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
})
