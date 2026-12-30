/** @jest-environment node */
/**
 * Pay made outside the CRM (external_pay_records, migration 202612170010; writer lib/external-pay-records.ts).
 *  - profit: lib/job-commission-actual.ts counts live commission rows as paid; a job paid outside the CRM with none recorded
 *    is 'unrecorded' (no figure), never a planner estimate;
 *  - pay weeks never read it (PAY_LINE_SOURCES unchanged);
 *  - owner only (field roles, operations, a plain admin, a deactivated owner are refused), every id this company's,
 *    void excluded, a double submit is one row, the audit row is written first.
 */
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

const mockPlan = jest.fn()
jest.mock('@/lib/payroll-period-materialization', () => ({ planPayrollPeriod: (...a: unknown[]) => mockPlan(...a) }))
// Only the job DELETE route test below uses these (the lib functions take their client as an argument).
let mockRouteDb: { client: unknown } | null = null
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockRouteDb?.client }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'owner' }, profile: { id: 'owner', org_id: 'org-a', role: 'admin', is_super_admin: true, active: true } }) }))
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), jobHiddenFrom: async () => false }))
jest.mock('@/lib/ops-access', () => ({ ...jest.requireActual('@/lib/ops-access'), resolveOpsAccess: async () => ({ canDeleteProductionJob: true }) }))

import { jobProfitCents } from '@/lib/job-commission-actual-shared'
import { CommissionUnavailableError, loadJobCommissions } from '@/lib/job-commission-actual'
import { addExternalPayment, listExternalPayments, setNoCommission, mayManageExternalPay, parseExternalPayAmount, validPaidOn, voidExternalPayment } from '@/lib/external-pay-records'
import { unsettleJob } from '@/lib/job-settlement'
import { PAY_LINE_SOURCES, personTotalsFromTables } from '@/lib/payroll-week-total'

type Row = Record<string, unknown>
type Client = { from: (t: string) => unknown }
const ORG = 'org-a'
const OTHER = 'org-b'
const NOW = new Date('2026-12-16T15:00:00Z')
const JOB = '11111111-1111-4111-8111-111111111111'
const JOB_OTHER_ORG = '22222222-2222-4222-8222-222222222222'
const NATHAN = '33333333-3333-4333-8333-333333333333'
const EVAN = '44444444-4444-4444-8444-444444444444'
const STRANGER = '55555555-5555-4555-8555-555555555555' // a user of another company
const OWNER = { id: NATHAN, org_id: ORG, role: 'admin', is_super_admin: true, active: true }

const schedule = { orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }] }
let seq = 0
const ids = () => `aaaaaaaa-aaaa-4aaa-8aaa-${String(++seq).padStart(12, '0')}`

function world(extra: Record<string, Row[]> = {}, opts: Parameters<typeof createFakeDb>[1] = {}) {
  return createFakeDb(
    {
      ...schedule,
      production_jobs: [
        { id: JOB, org_id: ORG, job_number: '26-0051', payroll_settled_externally_at: '2026-12-03T00:40:10Z' },
        { id: JOB_OTHER_ORG, org_id: OTHER, job_number: '26-9999', payroll_settled_externally_at: '2026-12-03T00:40:10Z' },
      ],
      users: [
        { id: NATHAN, org_id: ORG, full_name: 'Nathan', active: true },
        { id: EVAN, org_id: ORG, full_name: 'Evan', active: true },
        { id: STRANGER, org_id: OTHER, full_name: 'Stranger', active: true },
      ],
      ...extra,
    },
    { idFactory: ids, unique: { external_pay_records: [['org_id', 'idempotency_key']] }, ...opts }
  )
}

const pay = (over: Row = {}): Row => ({ id: ids(), org_id: ORG, job_id: JOB, user_id: NATHAN, amount: 463.1, paid_on: '2026-12-02', kind: 'commission', source: 'manual', voided_at: null, created_at: '2026-12-16T00:00:00Z', ...over })

beforeEach(() => mockPlan.mockReset())

