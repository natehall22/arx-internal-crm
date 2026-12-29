/** @jest-environment jsdom */
/** The re-review of the tabbed job page: outside money events, a lost ?tab=, finished jobs, fallbacks and plan wording. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import JobDetailClient from '@/app/ops/jobs/[id]/JobDetailClient'
import FinalPhotosCard from '@/components/ops/FinalPhotosCard'
import { HARNESS_JOB_0037 } from '@/e2e/fixtures'
import { resetOrgFeaturesCacheForTests } from '@/hooks/useOrgFeatures'
import { fireInvoicesChanged } from '@/lib/customer-file/quick-events'
import { crewStatus, jobNeeds } from '@/lib/job-overview'
import { tabsNeedingAttention } from '@/lib/job-tabs'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'

let search = ''
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/c/c1/d/d2/money',
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(search),
  notFound: jest.fn(),
  redirect: jest.fn(),
}))
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { error: jest.fn(), success: jest.fn() }) }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))
jest.mock('@/components/ops/PurchaseOrdersCard', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/project-tools/BudgetCard', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/project-tools/SelectionsCard', () => ({ __esModule: true, default: () => null }))

const roofing = resolveOrgProfile({})
const ALL = { ...roofing.features, payroll: true, jobCosts: true, projectTools: true }
const summary = (collected: number) => ({ payments: [], collected_cents: collected, collected_dollars: collected / 100, sale_amount_cents: 1632500, sale_amount_dollars: 16325, remaining_cents: 1632500 - collected, remaining_dollars: (1632500 - collected) / 100, payment_count: 0, paid_in_full: collected >= 1632500 })
let collected = 0
let calls: string[] = []
let answer: (url: string) => { status?: number; body?: unknown; wait?: Promise<void> } | undefined = () => undefined
beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as never
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} } as never
})
beforeEach(() => {
  search = ''
  collected = 0
  calls = []
  answer = () => undefined
  resetOrgFeaturesCacheForTests()
  window.history.replaceState(null, '', '/')
  global.fetch = jest.fn(async (url: string) => {
    const u = String(url)
    calls.push(u)
    const own = answer(u)
    await own?.wait
    const status = own?.status ?? (u.includes('effective-permissions') ? 500 : 200)
    const body = own?.body ?? (u.endsWith('/payments') ? summary(collected) : u.endsWith('/trades') ? { trades: [] } : u.includes('purchase-orders') ? { orders: [] } : u.endsWith('/invoices') ? { invoices: [], owed: {} } : u.endsWith('/cost-lines') ? { costLines: [], summary: { total: 0, lineCount: 0 } } : u.endsWith('/budget') ? { view: { totalBudget: 5000, totalActual: 1200 } } : u.endsWith('/schedule') ? { stages: [] } : {})
    return { ok: status === 200, status, json: async () => body }
  }) as never
})

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const page = (job: Record<string, unknown> = {}, props: Record<string, unknown> = {}) => (
  <JobDetailClient initialJob={{ ...HARNESS_JOB_0037, ...job } as never} orgProfile={clientOrgProfile(roofing)} orgFeatures={ALL} paymentMethod="cash" userRole="admin" canViewProfitability canViewReportFinancials canDeleteProductionJob={false} canViewJobBilling canEditPayrollAttribution={false} canEditFinancialSource={false} financialSourceProposalOptions={[]} changeOrdersSection={null} {...props} />
)
const selected = () => screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')!.id
const jumps = () => Array.from(document.querySelectorAll('#job-panel-money [data-testid="job-jump"] button')).map((b) => b.textContent)

it('M1: a payment taken in the header’s invoice window updates the strip and the invoices tile is read again', async () => {
  render(page())
  await settle()
  const money = () => screen.getByTestId('job-money').textContent
  expect(money()).toContain('$16,325.00')
  const reads = () => calls.filter((u) => u.endsWith('/invoices')).length
  const before = reads()
  collected = 1632500
  await act(async () => { fireInvoicesChanged() })
  await settle()
  expect(money()).toContain('$0.00')
  expect(reads()).toBeGreaterThan(before)
})

it('M2: an address that loses ?tab= goes back to what the page was opened on', async () => {
  const r = render(page({}, { initialTab: 'money' }))
  await settle()
  search = 'tab=overview'
  await act(async () => { r.rerender(page({}, { initialTab: 'money' })) })
  expect(selected()).toBe('job-tab-overview')
  search = ''
  await act(async () => { r.rerender(page({}, { initialTab: 'money' })) })
  expect(selected()).toBe('job-tab-money')
})

describe('M5: the crews tile and a finished job', () => {
  const fmt = (d: string) => d
  const open = [{ status: 'pending', scheduled_date: null }]
  it('names the crew recorded on the job when there are no crew rows', () => {
    expect(crewStatus([], fmt, { recordCrew: 'Sparky Roofing' })).toEqual({ count: 1, status: 'Sparky Roofing' })
    expect(crewStatus([], fmt)).toEqual({ count: 0, status: 'Not assigned' })
    expect(crewStatus([], fmt, { finished: true })).toEqual({ count: 0, status: 'None recorded' })
    expect(crewStatus(open, fmt, { finished: true })).toEqual({ count: 1, status: 'On file' })
  })
  it('a complete or collected job gets no crew dot', () => {
    const i = { materialsKey: 'received' as const, trades: [{ status: 'pending', scheduled_date: '2026-01-05', install_days: 1 }], todayYmd: '2026-12-28', balanceOwedCents: null }
    expect(tabsNeedingAttention({ ...i, jobStatus: 'in_progress' })).toContain('crews')
    for (const jobStatus of ['complete', 'collected']) expect(tabsNeedingAttention({ ...i, jobStatus })).not.toContain('crews')
  })
  it('a failed crews read says so', async () => {
    answer = (u) => (u.endsWith('/trades') ? { status: 500 } : undefined)
    render(page())
    await waitFor(() => expect(screen.getByTestId('tile-crews').textContent).toContain('Couldn’t load'))
  })
})

it('a collected job lists no unsigned change order or late purchase order as a need', () => {
  const i = { attention: [], todayYmd: '2026-12-28', orders: [{ status: 'sent', dateKind: 'delivery', date: '2026-12-01' }], changeOrders: [{ status: 'sent' }], invoicesOverdue: 0, permit: null, materialsLabel: '' }
  expect(jobNeeds(i).map((n) => n.key)).toEqual(['po-late', 'co'])
  expect(jobNeeds({ ...i, closed: true })).toEqual([])
})

it('final photos: a first read that fails is not "none yet"', async () => {
  answer = (u) => (u.endsWith('/photos') ? { status: 500 } : undefined)
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  const told = jest.fn()
  render(<FinalPhotosCard jobId="job-0037" trades={[]} roofing roofWork onSummary={told} />)
  await waitFor(() => expect(told).toHaveBeenCalledWith('Couldn’t load'))
  expect(told).not.toHaveBeenCalledWith('None yet')
  // The row itself, and the card it opens into.
  expect(screen.getByTestId('final-photos-empty').textContent).toContain('Couldn’t load')
  expect(screen.queryByText(/None yet/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Add photos' }))
  expect(screen.getByText('Couldn’t load')).toBeTruthy()
  expect(screen.queryByText(/No final photos yet/)).toBeNull()
})

it('"Settled outside the CRM" is said in the header, only with payroll', async () => {
  const job = { payroll_settled_externally_at: '2026-10-01T12:00:00Z' }
  const r = render(page(job))
  expect(screen.getByTestId('job-settled-outside').textContent).toBe('Settled outside the CRM')
  r.unmount()
  render(page(job, { orgFeatures: { ...ALL, payroll: false } }))
  expect(screen.queryByTestId('job-settled-outside')).toBeNull()
  await settle()
})

it('the Budget jump needs job financials', async () => {
  search = 'tab=money'
  const r = render(page({}, { initialTab: 'money' }))
  await settle()
  expect(jumps()).toContain('Budget')
  r.unmount()
  render(page({}, { initialTab: 'money', canViewProfitability: false }))
  await settle()
  expect(jumps()).not.toContain('Budget')
})

it('without payroll the attribution card is "Sale credit"', async () => {
  const attribution = { payroll_attribution: { opportunity_id: 'o1', setter_user_id: null, closer_user_id: null, setter_name: null, closer_name: null } }
  answer = (u) => (u.includes('effective-permissions') ? { status: 200, body: { flags: { features: { ...ALL, payroll: false } } } } : undefined)
  render(page(attribution, { orgFeatures: { ...ALL, payroll: false }, initialTab: 'money' }))
  await settle()
  await settle()
  expect(jumps()).toContain('Sale credit')
  expect(screen.getByRole('heading', { name: 'Sale credit' })).toBeTruthy()
  expect(screen.queryByText('Payroll attribution')).toBeNull()
})

it('Mark Job Complete says it is busy while the payments are read', async () => {
  let release = () => {}
  let reads = 0
  const wait = new Promise<void>((r) => { release = r })
  answer = (u) => (u.endsWith('/payments') && reads++ > 0 ? { wait } : undefined)
  render(page({ status: 'in_progress' }))
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Mark Job Complete' }))
  const busy = await screen.findByRole('button', { name: 'Checking…' })
  expect((busy as HTMLButtonElement).disabled).toBe(true)
  await act(async () => { release() })
  await settle()
  expect(screen.queryByRole('button', { name: 'Checking…' })).toBeNull()
})

it.each([true, false])('the build budget line shows actual cost only with job costs (%s)', async (jobCosts) => {
  answer = (u) => (u.endsWith('/schedule') ? { body: { stages: [] } } : undefined)
  render(page({}, { orgFeatures: { ...ALL, jobCosts } }))
  const build = await screen.findByTestId('job-build')
  expect(build.textContent).toContain(jobCosts ? 'Budget and cost so far$1,200 of $5,000' : 'Budget$5,000')
})
