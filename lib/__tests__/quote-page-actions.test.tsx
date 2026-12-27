/** The staff quote page: "Mark as presented or sent" emails nothing and says so; delivery stays a visible button; a tax-off quote shows no zero tax row. */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const features = { quoteApproval: false }
const brand = { original: false }
let extra: Record<string, unknown> = {}
let lines: Array<Record<string, unknown>> = []
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }), useParams: () => ({ id: 'p1' }), usePathname: () => '/proposals/p1', useSearchParams: () => new URLSearchParams() }))
jest.mock('@/components/Nav', () => function Stub() { return null })
jest.mock('@/hooks/useOrgFeatures', () => ({
  useOrgFeatures: () => features,
  useOrgProfile: () => jest.requireActual('@/lib/org-profile').resolveOrgProfile({}),
  useOrgBrandNames: () => brand,
  useOrgTimeZone: () => 'America/New_York',
  useRoofingWord: () => (a: string) => a,
}))
jest.mock('@/components/proposals/ProposalSnapshotHistory', () => function Stub() { return null })
jest.mock('@/components/quotes/PriceApprovalCard', () => function Stub() { return null })
jest.mock('@/components/quotes/QuoteLinkCard', () => ({ __esModule: true, default: function Stub() { return <div>link card</div> }, MARK_SENT_LABEL: jest.requireActual('@/components/quotes/QuoteLinkCard').MARK_SENT_LABEL }))
jest.mock('@/components/contracts/ContractModal', () => function Stub({ isOpen }: { isOpen: boolean }) { return isOpen ? <div>contract form</div> : null })
jest.mock('@/components/proposal-pdf-render', () => ({ renderProposalPdfBlob: jest.fn() }))
const toastOk = jest.fn()
const toastPlain = jest.fn()
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign((m: string) => toastPlain(m), { success: (m: string) => toastOk(m), error: jest.fn() }) }))

import QuotePage from '@/app/proposals/[id]/page'

const proposal = { id: 'p1', proposal_number: 'Q-1', customer_name: 'Pat Lee', customer_address: '1 Main St', title: 'Quote', status: 'draft', subtotal: 1000, discount_amount: 0, discount_percent: 0, tax_rate: 0, tax_amount: 0, total: 1000, created_at: '2026-11-01T12:00:00Z', created_by: 'u1', opportunity_id: 'o1' }
const calls: Array<{ url: string; method: string; body: any }> = []
let company: Record<string, unknown> = { name: 'Co' }

beforeEach(() => {
  calls.length = 0
  toastOk.mockClear()
  features.quoteApproval = false
  company = { name: 'Co' }
  brand.original = false
  extra = {}
  lines = []
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null })
    return { ok: true, status: 200, json: async () => ({ proposal: { ...proposal, ...(extra.proposal as object) }, lineItems: lines, company, role: (extra.role as string) ?? 'sales_rep', current_user_id: 'u1', already: extra.already, agreement: extra.agreement ?? null }) }
  }) as never
})

