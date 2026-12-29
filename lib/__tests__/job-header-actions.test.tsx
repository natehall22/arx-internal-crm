/** @jest-environment jsdom */
/**
 * The Customer File header's gold button does the step (not just scrolls to it), and every change in the job below makes
 * the server-drawn header read again.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import JobDetailClient from '@/app/ops/jobs/[id]/JobDetailClient'
import JobTradesCard from '@/components/ops/JobTradesCard'
import JobActionLink from '@/components/customer-file/JobActionLink'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { HARNESS_JOB_0037, HARNESS_TRADES_0037 } from '@/e2e/fixtures'
import { pickJobNext } from '@/lib/customer-file/job-next'
import { askJobAction, takeJobAction } from '@/lib/customer-file/quick-events'
import { clientOrgProfile, resolveOrgProfile } from '@/lib/org-profile'

const refresh = jest.fn()
const router = { push: jest.fn(), replace: jest.fn(), refresh, prefetch: jest.fn(), back: jest.fn() }
jest.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/c/c1/d/d1/job',
  useSearchParams: () => new URLSearchParams(),
  notFound: jest.fn(),
  redirect: jest.fn(),
}))
const toastError = jest.fn()
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { error: (m: string) => toastError(m), success: jest.fn() }) }))
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: jest.fn(async () => true) }))
jest.mock('@/components/ops/PurchaseOrdersCard', () => ({ __esModule: true, default: () => null }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))

const trade = (id: string, over: Record<string, unknown> = {}) => ({ ...HARNESS_TRADES_0037.trades[0], id, status: 'pending', scheduled_date: null, sub: null, ...over })
let trades: unknown = HARNESS_TRADES_0037
let calls: string[] = []
beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as never
  window.HTMLElement.prototype.scrollIntoView = () => {}
})
beforeEach(() => {
  refresh.mockClear()
  toastError.mockClear()
  ;(confirmDialog as jest.Mock).mockClear()
  trades = HARNESS_TRADES_0037
  calls = []
  global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    const body = String(url).endsWith('/payments') ? { payments: [], collected_cents: 0, collected_dollars: 0, sale_amount_cents: 1632500, sale_amount_dollars: 16325, remaining_cents: 1632500, remaining_dollars: 16325, payment_count: 0, paid_in_full: false } : String(url).endsWith('/trades') ? trades : String(url) === '/api/ops/jobs/job-0037' && !init?.method ? { job: { ...HARNESS_JOB_0037, status: 'complete' } } : {}
    return { ok: true, status: 200, json: async () => body }
  }) as never
})

describe('the header’s step button', () => {
  it('knows which next step it can do itself', () => {
    const input = { jobStatus: 'sold', trades: [], materialsKey: null, materialsStep: false, balanceOwedCents: null, todayYmd: '2026-12-28', allowed: ['crews', 'money'] }
    expect(pickJobNext({ status: 'sold' } as never, null, input as never)).toEqual({ label: 'Schedule the crew', tab: 'job', jobTab: 'crews', act: 'schedule' })
  })

  it('the ask is for one job and is taken once', () => {
    askJobAction('j1', 'complete')
    expect(takeJobAction('j2')).toBeNull()
    expect(takeJobAction('j1')).toBe('complete')
    expect(takeJobAction('j1')).toBeNull()
  })

  it('one unscheduled crew: opens its schedule dialog', async () => {
    trades = { canEdit: true, orgTrades: HARNESS_TRADES_0037.orgTrades, trades: [trade('t1')] }
    render(<JobTradesCard jobId="j1" jobLabel="J" scheduleAsk={1} />)
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('several: leaves the list to choose from', async () => {
    trades = { canEdit: true, orgTrades: HARNESS_TRADES_0037.orgTrades, trades: [trade('t1'), trade('t2', { trade: 'gutters' })] }
    render(<JobTradesCard jobId="j1" jobLabel="J" scheduleAsk={1} />)
    await waitFor(() => expect(calls.some((c) => c.endsWith('/trades'))).toBe(true))
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('"mark done" runs the page’s own Mark Job Complete, with its question, then the header reads again', async () => {
    askJobAction('job-0037', 'complete')
    render(
      <JobDetailClient embedded initialJob={HARNESS_JOB_0037 as never} orgProfile={clientOrgProfile(resolveOrgProfile({}))} paymentMethod="finance" userRole="admin" canViewProfitability={false} canDeleteProductionJob={false} canViewJobBilling={false} canEditPayrollAttribution={false} canEditFinancialSource={false} financialSourceProposalOptions={[]} changeOrdersSection={null} />
    )
    await waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1))
    expect((confirmDialog as jest.Mock).mock.calls[0][0].title).toContain('marked done')
    // Money is still owed on this job: the page's own window asks too, and nothing is written until it is answered.
    const anyway = await screen.findByRole('button', { name: 'Complete Anyway' })
    expect(calls.some((c) => c.startsWith('PATCH'))).toBe(false)
    expect(refresh).not.toHaveBeenCalled()
    await act(async () => { anyway.click() })
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(calls.some((c) => c.startsWith('PATCH /api/ops/jobs/job-0037'))).toBe(true)
  })

  it('answering no completes nothing', async () => {
    ;(confirmDialog as jest.Mock).mockResolvedValueOnce(false)
    askJobAction('job-0037', 'complete')
    render(
      <JobDetailClient embedded initialJob={HARNESS_JOB_0037 as never} orgProfile={clientOrgProfile(resolveOrgProfile({}))} paymentMethod="finance" userRole="admin" canViewProfitability={false} canDeleteProductionJob={false} canViewJobBilling={false} canEditPayrollAttribution={false} canEditFinancialSource={false} financialSourceProposalOptions={[]} changeOrdersSection={null} />
    )
    await waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1))
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(calls.some((c) => c.startsWith('PATCH'))).toBe(false)
  })

  const page = (billing = false) => (
    <JobDetailClient embedded initialJob={HARNESS_JOB_0037 as never} orgProfile={clientOrgProfile(resolveOrgProfile({}))} paymentMethod="finance" userRole="admin" canViewProfitability={false} canDeleteProductionJob={false} canViewJobBilling={billing} canEditPayrollAttribution={false} canEditFinancialSource={false} financialSourceProposalOptions={[]} changeOrdersSection={null} />
  )
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

  it('a second tap while the first is being answered is dropped', async () => {
    let answer: (v: boolean) => void = () => {}
    ;(confirmDialog as jest.Mock).mockImplementationOnce(() => new Promise<boolean>((r) => { answer = r }))
    askJobAction('job-0037', 'complete')
    render(page())
    await waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1))
    await act(async () => { askJobAction('job-0037', 'complete') })
    await settle()
    expect(confirmDialog).toHaveBeenCalledTimes(1)
    await act(async () => { answer(false) })
  })

  it.each(['payments', 'trades'])('a tap when the %s read failed says so and never fires later', async (failed) => {
    const ok = global.fetch as jest.Mock
    global.fetch = jest.fn(async (url: string, init?: { method?: string }) => (String(url).endsWith(`/${failed}`) ? { ok: false, status: 500, json: async () => ({}) } : ok(url, init))) as never
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    askJobAction('job-0037', 'complete')
    render(page(true))
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringContaining('Could not load')))
    await settle()
    expect(confirmDialog).not.toHaveBeenCalled()
  })

  it('a payment undone since the page read them: the tap reads again and still asks about the balance', async () => {
    const ok = global.fetch as jest.Mock
    const paid = { payments: [], collected_cents: 1632500, collected_dollars: 16325, sale_amount_cents: 1632500, sale_amount_dollars: 16325, remaining_cents: 0, remaining_dollars: 0, payment_count: 1, paid_in_full: true }
    let reads = 0
    global.fetch = jest.fn(async (url: string, init?: { method?: string }) => (String(url).endsWith('/payments') && reads++ === 0 ? { ok: true, status: 200, json: async () => paid } : ok(url, init))) as never
    render(page(true))
    await settle()
    await act(async () => { askJobAction('job-0037', 'complete') })
    expect(await screen.findByRole('button', { name: 'Complete Anyway' })).toBeTruthy()
    expect(calls.some((c) => c.startsWith('PATCH'))).toBe(false)
  })

  it('a Ctrl or Cmd click only opens the link', () => {
    render(<JobActionLink href="#" jobId="j9" action="complete">Go</JobActionLink>)
    fireEvent.click(screen.getByText('Go'), { ctrlKey: true })
    fireEvent.click(screen.getByText('Go'), { metaKey: true })
    expect(takeJobAction('j9')).toBeNull()
    fireEvent.click(screen.getByText('Go'))
    expect(takeJobAction('j9')).toBe('complete')
  })
})
