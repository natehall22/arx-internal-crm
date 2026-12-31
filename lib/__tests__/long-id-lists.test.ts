/** @jest-environment node */
/** Reads by a long list of ids (KR-150): never more than 200 ids in one address, never cut at 1,000 rows, and a failed read changes nothing. */
jest.mock('@/lib/payroll-statement-email', () => ({ sendPayrollStatementEmail: jest.fn() }))

import { NextRequest } from 'next/server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { fakePayrollRpcs } from '@/lib/test-helpers/fake-payroll-rpc'

type Row = Record<string, unknown>
const ORG = 'cccccccc-0000-4000-8000-000000000001'
let db: ReturnType<typeof createFakeDb>
let lists: number[] = []
/** Reads that answer with an error: table, plus the column of its id list when that matters. */
let broken: { table: string; column?: string; after?: number } | null = null
let seen = 0
/** Runs before the first write to a table named here: someone else working at the same time. */
let meanwhile: ((table: string, reads: number) => void) | null = null
let reads: Record<string, number> = {}

/** The fake database, noting how many ids each `.in()` carries and failing the read a test names. */
function client() {
  const real = db.client as unknown as { from: (t: string) => Row }
  const watch = (table: string, q: Row, state: { column?: string }): unknown => new Proxy(q, { get: (t, k) => {
    const v = t[k as string]
    if (k === 'then' && broken?.table === table && (!broken.column || broken.column === state.column) && ++seen > (broken.after ?? 0)) {
      return (done: (x: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'URI too long' } }).then(done)
    }
    if (typeof v !== 'function') return v
    return (...args: unknown[]) => {
      if (k === 'in') { lists.push((args[1] as unknown[]).length); state.column ??= String(args[0]) }
      const out = (v as (...a: unknown[]) => unknown).apply(t, args)
      return out === t ? watch(table, t, state) : out
    }
  } })
  return { ...(db.client as unknown as Row), from: (t: string) => { reads[t] = (reads[t] ?? 0) + 1; meanwhile?.(t, reads[t]); return watch(t, real.from(t), {}) } } as never
}
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => client() }))

import { PUT_BACK_LINE } from '@/lib/inside-sales-follow-up'
import { GET as promote } from '@/app/api/cron/promote-insurance-follow-ups/route'
import { HANDOFF_INSIDE_SALES_PIPELINE_PREFIX } from '@/lib/inside-sales-follow-up'
import { loadJobCommissions } from '@/lib/job-commission-actual'
import { materializePayrollPeriod } from '@/lib/legacy-payroll-materialization'
import { approvePayWeek } from '@/lib/payroll-approve'
import { loadPayWeek } from '@/lib/payroll-pay-week'
import { planPayrollPeriod } from '@/lib/payroll-period-materialization'

