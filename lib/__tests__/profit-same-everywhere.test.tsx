/**
 * The same jobs through every place that shows profit: reports, the job board line, the profit tracker, the job page and the
 * dashboard cards. Fixed price, billed by the hour with and without a signed price, a lot with extras, no costs, lender fee only,
 * costs with no price, cancelled: one answer each. Commission is $0 here, so "before" and "after commission" are the same number.
 * @jest-environment jsdom
 */
import '@/lib/test-helpers/jsdom-text-encoder'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'

const ORG = 'o1'
let mockDb: any
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/ops', useSearchParams: () => new URLSearchParams(), notFound: jest.fn(), redirect: jest.fn((to: string) => { throw new Error(`redirect ${to}`) }),
}))
jest.mock('next/server', () => ({ NextResponse: { json: (body: unknown, init?: { status?: number }) => ({ ok: (init?.status ?? 200) < 400, status: init?.status ?? 200, json: async () => body }) } }))
jest.mock('@/lib/auth', () => ({ requireAuth: async () => ({ profile: { id: 'u1', org_id: 'o1', role: 'admin' } }), requireAuthApi: async () => ({ profile: { id: 'u1', org_id: 'o1', role: 'admin' } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb }))
jest.mock('@/lib/financials-access', () => ({ ...jest.requireActual('@/lib/financials-access'), canSeeFinancials: async () => true }))
const mockPerms: { current: unknown } = { current: null }
jest.mock('@/lib/effective-permissions', () => {
  const real = jest.requireActual('@/lib/effective-permissions')
  return { ...real, resolveEffectivePermissionNames: async (...a: unknown[]) => mockPerms.current ?? real.resolveEffectivePermissionNames(...a) }
})
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), jobHiddenFrom: async () => false }))
jest.mock('@/lib/cron-orgs', () => ({ ...jest.requireActual('@/lib/cron-orgs'), loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/job-commission-actual', () => ({
  ...jest.requireActual('@/lib/job-commission-actual-shared'), CommissionUnavailableError: class extends Error {},
  loadJobCommissions: async (_a: unknown, _o: string, ids: string[]) => new Map(ids.map((id) => [id, { cents: (globalThis as any).__commissionCents ?? 0, source: 'estimate' }])),
}))
jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/admin/SettingsBackLink', () => ({ __esModule: true, default: () => null }))
const mockTracker = jest.fn()
jest.mock('@/components/admin/JobProfitTable', () => ({ __esModule: true, default: (p: unknown) => { mockTracker(p); return null } }))
jest.mock('@/components/ops/JobMaterialsCard', () => {
  const React = jest.requireActual('react')
  // The real card's one job here: hand the page the ledger's summary.
  function MaterialsStub({ jobId, onLedgerChange }: { jobId: string; onLedgerChange?: (s: unknown) => void }) {
    React.useEffect(() => { onLedgerChange?.((globalThis as any).__ledger.get(jobId).summary) }, []) // eslint-disable-line react-hooks/exhaustive-deps
    return null
  }
  return { __esModule: true, default: MaterialsStub }
})

