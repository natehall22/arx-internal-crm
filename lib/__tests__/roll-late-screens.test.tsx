/** @jest-environment jsdom */
/** The job header's Roll with 0 / 1 / 2 late crews, the days-left question, and "Rolled N×" on a Projects card and row. */
import { act, fireEvent, render, screen } from '@testing-library/react'

import JobDetailClient from '@/app/ops/jobs/[id]/JobDetailClient'
import { WorkRow, type WorkListContext } from '@/components/ops/WorkList'
import MoveHistory from '@/components/schedule/MoveHistory'
import RollButton from '@/components/schedule/RollButton'
import { HARNESS_JOB_0037, HARNESS_OPS_JOBS } from '@/e2e/fixtures'
import { resetOrgFeaturesCacheForTests } from '@/hooks/useOrgFeatures'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/ops/jobs/job-0037',
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(''),
  notFound: jest.fn(),
  redirect: jest.fn(),
}))
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { error: jest.fn(), success: jest.fn() }) }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))
jest.mock('@/components/ops/PurchaseOrdersCard', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/project-tools/BudgetCard', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/project-tools/SelectionsCard', () => ({ __esModule: true, default: () => null }))

const roofing = resolveOrgProfile({})
const crew = (id: string, over: Record<string, unknown> = {}) => ({ id, work_order_number: id, trade: 'roofing', trade_source: 'auto', status: 'scheduled', scheduled_date: '2026-12-28', scheduled_time_start: null, install_days: 1, completed_at: null, sub: null, calendar_sync_error: null, has_calendar_event: false, missing_photo_tags: [], photo_count: 0, crew_link_url: null, roll_count: 0, ...over })
const late = (id: string, over: Record<string, unknown> = {}) => crew(id, { roll_late: true, can_roll: true, roll_to: '2027-01-01', roll_days: null, ...over })
let trades: unknown[] = []
let jobRolls = 0
let posts: Array<{ url: string; body: unknown }> = []
beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as never
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} } as never
})
beforeEach(() => {
  trades = []
  jobRolls = 0
  posts = []
  resetOrgFeaturesCacheForTests()
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    if (init?.method === 'POST') posts.push({ url: u, body: JSON.parse(String(init.body)) })
    const status = u.includes('effective-permissions') ? 500 : 200
    const body = u.endsWith('/roll') ? { ok: true, to: '2027-01-01' } : u.endsWith('/trades') ? { trades, canEdit: true, rollEnabled: true, job_rolls: jobRolls } : u.includes('purchase-orders') ? { orders: [] } : u.endsWith('/invoices') ? { invoices: [], owed: {} } : u.endsWith('/payments') ? { payments: [], paid_in_full: false, sale_amount_cents: 0, collected_cents: 0, remaining_cents: 0 } : {}
    return { ok: status === 200, status, json: async () => body }
  }) as never
})

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const open = async (job: Record<string, unknown> = {}) => {
  render(<JobDetailClient initialJob={{ ...HARNESS_JOB_0037, status: 'in_progress', ...job } as never} orgProfile={clientOrgProfile(roofing)} orgFeatures={{ ...roofing.features, servicePlans: true, lateRolls: true }} paymentMethod="cash" userRole="admin" canViewProfitability canViewReportFinancials canDeleteProductionJob={false} canViewJobBilling canEditPayrollAttribution={false} canEditFinancialSource={false} financialSourceProposalOptions={[]} changeOrdersSection={null} />)
  await settle()
}
const header = () => screen.getByTestId('job-next')
const headerRoll = () => Array.from(header().querySelectorAll('button')).find((b) => b.textContent?.startsWith('Roll'))

it('no late crew: no Roll in the header', async () => {
  trades = [crew('w1', { can_roll: true, roll_late: false, roll_to: '2027-01-01' })]
  await open()
  expect(headerRoll()).toBeUndefined()
})

it('one late crew: the header says where it goes, opens the reasons there and rolls that crew', async () => {
  trades = [late('w1')]
  await open()
  expect(headerRoll()!.textContent).toBe('Roll to Fri, Jan 1')
  fireEvent.click(headerRoll()!)
  await act(async () => { fireEvent.click(header().querySelector('[role="group"] button')!) })
  await settle()
  expect(posts).toEqual([{ url: '/api/ops/work-orders/w1/roll', body: { reason: 'site_not_ready', from: '2026-12-28' } }])
})