describe('commission actual: pay made outside the CRM', () => {
  test('26-0051: Nathan and Evan each paid $463.10 outside the CRM -> paid $926.20, profit $1,389.40', async () => {
    const db = world({ external_pay_records: [pay(), pay({ user_id: EVAN })] })
    const m = await loadJobCommissions(db.client as never, ORG, [JOB], NOW)
    expect(m.get(JOB)).toEqual({ cents: 92_620, source: 'paid' })
    expect(mockPlan).not.toHaveBeenCalled() // a settled-outside job is never planned
    const profit = jobProfitCents({ saleCents: 514_560, directCostCents: 283_000, commissionCents: m.get(JOB)!.cents })!
    expect(profit.profitCents).toBe(138_940)
  })

  test('settled outside with nothing recorded -> unrecorded (no figure, no profit), never a planner estimate', async () => {
    const db = world()
    mockPlan.mockResolvedValue({ jobs: [], waiting: [{ job: { id: JOB }, rows: [{ net_amount: 999 }] }] })
    const m = await loadJobCommissions(db.client as never, ORG, [JOB], NOW)
    expect(m.get(JOB)).toEqual({ cents: null, source: 'unrecorded' })
    expect(mockPlan).not.toHaveBeenCalled()
    expect(jobProfitCents({ saleCents: 514_560, directCostCents: 283_000, commissionCents: m.get(JOB)!.cents })).toBeNull()
  })

  test('voided rows, bonus / other rows and another company\'s rows do not count', async () => {
    const db = world({
      external_pay_records: [
        pay({ amount: 100 }),
        pay({ amount: 5000, voided_at: '2026-12-10T00:00:00Z' }),
        pay({ amount: 700, kind: 'bonus' }),
        pay({ amount: 800, kind: 'other' }),
        pay({ amount: 9000, org_id: OTHER }),
      ],
    })
    expect((await loadJobCommissions(db.client as never, ORG, [JOB], NOW)).get(JOB)).toEqual({ cents: 10_000, source: 'paid' })
  })

  test('only voided rows -> back to unrecorded', async () => {
    const db = world({ external_pay_records: [pay({ voided_at: '2026-12-10T00:00:00Z' })] })
    expect((await loadJobCommissions(db.client as never, ORG, [JOB], NOW)).get(JOB)).toEqual({ cents: null, source: 'unrecorded' })
  })

  test('CRM pay lines + outside pay on one job are summed (paid)', async () => {
    const db = world({ payroll_payout_lines: [{ org_id: ORG, job_id: JOB, net_amount: 200 }], external_pay_records: [pay({ amount: 50.25 })] })
    expect((await loadJobCommissions(db.client as never, ORG, [JOB], NOW)).get(JOB)).toEqual({ cents: 25_025, source: 'paid' })
  })

  test('a job NOT settled outside: outside pay is added to the planner figure (payroll still pays it)', async () => {
    const J2 = 'j-open'
    const db = world({ production_jobs: [{ id: J2, org_id: ORG, payroll_settled_externally_at: null }], external_pay_records: [pay({ job_id: J2, amount: 100 })] })
    mockPlan.mockResolvedValue({ jobs: [{ job: { id: J2 }, rows: [{ net_amount: 300 }] }], waiting: [] })
    expect((await loadJobCommissions(db.client as never, ORG, [J2], NOW)).get(J2)).toEqual({ cents: 40_000, source: 'planned' })
  })

  test('a job payroll cannot price but with outside pay -> what was paid outside', async () => {
    const J2 = 'j-unpriced'
    const db = world({ production_jobs: [{ id: J2, org_id: ORG, payroll_settled_externally_at: null }], external_pay_records: [pay({ job_id: J2, amount: 12 })] })
    mockPlan.mockResolvedValue({ jobs: [], waiting: [] })
    expect((await loadJobCommissions(db.client as never, ORG, [J2], NOW)).get(J2)).toEqual({ cents: 1_200, source: 'paid' })
  })

  test('a cancelled (paid-only) job with outside pay shows it; without, nothing', async () => {
    const J2 = 'j-cancel'
    const J3 = 'j-cancel-2'
    const db = world({ production_jobs: [{ id: J2, org_id: ORG }, { id: J3, org_id: ORG }], external_pay_records: [pay({ job_id: J2, amount: 30 })] })
    const m = await loadJobCommissions(db.client as never, ORG, [J2, J3], NOW, new Set([J2, J3]))
    expect(m.get(J2)).toEqual({ cents: 3_000, source: 'paid' })
    expect(m.has(J3)).toBe(false)
    expect(mockPlan).not.toHaveBeenCalled()
  })

  test('before the migration (table missing) a settled job is unrecorded; any other read error is an error state', async () => {
    const missing = world()
    const realFrom = ((missing.client as unknown) as Client).from.bind(missing.client)
    ;((missing.client as unknown) as Client).from = (t: string) => (t === 'external_pay_records' ? failing({ code: '42P01', message: 'relation does not exist' }) : realFrom(t))
    expect((await loadJobCommissions(missing.client as never, ORG, [JOB], NOW)).get(JOB)).toEqual({ cents: null, source: 'unrecorded' })

    const broken = world()
    const realFrom2 = ((broken.client as unknown) as Client).from.bind(broken.client)
    ;((broken.client as unknown) as Client).from = (t: string) => (t === 'external_pay_records' ? failing({ code: '57014', message: 'timeout' }) : realFrom2(t))
    await expect(loadJobCommissions(broken.client as never, ORG, [JOB], NOW)).rejects.toBeInstanceOf(CommissionUnavailableError)
    // ...and the same harness answers cleanly when the read works (the refusal is not the harness throwing).
    const ok = world({ external_pay_records: [pay()] })
    expect((await loadJobCommissions(ok.client as never, ORG, [JOB], NOW)).get(JOB)?.source).toBe('paid')
  })
})

