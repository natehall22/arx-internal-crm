/** @jest-environment node */
/** Reads by a long list of ids (KR-150): never more than 200 ids in one address, never cut at 1,000 rows, and a failed read changes nothing. */
import { NextRequest } from 'next/server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
const ORG = 'cccccccc-0000-4000-8000-000000000001'
let db: ReturnType<typeof createFakeDb>
let lists: number[] = []
/** Reads that answer with an error: table, plus the column of its id list when that matters. */
let broken: { table: string; column?: string; after?: number } | null = null
let seen = 0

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
  return { ...(db.client as unknown as Row), from: (t: string) => watch(t, real.from(t), {}) } as never
}
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => client() }))

import { GET as promote } from '@/app/api/cron/promote-insurance-follow-ups/route'
import { HANDOFF_INSIDE_SALES_PIPELINE_PREFIX } from '@/lib/inside-sales-follow-up'
import { loadJobCommissions } from '@/lib/job-commission-actual'
import { materializePayrollPeriod } from '@/lib/legacy-payroll-materialization'
import { planPayrollPeriod } from '@/lib/payroll-period-materialization'

const ENV = { ...process.env }
const pad = (n: number) => String(n).padStart(4, '0')
const N = 1200
const every = Array.from({ length: N }, (_, i) => i)
beforeEach(() => {
  lists = []; broken = null; seen = 0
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
  it.each([
    ['the deals', { table: 'opportunities' }],
    ['the second page of the deals', { table: 'opportunities', after: 1 }],
    ['the saved results by deal', { table: 'inspection_status_updates', column: 'opportunity_id' }],
    ['one part of the saved results by lead', { table: 'inspection_status_updates', column: 'lead_id', after: 3 }],
    ['the booked visits', { table: 'scheduled_appointments' }],
    ['the calls made', { table: 'activities' }],
  ])('a failed read of %s changes nothing and fails the run', async (_what, which) => {
    seed()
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