describe('"Mark as presented or sent" on a saved quote', () => {
  const mark = 'Mark as presented or sent'
  it.each([['online approval off', false], ['online approval on', true]])('%s: in the Next step card, at the top on phones, not in More; one tap patches the status once', async (_n, on) => {
    features.quoteApproval = on
    render(<QuotePage />)
    await screen.findByText('Investment Summary')
    // Two places for one action, never both on screen: the top row on phones, the Next step card from 1024px.
    const top = within(screen.getByTestId('quote-send-row')).getByRole('button', { name: mark })
    const card = within(screen.getByTestId('quote-next')).getByRole('button', { name: mark })
    expect(screen.getByTestId('quote-send-row').className).toMatch(/\blg:hidden\b/)
    expect(card.className).toMatch(/\bmax-lg:hidden\b/)
    expect(top.compareDocumentPosition(screen.getByText('Investment Summary')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(!!screen.queryByRole('link', { name: 'Send proposal' })).toBe(on)
    openMore()
    expect(screen.getAllByText(mark)).toHaveLength(2)
    const button = on ? top : card
    extra = { proposal: { status: 'sent', sent_at: '2026-12-24T15:00:00Z' } }
    fireEvent.click(button)
    fireEvent.click(button)
    await waitFor(() => expect(toastOk).toHaveBeenCalledWith('Marked as sent. Nothing was emailed.'))
    const patches = calls.filter((c) => c.method === 'PATCH')
    expect(patches).toHaveLength(1)
    expect(patches[0].body).toEqual({ status: 'sent' }) // the date is the server's
    await screen.findByText('Investment Summary')
    expect(screen.queryByRole('button', { name: mark })).toBeNull()
    expect(screen.getByText(/^Sent on /)).toBeTruthy()
  })
  it('it is the one gold button; Create Contract is plain until the quote is presented', async () => {
    brand.original = true
    const gold = /look-btn-primary/
    const view = render(<QuotePage />)
    await screen.findByText('Investment Summary')
    const next = within(screen.getByTestId('quote-next'))
    expect(next.getByRole('button', { name: mark }).className).toMatch(gold)
    expect(next.getByRole('button', { name: 'Create Contract' }).className).not.toMatch(gold)
    view.unmount()
    extra = { proposal: { status: 'sent' } }
    render(<QuotePage />)
    expect((await screen.findByRole('button', { name: 'Create Contract' })).className).toMatch(gold)
  })
  it('the customer approved while the page was open: it says so and reloads as approved', async () => {
    features.quoteApproval = true
    render(<QuotePage />)
    const [button] = await screen.findAllByRole('button', { name: mark })
    extra = { proposal: { status: 'accepted', accepted_at: '2026-12-24T15:00:00Z' }, already: 'Already approved' }
    fireEvent.click(button)
    await waitFor(() => expect(toastPlain).toHaveBeenCalledWith('Already approved'))
    expect(await screen.findByText('Accepted')).toBeTruthy()
    expect(screen.queryByRole('button', { name: mark })).toBeNull()
    expect(toastOk).not.toHaveBeenCalled()
  })
  it.each(['sent', 'viewed', 'accepted', 'declined'])('a %s quote has no such button', async (status) => {
    features.quoteApproval = true
    extra = { proposal: { status } }
    render(<QuotePage />)
    await screen.findByText('Investment Summary')
    expect(screen.queryByRole('button', { name: mark })).toBeNull()
  })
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

const openMore = () => fireEvent.click(screen.getByRole('button', { name: /More/ }))

it('a signed agreement: the next step is View project once, and Create Contract is only in More', async () => {
  brand.original = true
  extra = { proposal: { status: 'accepted', project_id: 'pr1' }, agreement: { state: 'signed', pdfUrl: null } }
  render(<QuotePage />)
  expect(await screen.findByText('The agreement is signed.')).toBeTruthy()
  expect(screen.getAllByRole('link', { name: /view project/i })).toHaveLength(1)
  expect(screen.queryByRole('button', { name: 'Create Contract' })).toBeNull()
  openMore()
  fireEvent.click(screen.getByRole('button', { name: 'Create Contract' }))
  expect(await screen.findByText('contract form')).toBeTruthy()
})

it('an agreement waiting for a signature says so and links to it', async () => {
  brand.original = true
  extra = { proposal: { status: 'accepted' }, agreement: { state: 'waiting', pdfUrl: null } }
  render(<QuotePage />)
  expect(await screen.findByText(/Waiting for the customer’s signature/)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'View agreement' }).getAttribute('href')).toBe('/opportunities/o1')
  expect(screen.queryByRole('button', { name: 'Create Contract' })).toBeNull()
})

it('with no agreement yet, Create Contract stays the next step', async () => {
  brand.original = true
  extra = { proposal: { status: 'accepted' } }
  render(<QuotePage />)
  expect(await screen.findByRole('button', { name: 'Create Contract' })).toBeTruthy()
})

it('a percentage line reads 3%, never $3.00', async () => {
  extra = { role: 'admin' }
  lines = [{ id: 'l1', category: 'addons', name: 'Card fee', unit: 'percent', quantity: 1, unit_price: 3, line_total: 30 }]
  render(<QuotePage />)
  expect((await screen.findAllByText('3%')).length).toBeGreaterThan(0)
  expect(screen.getByText('3% of total')).toBeTruthy()
  expect(screen.queryByText('$3.00')).toBeNull()
})

it('the send link says "Send again" once the customer was sent the quote', async () => {
  features.quoteApproval = true
  extra = { proposal: { status: 'viewed', sent_at: '2026-12-20T15:00:00Z' } }
  render(<QuotePage />)
  await screen.findByText('Investment Summary')
  expect(screen.getByRole('link', { name: 'Send again' }).getAttribute('href')).toBe('#next-step')
  expect(screen.queryByRole('link', { name: 'Send proposal' })).toBeNull()
})
