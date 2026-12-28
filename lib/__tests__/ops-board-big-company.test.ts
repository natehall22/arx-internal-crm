/** @jest-environment node */
/** A company past the database's 1,000-row stop: every job, price, payment and "still to bill" is whole, and no request carries a long list. */
import { boardTables, fakeDb, ORGS, PEOPLE, type Tables } from '@/lib/test-helpers/ops-board-company'
import { loadPayPlanGaps } from '@/lib/comp-plan-defaults-db'
import { loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { loadOpsBoardJobs } from '@/lib/ops-board-load'
import { loadProducerCommissionOverrides } from '@/lib/payroll-export'

let mockTables: Tables = {}
const requests: Array<[string, number]> = []
const mockDb = fakeDb(() => mockTables, (table, longest) => requests.push([table, longest]))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb }))

const ORG = ORGS.grounds
const N = 2300
const id = (kind: string, i: number) => `bbbb${kind}-0000-4000-9000-${String(i).padStart(12, '0')}`

/** 2,300 finished jobs: job i was sold by person 8, paid i cents, sent to payroll, has a named quote of 10 + i squares. */
function big(): Tables {
  const t = boardTables()
  const base = t.production_jobs.find((j) => j.org_id === ORG)!
  const all = Array.from({ length: N }, (_, i) => i)
  t.production_jobs = all.map((i) => ({ ...base, id: id('1a06', i), job_number: `J-${i}`, status: 'complete', project_id: null, property_id: null, accepted_proposal_id: id('1a07', i), linked_proposal_id: null, payroll_sent_at: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z`, sale_date: '2026-11-01', salesperson_id: i === N - 1 ? PEOPLE['closer, own records'](ORG).id : base.salesperson_id, scheduled_date: '2026-11-02', category: null, billing_mode: 'fixed', payroll_settled_externally_at: null }))
  t.proposals = all.map((i) => ({ id: id('1a07', i), org_id: ORG, project_id: null, accepted_at: '2026-10-01T00:00:00Z', sold_squares: 10 + i, measured_squares: null, sold_waste_percent: null }))
  t.proposal_line_items = all.map((i) => ({ id: id('1b07', i), org_id: ORG, proposal_id: id('1a07', i), category: null, name: 'Install', description: `${i + 5} sq + 9% waste`, unit: 'square', quantity: 1, is_adder: false, sort_order: 0 }))
  t.job_payments = all.map((i) => ({ id: id('1a0b', i), job_id: id('1a06', i), amount_cents: i, funding_status: 'funded', paid_at: '2026-11-03T00:00:00Z', created_at: '2026-11-03T00:00:00Z' }))
  for (const k of ['work_orders', 'order_form_contracts', 'job_invoices', 'lot_work_lines', 'time_entries', 'billed_time_days', 'opportunities', 'deal_commission_roles', 'payroll_job_snapshots', 'user_comp_plans']) t[k] = []
  return t
}

const owner = PEOPLE.owner(ORG) as never
const access = { permissions: { fullAccess: true, permissionNames: new Set<string>() }, canViewJobFinancials: true }

beforeEach(() => { mockTables = big(); requests.length = 0 })

test('every job has its own payment, payroll date and squares, and no request names more than 200 ids', async () => {
  const { jobs, loadFailed, paymentsFailed } = await loadOpsBoardJobs(mockDb, owner, access, { catchUp: false, order: 'newest' })
  expect([jobs.length, loadFailed, paymentsFailed]).toEqual([N, false, false])
  const by = new Map(jobs.map((j) => [j.id, j as unknown as Record<string, unknown>]))
  for (let i = 0; i < N; i++) expect(by.get(id('1a06', i))).toMatchObject({ collected_cents: i, sold_squares: 10 + i, measured_squares: i + 5, payroll_sent_at: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z` })
  expect(Math.max(...requests.map(([, n]) => n))).toBe(200)
})

test('a failed payments read leaves the figures off instead of sending zero', async () => {
  const broken = { ...mockDb, from: (t: string) => (t === 'job_payments' ? { select: () => { throw new Error('down') } } : mockDb.from(t)) }
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  const { jobs, paymentsFailed } = await loadOpsBoardJobs(mockDb, owner, access, { db: broken as never, catchUp: false, order: 'newest', only: { id: id('1a06', 3) } })
  expect(paymentsFailed).toBe(true)
  expect(jobs[0]).not.toHaveProperty('collected_cents')
  expect(jobs[0]).not.toHaveProperty('last_payment_at')
  jest.restoreAllMocks()
})

test('unbilled time past the first 1,000 clock entries still holds an hourly job', async () => {
  const [a, b] = [id('1a06', 0), id('1a06', 1)]
  for (const j of mockTables.production_jobs.slice(0, 2)) j.billing_mode = 'time_materials'
  const entry = (n: number, job: string, day: string) => ({ id: id('1c0a', n), org_id: ORG, production_job_id: job, started_at: `${day}T15:00:00Z`, kind: 'work', removed_at: null })
  mockTables.time_entries = [...Array.from({ length: 1400 }, (_, n) => entry(n, a, '2026-11-05')), entry(1400, b, '2026-11-06')]
  mockTables.billed_time_days = [{ id: id('1d0a', 0), production_job_id: a, work_date: '2026-11-05', status: 'approved' }]
  const facts = await loadJobInvoiceFacts(mockDb, [a, b])
  expect([facts.get(a)?.pending, facts.get(b)?.pending]).toEqual([false, true])
})

test('unbilled lot work past the first 1,000 lines still holds a lot', async () => {
  const lot = mockTables.production_jobs[0]
  lot.property_id = mockTables.properties.find((p) => p.org_id === ORG && p.community)!.id
  mockTables.lot_work_lines = Array.from({ length: 1201 }, (_, n) => ({ id: id('1e0a', n), org_id: ORG, job_id: lot.id, invoice_id: n < 1200 ? id('1f0a', 0) : null, removed_at: null }))
  expect((await loadJobInvoiceFacts(mockDb, [lot.id])).get(lot.id)?.pending).toBe(true)
})

test('pay plans: the seller on job 2,300 and every waiting job are named, with every per-job override read', async () => {
  const now = new Date('2026-12-28T16:00:00Z')
  const seller = PEOPLE['closer, own records'](ORG)
  mockTables.users = mockTables.users.map((u) => (u.id === seller.id ? { ...u, role: 'office_helper' } : u)) // only counts because a job credits them
  const gaps = await loadPayPlanGaps(mockDb, ORG, now)
  expect(gaps.flatMap((g) => g.people.map((p) => p.id))).toContain(seller.id)

  mockTables.user_comp_plans = [{ id: 'x', org_id: ORG, user_id: mockTables.production_jobs[0].salesperson_id, effective_from: '2026-12-01', effective_to: null, comp_plans: { id: 'p' } }]
  const waiting = (await loadPayPlanGaps(mockDb, ORG, now)).filter((g) => g.kind === 'sale_date').flatMap((g) => g.people)
  expect(waiting.map((p) => p.detail!.split('; ').length)).toEqual([N - 1])

  mockTables.deal_commission_roles = mockTables.production_jobs.map((j, i) => ({ id: id('1a0c', i), org_id: ORG, job_id: j.id, user_id: seller.id, role: 'closer', override_amount: i, override_percent: null }))
  const overrides = await loadProducerCommissionOverrides(mockDb, ORG, mockTables.production_jobs.map((j) => j.id))
  expect(overrides.size).toBe(N)
  expect(Math.max(...requests.map(([, n]) => n))).toBe(200)
})