const ENV = { ...process.env }
const pad = (n: number) => String(n).padStart(4, '0')
const N = 1200
const every = Array.from({ length: N }, (_, i) => i)
beforeEach(() => {
  lists = []; broken = null; seen = 0; meanwhile = null; reads = {}
  process.env = { ...ENV, CRON_SECRET: 's3cret' }
  delete process.env.DEPLOYMENT_ORG_ID
  jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => { process.env = ENV; jest.restoreAllMocks() })
const short = () => { expect(lists.length).toBeGreaterThan(0); expect(Math.max(...lists)).toBeLessThanOrEqual(200) }

describe('promote-insurance-follow-ups', () => {
  const DAY = 86_400_000
  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
  /** Deals by number: %4 = 0 credit denied long ago, saved only on the inspection's own rows (moves), 1 the same with a newer inspection booked
   *  (stays), 2 already in the queue with 7 unanswered calls (retires), 3 nothing saved (stays). */
  const seed = () => {
    db = createFakeDb({
      orgs: [{ id: ORG, settings: {} }],
      users: [{ id: 'u1', org_id: ORG, active: true, role: 'inside_sales' }],
      opportunities: every.map((i) => ({ id: `d${pad(i)}`, org_id: ORG, lead_id: `l${pad(i)}`, status: 'open', inspection_outcome: null, inspection_outcome_at: null, pipeline_stage: i % 4 === 2 ? HANDOFF_INSIDE_SALES_PIPELINE_PREFIX : null, follow_up_at: null, created_at: ago(200) })),
      inspection_status_updates: every.filter((i) => i % 4 !== 3).flatMap((i) => [
        { id: `s${pad(i)}a`, org_id: ORG, opportunity_id: `d${pad(i)}`, lead_id: `l${pad(i)}`, outcome: 'said_no', created_at: ago(120) },
        { id: `s${pad(i)}b`, org_id: ORG, opportunity_id: `d${pad(i)}`, lead_id: `l${pad(i)}`, outcome: 'insurance_follow_up', created_at: ago(100) },
      ]),
      scheduled_appointments: every.filter((i) => i % 4 === 1).map((i) => ({ id: `a${pad(i)}`, org_id: ORG, opportunity_id: `d${pad(i)}`, appointment_type: 'inspection', status: 'scheduled', scheduled_for: ago(3) })),
      activities: every.filter((i) => i % 4 === 2).flatMap((i) => Array.from({ length: 7 }, (_, k) => ({ id: `c${pad(i)}${k}`, org_id: ORG, opportunity_id: `d${pad(i)}`, type: 'call', created_at: ago(30 + k), deleted_at: null, contact_outcome: null }))),
    }, { maxRows: 1000 })
  }
  const run = () => promote(new NextRequest('https://crm.example/api/cron/promote-insurance-follow-ups', { headers: { authorization: 'Bearer s3cret' } }))
  const moved = () => db.writes.filter((w) => w.table === 'opportunities')

  it('1,200 open deals: every one is judged, by its own saved result', async () => {
    seed()
    const res = await run()
    expect(await res.json()).toEqual({ orgs: 1, promoted: N / 4, retired: N / 4, failedOrgs: [] })
    const stage = (r: number) => new Set((db.tables.opportunities as Row[]).filter((o) => Number(String(o.id).slice(1)) % 4 === r).map((o) => o.pipeline_stage))
    expect(stage(0).size).toBe(1)
    expect(stage(0)).not.toEqual(new Set([null]))
    expect([stage(1), stage(3)]).toEqual([new Set([null]), new Set([null])])
    expect(Array.from(stage(2))).toEqual([expect.stringMatching(/_unresponsive$/)])
    short()
  })
  /** Two deals due to move and one due to retire (0, 4 and 2 of the seed), read once; `change` happens after the lists were read. */
  const small = (change: () => void) => {
    seed()
    for (const t of ['opportunities', 'inspection_status_updates', 'scheduled_appointments', 'activities'] as const) db.tables[t] = (db.tables[t] as Row[]).filter((r) => ['d0000', 'd0002', 'd0004'].includes(String(r.opportunity_id ?? r.id)))
    let done = false
    // The booked visits (two reads for the deals moving, two for those retiring) are the last read before the first move; the fifth is the look just before it.
    meanwhile = (t) => { if (t === 'scheduled_appointments' && reads.scheduled_appointments >= 5 && !done) { done = true; change() } }
  }
  const deal = (id: string) => (db.tables.opportunities as Row[]).find((o) => o.id === id)!
  const tally = async () => { const b = await (await run()).json(); return [b.promoted, b.retired] }
  it('with nobody else at work, both move and one retires', async () => {
    small(() => {})
    expect(await tally()).toEqual([2, 1])
    expect(db.writes.filter((w) => w.table === 'notifications')).toHaveLength(2)
  })
  it.each<[string, Row]>([
    ['won', { status: 'won' }],
    ['lost', { status: 'lost' }],
    ['moved to another stage', { pipeline_stage: 'inside_sales_knockback' }],
    ['claimed by someone', { assigned_user_id: 'u9' }],
    ['given a new follow-up day', { follow_up_at: '2027-01-05T15:00:00.000Z' }],
  ])('a deal %s since it was read is left alone, with no history line and no notice', async (_what, change) => {
    small(() => { for (const id of ['d0000', 'd0002']) Object.assign(deal(id), change) })
    expect(await tally()).toEqual([1, 0])
    expect(deal('d0000')).toMatchObject(change)
    expect(deal('d0002')).toMatchObject(change)
    const said = db.writes.filter((w) => w.op === 'insert').flatMap((w) => w.rows).map((r) => r.opportunity_id ?? (r.data as Row).opportunity_id)
    expect(said).toEqual(['d0004', 'd0004'])
  })
  it.each([['inspection', 'scheduled'], ['close', 'scheduled']])('a new %s visit booked since then keeps the deal where it is', async (appointment_type, status) => {
    small(() => { (db.tables.scheduled_appointments as Row[]).push({ id: 'new', org_id: ORG, opportunity_id: 'd0000', appointment_type, status, scheduled_for: new Date(Date.now() + DAY).toISOString() }) })
    expect(await tally()).toEqual([1, 1])
    expect(deal('d0000').pipeline_stage).toBeNull()
  })
  /** Only d0002, seven unanswered calls a month ago, on the list. */
  const onList = (more: Row = {}, change: () => void = () => {}) => {
    small(change)
    db.tables.opportunities = [{ ...deal('d0002'), ...more }]
  }
  const visit = (appointment_type: string, days: number): Row => ({ id: `v${appointment_type}`, org_id: ORG, opportunity_id: 'd0002', appointment_type, status: 'scheduled', scheduled_for: ago(-days) })
  it.each(['inspection', 'close'])('a deal with an %s visit booked ahead is never taken off, though its stage and date say nothing of it', async (type) => {
    // As app/api/inspections/reschedule leaves it: only the visit is new.
    onList({ follow_up_at: ago(40) })
    db.tables.scheduled_appointments = [visit(type, 3)]
    expect(await tally()).toEqual([0, 0])
    expect([deal('d0002').pipeline_stage, db.writes]).toEqual([HANDOFF_INSIDE_SALES_PIPELINE_PREFIX, []])
    // Booked while the job was running.
    onList({}, () => { db.tables.scheduled_appointments = [visit(type, 3)] })
    expect(await tally()).toEqual([0, 0])
    expect(db.writes).toEqual([])
  })
  it('a visit that passed this week waits for its result; one nobody ever answered months ago does not hold a deal for good', async () => {
    for (const [days, retired] of [[-3, 0], [-250, 1]]) {
      onList()
      Object.assign(deal('d0002'), { inspection_outcome: 'insurance_follow_up', inspection_outcome_at: ago(300) })
      db.tables.inspection_status_updates = []
      db.tables.scheduled_appointments = [visit('inspection', days)]
      expect([days, await tally()]).toEqual([days, [0, retired]])
    }
  })
  it('put back by a person: old tries no longer count; six new ones and a quiet week take it off again', async () => {
    const calls = (n: number, from: number) => Array.from({ length: n }, (_, k) => ({ id: `n${k}`, org_id: ORG, opportunity_id: 'd0002', type: 'call', created_at: ago(from + k * 0.1), deleted_at: null, contact_outcome: null }))
    const back = (days: number, tries: Row[] = []) => {
      onList({ follow_up_at: ago(days) })
      const old = (db.tables.activities as Row[]).map((a) => ({ ...a, created_at: ago(60) }))
      db.tables.activities = [...old, { id: 'pb0', org_id: ORG, opportunity_id: 'd0002', type: 'status_change', body: PUT_BACK_LINE, created_at: ago(90) }, { id: 'pb', org_id: ORG, opportunity_id: 'd0002', type: 'status_change', body: PUT_BACK_LINE, created_at: ago(days) }, ...tries]
    }
    for (const days of [8, 30]) { back(days); expect([days, await tally()]).toEqual([days, [0, 0]]) }
    back(20, calls(5, 10)); expect(await tally()).toEqual([0, 0])
    back(20, calls(6, 5)); expect(await tally()).toEqual([0, 0])
    back(20, calls(6, 8)); expect(await tally()).toEqual([0, 1])
    expect(db.writes[1].rows[0].body).toMatch(/^Taken off the inside sales list: no answer to 6 calls since it was put back\./)
  })
  it('an old follow-up date no longer holds a deal; a fresh one does; one stage change, one line, nothing sent', async () => {
    small(() => {})
    for (const [id, days] of [['d0002', 8]] as const) deal(id).follow_up_at = ago(days)
    db.tables.opportunities = (db.tables.opportunities as Row[]).filter((o) => o.id === 'd0002')
    ;(db.tables.opportunities as Row[]).push({ ...deal('d0002'), id: 'd0006', follow_up_at: ago(6) })
    ;(db.tables.activities as Row[]).push(...(db.tables.activities as Row[]).map((a) => ({ ...a, id: `x${a.id}`, opportunity_id: 'd0006' })))
    expect(await tally()).toEqual([0, 1])
    expect([deal('d0002').pipeline_stage, deal('d0002').status, deal('d0006').pipeline_stage]).toEqual(['inside_sales_insurance_follow_up_unresponsive', 'open', HANDOFF_INSIDE_SALES_PIPELINE_PREFIX])
    expect(db.writes.map((w) => [w.table, w.op])).toEqual([['opportunities', 'update'], ['activities', 'insert']])
    expect(db.writes[1].rows[0].body).toMatch(/^Taken off the inside sales list: no answer to 7 calls\. The last try was 30 days ago and the follow-up date passed 8 days ago\./)
  })
  it.each([['before the storm', 25, 0], ['after the storm', 45, 1]])('a storm lead whose tries were %s', async (_what, stormDaysAgo, retired) => {
    small(() => {})
    db.tables.opportunities = [{ ...deal('d0002'), pipeline_stage: 'inside_sales_storm_follow_up' }]
    db.tables.storm_opportunity_alerts = [{ id: 'z', org_id: ORG, opportunity_id: 'd0002', routed: true, created_at: ago(stormDaysAgo as number) }, { id: 'n', org_id: ORG, opportunity_id: 'd0002', routed: false, created_at: ago(1) }]
    expect(await tally()).toEqual([0, retired])
  })
  it('stops between two deals at its time limit, and the next run goes on', async () => {
    seed()
    const real = Date.now
    let late = 0
    jest.spyOn(Date, 'now').mockImplementation(() => real() + late)
    meanwhile = () => { if (db.writes.filter((w) => w.table === 'opportunities').length >= 10) late = 250_000 }
    const first = await (await run()).json()
    expect(first).toEqual({ orgs: 1, promoted: 10, retired: 0, failedOrgs: [], stoppedEarly: true })
    // Whole moves only: each has its history line.
    expect(db.writes.filter((w) => w.table === 'activities')).toHaveLength(10)
    meanwhile = null; late = 0
    expect(await (await run()).json()).toEqual({ orgs: 1, promoted: N / 4 - 10, retired: N / 4, failedOrgs: [] })
  })
  it.each([
    ['the deals', { table: 'opportunities' }],
    ['the second page of the deals', { table: 'opportunities', after: 1 }],
    ['the saved results by deal', { table: 'inspection_status_updates', column: 'opportunity_id' }],
    ['one part of the saved results by lead', { table: 'inspection_status_updates', column: 'lead_id', after: 3 }],
    ['the booked visits', { table: 'scheduled_appointments' }],
    ['the calls made', { table: 'activities' }],
    ['the storms', { table: 'storm_opportunity_alerts' }],
  ])('a failed read of %s changes nothing and fails the run', async (_what, which) => {
    seed()
    if (which.table === 'storm_opportunity_alerts') for (const o of db.tables.opportunities as Row[]) if (o.pipeline_stage) o.pipeline_stage = 'inside_sales_storm_follow_up'
    broken = which
    const said = jest.spyOn(console, 'error').mockImplementation(() => {})
    const res = await run()
    expect([res.status, (await res.json()).failedOrgs]).toEqual([500, [ORG]])
    expect(moved()).toEqual([])
    expect(db.writes).toEqual([])
    expect(said).toHaveBeenCalledWith('promote-insurance-follow-ups: org failed', ORG, expect.any(Error))
  })
})

describe('payroll over 1,200 finished jobs with two payments each', () => {
  const PERIOD = { id: 'p1', org_id: ORG, cutoff_at: '2026-12-28T04:59:59.999Z', scheduled_pay_date: '2027-01-01', status: 'open' }
  const seed = () => {
    db = createFakeDb({
      orgs: [{ id: ORG, settings: {} }],
      payroll_periods: [PERIOD],
      production_jobs: every.map((i) => ({ id: `j${pad((i * 7) % N)}`, org_id: ORG, job_number: String(i), status: 'complete', sale_date: `2026-0${1 + (i % 9)}-15`, sale_amount: 1000, commission_comp_base: 1000, salesperson_id: null, project_id: null, completed_at: '2026-11-01T12:00:00Z', payroll_settled_externally_at: null })),
      job_payments: every.flatMap((i) => [0, 1].map((k) => ({ id: `y${pad(i)}${k}`, job_id: `j${pad(i)}`, amount_cents: 50_000, funding_status: 'cleared', paid_at: '2026-11-02', created_at: '2026-11-02T12:00:00Z' }))),
      payroll_payout_lines: every.map((i) => ({ id: `w${pad(i)}`, org_id: ORG, job_id: `j${pad(i)}`, payroll_period_id: 'old', net_amount: 10.25 })),
    }, { maxRows: 1000 })
  }
  it('every job is seen and every payment counted, in one fixed order', async () => {
    seed()
    const plan = await planPayrollPeriod(client(), { orgId: ORG, periodId: 'p1', now: new Date('2026-12-29T12:00:00Z') } as never)
    expect(plan.eligibleJobs).toBe(N)
    expect(plan.skippedJobs.filter((s) => s.reason === 'not_funded')).toEqual([])
    const ids = every.map((i) => `j${pad(i)}`)
    lists = []
    const some = await planPayrollPeriod(client(), { orgId: ORG, periodId: 'p1', onlyJobIds: ids, now: new Date('2026-12-29T12:00:00Z') } as never)
    expect(some.skippedJobs).toEqual(plan.skippedJobs)
    short()
  })
  it('the old lock too', async () => {
    seed()
    const r = await materializePayrollPeriod(client(), { orgId: ORG, periodId: 'p1', actorUserId: 'u' })
    expect(r.eligibleJobs).toBe(N)
    short()
  })
  it('a job read on two pages is one job', async () => {
    seed()
    // The page boundary moves while it is read: job 999 of the first page is the first of the second too.
    const jobs = db.tables.production_jobs as Row[]
    let pages = 0
    meanwhile = (t) => { if (t === 'production_jobs' && ++pages === 2) jobs.push({ ...jobs.find((j) => j.sale_date === '2026-01-15')!, id: 'j-early', sale_date: '2026-01-01' }) }
    const plan = await planPayrollPeriod(client(), { orgId: ORG, periodId: 'p1', now: new Date('2026-12-29T12:00:00Z') } as never)
    expect(pages).toBeGreaterThan(1)
    expect(plan.eligibleJobs).toBe(N)
    seed()
    pages = 0
    const again = db.tables.production_jobs as Row[]
    meanwhile = (t) => { if (t === 'production_jobs' && ++pages === 2) again.push({ ...again[0], id: 'j-early', sale_date: '2026-01-01' }) }
    expect((await materializePayrollPeriod(client(), { orgId: ORG, periodId: 'p1', actorUserId: 'u' })).eligibleJobs).toBe(N)
  })
  it('a failed payment read stops the plan, never "not funded"', async () => {
    seed()
    broken = { table: 'job_payments', after: 5 }
    await expect(planPayrollPeriod(client(), { orgId: ORG, periodId: 'p1' } as never)).rejects.toThrow('URI too long')
  })
  it('what payroll paid on each job, for the Job Profit Tracker', async () => {
    seed()
    const m = await loadJobCommissions(client(), ORG, every.map((i) => `j${pad(i)}`))
    expect(m.size).toBe(N)
    expect(new Set(Array.from(m.values()).map((c) => `${c.source} ${c.cents}`))).toEqual(new Set(['paid 1025']))
    short()
  })
})

describe('Pay this week with 1,200 waiting jobs, each with its own customer', () => {
  const NOW = new Date('2026-10-22T20:00:00Z')
  const seed = () => {
    const plan = { id: 'plan', org_id: ORG, name: 'Closer', plan_type: 'percentage', base_percentage: 7, is_active: true }
    const job = (id: string, status: string, more: Row = {}) => ({ id, org_id: ORG, job_number: id, status, address_text: '12 Elm St', sale_date: '2026-10-05', sale_amount: 20000, commission_comp_base: 20000, commission_pre_tax_subtotal: 20000, dealer_fee_amount: 0, salesperson_id: 'c1', project_id: null, payroll_settled_externally_at: null, completed_at: null, ...more })
    db = createFakeDb({
      orgs: [{ id: ORG, settings: {} }],
      payroll_periods: [],
      users: [{ id: 'c1', org_id: ORG, full_name: 'Jordan Vale', role: 'sales_rep', active: true }, { id: 'owner', org_id: ORG, full_name: 'Owner', role: 'admin', active: true, is_super_admin: true }],
      comp_plans: [plan],
      user_comp_plans: [{ id: 'up', user_id: 'c1', org_id: ORG, comp_plan_id: 'plan', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null }],
      customers: every.map((i) => ({ id: `k${pad(i)}`, org_id: ORG, name: `Customer ${i}` })),
      production_jobs: [job('paid', 'complete', { completed_at: '2026-10-10T15:00:00Z', customer_id: 'k0000' }), ...every.map((i) => job(`j${pad(i)}`, 'sold', { customer_id: `k${pad(i)}` }))],
      job_payments: [{ id: 'y', job_id: 'paid', amount_cents: 2_000_000, funding_status: 'cleared', paid_at: '2026-10-12', created_at: '2026-10-12T12:00:00Z' }],
    }, { maxRows: 1000, relations: { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } } }, rpc: fakePayrollRpcs })
  }
  it('opens with every job on it, and approves', async () => {
    seed()
    const week = await loadPayWeek(client(), ORG, NOW)
    expect(week.totals).toEqual({ amount: 1400, people: 1 })
    expect(week.waiting).toHaveLength(N)
    expect(new Set(week.waiting.map((w) => w.jobNumber)).size).toBe(N)
    const res = await approvePayWeek(client(), { orgId: ORG, actorUserId: 'owner', periodId: week.period.id, expectedTotal: 1400, now: NOW })
    expect(res).toMatchObject({ ok: true, total: 1400 })
    short()
  }, 60_000)
  it.each(['production_jobs', 'customers'])('a failed read of %s fails the week, never a line with no name', async (table) => {
    seed()
    broken = { table, column: 'id', after: 2 }
    await expect(loadPayWeek(client(), ORG, NOW)).rejects.toThrow('URI too long')
  }, 60_000)
})
