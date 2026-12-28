/** @jest-environment node */
/** A paid, completed job moves to Collected on the server: from the payment writer and from a job becoming Complete. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { FAKE_PAYMENT_RPC } from '@/lib/test-helpers/fake-payment-rpc'

jest.mock('@/lib/job-payment-email', () => ({ notifyAdminOpsOfJobPayment: jest.fn(async () => undefined) }))
jest.mock('@/lib/payment-receipt', () => ({ sendPaymentReceipt: jest.fn(async () => undefined) }))
jest.mock('@/lib/company-links', () => ({ orgAppUrl: async () => 'https://acme.crm.test', tryOrgAppUrl: async () => 'https://acme.crm.test' }))
let mockDb: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'u-office' }, profile: { id: 'u-office', org_id: 'org-a', role: 'admin' } }) }))
jest.mock('@/lib/category-scope', () => ({ jobHiddenFrom: async () => false }))
jest.mock('@/lib/ops-access', () => ({
  resolveOpsAccess: async () => ({ canEditJobs: true, canViewJobFinancials: true }),
  resolveJobMoneyGates: async () => ({}),
  redactProductionJobFinancialSummaryFields: (job: unknown) => job,
}))

import { collectIfPaid } from '@/lib/job-collect'
import { recordJobPayment } from '@/lib/job-payment-record'
import { undoJobPayment } from '@/lib/job-payment-undo'
import { PATCH } from '@/app/api/ops/jobs/[id]/route'

type Row = Record<string, unknown>
const ORG = 'org-a'

function world(job: Row = {}, extra: Record<string, Row[]> = {}) {
  mockDb = createFakeDb(
    {
      orgs: [{ id: ORG, name: 'Acme', timezone: 'America/Chicago', settings: {} }],
      production_jobs: [{ id: 'job1', org_id: ORG, project_id: 'pr1', job_number: '26-1', customer_id: 'c1', address_text: '1 Oak', sale_amount: 100, status: 'complete', billing_mode: 'fixed', ...job }],
      projects: [{ id: 'pr1', org_id: ORG, status: 'complete' }],
      job_invoices: [],
      job_payments: [],
      invoice_payments: [],
      integration_outbox: [],
      payroll_job_snapshots: [],
      payroll_periods: [],
      production_job_changes: [],
      ...extra,
    },
    { rpc: FAKE_PAYMENT_RPC, relations: { job_invoices: { production_jobs: { table: 'production_jobs', fk: 'job_id' } }, job_payments: { production_jobs: { table: 'production_jobs', fk: 'job_id' } } } }
  )
  return mockDb
}
const job = () => (mockDb.tables.production_jobs as Row[])[0]
const history = () => mockDb.tables.production_job_changes as Row[]
const pay = (amountCents: number, more: Partial<Parameters<typeof recordJobPayment>[1]> = {}) =>
  recordJobPayment(mockDb.client as never, { orgId: ORG, jobId: 'job1', paidAt: '2026-12-27', amountCents, paymentType: 'final', method: 'check', payer: 'homeowner', createdBy: 'u-office', ...more })
const patch = (status: string, more: Row = {}) => PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ status, ...more }) }), { params: { id: 'job1' } })
const change = (old: string, next: string, at: string) => ({ id: at, org_id: ORG, job_id: 'job1', source: 'status', changed_at: at, changed_by: 'u-office', changes: [{ field: 'status', label: 'Status', old, new: next }] })

test('the payment that covers a complete job collects it, with the history line and the project status; a repeat changes nothing', async () => {
  world()
  expect(await pay(10000, { idempotencyKey: 'pi_1' })).toMatchObject({ ok: true })
  expect(job().status).toBe('collected')
  expect((mockDb.tables.projects as Row[])[0].status).toBe('collected')
  expect(history()).toHaveLength(1)
  expect(history()[0]).toMatchObject({ job_id: 'job1', changed_by: 'u-office', source: 'status', changes: [{ field: 'status', old: 'Complete', new: 'Collected' }] })
  expect(await pay(10000, { idempotencyKey: 'pi_1' })).toMatchObject({ ok: true, duplicate: true })
  expect(await collectIfPaid(mockDb.client as never, ORG, 'job1', null)).toBe(false)
  expect(history()).toHaveLength(1)
})

test('a webhook payment (nobody signed in) says why on the history line', async () => {
  world()
  await pay(10000, { createdBy: null })
  expect(history()[0]).toMatchObject({ changed_by: null, note: 'Paid in full' })
})

test('short, not complete, cancelled, or another company’s job: nothing moves', async () => {
  world()
  await pay(5000)
  expect(job().status).toBe('complete')
  for (const status of ['scheduled', 'on_hold', 'cancelled']) {
    world({ status })
    await pay(10000)
    expect(job().status).toBe(status)
  }
  world({}, { job_payments: [{ id: 'p', job_id: 'job1', amount_cents: 10000 }] })
  expect(await collectIfPaid(mockDb.client as never, 'org-b', 'job1', null)).toBe(false)
  expect(job().status).toBe('complete')
})

test('a job someone moved back from Collected stays there when more money is written', async () => {
  world({}, { production_job_changes: [change('Complete', 'Collected', '2026-12-01T00:00:00Z'), change('Collected', 'Complete', '2026-12-02T00:00:00Z')] })
  await pay(10000)
  expect(job().status).toBe('complete')
})

test('a job Undo payment sent back is collected again once it is paid again', async () => {
  world()
  await pay(10000)
  const first = (mockDb.tables.job_payments as Row[])[0]
  await undoJobPayment(mockDb.client as never, { orgId: ORG, jobId: 'job1', paymentId: String(first.id), reason: 'Bounced', actor: { id: 'u-owner', isOwner: true } })
  expect(job().status).toBe('complete')
  await pay(10000)
  expect(job().status).toBe('collected')
})

test('a failure in the status step does not fail the payment', async () => {
  world()
  const client = mockDb.client as unknown as { from: (t: string) => unknown }
  const real = client.from.bind(client)
  const spy = jest.spyOn(client, 'from').mockImplementation((table: string) => {
    if (table === 'production_job_changes') throw new Error('down')
    return real(table)
  })
  const quiet = jest.spyOn(console, 'error').mockImplementation(() => {})
  expect(await pay(10000)).toMatchObject({ ok: true })
  expect(job().status).toBe('complete')
  spy.mockRestore()
  quiet.mockRestore()
})

test('marking an already-paid job Complete collects it; both steps are in the history', async () => {
  world({ status: 'in_progress' }, { job_payments: [{ id: 'p', job_id: 'job1', amount_cents: 10000, paid_at: '2026-12-01' }] })
  const res = await patch('complete')
  expect((await res.json()).job.status).toBe('collected')
  expect(job().status).toBe('collected')
  expect(history().map((h) => (h.changes as Array<{ new: string }>)[0].new)).toEqual(['Complete', 'Collected'])
})

test('setting a collected job back to Complete by hand leaves it Complete', async () => {
  world({ status: 'collected' }, { job_payments: [{ id: 'p', job_id: 'job1', amount_cents: 10000, paid_at: '2026-12-01' }] })
  const res = await patch('complete', { reopen: true })
  expect((await res.json()).job.status).toBe('complete')
  expect(job().status).toBe('complete')
})

test('a second "Complete" (double tap, stale page) never takes a job out of Collected', async () => {
  world({ status: 'in_progress' }, { job_payments: [{ id: 'p', job_id: 'job1', amount_cents: 10000, paid_at: '2026-12-01' }] })
  await patch('complete')
  expect(job().status).toBe('collected')
  expect((await patch('complete')).status).toBe(409)
  expect(job().status).toBe('collected')
  expect(history()).toHaveLength(2)
})

test('a job collected between the read and the write stays collected', async () => {
  world({ status: 'in_progress' })
  const client = mockDb.client as unknown as { from: (t: string) => unknown }
  const real = client.from.bind(client)
  let reads = 0
  const spy = jest.spyOn(client, 'from').mockImplementation((table: string) => {
    if (table === 'production_jobs' && ++reads === 3) job().status = 'collected'
    return real(table)
  })
  expect((await patch('complete')).status).toBe(409)
  spy.mockRestore()
  expect(job().status).toBe('collected')
})

test('an Undo landing at the same instant: the job is put back, and no history line reads as a person reopening it', async () => {
  world({}, { job_payments: [{ id: 'p', job_id: 'job1', amount_cents: 10000, paid_at: '2026-12-01' }] })
  const client = mockDb.client as unknown as { from: (t: string) => unknown }
  const real = client.from.bind(client)
  // The reversal is written just before the job moves.
  const spy = jest.spyOn(client, 'from').mockImplementation((table: string) => {
    if (table === 'production_job_changes') (mockDb.tables.job_payments as Row[]).push({ id: 'u', job_id: 'job1', amount_cents: -10000, paid_at: '2026-12-27' })
    return real(table)
  })
  expect(await collectIfPaid(mockDb.client as never, ORG, 'job1', 'u-office')).toBe(false)
  spy.mockRestore()
  expect(job().status).toBe('complete')
  expect(history()).toEqual([])
})

test('a second paid check that cannot be read leaves the job collected, with its history line', async () => {
  world({}, { job_payments: [{ id: 'p', job_id: 'job1', amount_cents: 10000, paid_at: '2026-12-01' }] })
  const client = mockDb.client as unknown as { from: (t: string) => unknown }
  const real = client.from.bind(client)
  let moved = false
  const spy = jest.spyOn(client, 'from').mockImplementation((table: string) => {
    if (table === 'job_payments' && moved) throw new Error('down')
    if (table === 'production_jobs' && job().status === 'collected') moved = true
    return real(table)
  })
  const quiet = jest.spyOn(console, 'error').mockImplementation(() => {})
  expect(await collectIfPaid(mockDb.client as never, ORG, 'job1', 'u-office')).toBe(true)
  spy.mockRestore()
  quiet.mockRestore()
  expect(moved).toBe(true)
  expect(job().status).toBe('collected')
  expect(history()).toHaveLength(1)
})
