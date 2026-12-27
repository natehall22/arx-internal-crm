/** @jest-environment node */
/** The Projects list: who gets which numbers, whose projects, Owed against the job page, days from recorded changes only, and how many reads it takes. */
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { getJobPaymentSummary, summaryOutstandingCents } from '@/lib/job-payments'
import { loadProjectsList, projectsAccess } from '@/lib/projects-list-db'
import { inProjectView, type ProjectListRow } from '@/lib/projects-list'
import { isStuck, jobGroup, workClock } from '@/lib/ops-groups'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
const NOW = new Date('2026-12-30T17:00:00Z') // Wednesday, noon in New York
const person = (id: string, role: string, more: Row = {}) => ({ id, org_id: 'o1', role, full_name: id.toUpperCase(), region_id: null, team_id: null, custom_role_id: null, active: true, ...more })
const project = (id: string, owner: string, more: Row = {}) => ({ id, org_id: 'o1', created_at: `2026-12-01T00:00:0${id.length}Z`, address_text: '12 Elm Street, Concord NC 28025', project_type: 'roofing', scope_of_work: null, status: 'open', opportunity_id: null, owner_user_id: owner, customers: { name: `Customer ${id}` }, leads: null, ...more })
const job = (id: string, projectId: string, status: string, more: Row = {}) => ({ id, org_id: 'o1', project_id: projectId, status, job_type: 'roofing', scheduled_date: null, sale_date: null, started_at: null, completed_at: null, materials_status: null, sale_amount: 10000, allow_close_with_balance: false, close_balance_by: null, billing_mode: 'fixed', property_id: null, assigned_crew: null, assigned_sub: null, ...more })
const crew = (jobId: string, trade: string, status: string, date: string | null, name: string | null, days = 1) => ({ id: `${jobId}-${trade}`, org_id: 'o1', job_id: jobId, work_order_type: 'install', trade, status, scheduled_date: date, install_days: days, assigned_sub: name ? { company_name: name } : null })
const change = (jobId: string, at: string, to: string, old: string | null = 'Something else', field = 'status') => ({ id: `${jobId}-${at}`, org_id: 'o1', job_id: jobId, changed_at: at, changes: [{ field, label: field, old, new: to }] })

const USERS = [person('boss', 'owner'), person('ops', 'operations'), person('rep1', 'rep'), person('rep2', 'sales_rep'), person('cl', 'closer'), person('mgr', 'manager', { team_id: 't1' }), person('rep3', 'rep', { team_id: 't1' }), person('caller', 'rep', { custom_role_id: 'cr1' })]
const seed = (): Record<string, Row[]> => ({
  users: USERS,
  orgs: [{ id: 'o1', timezone: 'America/New_York', settings: {} }],
  custom_roles: [{ id: 'cr1', org_id: 'o1', name: 'inside_sales', display_name: 'Inside Sales' }],
  opportunities: [{ id: 'd1', org_id: 'o1', owner_user_id: 'rep1', setter_user_id: 'rep2' }, { id: 'dx', org_id: 'o2', owner_user_id: 'rep1', setter_user_id: null }],
  projects: [project('a', 'boss', { opportunity_id: 'd1' }), project('b', 'rep2'), project('c', 'rep3'), project('d', 'rep1'), project('e', 'cl'), project('x', 'rep1', { org_id: 'o2' })],
  production_jobs: [job('ja', 'a', 'scheduled', { scheduled_date: '2026-12-28', assigned_sub: { company_name: 'Ace Roofing' } }), job('jb', 'b', 'on_hold'), job('jc', 'c', 'sold'), job('jd', 'd', 'complete', { sale_amount: 8000 }), job('je', 'e', 'cancelled')],
  work_orders: [crew('ja', 'roofing', 'completed', '2026-12-28', 'Ace Roofing'), crew('ja', 'gutters', 'scheduled', '2026-12-31', 'Rain Co')],
  job_payments: [{ id: 'p1', job_id: 'ja', amount_cents: 250000, funding_status: null, paid_at: '2026-12-01' }, { id: 'p2', job_id: 'ja', amount_cents: 100000, funding_status: 'pending', paid_at: '2026-12-02' }, { id: 'p3', job_id: 'jd', amount_cents: 799996, funding_status: null, paid_at: '2026-12-02' }],
  job_invoices: [{ id: 'i1', org_id: 'o1', job_id: 'ja', status: 'sent', tax_cents: 7000, total_cents: 107000 }],
  // jb has only the row an ordinary edit used to write ("nothing → On hold"): not a change.
  production_job_changes: [change('jb', '2026-12-29T15:00:00Z', 'On hold', null), change('ja', '2026-12-10T15:00:00Z', 'Sold'), change('ja', '2026-12-28T03:00:00Z', 'Scheduled'), change('jc', '2026-12-20T15:00:00Z', 'Sold'), change('jb', '2026-12-01T15:00:00Z', 'Sold')],
})
const relations = { projects: { production_jobs: { table: 'production_jobs', fk: 'project_id', many: true } } }