it('two late crews: the header opens the crews instead', async () => {
  trades = [late('w1'), late('w2', { trade: 'gutters' })]
  await open()
  expect(headerRoll()!.textContent).toBe('Roll')
  fireEvent.click(headerRoll()!)
  expect(posts).toEqual([])
  expect(screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')!.id).toBe('job-tab-crews')
})

it('someone who may not edit jobs, or a company not offered rolls, sees no button', async () => {
  trades = [crew('w1', { can_roll: false, roll_late: true })]
  await open()
  expect(screen.queryByRole('button', { name: /^Roll/ })).toBeNull()
})

it('a job marked complete shows none, even before the crews are read again', async () => {
  trades = [late('w1')]
  await open({ status: 'complete' })
  expect(headerRoll()).toBeUndefined()
})

it('"Rolled N×" sits in the header for the job, and nothing at 0', async () => {
  trades = [crew('w1')]
  await open()
  expect(screen.queryByText(/Rolled \d/)).toBeNull()
})

it('"Rolled 4×" in the header', async () => {
  trades = [crew('w1')]
  jobRolls = 4
  await open()
  expect(screen.getByRole('button', { name: 'Rolled 4×' })).toBeTruthy()
})

it('the history lists the counted rolls first, then the rest; a failed read says so', async () => {
  const row = (id: string, counted: boolean) => ({ id, counted, from: '2026-12-28', to: '2026-12-29', reason: null, kind: counted ? 'roll' : 'move', by: null, at: '2026-12-28T12:00:00Z' })
  let ok = false
  global.fetch = jest.fn(async (url: string) => (String(url).includes('effective-permissions') ? { ok: true, status: 200, json: async () => ({ flags: { features: { ...roofing.features, servicePlans: true, lateRolls: true } } }) } : { ok, json: async () => ({ moves: [row('a', false), row('b', true)], cut: false }) })) as never
  render(<MoveHistory jobId="j1" rolls={1} />)
  await settle()
  const pill = screen.getByRole('button', { name: 'Rolled 1×' })
  await act(async () => { fireEvent.click(pill) })
  expect(screen.getByTestId('move-history').textContent).toContain('Couldn’t load')
  expect(screen.queryByText('No moves recorded.')).toBeNull()
  ok = true
  fireEvent.click(pill)
  await act(async () => { fireEvent.click(pill) })
  const lists = screen.getByTestId('move-history').querySelectorAll('ul')
  expect(lists).toHaveLength(2)
  expect(screen.getByText('Other date changes (not counted)')).toBeTruthy()
})

it('switch off: the pill and list are the ones from before it', async () => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ moves: [{ id: 'a', from: '2026-12-28', to: '2026-12-29', reason: 'weather', kind: 'roll', by: 'Pat', at: '2026-12-28T12:00:00Z' }] }) })) as never
  const { container } = render(<MoveHistory workOrderId="w1" rolls={2} className="mt-1 block" />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Rolled 2×' })) })
  expect(container.innerHTML).toBe('<span class="mt-1 block"><button type="button" aria-expanded="true" class="inline-flex min-h-[44px] items-center rounded-full bg-[#ffedd5] px-3 text-sm font-semibold text-[#7c2d12]">Rolled 2×</button><ul class="mt-1 space-y-1 text-sm text-[#2c2c2a]"><li>Dec 28, 2026 → Dec 29, 2026 · Weather · Pat</li></ul></span>')
})

it('a multi-day crew is asked how many days are left, 1 already picked', async () => {
  const onRoll = jest.fn(async () => ({ ok: true as const, to: '2027-01-01' }))
  render(<RollButton label="Roll to Fri, Jan 1" days={[0.5, 1, 1.5, 2]} onRoll={onRoll} />)
  fireEvent.click(screen.getByRole('button', { name: 'Roll to Fri, Jan 1' }))
  expect(screen.getByRole('button', { name: '1 day' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '1½ days' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Just roll' })) })
  expect(onRoll).toHaveBeenCalledWith(null, 1.5)
})

it.each([['card'], ['row']] as const)('a Projects %s says how many times it was rolled, and nothing at 0', (layout) => {
  const ctx: WorkListContext = { clock: { todayYmd: '2026-12-31' } as never, targets: {} as never, owners: { people: [], defaultOwnerId: null, canEdit: false, onChange: () => {} }, onSchedule: () => {}, onResume: () => {}, rolls: true }
  const job = HARNESS_OPS_JOBS[0] as never as Record<string, unknown>
  const r = render(<ul><WorkRow job={{ ...job, roll_count: undefined } as never} group="scheduled" ctx={ctx} layout={layout} /></ul>)
  expect(screen.queryByTestId('rolled')).toBeNull()
  r.rerender(<ul><WorkRow job={{ ...job, roll_count: 4 } as never} group="scheduled" ctx={ctx} layout={layout} /></ul>)
  expect(screen.getByTestId('rolled').textContent).toBe('Rolled 4×')
})
