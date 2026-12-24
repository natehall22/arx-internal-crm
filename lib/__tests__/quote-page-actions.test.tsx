/** The staff quote page: "Mark as sent" emails nothing and says so; delivery stays a visible button; a tax-off quote shows no zero tax row. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const features = { quoteApproval: false }
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }), useParams: () => ({ id: 'p1' }), usePathname: () => '/proposals/p1', useSearchParams: () => new URLSearchParams() }))
jest.mock('@/components/Nav', () => function Stub() { return null })
jest.mock('@/hooks/useOrgFeatures', () => ({
  useOrgFeatures: () => features,
  useOrgProfile: () => jest.requireActual('@/lib/org-profile').resolveOrgProfile({}),
  useOrgBrandNames: () => ({ original: false }),
  useOrgTimeZone: () => 'America/New_York',
  useRoofingWord: () => (a: string) => a,
}))
jest.mock('@/components/proposals/ProposalSnapshotHistory', () => function Stub() { return null })
jest.mock('@/components/quotes/PriceApprovalCard', () => function Stub() { return null })
jest.mock('@/components/quotes/QuoteLinkCard', () => function Stub() { return <div>link card</div> })
jest.mock('@/components/proposal-pdf-render', () => ({ renderProposalPdfBlob: jest.fn() }))
const toastOk = jest.fn()
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { success: (m: string) => toastOk(m), error: jest.fn() }) }))

import QuotePage from '@/app/proposals/[id]/page'

const proposal = { id: 'p1', proposal_number: 'Q-1', customer_name: 'Pat Lee', customer_address: '1 Main St', title: 'Quote', status: 'draft', subtotal: 1000, discount_amount: 0, discount_percent: 0, tax_rate: 0, tax_amount: 0, total: 1000, created_at: '2026-11-01T12:00:00Z', created_by: 'u1', opportunity_id: 'o1' }
const calls: Array<{ url: string; method: string; body: any }> = []
let company: Record<string, unknown> = { name: 'Co' }

beforeEach(() => {
  calls.length = 0
  toastOk.mockClear()
  features.quoteApproval = false
  company = { name: 'Co' }
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null })
    return { ok: true, status: 200, json: async () => ({ proposal, lineItems: [], company, role: 'sales_rep', current_user_id: 'u1' }) }
  }) as never
})

it('Mark as sent patches the status once and says nothing was emailed', async () => {
  render(<QuotePage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Mark as sent' }))
  await waitFor(() => expect(toastOk).toHaveBeenCalledWith('Marked as sent. Nothing was emailed.'))
  const patches = calls.filter((c) => c.method === 'PATCH')
  expect(patches).toHaveLength(1)
  expect(patches[0].body).toEqual({ status: 'sent' }) // the date is the server's
})

it('with online approval off, Download PDF is a button on the page, not a menu row', async () => {
  render(<QuotePage />)
  expect(await screen.findByRole('button', { name: 'Download PDF' })).toBeTruthy()
})

it('with online approval on, the link card delivers and the PDF stays in More', async () => {
  features.quoteApproval = true
  render(<QuotePage />)
  expect(await screen.findByText('link card')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Download PDF' })).toBeNull()
})

it('shows a zero tax row only for a company that has sales tax on', async () => {
  const on = render(<QuotePage />)
  await screen.findByText('Investment Summary')
  expect(on.getByText(/^Tax \(/)).toBeTruthy()
  on.unmount()
  company = { name: 'Co', sales_tax_off: true }
  const off = render(<QuotePage />)
  await screen.findByText('Investment Summary')
  expect(off.queryByText(/^Tax \(/)).toBeNull()
  off.unmount()
  proposal.tax_rate = 6
  proposal.tax_amount = 60
  render(<QuotePage />)
  await screen.findByText('Investment Summary')
  expect(screen.getByText('Tax (6%)')).toBeTruthy()
  proposal.tax_rate = 0
  proposal.tax_amount = 0
})