async function list(id: string, tables = seed(), onSelect?: (t: string) => void) {
  const db = createFakeDb(tables, { relations, onSelect })
  const client = db.client as never
  const profile = USERS.find((u) => u.id === id) as never as Parameters<typeof projectsAccess>[1]
  const access = await projectsAccess(client, profile, await resolveEffectivePermissionNames(client, id, profile))
  return { access, ...(await loadProjectsList(client, profile, access, NOW)) }
}
const ids = (rows: ProjectListRow[]) => rows.map((r) => r.id).sort()
const at = (rows: ProjectListRow[], id: string) => rows.find((r) => r.id === id)!

describe('who sees which projects', () => {
  it.each([['boss', ['a', 'b', 'c', 'd', 'e']], ['rep1', ['a', 'd']], ['rep2', ['b']], ['cl', ['e']], ['mgr', ['c']]])('%s', async (id, want) => {
    expect(ids((await list(id)).rows)).toEqual(want) // rep2 only set the deal on "a": a closer never sees it for that; "x" is another company's
  })
})

describe('who sees which money', () => {
  it.each([
    ['boss', { work: true, owed: true, totals: true }],
    ['ops', { work: true, owed: true, totals: false }],
    ['rep1', { work: true, owed: false, totals: false }],
    ['rep2', { work: true, owed: false, totals: false }],
    ['cl', { work: true, owed: false, totals: false }],
    ['mgr', { work: true, owed: false, totals: false }],
    ['caller', { work: false, owed: false, totals: false }],
  ])('%s', async (id, want) => {
    const { access, rows } = await list(id)
    expect(access).toEqual(want)
    for (const r of rows) {
      expect('valueCents' in r).toBe(want.work)
      expect('owedCents' in r).toBe(want.owed) // not on the row at all, so nothing to find in the page source
    }
  })

  it('an owner’s OFF switch for the job’s books hides Owed; a field role by custom role name gets no price, date, crew or days', async () => {
    const off = await list('ops', { ...seed(), permission_denials: [{ user_id: 'ops', permission_name: 'money:record' }] })
    expect([off.access.owed, off.rows.some((r) => 'owedCents' in r)]).toEqual([false, false])
    const field = await list('caller', { ...seed(), projects: [project('a', 'caller')] })
    expect(field.rows[0]).toMatchObject({ id: 'a', days: null, next: null, thisWeek: false })
    expect(Object.keys(field.rows[0])).not.toContain('valueCents')
  })

  it('without the right to see payments, they are never read', async () => {
    const read: string[] = []
    await list('rep1', seed(), (t) => read.push(t))
    expect(read.filter((t) => t === 'job_payments' || t === 'job_invoices')).toEqual([])
  })
})

