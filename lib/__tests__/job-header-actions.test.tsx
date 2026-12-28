/** @jest-environment jsdom */
/**
 * The Customer File header's gold button does the step (not just scrolls to it), and every change in the job below makes
 * the server-drawn header read again.
 */
import { act, render, screen, waitFor } from '@testing-library/react'

import JobDetailClient from '@/app/ops/jobs/[id]/JobDetailClient'
import JobTradesCard from '@/components/ops/JobTradesCard'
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
  ;(confirmDialog as jest.Mock).mockClear()
  trades = HARNESS_TRADES_0037
  calls = []
  global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    const body = String(url).endsWith('/trades') ? trades : String(url) === '/api/ops/jobs/job-0037' && !init?.method ? { job: { ...HARNESS_JOB_0037, status: 'complete' } } : {}
    return { ok: true, status: 200, json: async () => body }
  }) as never
})

describe('the header’s step button', () => {
  it('knows which next step it can do itself', () => {
    const input = { jobStatus: 'sold', trades: [], materialsKey: null, materialsStep: false, balanceOwedCents: null, todayYmd: '2026-12-28', allowed: ['crews', 'money'] }
    expect(pickJobNext({ status: 'sold' } as never, null, input as never)).toEqual({ label: 'Schedule the crew', tab: 'job', act: 'schedule' })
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
})
