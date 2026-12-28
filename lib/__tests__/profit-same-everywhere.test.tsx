/**
 * The same jobs through every place that shows profit: reports, the job board line, the profit tracker, the job page and the
 * dashboard cards. Fixed price, billed by the hour with and without a signed price, a lot with extras, no costs, lender fee only,
 * costs with no price, cancelled: one answer each. Commission is $0 here, so "before" and "after commission" are the same number.
 * @jest-environment jsdom
 */
import '@/lib/test-helpers/jsdom-text-encoder'
import { act, cleanup, render, waitFor } from '@testing-library/react'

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
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), jobHiddenFrom: async () => false }))
jest.mock('@/lib/cron-orgs', () => ({ ...jest.requireActual('@/lib/cron-orgs'), loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/job-commission-actual', () => ({
  ...jest.requireActual('@/lib/job-commission-actual-shared'), CommissionUnavailableError: class extends Error {},
  loadJobCommissions: async (_a: unknown, _o: string, ids: string[]) => new Map(ids.map((id) => [id, { cents: 0, source: 'estimate' }])),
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
import { summarizeJobEconomics } from '@/lib/goals-job-economics'
import { EMPTY_JOB_COST_SUMMARY, loadJobCostLedger } from '@/lib/job-cost-ledger'
import { collectionInvoiceFields, jobRevenueDollars, loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { loadContractTaxByJob } from '@/lib/job-contract-tax'
import { parseSpec } from '@/lib/reporting/report-spec'
import { runReport, type ReportContext } from '@/lib/reporting/run'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Case = { id: string; status: 'in_progress' | 'complete' | 'cancelled'; sale: number | null; cost: number; fee?: number; hourly?: boolean; lot?: boolean; billed?: number; draft?: boolean; /** Sales tax inside the signed price. */ tax?: number; want: number | string }
const CASES: Case[] = [
  { id: 'fixed', status: 'complete', sale: 10000, cost: 6000, fee: 500, want: 3500 },
  { id: 'fixed-running', status: 'in_progress', sale: 8000, cost: 1000, want: 7000 },
  // Signed $5,000, billed $1,500 so far, $1,000 spent: $500 everywhere.
  { id: 'hourly-priced', status: 'in_progress', sale: 5000, cost: 1000, hourly: true, billed: 1500, want: 500 },
  { id: 'hourly', status: 'complete', sale: null, cost: 2000, hourly: true, billed: 3000, want: 1000 },
  { id: 'hourly-unbilled', status: 'in_progress', sale: null, cost: 2266, hourly: true, billed: 9000, draft: true, want: 'No price yet' },
  // $1,070 signed with $70 of sales tax in it: profit is on $1,000. The hourly one bills by invoice, so its quote's tax is not taken off again.
  { id: 'taxed', status: 'in_progress', sale: 1070, cost: 400, tax: 70, want: 600 },
  { id: 'hourly-taxed', status: 'in_progress', sale: 1070, cost: 100, hourly: true, billed: 500, tax: 70, want: 400 },
  { id: 'lot-extras', status: 'complete', sale: 1000, cost: 600, lot: true, billed: 250, want: 650 },
  { id: 'no-costs', status: 'complete', sale: 4000, cost: 0, want: 'Costs not entered' },
  { id: 'fee-only', status: 'in_progress', sale: 20000, cost: 0, fee: 2000, want: 'Costs not entered' },
  { id: 'cancelled', status: 'cancelled', sale: 9000, cost: 44, want: 'Cancelled' },
]
const NOW = new Date('2026-12-22T15:00:00Z')
const DONE = '2026-12-10T15:00:00Z'
const seed = () => ({
  production_jobs: CASES.map((c) => ({ id: c.id, org_id: ORG, job_number: c.id, status: c.status, sale_amount: c.sale, dealer_fee_amount: c.fee ?? 0, billing_mode: c.hourly ? 'time_materials' : null, property_id: c.lot ? 'p1' : null, project_id: null, linked_proposal_id: c.tax ? `q-${c.id}` : null, accepted_proposal_id: null, sale_date: '2026-12-01', completed_at: c.status === 'complete' ? DONE : null, updated_at: DONE, customer: { name: c.id } })),
  rpt_jobs: CASES.map((c) => ({ org_id: ORG, job_id: c.id, job_number: c.id, customer: c.id, status: c.status, sale_date: '2026-12-01', completed_at: c.status === 'complete' ? DONE : null, sale_amount: c.status === 'cancelled' ? 0 : c.sale ?? 0, dealer_fee: c.fee ?? 0, cost_total: c.cost + (c.fee ?? 0), profit_before_commission: 987654 })),
  job_cost_lines: CASES.filter((c) => c.cost).map((c) => ({ id: `l-${c.id}`, org_id: ORG, job_id: c.id, amount: c.cost, cost_type: 'material', description: 'Materials', status: 'active', deleted_at: null, approved: true })),
  job_invoices: CASES.filter((c) => c.billed).map((c) => ({ id: `i-${c.id}`, job_id: c.id, status: c.draft ? 'draft' : 'sent', total_cents: c.billed! * 100 + 700, tax_cents: 700 })),
  proposals: CASES.filter((c) => c.tax).map((c) => ({ id: `q-${c.id}`, org_id: ORG, tax_amount: c.tax })),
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

it('profit tracker', async () => {
  render(await TrackerPage({ searchParams: {} }))
  const rows = mockTracker.mock.calls[0][0].rows as Array<{ id: string; grossProfit: number | null; costState: string }>
  const word: Record<string, string> = { no_price: 'No price yet', no_costs: 'Costs not entered', cancelled: 'Cancelled' }
  expect(Object.fromEntries(rows.map((r) => [r.id, r.grossProfit ?? word[r.costState]]))).toEqual(Object.fromEntries(CASES.map((c) => [c.id, c.want])))
})

it.each(CASES.filter((c) => c.status !== 'cancelled').map((c) => [c.id, c] as const))('job board: %s', async (id, c) => {
  const facts = await loadJobInvoiceFacts(mockDb, [id])
  const taxes = await loadContractTaxByJob(mockDb, ORG, [id])
  const job = { ...HARNESS_OPS_JOBS[0], id, status: c.status, sale_amount: c.sale, dealer_fee_amount: c.fee ?? 0, job_price: jobRevenueDollars(c.sale, facts.get(id), taxes.get(id)), tm_invoiced_cents: collectionInvoiceFields(facts.get(id)).timeAndMaterialsInvoicedCents, job_costs: (globalThis as any).__ledger.get(id).summary, development: null, catch_up: null }
  const { container } = render(<OpsClient initialJobs={[job] as never} orgId={ORG} canViewProfitability canViewCompanyTotals timeZone="America/New_York" />)
  const line = container.querySelector('[data-testid="money-line"]')!.textContent!
  const text = typeof c.want === 'number' ? `${c.status === 'complete' ? 'Profit, finished' : 'Profit so far'} ${dollars(c.want)}` : c.want === 'No price yet' ? 'Costs but no price yet 1 ' : 'Costs not entered 1 '
  expect(line).toContain(text)
  if (typeof c.want !== 'number') expect(line).not.toMatch(/Profit/)
})

it.each(CASES.map((c) => [c.id, c] as const))('job page: %s', async (id, c) => {
  const props = { paymentMethod: 'cash', userRole: 'admin', canViewReportFinancials: true, canViewProfitability: true, canDeleteProductionJob: false, canCancelJob: true, canViewJobBilling: true, canEditPayrollAttribution: false, canEditFinancialSource: false, isSuperAdmin: false, financialSourceProposalOptions: [], changeOrdersSection: null }
  const job = { ...HARNESS_JOB_0037, id, status: c.status, sale_amount: c.sale, dealer_fee_amount: c.fee ?? 0 }
  const { container } = render(<JobDetailClient canEditJobs initialJob={job as never} {...(props as any)} />)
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
  expect(margin).toEqual({ 'fixed-running': 88, 'hourly-priced': 33, taxed: 60, 'hourly-taxed': 80, 'hourly-unbilled': null, 'fee-only': null })
})

it('the board page and its refresh both send that price', () => {
  const read = (f: string) => jest.requireActual('fs').readFileSync(jest.requireActual('path').join(process.cwd(), f), 'utf8')
  for (const f of ['app/ops/page.tsx', 'app/api/ops/jobs/route.ts']) expect(read(f)).toMatch(/job_price: taxByJob === null \? null : jobRevenueDollars\(/)
})

it('Profit by division takes the same tax off the job’s own division and day, once', async () => {
  const pnl = [
    { org_id: ORG, pnl_id: 'a', entry_date: '2026-12-01', division: 'Roofing', line: 'Revenue', revenue: 1070, cost: 0, profit: 1070, sort_key: '1' },
    { org_id: ORG, pnl_id: 'b', entry_date: '2026-12-01', division: 'Roofing', line: 'Materials', revenue: 0, cost: 400, profit: -400, sort_key: '2' },
    { org_id: ORG, pnl_id: 'c', entry_date: '2026-12-01', division: 'Lawn', line: 'Revenue', revenue: 200, cost: 0, profit: 200, sort_key: '3' },
  ]
  const billed = [{ org_id: ORG, revenue_id: 'r1', event_date: '2026-12-01', work_type: 'Jobs', entry: 'Billed', service: 'Roofing', trade: 'Roofing', reference: 'taxed', billed: 1070 }]
  const keep = mockDb
  mockDb = createFakeDb({ ...seed(), rpt_division_pnl: pnl, rpt_revenue: billed }).client
  const r = await report({ dataset: 'division_pnl', groupBy: 'division', metric: { kind: 'sum', column: 'revenue' }, alsoSum: ['cost', 'profit'], alsoRatio: ['margin'] })
  mockDb = keep
  expect(Object.fromEntries(r.rows.map((x) => [x.group, [x.value, x.sum_cost, x.sum_profit, x.ratio_margin]]))).toEqual({ Roofing: [1000, 400, 600, 60], Lawn: [200, 0, 200, 100] })
})

it('Goals net profit is worked from the same price', () => {
  const costs = new Map([['taxed', { ...EMPTY_JOB_COST_SUMMARY, total: 400, lineCount: 1 }]])
  expect(summarizeJobEconomics([{ id: 'taxed', sale_amount: 1070, sale_date: '2026-12-01', created_at: '' }], costs, new Map([['taxed', { cents: 0 }]]), new Map([['taxed', 1000]])).netProfit).toBe(600)
})