describe('the numbers', () => {
  const tables = () => {
    const t = seed()
    t.projects.push(project('f', 'boss'), project('g', 'boss'), project('h', 'boss'))
    t.production_jobs.push(job('jf', 'f', 'complete', { allow_close_with_balance: true, close_balance_by: 'boss' }), job('jg', 'g', 'in_progress', { billing_mode: 'time_materials', sale_amount: 3000 }), job('jh', 'h', 'complete', { allow_close_with_balance: true }))
    t.job_invoices.push({ id: 'i2', org_id: 'o1', job_id: 'jg', status: 'sent', tax_cents: 0, total_cents: 45000 }, { id: 'i3', org_id: 'o1', job_id: 'jh', status: 'draft', tax_cents: 9000, total_cents: 9000 })
    return t
  }
  it('Owed is the job page’s own answer on the same job: pending money, invoice tax, 5 cents, forced, hourly, legacy flag, draft tax', async () => {
    const { rows } = await list('boss', tables())
    const page = createFakeDb(tables()).client as never
    const pairs = await Promise.all([['a', 'ja'], ['b', 'jb'], ['c', 'jc'], ['d', 'jd'], ['f', 'jf'], ['g', 'jg'], ['h', 'jh']].map(async ([p, j]) => [at(rows, p).owedCents, summaryOutstandingCents((await getJobPaymentSummary(page, j))!)]))
    expect(pairs.map((x) => x[0])).toEqual(pairs.map((x) => x[1]))
    expect(pairs.map((x) => x[0])).toEqual([757000, 1000000, 1000000, 0, 0, 45000, 1000000])
    expect([at(rows, 'e').owedCents, at(rows, 'e').valueCents]).toEqual([null, 1000000])
  })
  it('payments that cannot be read are said, never shown as a number', async () => {
    const db = createFakeDb(seed(), { relations }).client as unknown as { from: (t: string) => unknown }
    const broken = { ...db, from: (t: string) => { if (t === 'job_payments') throw new Error('down'); return db.from(t) } } as never
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const r = await loadProjectsList(broken, USERS[0] as never, { work: true, owed: true, totals: true }, NOW)
    spy.mockRestore()
    expect([r.error, at(r.rows, 'a').owedCents]).toEqual(['What is owed could not be loaded. Reload to try again.', null])
  })
  it('days: only from the recorded change into the status it has now, counted on the company’s calendar', async () => {
    const { rows } = await list('boss')
    expect(at(rows, 'a').days).toBe(3) // Dec 28, 3:00 UTC is Dec 27 in New York
    expect(at(rows, 'c').days).toBe(10)
    expect(at(rows, 'b').days).toBeNull() // the hold itself was never recorded
  })
  it('the next date is the next crew, not the finished one; tiles list by one rule', async () => {
    const { rows } = await list('boss')
    expect(at(rows, 'a').next).toEqual({ date: '2026-12-31', crew: 'Rain Co', started: false, passed: false })
    const of = (v: Parameters<typeof inProjectView>[1]) => ids(rows.filter((r) => inProjectView(r, v)))
    expect([of('active'), of('owed'), of('stuck'), of('week')]).toEqual([['a', 'b', 'c'], ['a', 'b', 'c'], ['a', 'b'], ['a']])
  })
})

