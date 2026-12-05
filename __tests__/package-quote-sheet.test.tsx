import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import PackagesCard from '@/components/service-plans/PackagesCard'

const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: jest.fn() }) }))
jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }))
jest.mock('@/hooks/useOrgFeatures', () => ({
  useOrgFeatures: () => ({ quoteApproval: true, servicePlans: true, squaresPricing: false }),
  useOrgProfile: () => ({ hiddenLeadSources: [] }),
}))
jest.mock('@/hooks/useOrgCategories', () => ({ useOrgCategories: () => null }))
jest.mock('@/components/AddressAutocomplete', () => ({ __esModule: true, default: ({ value, onChange, ...r }: { value: string; onChange: (v: string) => void }) => <input aria-label="Street address *" id={(r as { id?: string }).id} value={value} onChange={(e) => onChange(e.target.value)} /> }))

const gold = {
  id: 'gold-id', name: 'Gold', description: '', active: true, billing_basis: 'per_month', term_months: 12, image_url: null,
  included_services: [{ key: 'm', name: 'Mowing', item_id: null, per_year: 12, months: [1] }],
  pricing: { fields: [], tiers: [{ key: 'monthly', label: 'Monthly', price: 169, billingBasis: 'per_month', conditions: [] }], allowCustom: true },
}

beforeEach(() => {
  push.mockReset()
  global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
    if (url.startsWith('/api/admin/service-plan-templates')) return { ok: true, json: async () => ({ ready: true, canEdit: true, templates: [gold] }) }
    if (url.startsWith('/api/service-plans')) return { ok: false, json: async () => ({}) }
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
