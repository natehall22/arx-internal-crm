/** @jest-environment jsdom */
/**
 * The review of the tabbed job page. Real next/link over a mocked app router, so "does the tap also navigate" is the
 * router's own answer; one shared memory photo store stands in for the phone's.
 */
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import JobDetailClient from '@/app/ops/jobs/[id]/JobDetailClient'
import FileHeader from '@/components/customer-file/FileHeader'
import { readFileSync } from 'fs'
import { HARNESS_FILE_CTX, HARNESS_JOB_0037, HARNESS_TRADES_0037 } from '@/e2e/fixtures'
import { pickJobNext } from '@/lib/customer-file/job-next'
import { fireQuickAction } from '@/lib/customer-file/quick-events'
import { countAtLeast, jobNeeds, ROUTE_LIMITS } from '@/lib/job-overview'
import { enqueuePhotos, memoryPhotoStore } from '@/lib/job-photo-queue'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'
import { useTimeClockQueue } from '@/lib/time-clock-queue'

let search = ''
const push = jest.fn()
const router = { push, replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(async () => {}), back: jest.fn(), forward: jest.fn() }
jest.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/c/c1/d/d2',
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(search),
  notFound: jest.fn(),
  redirect: jest.fn(),
}))
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { error: jest.fn(), success: jest.fn() }) }))
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: jest.fn(async () => true) }))
jest.mock('@/components/ops/PurchaseOrdersCard', () => ({ __esModule: true, default: () => null }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))
const mockPhotos = { store: null as unknown }
jest.mock('@/lib/job-photo-queue', () => {
  const real = jest.requireActual('@/lib/job-photo-queue')
  return { ...real, memoryPhotoStore: () => (mockPhotos.store ??= real.memoryPhotoStore()) }
})

const summary = (collected: number, over: Record<string, unknown> = {}) => ({ payments: collected ? [{ id: 'p1', amount_cents: collected, funding_status: 'cleared', payment_type: 'deposit', received_at: '2026-10-02T12:00:00Z' }] : [], collected_cents: collected, collected_dollars: collected / 100, sale_amount_cents: 1632500, sale_amount_dollars: 16325, remaining_cents: 1632500 - collected, remaining_dollars: (1632500 - collected) / 100, payment_count: collected ? 1 : 0, paid_in_full: collected >= 1632500, ...over })
let calls: string[] = []
let payments: () => unknown = () => summary(0)
beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as never
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} } as never
})
beforeEach(() => {
  search = ''
  calls = []
  payments = () => summary(0)
  push.mockClear()
  window.history.replaceState(null, '', '/')
  global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    const u = String(url)
    const body = u.endsWith('/payments') ? payments() : u.endsWith('/trades') ? HARNESS_TRADES_0037 : {}
    const ok = !u.endsWith('/photos/register')
    return { ok, status: ok ? 200 : 500, json: async () => body }
  }) as never
})

const page = (job: Record<string, unknown> = {}, props: Record<string, unknown> = {}) => (
  <JobDetailClient embedded initialJob={{ ...HARNESS_JOB_0037, ...job } as never} orgProfile={clientOrgProfile(resolveOrgProfile({}))} paymentMethod="finance" userRole="admin" canViewProfitability={false} canDeleteProductionJob={false} canViewJobBilling canEditPayrollAttribution={false} canEditFinancialSource={false} financialSourceProposalOptions={[]} changeOrdersSection={null} {...props} />
)
const header = (next: object) => <FileHeader ctx={{ ...HARNESS_FILE_CTX, pinned: [], job: { ...HARNESS_FILE_CTX.job, id: 'job-0037' }, next } as never} />
const withRouter = (ui: React.ReactNode) => <AppRouterContext.Provider value={router as never}>{ui}</AppRouterContext.Provider>
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const selected = () => screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')!.id