/** A query builder that answers every chain with `{ data: null, error }` (a supabase-js returned error, not a throw). */
function failing(error: { code: string; message: string }) {
  const answer = { data: null, error }
  const b: Record<string, unknown> = {}
  for (const k of ['select', 'eq', 'in', 'is', 'order', 'range', 'limit']) b[k] = () => b
  b.maybeSingle = () => Promise.resolve(answer)
  b.single = () => Promise.resolve(answer)
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(answer).then(res, rej)
  return b
}

describe('pay weeks never include pay made outside the CRM', () => {
  test('PAY_LINE_SOURCES has no external table; totals are the same with outside rows present', () => {
    expect(PAY_LINE_SOURCES.map((s) => s.table)).not.toContain('external_pay_records')
    const base: Record<string, Row[]> = { payroll_payout_lines: [{ org_id: ORG, payroll_period_id: 'w1', user_id: NATHAN, net_amount: 100 }] }
    const withOutside = { ...base, external_pay_records: [{ org_id: ORG, payroll_period_id: 'w1', user_id: NATHAN, amount: 463.1, kind: 'commission' }] }
    expect(personTotalsFromTables(withOutside, ORG, 'w1')).toEqual(personTotalsFromTables(base, ORG, 'w1'))
  })

  test('no payroll / pay-stub / export code reads external_pay_records (only the writer and the profit reader do)', () => {
    const root = join(__dirname, '..', '..')
    const allowed = new Set(['lib/external-pay-records.ts', 'lib/job-commission-actual.ts', 'lib/job-commission-actual-shared.ts' /* a doc comment */, 'app/api/ops/jobs/[id]/route.ts' /* job delete refuses */, 'lib/job-settlement.ts' /* unsettle refuses */])
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const f of readdirSync(join(root, dir))) {
        const rel = `${dir}/${f}`
        if (f === 'node_modules' || f === '__tests__' || f === 'test-helpers') continue
        if (statSync(join(root, rel)).isDirectory()) walk(rel)
        else if (/\.(ts|tsx)$/.test(f) && readFileSync(join(root, rel), 'utf8').includes('external_pay_records') && !allowed.has(rel)) hits.push(rel)
      }
    }
    for (const d of ['lib', 'app', 'components']) walk(d)
    expect(hits).toEqual([])
    // The SQL validator of a week's total does not read it either (newest migration defining it).
    const migDir = join(root, 'supabase', 'migrations')
    const defining = readdirSync(migDir).filter((f) => /^\d/.test(f) && readFileSync(join(migDir, f), 'utf8').includes('FUNCTION') && readFileSync(join(migDir, f), 'utf8').includes('payroll_week_person_totals')).sort()
    expect(defining.length).toBeGreaterThan(0)
    expect(readFileSync(join(migDir, defining[defining.length - 1]), 'utf8')).not.toContain('external_pay_records')
  })
})

