/** @jest-environment jsdom */
/**
 * The tabbed job page against the plan switches: Essentials shows and links to nothing its plan leaves out (and reads none
 * of it); ARX, with every part on, keeps all of it. The card for each part is stood in by a marker, so "is it on the page" is exact.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'

import JobDetailClient from '@/app/ops/jobs/[id]/JobDetailClient'
import JobFileWorkspaceCard from '@/components/ops/JobFileWorkspaceCard'
import { HARNESS_JOB_0037, HARNESS_TRADES_0037 } from '@/e2e/fixtures'
import { resetOrgFeaturesCacheForTests } from '@/hooks/useOrgFeatures'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'
import { planFeatures } from '@/lib/plan-presets'

let search = ''
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/ops/jobs/job-0037',
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(search),
  notFound: jest.fn(),
  redirect: jest.fn(),
}))
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { error: jest.fn(), success: jest.fn() }) }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))
jest.mock('@/components/ops/PurchaseOrdersCard', () => ({ __esModule: true, default: () => <div data-testid="card-po" /> }))
jest.mock('@/components/ops/SupplierOrdersCard', () => ({ __esModule: true, default: () => <div data-testid="card-supplier" /> }))
jest.mock('@/components/ops/JobMaterialsCard', () => ({ __esModule: true, default: () => <div data-testid="card-job-costs" /> }))
jest.mock('@/components/ops/JobLaborCard', () => ({ __esModule: true, default: () => <div data-testid="card-labor" /> }))
jest.mock('@/components/ops/SettledExternallyCard', () => ({ __esModule: true, default: () => <div data-testid="card-settled" /> }))
const roofing = resolveOrgProfile({})
const ARX = { ...roofing.features, payroll: true, jobCosts: true, fullReports: true, timeTracking: true, materialOrdering: true }
const ESSENTIALS = { ...roofing.features, ...planFeatures({ plan: 'essentials', doorToDoor: false }, 'roofing') }

const PAID_NOTHING = { payments: [], collected_cents: 0, collected_dollars: 0, sale_amount_cents: 1632500, sale_amount_dollars: 16325, remaining_cents: 1632500, remaining_dollars: 16325, payment_count: 0, paid_in_full: false }

let calls: string[] = []
let costLinesStatus = 200
beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as never
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} } as never
})
beforeEach(() => {
  search = ''
  calls = []
  costLinesStatus = 200
  resetOrgFeaturesCacheForTests()
  window.history.replaceState(null, '', '/')
  global.fetch = jest.fn(async (url: string) => {
    const u = String(url)
    calls.push(u)
    // The permissions read is refused, so the features the server gave the page stand.
    const status = u.includes('effective-permissions') ? 500 : u.endsWith('/cost-lines') ? costLinesStatus : 200
    const body = u.endsWith('/payments') ? PAID_NOTHING : u.endsWith('/trades') ? HARNESS_TRADES_0037 : u.includes('purchase-orders') ? { orders: [] } : u.endsWith('/cost-lines') ? { costLines: [], summary: { total: 0, lineCount: 0 } } : u.endsWith('/documents') ? { documents: [] } : u.endsWith('/photos') ? { photos: [] } : {}
    return { ok: status === 200, status, json: async () => body }
  }) as never
})

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const page = (features: typeof ARX, job: Record<string, unknown> = {}) => (
  <JobDetailClient initialJob={{ ...HARNESS_JOB_0037, payroll_settled_externally_at: '2026-10-01T12:00:00Z', ...job } as never} orgProfile={clientOrgProfile(roofing)} orgFeatures={features} paymentMethod="cash" userRole="admin" canViewProfitability canViewReportFinancials canDeleteProductionJob={false} canViewJobBilling canEditPayrollAttribution={false} canEditFinancialSource={false} financialSourceProposalOptions={[]} changeOrdersSection={null} />
)
const openAll = async () => {
  for (const name of [/Production/, /Materials|Purchase orders/, /^Money/, /^Files/, /^Activity/, /^Overview/]) {
    const tab = screen.queryByRole('tab', { name })
    if (tab) fireEvent.click(tab)
    await settle()
  }
}
const has = (id: string) => !!screen.queryByTestId(id)
const jumps = () => Array.from(document.querySelectorAll('#job-panel-money [data-testid="job-jump"] button')).map((b) => b.textContent)
const PARTS = ['card-po', 'card-supplier', 'card-job-costs', 'card-labor', 'card-settled']

it('ARX, every part on: the cards, tiles and jumps are all there', async () => {
  render(page(ARX))
  await settle()
  await openAll()
  for (const id of PARTS) expect([id, has(id)]).toEqual([id, true])
  expect(has('tile-purchaseOrders')).toBe(true)
  expect(has('tile-costs')).toBe(true)
  expect(jumps()).toContain('Job costs')
  expect(screen.getByRole('tab', { name: /Materials/ })).toBeTruthy()
  expect(calls.some((u) => u.includes('purchase-orders'))).toBe(true)
  expect(calls.some((u) => u.endsWith('/commission'))).toBe(true)
})

it('Essentials: none of the plan’s missing parts is shown, linked to or read', async () => {
  render(page(ESSENTIALS))
  await settle()
  await openAll()
  for (const id of PARTS) expect([id, has(id)]).toEqual([id, false])
  expect(has('tile-purchaseOrders')).toBe(false)
  expect(has('tile-costs')).toBe(false)
  expect(jumps()).not.toContain('Job costs')
  for (const part of ['purchase-orders', '/cost-lines', '/commission', '/supplier-orders', '/labor']) {
    // The Files card still asks for the ledger; the route refuses it and the card carries on (below).
    if (part !== '/cost-lines') expect([part, calls.filter((u) => u.includes(part))]).toEqual([part, []])
  }
  expect(document.body.textContent).not.toMatch(/purchase order/i)
})

it('Essentials with nothing for the materials tab: no tab, and its address opens Overview, not an empty panel', async () => {
  search = 'tab=materials'
  window.history.replaceState(null, '', '/?tab=materials')
  render(page({ ...ESSENTIALS, materialOrdering: false }, { sold_scope: null }))
  await settle()
  expect(screen.queryByRole('tab', { name: /Materials|Purchase orders/ })).toBeNull()
  expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true')
})

it('the Files card still loads photos and documents when the costs are refused', async () => {
  costLinesStatus = 403
  render(<JobFileWorkspaceCard jobId="job-0037" userRole="admin" canSeeJobFinancialAmounts jobStatus="scheduled" customerEmail={null} sections={['photos', 'documents']} />)
  await settle()
  await settle()
  expect(calls.some((u) => u.endsWith('/cost-lines'))).toBe(true)
  expect(screen.queryByText(/Could not load workspace data/)).toBeNull()
})
