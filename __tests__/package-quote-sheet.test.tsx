import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import PackagesCard from '@/components/service-plans/PackagesCard'
import NewCustomerPlan from '@/components/service-plans/NewCustomerPlan'
import CreateAddOnOpportunityButton from '@/components/customers/CreateAddOnOpportunityButton'
import { packageTileOf } from '@/lib/quotes/package-quote'

const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: jest.fn() }) }))
jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }))
jest.mock('@/hooks/useOrgFeatures', () => ({
  useOrgFeatures: () => ({ quoteApproval: true, servicePlans: true, squaresPricing: false }),
  useOrgProfile: () => ({ hiddenLeadSources: [] }),
  useCanAddCustomer: () => null,
}))
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: async () => true }))
jest.mock('@/hooks/useOrgCategories', () => ({ useOrgCategories: () => null }))
jest.mock('@/components/AddressAutocomplete', () => ({ __esModule: true, default: ({ value, onChange, ...r }: { value: string; onChange: (v: string) => void }) => <input aria-label="Street address *" id={(r as { id?: string }).id} value={value} onChange={(e) => onChange(e.target.value)} /> }))

const gold = {
  id: 'gold-id', name: 'Gold', description: '', active: true, billing_basis: 'per_month', term_months: 12, image_url: null, taxable: false,
  included_services: [{ key: 'm', name: 'Mowing', item_id: null, per_year: 12, months: [1] }],
  pricing: { fields: [], tiers: [{ key: 'monthly', label: 'Monthly', price: 169, billingBasis: 'per_month', conditions: [] }], allowCustom: true },
}

beforeEach(() => {
  push.mockReset()
  global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
    if (url.startsWith('/api/admin/service-plan-templates')) return { ok: true, json: async () => ({ ready: true, canEdit: true, templates: [gold] }) }
    if (url.startsWith('/api/service-plans')) return { ok: true, json: async () => ({ prices: true, properties: [], trades: [{ slug: 'lawn', label: 'Lawn' }], crews: [], people: [], templates: [] }) }
    if (url === '/api/quote-packages') return { ok: true, json: async () => ({ packages: [packageTileOf(gold as never)] }) }
    if (url === '/api/customers/c1/properties') return { ok: true, json: async () => ({ ready: true, properties: [] }) }
    if (url === '/api/customers/c1/add-on-opportunity' && init?.method === 'POST') return { ok: true, json: async () => ({ opportunity_id: 'opp-9', address_text: '5 Elm St' }) }
    if (url === '/api/leads' && init?.method === 'POST') return { ok: true, json: async () => ({ lead_id: 'lead-1' }) }
    if (url === '/api/leads/lead-1/opportunity') return { ok: true, json: async () => ({ opportunity_id: 'opp-1' }) }
    return { ok: false, json: async () => ({}) }
  }) as never
})