describe('who may record pay made outside the CRM', () => {
  const refused = [
    ['plain admin (not an owner)', { id: EVAN, org_id: ORG, role: 'admin', is_super_admin: false, active: true }],
    ['operations', { id: EVAN, org_id: ORG, role: 'operations', active: true }],
    ['owner role without the owner flag', { id: EVAN, org_id: ORG, role: 'owner', active: true }],
    ['setter', { id: EVAN, org_id: ORG, role: 'setter', active: true }],
    ['canvasser', { id: EVAN, org_id: ORG, role: 'canvasser', active: true }],
    ['field tech', { id: EVAN, org_id: ORG, role: 'field_tech', active: true }],
    ['a deactivated owner', { id: NATHAN, org_id: ORG, role: 'admin', is_super_admin: true, active: false }],
  ] as const

  test.each(refused)('%s: add, void and list all answer 403 and write nothing', async (_n, actor) => {
    const db = world({ external_pay_records: [pay()] })
    const rec = (db.tables.external_pay_records as Row[])[0]
    const add = await addExternalPayment(db.client as never, actor as never, { jobId: JOB, userId: NATHAN, amount: '463.10', paidOn: '2026-12-02', kind: 'commission', idempotencyKey: 'k1' }, NOW)
    const voided = await voidExternalPayment(db.client as never, actor as never, { recordId: rec.id as string, jobId: JOB, reason: 'x' })
    const list = await listExternalPayments(db.client as never, actor as never, JOB)
    expect([add.ok, voided.ok, list.ok]).toEqual([false, false, false])
    for (const r of [add, voided, list]) if (!r.ok) expect(r.status).toBe(403)
    expect(db.writes).toEqual([])
  })

  test('control: the owner can (so the refusals above are the gate, not the harness)', async () => {
    expect(mayManageExternalPay(OWNER)).toBe(true)
    const db = world()
    const add = await addExternalPayment(db.client as never, OWNER, { jobId: JOB, userId: EVAN, amount: '463.10', paidOn: '2026-12-02', kind: 'commission', note: ' Paid by check ', idempotencyKey: 'k1' }, NOW)
    expect(add.ok).toBe(true)
    const rows = db.tables.external_pay_records as Row[]
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ org_id: ORG, job_id: JOB, user_id: EVAN, amount: 463.1, paid_on: '2026-12-02', kind: 'commission', note: 'Paid by check', source: 'manual', created_by: NATHAN })
    const audit = db.tables.payroll_override_audit as Row[]
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ org_id: ORG, override_type: 'external_payment_add', job_id: JOB, actor_user_id: NATHAN })
    // Audit first, then the payment.
    expect(db.writes.map((w) => w.table)).toEqual(['payroll_override_audit', 'external_pay_records'])
  })
})

describe('every id is this company\'s', () => {
  test('a job of another company answers 404 like a missing one, and writes nothing', async () => {
    const db = world()
    const r = await addExternalPayment(db.client as never, OWNER, { jobId: JOB_OTHER_ORG, userId: NATHAN, amount: '10', paidOn: '2026-12-02', kind: 'commission', idempotencyKey: 'k' }, NOW)
    expect(r).toEqual({ ok: false, status: 404, error: 'Job not found' })
    expect((await listExternalPayments(db.client as never, OWNER, JOB_OTHER_ORG)).ok).toBe(false)
    expect(db.writes).toEqual([])
  })

  test('a person of another company answers 404 and writes nothing', async () => {
    const db = world()
    const r = await addExternalPayment(db.client as never, OWNER, { jobId: JOB, userId: STRANGER, amount: '10', paidOn: '2026-12-02', kind: 'commission', idempotencyKey: 'k' }, NOW)
    expect(r).toEqual({ ok: false, status: 404, error: 'Person not found' })
    expect(db.writes).toEqual([])
  })

  test('voiding another company\'s payment (or one on another job) answers 404 and changes nothing', async () => {
    const foreign = pay({ org_id: OTHER, job_id: JOB_OTHER_ORG })
    const otherJob = pay({ job_id: '66666666-6666-4666-8666-666666666666' })
    const db = world({ external_pay_records: [foreign, otherJob] })
    expect(await voidExternalPayment(db.client as never, OWNER, { recordId: foreign.id as string, jobId: JOB, reason: 'x' })).toMatchObject({ ok: false, status: 404 })
    expect(await voidExternalPayment(db.client as never, OWNER, { recordId: foreign.id as string, jobId: JOB_OTHER_ORG, reason: 'x' })).toMatchObject({ ok: false, status: 404 })
    expect(await voidExternalPayment(db.client as never, OWNER, { recordId: otherJob.id as string, jobId: JOB, reason: 'x' })).toMatchObject({ ok: false, status: 404 })
    expect(db.writes).toEqual([])
  })
})

describe('void', () => {
  test('void needs a reason, is audited, keeps the row, stops it counting; a second void is refused', async () => {
    const rec = pay()
    const db = world({ external_pay_records: [rec, pay({ user_id: EVAN })] })
    expect(await voidExternalPayment(db.client as never, OWNER, { recordId: rec.id as string, jobId: JOB, reason: '  ' })).toMatchObject({ ok: false, status: 400 })
    const ok = await voidExternalPayment(db.client as never, OWNER, { recordId: rec.id as string, jobId: JOB, reason: 'Typed twice' })
    expect(ok.ok).toBe(true)
    const rows = db.tables.external_pay_records as Row[]
    expect(rows).toHaveLength(2)
    expect(rows.find((r) => r.id === rec.id)).toMatchObject({ voided_by: NATHAN, void_reason: 'Typed twice' })
    expect((db.tables.payroll_override_audit as Row[]).map((a) => a.override_type)).toEqual(['external_payment_void'])
    expect((await loadJobCommissions(db.client as never, ORG, [JOB], NOW)).get(JOB)).toEqual({ cents: 46_310, source: 'paid' })
    expect(await voidExternalPayment(db.client as never, OWNER, { recordId: rec.id as string, jobId: JOB, reason: 'again' })).toMatchObject({ ok: false, status: 409 })
    expect((db.tables.payroll_override_audit as Row[])).toHaveLength(1)
  })
})