describe('H1: the file header’s Mark done with the job already on screen', () => {
  const next = { label: 'Mark done', tab: 'job', act: 'complete' }

  it('does it here and does not navigate', async () => {
    render(withRouter(<>{header(next)}{page({ status: 'in_progress' })}</>))
    await settle()
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: /Mark done/ })) })
    expect(await screen.findByRole('button', { name: 'Complete Anyway' })).toBeTruthy()
    expect(push).not.toHaveBeenCalled()
  })

  it('with the job not on screen, the link opens it', async () => {
    render(withRouter(header(next)))
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: /Mark done/ })) })
    expect(push).toHaveBeenCalledWith('/c/c1/d/d2/job?tab=overview', expect.anything())
  })
})

describe('H2: the header’s step names the job tab, and the page follows the address', () => {
  const input = { jobStatus: 'sold', trades: [], materialsKey: 'not_ordered' as const, materialsStep: true, balanceOwedCents: null, todayYmd: '2026-12-28', allowed: ['crews' as const, 'materials' as const] }
  const job = { id: 'j', status: 'sold', scheduled_date: null, materials_status: 'not_ordered' }

  it('carries the tab', () => {
    expect(pickJobNext(job, null, input)).toMatchObject({ label: 'Order materials', tab: 'job', jobTab: 'materials' })
    const late = { ...input, jobStatus: 'scheduled', materialsKey: 'received' as const, trades: [{ status: 'pending', scheduled_date: '2026-12-01', install_days: 1 }] }
    expect(pickJobNext({ ...job, status: 'scheduled' }, null, late)).toMatchObject({ label: 'Update the crew date', tab: 'job', jobTab: 'crews' })
  })

  it('links to it', () => {
    render(header({ label: 'Order materials', tab: 'job', jobTab: 'materials' }))
    expect(screen.getByRole('link', { name: /Order materials/ }).getAttribute('href')).toBe('/c/c1/d/d2/job?tab=materials')
  })

  it('a changed ?tab= switches the mounted page, again after the person moved away', async () => {
    const r = render(page())
    await settle()
    expect(selected()).toBe('job-tab-overview')
    for (const tab of ['materials', 'overview', 'materials', 'money']) {
      search = `tab=${tab}`
      await act(async () => { r.rerender(page()) })
      expect(selected()).toBe(`job-tab-${tab}`)
    }
  })

  it('the arrow keys move along the tabs', async () => {
    render(page())
    await settle()
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Overview' }), { key: 'ArrowRight' })
    expect(selected()).toBe('job-tab-crews')
    fireEvent.keyDown(screen.getByRole('tab', { name: /Production/ }), { key: 'End' })
    expect(selected()).toBe('job-tab-files')
  })
})

describe('M2 and M3: the paid banner and Mark Job Complete', () => {
  it('the banner’s Payments opens Money before it has ever been opened', async () => {
    payments = () => summary(1632500)
    render(page({ status: 'scheduled' }))
    fireEvent.click(within(await screen.findByTestId('job-paid-line')).getByRole('button', { name: 'Payments' }))
    expect(selected()).toBe('job-tab-money')
  })

  it.each([['the gold button', 'Mark Job Complete', 'in_progress'], ['the banner', 'Mark job complete', 'scheduled']])('%s reads the payments again: one undone since the page loaded still asks about the balance', async (_, name, status) => {
    let reads = 0
    payments = () => (reads++ === 0 ? summary(1632500) : summary(0))
    render(page({ status }))
    await screen.findByText(/paid in full/i, { selector: 'span' }).catch(() => null)
    await settle()
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name })[0]) })
    expect(await screen.findByRole('button', { name: 'Complete Anyway' })).toBeTruthy()
    expect(calls.some((c) => c.startsWith('PATCH'))).toBe(false)
  })
})