describe('stuck is the Jobs board’s rule', () => {
  const clock = workClock(NOW, 'America/New_York', 1)
  // Every kind of job the board ages, one day before and on the day it turns, with the owner's own days per stage.
  const cases: Array<[string, Row]> = [
    ['sold 4 days ago, no history', { status: 'sold', sale_date: '2026-12-26' }],
    ['sold 5 days ago, no history', { status: 'sold', sale_date: '2026-12-25' }],
    ['no sale date', { status: 'sold' }],
    ['booked ahead', { status: 'scheduled', scheduled_date: '2027-01-20', assigned_sub: { company_name: 'Ace' }, sale_date: '2026-10-01' }],
    ['booked, no crew', { status: 'scheduled', scheduled_date: '2027-01-20' }],
    ['day passed', { status: 'scheduled', scheduled_date: '2026-12-29', assigned_sub: { company_name: 'Ace' } }],
    ['started 9 days ago', { status: 'in_progress', started_at: '2026-12-21T15:00:00Z' }],
    ['started 10 days ago', { status: 'in_progress', started_at: '2026-12-20T15:00:00Z' }],
    ['finished 13 days ago', { status: 'complete', completed_at: '2026-12-17T15:00:00Z' }],
    ['finished 14 days ago', { status: 'complete', completed_at: '2026-12-16T15:00:00Z' }],
    ['finished, nothing to collect', { status: 'complete', completed_at: '2026-11-16T15:00:00Z', sale_amount: null }],
    ['finished by the hour', { status: 'complete', completed_at: '2026-11-16T15:00:00Z', sale_amount: null, billing_mode: 'time_materials' }],
    ['collected', { status: 'collected', completed_at: '2026-01-16T15:00:00Z' }],
    ['cancelled', { status: 'cancelled', sale_date: '2026-01-16' }],
  ]
  const targets = { to_schedule: 5, in_progress: 10, to_collect: 14 }
  it.each(['boss', 'rep1'])('same answer as the board for every case (%s)', async (who) => {
    const t = { ...seed(), orgs: [{ id: 'o1', timezone: 'America/New_York', settings: { workBoardTargets: targets } }], projects: cases.map((_, i) => project(`p${i}`, who)), production_jobs: cases.map(([, more], i) => job(`j${i}`, `p${i}`, 'sold', more)), work_orders: [], job_invoices: [], job_payments: [], production_job_changes: [] }
    const { rows } = await list(who, t)
    const boardSays = cases.map(([, more], i) => { const j = { ...job(`j${i}`, `p${i}`, 'sold', more), tm_invoiced_cents: more.billing_mode ? 0 : null } as never; return isStuck(j, jobGroup(j, true), clock, targets) })
    expect(cases.map(([name], i) => [name, at(rows, `p${i}`).stuck])).toEqual(cases.map(([name], i) => [name, boardSays[i]]))
    expect(boardSays.filter(Boolean)).toHaveLength(6)
  })
  it('a sold job with no history counts its days from the sale; any other status with none shows no number', async () => {
    const t = { ...seed(), projects: [project('a', 'boss'), project('b', 'boss')], production_jobs: [job('ja', 'a', 'sold', { sale_date: '2026-12-21' }), job('jb', 'b', 'in_progress', { started_at: '2026-12-01T15:00:00Z' })], work_orders: [], production_job_changes: [change('jb', '2026-12-29T15:00:00Z', 'In progress', null)] }
    const { rows } = await list('boss', t)
    expect([at(rows, 'a').days, at(rows, 'b').days]).toEqual([9, null])
  })
  it('work already started is not "starting this week"', async () => {
    const t = { ...seed(), production_jobs: [job('ja', 'a', 'in_progress')] }
    expect((await list('boss', t)).rows.find((r) => r.id === 'a')).toMatchObject({ thisWeek: false, next: { date: '2026-12-31', started: true } })
  })
})

it('reads do not grow with each project: 12 and 100 projects take the same number', async () => {
  const many = (n: number) => {
    const t = seed()
    t.projects = Array.from({ length: n }, (_, i) => project(`p${i}`, 'boss'))
    t.production_jobs = Array.from({ length: n }, (_, i) => job(`j${i}`, `p${i}`, i % 3 ? 'sold' : 'complete'))
    return t
  }
  const reads = async (n: number) => { let c = 0; await list('boss', many(n), () => { c += 1 }); return c }
  const [few, hundred, five] = [await reads(12), await reads(100), await reads(500)]
  expect(hundred).toBe(few)
  expect(five).toBeLessThanOrEqual(few + 25)
})