describe('double submit', () => {
  const input = { jobId: JOB, userId: NATHAN, amount: '463.10', paidOn: '2026-12-02', kind: 'commission', idempotencyKey: 'sheet-1' }

  test('the same submit twice (retry) = one row, the second answers the saved row', async () => {
    const db = world()
    const a = await addExternalPayment(db.client as never, OWNER, input, NOW)
    const b = await addExternalPayment(db.client as never, OWNER, input, NOW)
    expect(a.ok && !a.value.repeated).toBe(true)
    expect(b.ok && b.value.repeated).toBe(true)
    if (a.ok && b.ok) expect(b.value.record.id).toBe(a.value.record.id)
    expect(db.tables.external_pay_records).toHaveLength(1)
    expect(db.tables.payroll_override_audit).toHaveLength(1)
  })

  test('two taps at the same instant: the database key keeps one row and both answer ok; the loser\'s audit row is removed', async () => {
    const db = world()
    const [a, b] = await Promise.all([addExternalPayment(db.client as never, OWNER, input, NOW), addExternalPayment(db.client as never, OWNER, input, NOW)])
    expect(a.ok && b.ok).toBe(true)
    expect(db.tables.external_pay_records).toHaveLength(1)
    expect(db.tables.payroll_override_audit).toHaveLength(1)
  })

  test('a key reused for different money is refused', async () => {
    const db = world()
    await addExternalPayment(db.client as never, OWNER, input, NOW)
    expect(await addExternalPayment(db.client as never, OWNER, { ...input, amount: '500' }, NOW)).toMatchObject({ ok: false, status: 409 })
    expect(db.tables.external_pay_records).toHaveLength(1)
  })

  test('a missing key is refused (the sheet always sends one)', async () => {
    const db = world()
    expect(await addExternalPayment(db.client as never, OWNER, { ...input, idempotencyKey: '' }, NOW)).toMatchObject({ ok: false, status: 400 })
    expect(db.writes).toEqual([])
  })
})

describe('input checks', () => {
  test('amount: positive, two decimals, $ and commas allowed', () => {
    expect(parseExternalPayAmount('463.10')).toBe(46_310)
    expect(parseExternalPayAmount('$1,389.40')).toBe(138_940)
    expect(parseExternalPayAmount(463.1)).toBe(46_310)
    for (const bad of ['0', '-5', '1.234', 'abc', '', null, '1000000']) expect(parseExternalPayAmount(bad)).toBeNull()
  })
  test('paid on: a real day, not before 2000, not after today in the COMPANY time zone', () => {
    const NY = 'America/New_York'
    expect(validPaidOn('2026-12-16', NOW, NY)).toBe('2026-12-16')
    for (const bad of ['2026-12-17', '2026-02-30', '1999-12-31', '12/02/2026', 7]) expect(validPaidOn(bad, NOW, NY)).toBeNull()
    // 10 PM on Dec 16 in New York is already Dec 17 in UTC: the company's day decides, not the server's.
    const lateEvening = new Date('2026-12-17T03:00:00Z')
    expect(validPaidOn('2026-12-17', lateEvening, NY)).toBeNull()
    expect(validPaidOn('2026-12-16', lateEvening, NY)).toBe('2026-12-16')
    expect(validPaidOn('2026-12-17', lateEvening, 'UTC')).toBe('2026-12-17')
    // Both clock changes: the day is still the company's calendar day.
    expect(validPaidOn('2026-03-08', new Date('2026-03-08T12:00:00Z'), NY)).toBe('2026-03-08')
    expect(validPaidOn('2026-11-02', new Date('2026-11-02T04:30:00Z'), NY)).toBeNull() // still Nov 1 in New York
    // A bad stored zone falls back to the app default, never crashes.
    expect(validPaidOn('2026-12-16', NOW, 'Not/AZone')).toBe('2026-12-16')
  })
  test('an audit that cannot be written saves nothing', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const db = world()
    const realFrom = ((db.client as unknown) as Client).from.bind(db.client)
    ;((db.client as unknown) as Client).from = (t: string) => {
      if (t !== 'payroll_override_audit') return realFrom(t)
      const b: Record<string, unknown> = {}
      b.insert = () => b
      b.select = () => b
      b.single = () => Promise.resolve({ data: null, error: { code: '23514', message: 'violates check constraint' } })
      return b
    }
    const r = await addExternalPayment(db.client as never, OWNER, { jobId: JOB, userId: NATHAN, amount: '1', paidOn: '2026-12-02', kind: 'commission', idempotencyKey: 'k' }, NOW)
    expect(r).toMatchObject({ ok: false, status: 409 })
    expect(db.tables.external_pay_records ?? []).toHaveLength(0)
    spy.mockRestore()
  })
})