describe('Quote on a package card uses the real New customer sheet', () => {
  it('opens the sheet, makes the lead and deal, then opens the builder with the deal AND the package', async () => {
    render(<PackagesCard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Quote' }))
    fireEvent.change(await screen.findByLabelText('Customer name *'), { target: { value: 'Pat Lee' } })
    fireEvent.change(screen.getByLabelText('Street address *'), { target: { value: '1 Oak St' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start a quote' }))
    await waitFor(() => expect(push).toHaveBeenCalled())
    const url = push.mock.calls[0][0] as string
    expect(url).toContain('/proposals/builder?')
    expect(url).toContain('opportunity_id=opp-1')
    expect(url).toContain('plan_template=gold-id')
    expect(url).toContain('customer_name=Pat%20Lee')
  })
})

describe('quote mode of the New customer sheet (a package is set)', () => {
  it('title names the package and price, Start a quote is the filled button, Start a plan is hidden', async () => {
    const startRef = { current: null as null | (() => void) }
    render(<NewCustomerPlan hideTrigger startRef={startRef} planTemplate="gold-id" />)
    await waitFor(() => expect(startRef.current).not.toBeNull())
    await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.some((c) => c[0] === '/api/quote-packages')).toBe(true))
    startRef.current!()
    expect(await screen.findByText('Quote: Gold ($169/mo)')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start a plan' })).toBeNull()
    const quote = screen.getByRole('button', { name: 'Start a quote' })
    const lead = screen.getByRole('button', { name: 'Save as lead' })
    // Filled (primary) vs outlined (secondary): the two variants carry different classes.
    expect(quote.className).not.toBe(lead.className)
  })
  it('without a package: reps see the package cards, choosing one switches to quote mode and the builder opens with it', async () => {
    const startRef = { current: null as null | (() => void) }
    render(<NewCustomerPlan hideTrigger startRef={startRef} />)
    await waitFor(() => expect(startRef.current).not.toBeNull())
    await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.some((c) => c[0] === '/api/service-plans')).toBe(true))
    await new Promise((r) => setTimeout(r, 0))
    startRef.current!()
    expect(await screen.findByRole('button', { name: 'Start a plan' })).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Choose' }))
    expect(screen.getByText('Quote: Gold ($169/mo)')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start a plan' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Customer name *'), { target: { value: 'Pat Lee' } })
    fireEvent.change(screen.getByLabelText('Street address *'), { target: { value: '1 Oak St' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start a quote' }))
    await waitFor(() => expect(push).toHaveBeenCalled())
    expect(push.mock.calls[0][0]).toContain('plan_template=gold-id')
  })
})

describe('Customer File: Quote a package (existing customer, no deal needed)', () => {
  it('makes the deal through the add-on route, then opens the builder with that deal, address and package', async () => {
    render(<CreateAddOnOpportunityButton customerId="c1" customerName="Pat Lee" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Quote a package' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Quote Gold' }))
    await waitFor(() => expect(push).toHaveBeenCalled())
    const url = push.mock.calls[0][0] as string
    expect(url).toContain('opportunity_id=opp-9')
    expect(url).toContain('customer_address=5%20Elm%20St')
    expect(url).toContain('plan_template=gold-id')
    const posts = (global.fetch as jest.Mock).mock.calls.filter((c) => c[0] === '/api/customers/c1/add-on-opportunity')
    expect(posts).toHaveLength(1)
  })
  it('is not offered when there is no package to quote (roofing, or a person who may not quote)', async () => {
    const f = global.fetch as jest.Mock
    const base = f.getMockImplementation()!
    f.mockImplementation(async (url: string, init?: object) => (url === '/api/quote-packages' ? { ok: true, json: async () => ({ packages: [] }) } : base(url, init)))
    render(<CreateAddOnOpportunityButton customerId="c1" />)
    await waitFor(() => expect(f.mock.calls.some((c) => c[0] === '/api/quote-packages')).toBe(true))
    expect(screen.queryByRole('button', { name: 'Quote a package' })).toBeNull()
    expect(screen.getByRole('button', { name: /^New deal$/ })).toBeInTheDocument()
  })
})

describe('add-on deal: a double tap makes one deal', () => {
  it('two fast taps on New deal post once (the guard is armed before the first await)', async () => {
    render(<CreateAddOnOpportunityButton customerId="c1" customerName="Pat Lee" />)
    await screen.findByRole('button', { name: 'Quote a package' }) // packages loaded: the row is final
    const b = screen.getByRole('button', { name: /^New deal$/ })
    fireEvent.click(b)
    fireEvent.click(b)
    await waitFor(() => expect(push).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 0))
    expect((global.fetch as jest.Mock).mock.calls.filter((c) => c[0] === '/api/customers/c1/add-on-opportunity')).toHaveLength(1)
    expect((global.fetch as jest.Mock).mock.calls.filter((c) => c[0] === '/api/customers/c1/properties')).toHaveLength(1)
  })
  it('the add-on button does not move when packages finish loading (same element, still the first child)', async () => {
    const { container } = render(<CreateAddOnOpportunityButton customerId="c1" />)
    const before = screen.getByRole('button', { name: /^New deal$/ })
    expect((container.firstChild as HTMLElement).firstElementChild).toBe(before)
    await screen.findByRole('button', { name: 'Quote a package' })
    expect(screen.getByRole('button', { name: /^New deal$/ })).toBe(before)
    expect((container.firstChild as HTMLElement).firstElementChild).toBe(before)
  })
  it('with no packages the button is rendered alone (the old markup, no wrapper row)', async () => {
    const f = global.fetch as jest.Mock
    const base = f.getMockImplementation()!
    f.mockImplementation(async (url: string, init?: object) => (url === '/api/quote-packages' ? { ok: true, json: async () => ({ packages: [] }) } : base(url, init)))
    const { container } = render(<CreateAddOnOpportunityButton customerId="c1" />)
    await waitFor(() => expect(f.mock.calls.some((c) => c[0] === '/api/quote-packages')).toBe(true))
    expect((container.firstChild as HTMLElement).firstElementChild?.tagName).toBe('BUTTON')
  })
})

