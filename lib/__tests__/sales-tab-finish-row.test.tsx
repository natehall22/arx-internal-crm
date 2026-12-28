/** The non-roofing Sales tab: the Needs you row "signed contract waiting" (spot contract:<deal>) must have something to land on. */
import { render, screen } from '@testing-library/react'

import SalesTab from '@/components/customer-file/SalesTab'
import { loadFile } from '@/lib/customer-file/load'
import { fixSpot, ROW_TARGETS } from '@/lib/needs-target'

let mockStatus = 'open'
let mockProposals: unknown[] = []
let mockDeal: object = {}
let mockUsers: unknown[] = []
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }) }))
jest.mock('@/lib/customer-file/load', () => ({ loadFile: jest.fn() }))
jest.mock('@/lib/auth', () => ({ requireAuth: async () => ({ profile: { id: 'u', role: 'owner' }, authUser: { id: 'u' } }) }))
jest.mock('@/lib/supabase/service', () => {
  const chain = (table: string): unknown => new Proxy({}, {
    get: (_, key) => {
      if (key === 'then') return (done: (v: unknown) => void) => done({ data: table === 'proposals' ? mockProposals : table === 'users' ? mockUsers : [], error: null, count: 0 })
      if (key === 'maybeSingle' || key === 'single') return async () => ({ data: table === 'opportunities' ? { id: 'd1', status: mockStatus, ...mockDeal } : table === 'leads' ? { closer_user_id: 'lead-closer', owner_user_id: 'lead-owner' } : null, error: null })
      return () => chain(table)
    },
  })
  return { createServiceClient: () => ({ from: chain }) }
})
jest.mock('@/lib/org-features-server', () => ({ getOrgFeatures: async () => ({ quoteApproval: true }) }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: async () => ({ id: 'lawn_landscape', features: { quoteApproval: true } }), pageHidden: () => true, t: (_: unknown, w: string) => w, outcomeLabel: () => '' }))
jest.mock('@/lib/signing/access', () => ({ maySendForms: async () => false }))
jest.mock('@/lib/signing/sale-flow', () => ({ loadHasSaleFlow: async () => false }))
jest.mock('@/lib/signing/agreement-form-db', () => ({ loadAgreementForms: async () => [] }))
jest.mock('@/lib/contracts/agreement-names', () => ({ withAgreementNames: async (_: unknown, __: unknown, rows: unknown[]) => rows }))
jest.mock('@/lib/customer-file/visit', () => ({ loadInspectionVisits: async () => ({ completed: false, booked: false }) }))
jest.mock('@/lib/scheduling-create-permission', () => ({ userHasSchedulingCreate: async () => false }))
jest.mock('@/lib/referral-partners', () => ({ assignedToLabel: () => '', canSetReferredBy: () => false, getPartnerAccess: async () => null }))
jest.mock('@/components/opportunities/DeleteProposalButton', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/ContractUpload', () => ({ __esModule: true, default: () => <p>finish row</p> }))
jest.mock('@/components/reminders/RemindButton', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/contracts/ContractListItem', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/signing/AgreementFormLine', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/opportunities/DealInspectionActions', () => ({ __esModule: true, default: () => null }))

// Someone who may not quote has no quotes on the file's Records list, so this section still lists them.
const ctx = (upload: unknown, viewer: object = { fieldRoleLike: true }) => ({ viewer: { orgId: 'o', ...viewer }, upload, job: null, tabs: ['overview', 'sales'], customer: { name: 'Pat', phone: null, address_text: null }, deal: { lead_id: null } })
const draw = async (upload: unknown) => {
  ;(loadFile as jest.Mock).mockResolvedValue(ctx(upload))
  return render(await SalesTab({ customerId: 'c1', dealId: 'd1' }))
}

it('wraps the finish row in the spot the Needs you row points at', async () => {
  const target = ROW_TARGETS['contracts-to-finish']
  const at = target.kind === 'spot' ? target.to({ id: 'd1', href: '/opportunities/d1' }).at[0] : ''
  expect(at).toBe(fixSpot('contract:d1'))
  const { container } = await draw({ unfinished: false, waitingFile: 'signed.pdf', mayFinish: true })
  expect(container.querySelector(`[data-fix~="${at}"]`)).toContainElement(screen.getByText('finish row'))
})
it('draws neither for someone who may not finish it', async () => {
  const { container } = await draw({ unfinished: true, waitingFile: null, mayFinish: false })
  expect(screen.queryByText('finish row')).not.toBeInTheDocument()
  expect(container.querySelector('[data-fix]')).toBeNull()
})

describe('approved with no job: the Sales card never sends anyone to the board', () => {
  afterEach(() => { mockStatus = 'open' })
  const card = async (status: string, over: object) => {
    mockStatus = status
    ;(loadFile as jest.Mock).mockResolvedValue({ ...ctx(null), ...over })
    return render(await SalesTab({ customerId: 'c1', dealId: 'd1' })).container
  }
  const board = (c: HTMLElement) => c.querySelector('a[href="/ops"]')

  it.each(['open', 'won'])('one-time quote, deal %s: the header opens the quote, this card says nothing about scheduling', async (status) => {
    const c = await card(status, { approvedNoJob: { quoteId: 'p1', oneTime: true } })
    expect(board(c)).toBeNull()
    expect(c.textContent).not.toMatch(/Schedule the work/)
  })
  it.each(['open', 'won'])('recurring service only, deal %s: no job to schedule', async (status) => {
    const c = await card(status, { approvedNoJob: { quoteId: 'p1', oneTime: false } })
    expect(c.textContent).toContain('Recurring service only, so there is no job to schedule.')
    expect(board(c)).toBeNull()
  })
  it('no pricing access: no button to the quote', async () => {
    const c = await card('won', { approvedNoJob: { quoteId: 'p1', oneTime: true, barred: true } })
    expect(c.querySelector('a[href="/proposals/p1"]')).toBeNull()
    expect(board(c)).toBeNull()
  })
  it('with a job, and for a won deal that is not this case (ARX), the card is as before', async () => {
    const won = await card('won', { job: { status: 'sold' }, tabs: ['overview', 'sales', 'job'] })
    expect(won.textContent).toContain('Schedule the work on the job.')
    expect(won.querySelector('a[href="/c/c1/d/d1/job"]')).not.toBeNull()
    expect(board(await card('won', {}))).not.toBeNull()
  })
})

describe('a quote says the same thing as the stepper', () => {
  afterEach(() => { mockStatus = 'open'; mockProposals = [] })
  const quote = (status: string, over: object = {}) => ({ id: 'p1', proposal_number: 'P-1', title: 'Mowing', status, total: 100, created_at: '2026-12-18T15:00:00Z', sent_at: null, accepted_at: null, ...over })
  const text = async (row: unknown, deal = 'open') => { mockStatus = deal; mockProposals = [row]; return (await draw(null)).container.textContent! }

  it.each(['sent', 'viewed'])('%s: awaiting approval with the day it went, never "send"', async (status) => {
    const c = await text(quote(status, { sent_at: '2026-12-20T15:00:00Z' }))
    expect(c).toContain('Awaiting approval · Sent Dec 20')
    expect(screen.getByRole('link', { name: /P-1/ }).textContent).toMatch(/Open$/)
    expect(c).not.toMatch(/send (it|for approval|the)/i)
  })
  it('someone who may quote has them on the Records list: not listed a second time here', async () => {
    mockProposals = [quote('sent', { sent_at: '2026-12-20T15:00:00Z' })]
    ;(loadFile as jest.Mock).mockResolvedValue(ctx(null, {}))
    const { container } = render(await SalesTab({ customerId: 'c1', dealId: 'd1' }))
    expect(container.textContent).not.toContain('P-1')
  })
  it('a draft is still to be sent', async () => {
    expect(await text(quote('draft'))).toContain('open to send for approval')
  })
  it('on a won deal nothing waits', async () => {
    expect(await text(quote('sent', { sent_at: '2026-12-20T15:00:00Z' }), 'won')).not.toContain('Awaiting approval')
  })
})

it('a company that is not roofing names the deal’s owner and its own setter, never the lead’s closer', async () => {
  mockDeal = { lead_id: 'l1', owner_user_id: 'own', setter_user_id: null }
  mockUsers = [{ id: 'own', full_name: 'Olive Owner' }, { id: 'lead-closer', full_name: 'Lee Closer' }, { id: 'lead-owner', full_name: 'Lee Owner' }]
  const { container } = await draw(null)
  expect(container.textContent).toContain('Olive Owner')
  expect(container.textContent).not.toMatch(/Lee (Closer|Owner)/)
})