import TrackerPage from '@/app/admin/job-profit-tracker/page'
import { GET as commissionGet } from '@/app/api/ops/jobs/[id]/commission/route'
import OpsClient from '@/app/ops/OpsClient'
import JobDetailClient from '@/app/ops/jobs/[id]/JobDetailClient'
import { HARNESS_JOB_0037, HARNESS_OPS_JOBS } from '@/e2e/fixtures'
import { dashboardCardByKey } from '@/lib/dashboard-cards'
import { dashboardWindow } from '@/lib/dashboard-cards-server'
import { loadRoleCard } from '@/lib/dashboard-role-loaders'
import { loadJobCostLedger } from '@/lib/job-cost-ledger'
import { loadJobLaborView } from '@/lib/job-labor-db'
import { collectionInvoiceFields, jobRevenueDollars, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { parseSpec } from '@/lib/reporting/report-spec'
import { runReport, type ReportContext } from '@/lib/reporting/run'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { formatMoney } from '@/lib/format'
import { buildScorecardPayload } from '@/lib/goals-scorecard'
import { summarizeJobEconomics } from '@/lib/goals-job-economics'
import { jobCollections, jobsPaidInFull, loadClosedShort, loadNotCollectedCents } from '@/lib/job-collection-db'
import CompleteJobModal from '@/components/ops/CompleteJobModal'
import { computeProfitTotals, visibleProfitRows, type ProfitRow } from '@/lib/job-profit-tiles'

type Case = { id: string; status: 'in_progress' | 'complete' | 'cancelled'; sale: number | null; cost: number; fee?: number; hourly?: boolean; lot?: boolean; billed?: number; draft?: boolean; want: number | string }
const CASES: Case[] = [
  { id: 'fixed', status: 'complete', sale: 10000, cost: 6000, fee: 500, want: 3500 },
  { id: 'fixed-running', status: 'in_progress', sale: 8000, cost: 1000, want: 7000 },
  // Signed $5,000, billed $1,500 so far, $1,000 spent: $500 everywhere.
  { id: 'hourly-priced', status: 'in_progress', sale: 5000, cost: 1000, hourly: true, billed: 1500, want: 500 },
  { id: 'hourly', status: 'complete', sale: null, cost: 2000, hourly: true, billed: 3000, want: 1000 },
  { id: 'hourly-unbilled', status: 'in_progress', sale: null, cost: 2266, hourly: true, billed: 9000, draft: true, want: 'No price yet' },
  { id: 'lot-extras', status: 'complete', sale: 1000, cost: 600, lot: true, billed: 250, want: 650 },
  { id: 'no-costs', status: 'complete', sale: 4000, cost: 0, want: 'Costs not entered' },
  { id: 'fee-only', status: 'in_progress', sale: 20000, cost: 0, fee: 2000, want: 'Costs not entered' },
  { id: 'cancelled', status: 'cancelled', sale: 9000, cost: 44, want: 'Cancelled' },
]
const NOW = new Date('2026-12-22T15:00:00Z')
const DONE = '2026-12-10T15:00:00Z'
const seed = () => ({
  production_jobs: CASES.map((c) => ({ id: c.id, org_id: ORG, job_number: c.id, status: c.status, sale_amount: c.sale, dealer_fee_amount: c.fee ?? 0, billing_mode: c.hourly ? 'time_materials' : null, property_id: c.lot ? 'p1' : null, sale_date: '2026-12-01', completed_at: c.status === 'complete' ? DONE : null, updated_at: DONE, customer: { name: c.id } })),
  rpt_jobs: CASES.map((c) => ({ org_id: ORG, job_id: c.id, job_number: c.id, customer: c.id, status: c.status, sale_date: '2026-12-01', completed_at: c.status === 'complete' ? DONE : null, sale_amount: c.status === 'cancelled' ? 0 : c.sale ?? 0, dealer_fee: c.fee ?? 0, cost_total: c.cost + (c.fee ?? 0), profit_before_commission: 987654 })),
  job_cost_lines: CASES.filter((c) => c.cost).map((c) => ({ id: `l-${c.id}`, org_id: ORG, job_id: c.id, amount: c.cost, cost_type: 'material', description: 'Materials', status: 'active', deleted_at: null, approved: true })),
  job_invoices: CASES.filter((c) => c.billed).map((c) => ({ id: `i-${c.id}`, job_id: c.id, status: c.draft ? 'draft' : 'sent', total_cents: c.billed! * 100 + 700, tax_cents: 700 })),
  lot_work_lines: [{ id: 'w1', org_id: ORG, job_id: 'lot-extras', invoice_id: 'i-lot-extras', removed_at: null }],
  properties: [{ id: 'p1', org_id: ORG, community: 'Oak Ridge' }],
})
const ctx: ReportContext = { orgId: ORG, userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null }
const report = async (spec: Record<string, unknown>) => {
  const p = parseSpec({ dataset: 'jobs', date: { preset: 'all' }, ...spec })
  if (!p.ok) throw new Error(p.error)
  return runReport(mockDb, ctx, p.spec)
}
const dollars = (n: number) => `$${n.toLocaleString('en-US')}`

beforeAll(async () => {
  mockDb = createFakeDb(seed()).client
  ;(globalThis as any).__ledger = await loadJobCostLedger(mockDb, ORG, CASES.map((c) => c.id))
  global.fetch = jest.fn(async (url: string) => {
    const m = /\/api\/ops\/jobs\/([^/]+)\/commission/.exec(String(url))
    return m ? commissionGet({} as never, { params: { id: m[1] } }) : { ok: false, json: async () => ({ error: 'not here' }) }
  }) as never
})
afterEach(cleanup)

it('reports', async () => {
  const r = await report({ mode: 'rows' })
  const got = Object.fromEntries(r.rows.map((x) => [x.job_id, x.profit_before_commission ?? x.profit_so_far ?? x.cost_state]))
  expect(got).toEqual(Object.fromEntries(CASES.map((c) => [c.id, c.want])))
  for (const c of CASES) expect({ id: c.id, soFar: r.rows.find((x) => x.job_id === c.id)!.profit_so_far !== null }).toEqual({ id: c.id, soFar: typeof c.want === 'number' && c.status === 'in_progress' })
})

it('the tracker page offers a file only with reports:export', async () => {
  mockTracker.mockClear()
  render(await TrackerPage({ searchParams: {} }))
  expect(mockTracker.mock.calls[0][0].canExport).toBe(true) // the admin role holds reports:export
  mockPerms.current = { permissionNames: new Set(['reports:financials']), fullAccess: false }
  try {
    mockTracker.mockClear()
    render(await TrackerPage({ searchParams: {} }))
    expect(mockTracker.mock.calls[0][0].canExport).toBe(false)
  } finally {
    mockPerms.current = null
  }
})

it('profit tracker', async () => {
  render(await TrackerPage({ searchParams: {} }))
  const rows = mockTracker.mock.calls[0][0].rows as Array<{ id: string; grossProfit: number | null; costState: string }>
  const word: Record<string, string> = { no_price: 'No price yet', no_costs: 'Costs not entered', cancelled: 'Cancelled' }
  expect(Object.fromEntries(rows.map((r) => [r.id, r.grossProfit ?? word[r.costState]]))).toEqual(Object.fromEntries(CASES.map((c) => [c.id, c.want])))
})

/** The tracker's two profits, each against what it already was: Reports before commission, the old Gross profit after it. */
it('profit tracker: before commission = Reports for the same jobs; after commission = that less commission', async () => {
  ;(globalThis as any).__commissionCents = 10000
  try {
    mockTracker.mockClear()
    render(await TrackerPage({ searchParams: {} }))
    const rows = mockTracker.mock.calls[0][0].rows as ProfitRow[]
    const r = await report({ mode: 'rows', filters: [{ column: 'status', op: 'neq', value: 'cancelled' }] })
    const reports = Object.fromEntries(r.rows.map((x) => [x.job_id, x.profit_before_commission ?? x.profit_so_far ?? null]))
    const listed = visibleProfitRows(rows, {}, '')
    expect(Object.fromEntries(listed.map((x) => [x.id, x.profitBeforeCommission]))).toEqual(reports)
    const totals = computeProfitTotals(listed)
    const sum = await report({ mode: 'summary', groupBy: 'customer', metric: { kind: 'sum', column: 'profit_before_commission' }, alsoSum: ['profit_so_far'], filters: [{ column: 'status', op: 'neq', value: 'cancelled' }] })
    expect(totals.before).toBeCloseTo(sum.rows.reduce((t, x) => t + Number(x.value ?? 0) + Number(x.sum_profit_so_far ?? 0), 0), 2)
    expect(totals.gross).toBeCloseTo(totals.before - 100 * totals.beforeJobs, 2)
    for (const x of listed) expect(x.grossProfit).toBe(x.profitBeforeCommission == null ? null : x.profitBeforeCommission - 100)
  } finally {
    ;(globalThis as any).__commissionCents = 0
  }
})

it.each(CASES.filter((c) => c.status !== 'cancelled').map((c) => [c.id, c] as const))('job board: %s', async (id, c) => {
  const facts = await loadJobInvoiceFacts(mockDb, [id])
  const job = { ...HARNESS_OPS_JOBS[0], id, status: c.status, sale_amount: c.sale, dealer_fee_amount: c.fee ?? 0, job_price: jobRevenueDollars(c.sale, facts.get(id)), tm_invoiced_cents: collectionInvoiceFields(facts.get(id)).timeAndMaterialsInvoicedCents, job_costs: (globalThis as any).__ledger.get(id).summary, development: null, catch_up: null }
  const { container } = render(<OpsClient initialJobs={[job] as never} orgId={ORG} canViewProfitability canViewCompanyTotals timeZone="America/New_York" />)
  const line = container.querySelector('[data-testid="money-line"]')!.textContent!
  const text = typeof c.want === 'number' ? `${c.status === 'complete' ? 'Profit, finished' : 'Profit so far'} ${dollars(c.want)}` : c.want === 'No price yet' ? 'Costs but no price yet 1 ' : 'Costs not entered 1 '
  expect(line).toContain(text)
  if (typeof c.want !== 'number') expect(line).not.toMatch(/Profit/)
})

it.each(CASES.map((c) => [c.id, c] as const))('job page: %s', async (id, c) => {
  const props = { paymentMethod: 'cash', userRole: 'admin', canViewReportFinancials: true, canViewProfitability: true, canDeleteProductionJob: false, canCancelJob: true, canViewJobBilling: true, canEditPayrollAttribution: false, canEditFinancialSource: false, isSuperAdmin: false, financialSourceProposalOptions: [], changeOrdersSection: null }
  const job = { ...HARNESS_JOB_0037, id, status: c.status, sale_amount: c.sale, dealer_fee_amount: c.fee ?? 0 }
  const { container } = render(<JobDetailClient canEditJobs initialTab="money" initialJob={job as never} {...(props as any)} />)
  await act(async () => {})
  const label = c.status === 'in_progress' && typeof c.want === 'number' ? 'Profit so far' : 'Profit'
  const value = () => Array.from(container.querySelectorAll('span')).find((s) => s.textContent === label && s.nextElementSibling)?.nextElementSibling?.textContent
  await waitFor(() => expect(value()).toBe(typeof c.want === 'number' ? `${dollars(c.want)}.00` : c.want))
})

const role = (over: Record<string, unknown> = {}) => ({
  admin: mockDb, orgId: ORG, profile: { id: 'u1', org_id: ORG, role: 'admin' }, viewer: { userId: 'u1', audiences: new Set(['owner']), financials: true, ledSubIds: null }, features: { timeTracking: false }, win: dashboardWindow(NOW, 'America/New_York'), now: NOW,
  visitsToday: async () => [], plans: async () => ({ ready: true, plans: [] }), unpaid: async () => null, runSpec: (s: never) => runReport(mockDb, ctx, s), runWeek: (s: never) => runReport(mockDb, ctx, s), runMonth: (s: never) => runReport(mockDb, ctx, s), reportCtx: async () => ctx, lastWeekSoFar: () => ({ start: '', end: '' }), ...over,
}) as never

it('dashboard: Profit and margin = the finished jobs, and says what it leaves out', async () => {
  const card = (await loadRoleCard(role(), dashboardCardByKey('profit-month')!, null)) as any
  const finished = CASES.filter((c) => c.status === 'complete' && typeof c.want === 'number').reduce((t, c) => t + (c.want as number), 0)
  expect(card.value).toBe(finished)
  expect(card.sub).toContain('3 jobs finished this month')
  expect(card.sub).toContain('1 with no costs entered left out')
  // A finished job with costs and no price is counted too.
  mockDb = createFakeDb({ ...seed(), rpt_jobs: seed().rpt_jobs.map((r) => (r.job_id === 'hourly-unbilled' ? { ...r, status: 'complete', completed_at: DONE } : r)) }).client
  expect(((await loadRoleCard(role(), dashboardCardByKey('profit-month')!, null)) as any).sub).toContain('1 with costs but no price left out')
  mockDb = createFakeDb(seed()).client
})

it('dashboard: jobs in progress use the same price for their margin', async () => {
  const card = (await loadRoleCard(role(), dashboardCardByKey('projects-cost-vs-estimate')!, null)) as any
  const margin = Object.fromEntries(card.rows.map((r: any) => [r.id, r.values[4]]))
  expect(margin).toEqual({ 'fixed-running': 88, 'hourly-priced': 33, 'hourly-unbilled': null, 'fee-only': null })
})

it('the board page and its refresh both send that price', () => {
  const read = (f: string) => jest.requireActual('fs').readFileSync(jest.requireActual('path').join(process.cwd(), f), 'utf8')
  expect(read('lib/ops-board-load.ts')).toMatch(/job_price: jobRevenueDollars\(/)
  for (const f of ['app/ops/page.tsx', 'app/api/ops/jobs/route.ts']) expect(read(f)).toMatch(/loadOpsBoardJobs\(/)
})

/** A job an owner closed with money still owed (2026-12-28): the money given up is a loss everywhere, and nothing else moves. */
describe('closed short: sold $7,700, collected $7,000, costs $7,384.37', () => {
  type Short = { id: string; status: 'collected' | 'complete'; by: string | null; flag: boolean; paid: number; pending?: number; tax?: number; hourly?: number; lost: number }
  const SHORTS: Short[] = [
    { id: 'short', status: 'collected', by: 'u1', flag: true, paid: 7000, lost: 700 },
    // Not given up: still being collected, closed by the old button nobody owns, paid, or moved back out of Collected.
    { id: 'owed', status: 'complete', by: null, flag: false, paid: 7000, lost: 0 },
    { id: 'legacy', status: 'collected', by: null, flag: true, paid: 7000, lost: 0 },
    { id: 'reopened', status: 'complete', by: 'u1', flag: true, paid: 7000, lost: 0 },
    { id: 'paid-later', status: 'collected', by: 'u1', flag: true, paid: 7700, lost: 0 },
    // A payment that has not cleared is not money in hand; invoice sales tax is owed on top.
    { id: 'pending', status: 'collected', by: 'u1', flag: true, paid: 7000, pending: 700, lost: 700 },
    { id: 'taxed', status: 'collected', by: 'u1', flag: true, paid: 7000, tax: 50, lost: 750 },
    // Billed by the hour: what was billed (tax in) less what came in.
    { id: 'hourly-short', status: 'collected', by: 'u1', flag: true, paid: 7000, hourly: 7700, lost: 700 },
    { id: 'hourly-normal', status: 'collected', by: null, flag: false, paid: 7700, hourly: 7700, lost: 0 },
  ]
  const COST = 7384.37
  const profitOf = (c: Short) => Math.round((7700 - COST - c.lost) * 100) / 100
  const world = (over: Partial<Short> = {}) => {
    const list = SHORTS.map((c) => ({ ...c, ...(c.id === 'short' ? over : {}) }))
    return createFakeDb({
      production_jobs: list.map((c) => ({ id: c.id, org_id: ORG, job_number: c.id, status: c.status, sale_amount: 7700, commission_comp_base: 7700, dealer_fee_amount: 0, billing_mode: c.hourly ? 'time_materials' : null, job_type: 'roof', sale_date: '2026-12-01', created_at: DONE, completed_at: DONE, updated_at: DONE, allow_close_with_balance: c.flag, close_balance_by: c.by, customer: { name: c.id } })),
      rpt_jobs: list.map((c) => ({ org_id: ORG, job_id: c.id, job_number: c.id, customer: 'Oak Homes', status: c.status, sale_date: '2026-12-01', completed_at: DONE, sale_amount: 7700, dealer_fee: 0, cost_total: COST, balance_due: 700 })),
      job_cost_lines: list.map((c) => ({ id: `l-${c.id}`, org_id: ORG, job_id: c.id, amount: COST, cost_type: 'material', description: 'Materials', status: 'active', deleted_at: null, approved: true })),
      job_payments: list.flatMap((c) => [{ id: `p-${c.id}`, job_id: c.id, amount_cents: c.paid * 100, funding_status: null }, ...(c.pending ? [{ id: `q-${c.id}`, job_id: c.id, amount_cents: c.pending * 100, funding_status: 'pending' }] : [])]),
      job_invoices: list.filter((c) => c.tax || c.hourly).map((c) => ({ id: `i-${c.id}`, job_id: c.id, status: 'sent', issued_at: '2026-11-20', total_cents: (c.hourly ?? 0) * 100 + (c.tax ?? 0) * 100, tax_cents: (c.tax ?? 0) * 100 })),
      rpt_division_pnl: [{ org_id: ORG, pnl_id: 'r', sort_key: '0|roofing|0', entry_date: '2026-12-01', division: 'Roofing', line: 'Revenue', division_line: 'Roofing · Revenue', revenue: 7700, cost: 0, profit: 7700 }, { org_id: ORG, pnl_id: 'c', sort_key: '0|roofing|1|materials', entry_date: '2026-12-05', division: 'Roofing', line: 'Materials', division_line: 'Roofing · Materials', revenue: 0, cost: COST, profit: -COST }],
      org_trades: [{ org_id: ORG, slug: 'roof', label: 'Roofing' }],
      orgs: [{ id: ORG, timezone: 'America/New_York' }],
    })
  }
  const only = async (id: string) => (await report({ mode: 'rows', filters: [{ column: 'job_number', op: 'eq', value: id }] })).rows[0]
  beforeEach(async () => {
    mockTracker.mockClear()
    mockDb = world().client
    ;(globalThis as any).__ledger = await loadJobCostLedger(mockDb, ORG, SHORTS.map((c) => c.id))
  })
  afterAll(() => { mockDb = createFakeDb(seed()).client })

  it('the rule: only a Collected job an owner closed short, and a later payment shrinks it by itself', async () => {
    const want = Object.fromEntries(SHORTS.filter((c) => c.lost).map((c) => [c.id, c.lost * 100]))
    expect(Object.fromEntries(await loadNotCollectedCents(mockDb, ORG))).toEqual(want)
    expect(Object.fromEntries(await loadNotCollectedCents(mockDb, ORG, ['short', 'owed']))).toEqual({ short: 70000 })
    expect((await loadNotCollectedCents(mockDb, 'another-company')).size).toBe(0)
    expect((await loadNotCollectedCents(world({ paid: 7500 }).client as never, ORG)).get('short')).toBe(20000)
    expect((await loadNotCollectedCents(world({ paid: 7699.95 }).client as never, ORG)).has('short')).toBe(false)
  })

  it('reports by job, builder, customer and month; the price still reads $7,700 and the note says it', async () => {
    const r = await report({ mode: 'rows' })
    expect(Object.fromEntries(r.rows.map((x) => [x.job_id, x.profit_before_commission]))).toEqual(Object.fromEntries(SHORTS.map((c) => [c.id, profitOf(c)])))
    expect(profitOf(SHORTS[0])).toBe(-384.37)
    expect(await only('short')).toMatchObject({ job_price: 7700, sale_amount: 7700, cost_total: COST, balance_due: 0 }) // written off: not owed (the one paid-in-full rule)
    const total = Math.round(SHORTS.reduce((t, c) => t + profitOf(c), 0) * 100) / 100
    for (const groupBy of ['customer', '@month']) {
      const g = await report({ mode: 'summary', groupBy, metric: { kind: 'sum', column: 'profit_before_commission' }, alsoSum: ['job_price'] })
      expect(g.rows).toHaveLength(1)
      expect(g.rows[0].value).toBeCloseTo(total, 2)
      expect(g.rows[0].sum_job_price).toBe(7700 * SHORTS.length)
      expect(g.note).toContain('$2,850.00 was not collected on 4 jobs closed short: it is taken off profit.')
    }
  })

  it('profit tracker: rows and tiles', async () => {
    render(await TrackerPage({ searchParams: {} }))
    const rows = mockTracker.mock.calls[0][0].rows as ProfitRow[]
    expect(Object.fromEntries(rows.map((r) => [r.id, r.grossProfit]))).toEqual(Object.fromEntries(SHORTS.map((c) => [c.id, profitOf(c)])))
    expect(rows.find((r) => r.id === 'short')).toMatchObject({ saleAmount: 7700, commissionBase: 7700, notCollected: 700, commission: 0 })
    expect(Object.fromEntries(rows.map((r) => [r.id, r.profitBeforeCommission]))).toEqual(Object.fromEntries(SHORTS.map((c) => [c.id, profitOf(c)])))
    expect(computeProfitTotals(rows.filter((r) => r.id === 'short'))).toMatchObject({ contract: 7700, gross: -384.37, notCollected: 700 })
  })

  it.each(['short', 'owed'])('job page: %s', async (id) => {
    const c = SHORTS.find((x) => x.id === id)!
    const props = { paymentMethod: 'cash', userRole: 'admin', canViewReportFinancials: true, canViewProfitability: true, canDeleteProductionJob: false, canCancelJob: true, canViewJobBilling: true, canEditPayrollAttribution: false, canEditFinancialSource: false, isSuperAdmin: false, financialSourceProposalOptions: [], changeOrdersSection: null }
    const { container } = render(<JobDetailClient canEditJobs initialTab="money" initialJob={{ ...HARNESS_JOB_0037, id, status: c.status, sale_amount: 7700, dealer_fee_amount: 0, allow_close_with_balance: c.flag, close_balance_by: c.by } as never} {...(props as any)} />)
    await act(async () => {})
    const value = (label: string) => Array.from(container.querySelectorAll('span')).find((s) => s.textContent === label && s.nextElementSibling)?.nextElementSibling?.textContent
    await waitFor(() => expect(value('Profit')).toBe(formatMoney(profitOf(c))))
    expect(value('Total contract')).toBe('$7,700.00')
    expect(value('Not collected')).toBe(c.lost ? '$700.00' : undefined)
  })

  it('dashboard card: profit and its three figures add up', async () => {
    const card = (await loadRoleCard(role(), dashboardCardByKey('profit-month')!, null)) as any
    const part = (k: string) => card.parts.find((x: any) => x.key === k).value
    expect(part('not-collected')).toBe(2850)
    expect(card.value).toBeCloseTo(part('sold') - part('cost') - part('not-collected'), 2)
  })

  it('the job board leaves a Collected job out of its profit line, as before', () => {
    const job = { ...HARNESS_OPS_JOBS[0], id: 'short', status: 'collected', sale_amount: 7700, job_price: 7700, collected_cents: 700000, allow_close_with_balance: true, close_balance_by: 'u1', job_costs: (globalThis as any).__ledger.get('short').summary, development: null, catch_up: null }
    const { container } = render(<OpsClient initialJobs={[job] as never} orgId={ORG} canViewProfitability canViewCompanyTotals timeZone="America/New_York" />)
    expect(container.querySelector('[data-testid="money-line"]')?.textContent ?? '').not.toMatch(/Profit/)
  })

  it('profit by division: the loss is its own line in the job\'s division, on the day its price was booked', async () => {
    const run = (spec: Record<string, unknown>) => { const p = parseSpec({ dataset: 'division_pnl', date: { preset: 'all' }, ...spec }); if (!p.ok) throw new Error(p.error); return runReport(mockDb, ctx, p.spec) }
    const total = await run({ mode: 'summary', groupBy: 'division', metric: { kind: 'sum', column: 'profit' }, alsoSum: ['revenue', 'cost'] })
    expect(total.rows).toHaveLength(1)
    expect(total.rows[0]).toMatchObject({ group: 'Roofing', sum_revenue: 7700 })
    expect(total.rows[0].value).toBeCloseTo(7700 - COST - 2850, 2)
    expect(total.note).toContain('not collected on 4 jobs')
    const line = await run({ mode: 'summary', groupBy: 'division_line', metric: { kind: 'sum', column: 'profit' } })
    expect(line.rows.find((r) => r.group === 'Roofing · Not collected')?.value).toBe(-2850)
    const january = await run({ mode: 'summary', groupBy: 'division', metric: { kind: 'sum', column: 'profit' }, date: { preset: 'custom', start: '2027-01-01', end: '2027-01-31' } })
    expect(january.rows).toEqual([])
    const other = await run({ mode: 'summary', groupBy: 'division', metric: { kind: 'sum', column: 'profit' }, filters: [{ column: 'division', op: 'eq', value: 'Siding' }] })
    expect(other.rows.find((r) => r.group === 'Roofing')).toBeUndefined()
  })

  it('profit per crew hour takes it off; the price beside it does not move', async () => {
    const entry = { id: 't1', org_id: ORG, production_job_id: 'short', user_id: 'u9', kind: 'work', started_at: '2026-12-02T13:00:00Z', ended_at: '2026-12-02T23:00:00Z', removed_at: null }
    const db = world()
    db.tables.time_entries = [entry]
    const view = await loadJobLaborView(db.client as never, ORG, 'short', { withMoney: true })
    expect(view.crewHours).toBe(10)
    expect(view.money).toMatchObject({ revenue: 7700, directCost: COST, profitPerCrewHour: -38.44 })
  })

  it('same job, closed short or still owed: contract, commission base, costs and commission read the same', async () => {
    const figures = async (over: Partial<Short>) => {
      mockTracker.mockClear()
      mockDb = world(over).client
      render(await TrackerPage({ searchParams: {} }))
      const r = (mockTracker.mock.calls[0][0].rows as ProfitRow[]).find((x) => x.id === 'short')!
      return { row: [r.saleAmount, r.commissionBase, r.totalExpenses, r.commission, r.commissionNote], profit: r.grossProfit }
    }
    const closed = await figures({})
    const owed = await figures({ status: 'complete', by: null, flag: false })
    expect(closed.row).toEqual(owed.row)
    expect([owed.profit, closed.profit]).toEqual([315.63, -384.37])
  })

  it('goals page net profit takes it off; sold, costs and commission do not move', async () => {
    const jobs = [{ id: 'short', sale_amount: 7700, sale_date: '2026-12-01', created_at: DONE }]
    const costs = new Map([['short', (globalThis as any).__ledger.get('short').summary]])
    const pay = new Map([['short', { cents: 0 }]])
    const before = summarizeJobEconomics(jobs, costs, pay)
    const after = summarizeJobEconomics(jobs, costs, pay, await loadNotCollectedCents(mockDb, ORG, ['short']))
    expect(before.netProfit).toBe(315.63)
    expect(after).toEqual({ ...before, netProfit: -384.37 })
  })

  /** One closed job on its own: what the loader, the report, the tracker and the job page say. */
  const alone = async (job: Record<string, unknown>, paidCents: number | null | Record<string, unknown>[], costs: number, invoices: Record<string, unknown>[] = []) => {
    const j = { id: 'one', org_id: ORG, job_number: 'one', status: 'collected', sale_amount: 0, commission_comp_base: 0, dealer_fee_amount: 0, job_type: 'roof', billing_mode: null, sale_date: '2026-10-03', created_at: '2026-10-03T15:00:00Z', completed_at: DONE, allow_close_with_balance: true, close_balance_by: 'u1', customer: { name: 'C' }, ...job }
    mockDb = createFakeDb({
      production_jobs: [j], org_trades: [{ org_id: ORG, slug: 'roof', label: 'Roofing' }], orgs: [{ id: ORG, timezone: 'America/New_York' }], job_invoices: invoices,
      rpt_jobs: [{ ...j, job_id: 'one', sale_amount: j.sale_amount ?? 0, dealer_fee: j.dealer_fee_amount, cost_total: costs + Number(j.dealer_fee_amount) }],
      job_cost_lines: costs ? [{ id: 'l', org_id: ORG, job_id: 'one', amount: costs, cost_type: 'material', description: 'Materials', status: 'active', deleted_at: null, approved: true }] : [],
      job_payments: paidCents === null ? [] : Array.isArray(paidCents) ? paidCents.map((p) => ({ job_id: 'one', funding_status: null, ...p })) : [{ id: 'p', job_id: 'one', amount_cents: paidCents, funding_status: null }],
    }).client
    ;(globalThis as any).__ledger = await loadJobCostLedger(mockDb, ORG, ['one'])
    mockTracker.mockClear()
    const page = render(await TrackerPage({ searchParams: {} }))
    page.unmount()
    const row = (mockTracker.mock.calls[0][0].rows as ProfitRow[])[0]
    const report1 = await report({ mode: 'rows' })
    const props = { paymentMethod: 'cash', userRole: 'admin', canViewReportFinancials: true, canViewProfitability: true, canDeleteProductionJob: false, canCancelJob: true, canViewJobBilling: true, canEditPayrollAttribution: false, canEditFinancialSource: false, isSuperAdmin: false, financialSourceProposalOptions: [], changeOrdersSection: null }
    const { container } = render(<JobDetailClient canEditJobs initialTab="money" initialJob={{ ...HARNESS_JOB_0037, ...j } as never} {...(props as any)} />)
    await act(async () => {})
    const value = (label: string) => Array.from(container.querySelectorAll('span')).find((s) => s.textContent === label && s.nextElementSibling)?.nextElementSibling?.textContent
    return { lost: await loadClosedShort(mockDb, ORG), row, report: report1, profitOnPage: value('Profit'), notCollectedOnPage: value('Not collected') }
  }

  it('the three real shapes: 1,239.76, 700.00 and 133.17', async () => {
    for (const [sale, paid, want] of [[2239.76, 100000, 123976], [7700, 700000, 70000], [11409.17, 1127600, 13317]]) {
      expect((await alone({ sale_amount: sale }, paid, 100)).lost.get('one')).toMatchObject({ cents: want, noPayments: false })
      cleanup()
    }
  })

  it('the lender\'s fee is a cost once: only the shortfall beyond it is a loss', async () => {
    // Signed 11,000, fee 1,000, the lender paid 10,000 net, costs 6,000: 4,000, not 3,000.
    const net = await alone({ sale_amount: 11000, dealer_fee_amount: 1000 }, 1_000_000, 6000)
    expect(net.lost.size).toBe(0)
    expect([net.row.grossProfit, net.report.rows[0].profit_before_commission, net.profitOnPage, net.notCollectedOnPage]).toEqual([4000, 4000, '$4,000.00', undefined])
    cleanup()
    const short = await alone({ sale_amount: 11000, dealer_fee_amount: 1000 }, 940_000, 6000)
    expect([short.row.grossProfit, short.row.notCollected, short.report.rows[0].profit_before_commission, short.profitOnPage, short.notCollectedOnPage]).toEqual([3400, 600, 3400, '$3,400.00', '$600.00'])
  })

  it('closed with no payments recorded: unknown, not a $9,000 loss, and every screen says so', async () => {
    const r = await alone({ sale_amount: 9000 }, null, 6000)
    expect(r.lost.get('one')).toEqual({ cents: 0, noPayments: true, byInvoice: false })
    expect((await loadNotCollectedCents(mockDb, ORG)).size).toBe(0)
    expect([r.row.grossProfit, r.row.notCollected, r.row.noPayments, r.profitOnPage, r.notCollectedOnPage]).toEqual([3000, 0, true, '$3,000.00', 'No payments recorded'])
    expect(r.report.rows[0].profit_before_commission).toBe(3000)
    expect(r.report.note).toContain('1 closed with a balance and no payments recorded')
  })

  it('refunded, undone, not cleared: a refund is a loss, the other two are money that never came', async () => {
    const paid = { id: 'p1', amount_cents: 900_000 }
    const undo = { id: 'u1', amount_cents: -900_000, idempotency_key: 'undo:p1' }
    const cases: Array<[string, Record<string, unknown>[], number, boolean]> = [
      ['refund in full', [paid, { id: 'r1', amount_cents: -900_000, idempotency_key: 'stripe:re_1' }], 900_000, false],
      ['undo', [paid, undo], 0, true],
      ['pending only', [{ ...paid, funding_status: 'pending' }], 0, true],
      ['undo, then a real one', [paid, undo, { id: 'p2', amount_cents: 850_000 }], 50_000, false],
      ['undo, then a real one refunded', [paid, undo, { id: 'p2', amount_cents: 850_000 }, { id: 'r2', amount_cents: -850_000 }], 900_000, false],
    ]
    for (const [name, payments, cents, noPayments] of cases) {
      const r = await alone({ sale_amount: 9000 }, payments, 6000)
      const want = 3000 - cents / 100
      expect([name, r.lost.get('one'), r.row.grossProfit, r.report.rows[0].profit_before_commission, r.profitOnPage, r.notCollectedOnPage]).toEqual([name, { cents, noPayments, byInvoice: false }, want, want, formatMoney(want), noPayments ? 'No payments recorded' : formatMoney(cents / 100)])
      cleanup()
    }
  })

  it('by division an hourly job\'s loss is in its invoice\'s month, newest invoice first; the note counts a job without costs', async () => {
    const inv = (id: string, issued_at: string | null, total_cents: number, status = 'sent') => ({ id, job_id: 'one', status, issued_at, created_at: '2026-12-01T03:00:00Z', total_cents, tax_cents: 0 })
    // Billed $1,000 in October and $500 by an invoice with no issue date (made Nov 30, company time); $800 came in: $500 lost in November, $200 in October.
    await alone({ sale_amount: null, billing_mode: 'time_materials', created_at: '2026-08-01T15:00:00Z', sale_date: null }, 80_000, 0, [inv('a', '2026-10-15', 100_000), inv('b', null, 50_000), inv('c', '2026-12-20', 99_900, 'draft'), inv('d', '2026-12-21', 99_900, 'void')])
    const p = parseSpec({ dataset: 'division_pnl', date: { preset: 'all' }, mode: 'summary', groupBy: '@month', metric: { kind: 'sum', column: 'profit' } })
    if (!p.ok) throw new Error(p.error)
    const r = await runReport(mockDb, ctx, p.spec)
    expect(Object.fromEntries(r.rows.map((x) => [x.group, x.value]))).toEqual({ '2026-10': -200, '2026-11': -500 })
    expect(r.note).toContain('$700.00 was not collected on 1 job closed short')
  })

  it('goals page: a contract closed short counts, a job billed by its invoices does not (its billing is not in Sold there)', async () => {
    const net = async () => (await buildScorecardPayload(mockDb, ORG, '2026-10')).kpis.find((k) => k.key === 'netProfit')!.value
    await alone({ sale_amount: 7700 }, 700_000, 7384.37)
    expect(await net()).toBe(-384.37)
    cleanup()
    await alone({ sale_amount: 7700, billing_mode: 'time_materials' }, 700_000, 7384.37, [{ id: 'a', job_id: 'one', status: 'sent', issued_at: '2026-10-15', created_at: DONE, total_cents: 770_000, tax_cents: 0 }])
    expect((await loadClosedShort(mockDb, ORG)).get('one')).toMatchObject({ cents: 70_000, byInvoice: true })
    expect(await net()).toBe(315.63)
  })

  it('what the closing does not touch: owed, paid in full, price, commission base, and no row is written', async () => {
    const db = world()
    const c = (await jobCollections(db.client as never, ORG, ['short'])).get('short')!
    expect(c).toMatchObject({ requiredCents: 770000, collectedCents: 700000, remainingCents: 70000, forcedPaidInFull: true, paidInFull: true, paidByPayments: false })
    expect((await jobsPaidInFull(db.client as never, ORG, ['short', 'owed'])).has('owed')).toBe(false)
    const facts = await loadJobInvoiceFacts(db.client as never, ['short'])
    expect(jobRevenueDollars(7700, facts.get('short'))).toBe(7700)
    await loadNotCollectedCents(db.client as never, ORG)
    expect(db.writes).toEqual([])
    // Nothing that pays, sells, bills or ranks reads the loss.
    const { execSync } = jest.requireActual('child_process')
    const users = String(execSync("grep -rlE 'notCollectedCents|loadNotCollectedCents|loadClosedShort|closedWithNoPayments|shortfallLossCents|moneyWasRecorded' lib app components --include=*.ts --include=*.tsx --exclude-dir=__tests__", { cwd: process.cwd() })).trim().split('\n').sort()
    expect(users).toEqual([
      'app/admin/job-profit-tracker/page.tsx', 'app/api/ops/jobs/[id]/commission/route.ts', 'app/ops/jobs/[id]/JobDetailClient.tsx', 'components/ops/CompleteJobModal.tsx',
      'lib/goals-job-economics.ts', 'lib/goals-scorecard.ts', 'lib/job-collection-db.ts', 'lib/job-collection.ts', 'lib/job-commission-actual-shared.ts', 'lib/job-labor-db.ts', 'lib/job-profit-tiles.ts', 'lib/reporting/job-profit.ts',
    ])
  })
})

it('the close sheet says what closing short does to profit, before anyone taps', () => {
  const sheet = (p: Record<string, unknown>) => { cleanup(); render(<CompleteJobModal variant="collect" jobId="j" canForce onClose={() => {}} onConfirm={() => {}} remainingCents={70000} moneyRecorded {...p} />); return document.body.textContent }
  expect(sheet({})).toContain('$700.00 will count as not collected and come off this job\'s profit.')
  expect(sheet({ dealerFee: 500 })).toContain('$200.00 will count as not collected')
  expect(sheet({ dealerFee: 700 })).not.toMatch(/not collected|No payments/)
  expect(sheet({ moneyRecorded: false })).toContain('No payments are recorded on this job')
  // Refunded in full: money moved, so the whole price is given up.
  expect(sheet({ remainingCents: 900000 })).toContain('$9,000.00 will count as not collected')
  // Until the payments are in, nothing is said about them and the job can't be closed; a failed read says so.
  const close = () => { fireEvent.change(document.querySelector('input')!, { target: { value: 'why' } }); return Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Close with balance')!.disabled }
  expect(sheet({ payments: 'loading', moneyRecorded: false })).toContain('Checking the payments')
  expect(document.body.textContent).not.toMatch(/not collected|No payments/)
  expect(close()).toBe(true)
  expect(sheet({ payments: 'failed', moneyRecorded: false })).toContain('Could not load this job')
  expect(document.body.textContent).not.toMatch(/not collected|No payments/)
  sheet({})
  expect(close()).toBe(false)
  expect(sheet({ canForce: false })).not.toMatch(/not collected|No payments/)
})