describe('New deal: which property', () => {
  const props = [1, 2].map((n) => ({ id: `p${n}`, active: true, address_text: `${n} Elm St`, label: null, community: null, lot: null, address_line1: `${n} Elm St` }))
  it('with 2+ active properties it asks first, nothing is preselected, and the pick goes to the route as propertyId', async () => {
    const f = global.fetch as jest.Mock
    const base = f.getMockImplementation()!
    f.mockImplementation(async (url: string, init?: object) => (url === '/api/customers/c1/properties' ? { ok: true, json: async () => ({ ready: true, properties: props }) } : base(url, init)))
    render(<CreateAddOnOpportunityButton customerId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: /^New deal$/ }))
    await screen.findByText('Which property?')
    expect(f.mock.calls.filter((c) => c[0] === '/api/customers/c1/add-on-opportunity')).toHaveLength(0)
    expect(screen.getAllByRole('radio').every((r) => !(r as HTMLInputElement).checked)).toBe(true)
    expect(screen.getByRole('button', { name: 'Create deal' })).toBeDisabled()
    fireEvent.click(screen.getAllByRole('radio')[1])
    fireEvent.click(screen.getByRole('button', { name: 'Create deal' }))
    await waitFor(() => expect(push).toHaveBeenCalled())
    const post = f.mock.calls.find((c) => c[0] === '/api/customers/c1/add-on-opportunity')!
    expect(JSON.parse(post[1].body)).toEqual({ propertyId: 'p2' })
  })
  it('with one property it behaves as before: the confirm, no picker, no propertyId', async () => {
    render(<CreateAddOnOpportunityButton customerId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: /^New deal$/ }))
    await waitFor(() => expect(push).toHaveBeenCalled())
    expect(screen.queryByText('Which property?')).toBeNull()
    const post = (global.fetch as jest.Mock).mock.calls.find((c) => c[0] === '/api/customers/c1/add-on-opportunity')!
    expect(post[1].body).toBeUndefined()
  })
})

describe('add-on deal: the guard is released if navigation does not leave the page', () => {
  it('after the grace period a new tap works again (one deal per deliberate tap)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
    try {
      render(<CreateAddOnOpportunityButton customerId="c1" />)
      await screen.findByRole('button', { name: 'Quote a package' })
      const b = screen.getByRole('button', { name: /^New deal$/ })
      fireEvent.click(b)
      await waitFor(() => expect(push).toHaveBeenCalledTimes(1))
      fireEvent.click(b) // inside the grace: refused
      await Promise.resolve()
      expect((global.fetch as jest.Mock).mock.calls.filter((c) => c[0] === '/api/customers/c1/add-on-opportunity')).toHaveLength(1)
      jest.advanceTimersByTime(5000)
      fireEvent.click(b) // the page never left: a new tap goes through
      await waitFor(() => expect(push).toHaveBeenCalledTimes(2))
    } finally {
      jest.useRealTimers()
    }
  })
})