describe('M1: a job the CRM already paid', () => {
  const lines = { payroll_payout_lines: [{ org_id: ORG, job_id: JOB, net_amount: 463.1 }, { org_id: ORG, job_id: JOB, net_amount: 463.1 }] }
  const input = { jobId: JOB, userId: NATHAN, amount: '463.10', paidOn: '2026-12-02', kind: 'commission', idempotencyKey: 'k-crm' }

  test('the list says what the CRM already paid (0 when nothing)', async () => {
    const paid = await listExternalPayments(world(lines).client as never, OWNER, JOB)
    expect(paid.ok && paid.value.crmPaidCents).toBe(92_620)
    const none = await listExternalPayments(world().client as never, OWNER, JOB)
    expect(none.ok && none.value.crmPaidCents).toBe(0)
  })

  test('commission is refused without the confirm flag (409 crm_already_paid, amount in it), saved with it', async () => {
    const db = world(lines)
    const refused = await addExternalPayment(db.client as never, OWNER, input, NOW)
    expect(refused).toMatchObject({ ok: false, status: 409, code: 'crm_already_paid', crmPaidCents: 92_620 })
    if (!refused.ok) expect(refused.error).toContain('$926.20')
    expect(db.writes).toEqual([])
    expect((await addExternalPayment(db.client as never, OWNER, { ...input, confirmCrmPaid: 'yes' }, NOW)).ok).toBe(false) // only literal true
    const ok = await addExternalPayment(db.client as never, OWNER, { ...input, confirmCrmPaid: true }, NOW)
    expect(ok.ok).toBe(true)
    expect(db.tables.external_pay_records).toHaveLength(1)
    // The override is on record: the audit row says the owner confirmed past the CRM-paid warning, and what the CRM had paid.
    const audit = db.tables.payroll_override_audit as Row[]
    expect(audit).toHaveLength(1)
    expect(audit[0].after_value).toMatchObject({ confirmCrmPaid: true, crm_paid_cents: 92_620 })
  })

  test('no override, no flag: an ordinary add (or a confirm sent where nothing was paid) records no confirmCrmPaid', async () => {
    const db = world()
    expect((await addExternalPayment(db.client as never, OWNER, { ...input, confirmCrmPaid: true }, NOW)).ok).toBe(true)
    const after = (db.tables.payroll_override_audit as Row[])[0].after_value as Row
    expect(after).not.toHaveProperty('confirmCrmPaid')
    expect(after).not.toHaveProperty('crm_paid_cents')
  })

  test('a bonus on a CRM-paid job needs no confirm; a job with no pay lines needs none', async () => {
    expect((await addExternalPayment(world(lines).client as never, OWNER, { ...input, kind: 'bonus' }, NOW)).ok).toBe(true)
    expect((await addExternalPayment(world().client as never, OWNER, input, NOW)).ok).toBe(true)
  })

  test('the check fails closed: a failed pay-line read saves nothing', async () => {
    const db = world(lines)
    const realFrom = ((db.client as unknown) as Client).from.bind(db.client)
    ;((db.client as unknown) as Client).from = (t: string) => (t === 'payroll_payout_lines' ? failing({ code: '57014', message: 'timeout' }) : realFrom(t))
    expect(await addExternalPayment(db.client as never, OWNER, input, NOW)).toMatchObject({ ok: false, status: 503 })
    expect(db.writes).toEqual([])
  })
})

describe('L7: the repeat check fails with a clear message, not a 500 throw', () => {
  test('a failed key lookup answers 503 and saves nothing', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const db = world()
    const realFrom = ((db.client as unknown) as Client).from.bind(db.client)
    ;((db.client as unknown) as Client).from = (t: string) => (t === 'external_pay_records' ? failing({ code: '57014', message: 'timeout' }) : realFrom(t))
    const r = await addExternalPayment(db.client as never, OWNER, { jobId: JOB, userId: NATHAN, amount: '1', paidOn: '2026-12-02', kind: 'commission', idempotencyKey: 'k' }, NOW)
    expect(r).toMatchObject({ ok: false, status: 503 })
    if (!r.ok) expect(r.error).toMatch(/already saved/)
    expect(db.writes).toEqual([])
    spy.mockRestore()
  })
})