describe('M4: background work does not wait for its tab', () => {
  it('waiting photos send on any tab, and Overview says how many wait', async () => {
    const store = memoryPhotoStore()
    await enqueuePhotos(store, [{ jobId: 'job-0037', file: new File(['x'], 'a.jpg', { type: 'image/jpeg' }), tag: null, workOrderId: null, filename: 'a.jpg' }])
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    render(page({}, { initialTab: 'materials' }))
    await waitFor(() => expect(calls).toContain('POST /api/ops/jobs/job-0037/photos/register'))
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    expect(await screen.findByText(/1 photo saved on this phone/)).toBeTruthy()
  })

  it('waiting clock taps send when a link opens another tab', async () => {
    useTimeClockQueue.setState({ pending: [{ id: 't1', endpoint: '/api/time/clock', body: { tapId: 't1', action: 'clock_in' }, queuedAt: new Date().toISOString(), hold: false }], failed: [], sent: [] })
    render(page({}, { initialTab: 'materials' }))
    await waitFor(() => expect(calls).toContain('POST /api/time/clock'))
  })
})

describe('M5, M6 and the phase line', () => {
  const needs = (over: object) => jobNeeds({ attention: [], todayYmd: '2026-12-28', orders: null, changeOrders: [], invoicesOverdue: 0, permit: null, materialsLabel: '', ...over })

  it('a denied permit says denied', () => {
    expect(needs({ permit: 'denied' })[0].text).toBe('Permit was denied')
    expect(needs({ permit: 'waiting' })[0].text).toBe('Permit is waiting on approval')
  })

  it('late phases read right and open the schedule', () => {
    expect(needs({ latePhases: 2 })[0]).toMatchObject({ text: '2 phases are past their planned end', anchor: 'job-schedule' })
  })

  it('a job closed short says what was not collected', async () => {
    payments = () => summary(1562500, { paid_in_full: true })
    render(page({ status: 'collected', allow_close_with_balance: true, close_balance_by: 'u1', dealer_fee_amount: null }))
    expect((await screen.findByTestId('job-closed-short')).textContent).toBe('Closed with $700.00 not collected')
  })

  it.each([[700, 'The $700.00 difference is the lender’s fee'], [500, 'Closed with $200.00 not collected (plus $500.00 lender’s fee)']])('a lender fee of $%s is not called uncollected money', async (fee, words) => {
    payments = () => summary(1562500, { paid_in_full: true })
    render(page({ status: 'collected', allow_close_with_balance: true, close_balance_by: 'u1', dealer_fee_amount: fee }))
    expect((await screen.findByTestId('job-closed-short')).textContent).toBe(words)
  })

  it('a job paid in the ordinary way says nothing', async () => {
    payments = () => summary(1632500)
    render(page({ status: 'collected' }))
    await settle()
    expect(screen.queryByTestId('job-closed-short')).toBeNull()
  })
})

describe('M7: the everyday actions stay on the tab the file opens on', () => {
  it('the action box is on Overview, not Activity', () => {
    const src = readFileSync('components/customer-file/FileSinglePage.tsx', 'utf8')
    const overview = src.slice(src.indexOf('overviewSlot: ('), src.indexOf('overviewEndSlot: ('))
    const activity = src.slice(src.indexOf('notesSlot: notes ?'), src.indexOf('money: moneyRead.title'))
    expect(overview).toContain('<QuickActionBox')
    expect(activity).not.toContain('<QuickActionBox')
  })

  it.each([false, true])('on a computer "Add note" opens Activity at the note box (already opened before: %s)', async (before) => {
    const plain = window.matchMedia
    window.matchMedia = ((q: string) => ({ ...plain(q), matches: q.includes('1024') })) as never
    render(page({}, { notesSlot: <textarea aria-label="Message" /> }))
    await settle()
    if (before) {
      fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
      fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    }
    act(() => fireQuickAction('open_notes'))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Message')))
    expect(selected()).toBe('job-tab-notes')
    window.matchMedia = plain
  })
})

it('a count cut at the route’s limit says so', () => {
  expect(countAtLeast(49, ROUTE_LIMITS.documents)).toBe(49)
  expect(countAtLeast(50, ROUTE_LIMITS.documents)).toBe('50+')
  expect(countAtLeast(200, ROUTE_LIMITS.photos)).toBe('200+')
})