describe('M2: unsettle is refused while outside commission is recorded', () => {
  test('live outside commission blocks with the amount; voided or bonus-only does not; a failed read refuses', async () => {
    const blocked = world({ external_pay_records: [pay(), pay({ user_id: EVAN })] })
    const r = await unsettleJob(blocked.client as never, { orgId: ORG, actorUserId: NATHAN, jobId: JOB, reason: 'x' })
    expect(r).toMatchObject({ ok: false, status: 409 })
    if (!r.ok) expect(r.error).toContain('$926.20')
    expect((blocked.tables.production_jobs as Row[])[0].payroll_settled_externally_at).toBeTruthy()
    expect(blocked.tables.payroll_override_audit ?? []).toHaveLength(0)

    const free = world({ external_pay_records: [pay({ voided_at: '2026-12-10T00:00:00Z', voided_by: NATHAN, void_reason: 'x' }), pay({ kind: 'bonus' })] })
    expect(await unsettleJob(free.client as never, { orgId: ORG, actorUserId: NATHAN, jobId: JOB, reason: 'x' })).toEqual({ ok: true })

    const broken = world()
    const realFrom = ((broken.client as unknown) as Client).from.bind(broken.client)
    ;((broken.client as unknown) as Client).from = (t: string) => (t === 'external_pay_records' ? failing({ code: '57014', message: 'timeout' }) : realFrom(t))
    expect(await unsettleJob(broken.client as never, { orgId: ORG, actorUserId: NATHAN, jobId: JOB, reason: 'x' })).toMatchObject({ ok: false, status: 500 })
    expect((broken.tables.production_jobs as Row[])[0].payroll_settled_externally_at).toBeTruthy()
  })
})

describe('L4: a job with outside pay cannot be deleted', () => {
  const del = async (extra: Record<string, Row[]>) => {
    const db = world(extra)
    ;(db.tables.production_jobs as Row[])[0].status = 'on_hold'
    mockRouteDb = db
    const { DELETE } = await import('@/app/api/ops/jobs/[id]/route')
    const res = await DELETE(new Request('http://x', { method: 'DELETE' }), { params: { id: JOB } })
    return { res, body: await res.json(), db }
  }
  afterEach(() => { mockRouteDb = null })

  test('a payment (even a voided one) answers a plain 409 and nothing is deleted', async () => {
    const { res, body, db } = await del({ external_pay_records: [pay({ voided_at: '2026-12-10T00:00:00Z' })] })
    expect(res.status).toBe(409)
    expect(body.error).toMatch(/outside the CRM/)
    expect((db.tables.production_jobs as Row[]).some((j) => j.id === JOB)).toBe(true)
  })

  test('control: with no money records the same job is deleted', async () => {
    const { res, db } = await del({})
    expect(res.status).toBe(200)
    expect((db.tables.production_jobs as Row[]).some((j) => j.id === JOB)).toBe(false)
  })
})

describe('no commission was paid: the owner\'s recorded decision is $0, not unknown', () => {
  const settledAs = (reason: string | null, extra: Record<string, Row[]> = {}) => {
    const db = world(extra)
    ;(db.tables.production_jobs as Row[])[0].settled_externally_reason = reason
    return db
  }
  const commission = async (db: ReturnType<typeof world>) => (await loadJobCommissions(db.client as never, ORG, [JOB], NOW)).get(JOB)

  test.each([
    ['No commission: job lost money', { cents: 0, source: 'paid' }],
    ['No commission - owner decision (Nathan), 2026-11-06', { cents: 0, source: 'paid' }],
    ['no commission was paid on this job', { cents: 0, source: 'paid' }],
    ['No commission recorded yet', { cents: null, source: 'unrecorded' }],
    ['No commission was paid on this job yet, check with Evan', { cents: null, source: 'unrecorded' }],
    ['paid outside CRM before cutover', { cents: null, source: 'unrecorded' }],
    ['Paid by check. No commission left to pay', { cents: null, source: 'unrecorded' }],
    [null, { cents: null, source: 'unrecorded' }],
  ])('reason %p', async (reason, want) => {
    expect(await commission(settledAs(reason))).toEqual(want)
    expect(mockPlan).not.toHaveBeenCalled()
  })

  test('recorded outside commission and CRM pay still win; the words on a job that is not settled mean nothing', async () => {
    expect(await commission(settledAs('No commission: none', { external_pay_records: [pay({ amount: 100 })] }))).toEqual({ cents: 10_000, source: 'paid' })
    expect(await commission(settledAs('No commission: none', { payroll_payout_lines: [{ org_id: ORG, job_id: JOB, net_amount: 200 }] }))).toEqual({ cents: 20_000, source: 'paid' })
    const open = settledAs('No commission: none')
    ;(open.tables.production_jobs as Row[])[0].payroll_settled_externally_at = null
    mockPlan.mockResolvedValue({ jobs: [{ job: { id: JOB }, rows: [{ net_amount: 300 }] }], waiting: [] })
    expect(await commission(open)).toEqual({ cents: 30_000, source: 'planned' })
  })

  test('set, repeat, take back: audited once each, the old reason comes back, the job stays settled', async () => {
    const db = settledAs('paid outside CRM before cutover')
    const job = () => (db.tables.production_jobs as Row[])[0]
    expect(await setNoCommission(db.client as never, OWNER, { jobId: JOB, noCommission: true })).toEqual({ ok: true, value: { settledReason: 'No commission was paid on this job', noCommission: true } })
    expect(await commission(db)).toEqual({ cents: 0, source: 'paid' })
    expect(db.writes.map((w) => w.table)).toEqual(['payroll_override_audit', 'production_jobs'])
    expect((db.tables.payroll_override_audit as Row[])[0]).toMatchObject({ org_id: ORG, override_type: 'settle_externally', job_id: JOB, actor_user_id: NATHAN, before_value: { settled_externally_reason: 'paid outside CRM before cutover' } })
    expect((await setNoCommission(db.client as never, OWNER, { jobId: JOB, noCommission: true })).ok).toBe(true)
    expect(db.writes).toHaveLength(2)
    expect(await listExternalPayments(db.client as never, OWNER, JOB)).toMatchObject({ ok: true, value: { noCommission: true } })
    expect((await setNoCommission(db.client as never, OWNER, { jobId: JOB, noCommission: false })).ok).toBe(true)
    expect(job()).toMatchObject({ settled_externally_reason: 'paid outside CRM before cutover', payroll_settled_externally_at: '2026-12-03T00:40:10Z' })
    expect(await commission(db)).toEqual({ cents: null, source: 'unrecorded' })
    expect(db.tables.payroll_override_audit).toHaveLength(2)
  })

  test('once commission is on the job the card stops saying none was paid; voiding it brings the decision back', async () => {
    const said = 'No commission was paid on this job'
    const db = settledAs(said)
    const card = async () => { const r = await listExternalPayments(db.client as never, OWNER, JOB); return r.ok ? [r.value.settledReason, r.value.noCommission] : r }
    expect(await card()).toEqual([said, true])
    const add = await addExternalPayment(db.client as never, OWNER, { jobId: JOB, userId: EVAN, amount: '50', paidOn: '2026-12-02', kind: 'commission', idempotencyKey: 'late' }, NOW)
    expect(add.ok).toBe(true)
    expect(await card()).toEqual([null, false])
    if (add.ok) await voidExternalPayment(db.client as never, OWNER, { recordId: add.value.record.id, jobId: JOB, reason: 'wrong job' })
    expect(await card()).toEqual([said, true])
  })

  test('refused and nothing written: not an owner, another company, not settled, commission recorded, the CRM paid it', async () => {
    const plain = { ...OWNER, is_super_admin: false }
    const cases: Array<[ReturnType<typeof world>, typeof OWNER, string, number]> = [
      [settledAs(null), plain, JOB, 403],
      [settledAs(null), OWNER, JOB_OTHER_ORG, 404],
      [settledAs(null, { external_pay_records: [pay()] }), OWNER, JOB, 409],
      [settledAs(null, { payroll_payout_lines: [{ org_id: ORG, job_id: JOB, net_amount: 200 }] }), OWNER, JOB, 409],
    ]
    const open = settledAs(null)
    ;(open.tables.production_jobs as Row[])[0].payroll_settled_externally_at = null
    cases.push([open, OWNER, JOB, 409])
    for (const [db, actor, jobId, status] of cases) {
      expect(await setNoCommission(db.client as never, actor as never, { jobId, noCommission: true })).toMatchObject({ ok: false, status })
      expect(db.writes).toEqual([])
    }
    // A voided payment is not a recorded one.
    expect((await setNoCommission(settledAs(null, { external_pay_records: [pay({ voided_at: '2026-12-10T00:00:00Z' })] }).client as never, OWNER, { jobId: JOB, noCommission: true })).ok).toBe(true)
  })
})
