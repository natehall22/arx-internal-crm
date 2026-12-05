import { render, screen, waitFor } from '@testing-library/react'

import PackagesCard from '@/components/service-plans/PackagesCard'
import { includedSummary } from '@/lib/service-packages'

let mockQuoteOn = true
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgFeatures: () => ({ quoteApproval: mockQuoteOn, servicePlans: true, squaresPricing: false }), useOrgProfile: () => ({ hiddenLeadSources: [] }) }))
jest.mock('@/components/service-plans/NewCustomerPlan', () => ({ __esModule: true, default: () => null }))
jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }))

const svc = (name: string) => ({ key: name, name, item_id: null, per_year: 12, months: [1] })
const pkg = (over: Record<string, unknown> = {}) => ({
  id: 'p1', name: 'Gold', description: 'Everything', active: true, billing_basis: 'per_month', term_months: 12, image_url: 'https://x/a.jpg',
  included_services: [svc('Mowing'), svc('Leaf removal'), svc('Bed maintenance'), svc('Pruning'), svc('Mulch')],
  pricing: { fields: [], tiers: [{ key: 'monthly', label: 'Monthly', price: 169, billingBasis: 'per_month', conditions: [] }], allowCustom: true },
  ...over,
})
const load = (templates: unknown[]) => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ ready: true, canEdit: true, templates }) })) as never
}

describe('includedSummary', () => {
  it('first three names, then +N more', () => {
    expect(includedSummary([{ name: 'Mowing' }, { name: 'Leaf removal' }])).toBe('Mowing · Leaf removal')
    expect(includedSummary(['a', 'b', 'c', 'd', 'e'].map((name) => ({ name })))).toBe('a · b · c +2 more')
    expect(includedSummary([])).toBe('')
  })
})

describe('Packages cards', () => {
  it('shows photo, name, big price, term, description, included line, and Quote + Edit buttons', async () => {
    mockQuoteOn = true
    load([pkg()])
    const { container } = render(<PackagesCard />)
    await screen.findByText('Gold')
    expect(screen.getByText('$169')).toBeInTheDocument()
    expect(screen.getByText('12 month term')).toBeInTheDocument()
    expect(screen.getByText('Mowing · Leaf removal · Bed maintenance +2 more')).toBeInTheDocument()
    expect(container.querySelector('img')?.getAttribute('alt')).toBe('Gold')
    expect(screen.getByRole('button', { name: 'Quote' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/admin/packages/p1')
    expect(screen.queryByText('Remove')).toBeNull()
  })
  it('no photo = no image; a package not offered, or a company without quotes, has no Quote button', async () => {
    mockQuoteOn = false
    load([pkg({ image_url: null })])
    const { container, unmount } = render(<PackagesCard />)
    await screen.findByText('Gold')
    expect(container.querySelector('img')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Quote' })).toBeNull()
    unmount()
    mockQuoteOn = true
    load([pkg({ active: false })])
    render(<PackagesCard />)
    await waitFor(() => expect(screen.getByText('Not offered')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Quote' })).toBeNull()
  })
})

describe('Quote button opens the existing New customer sheet, not a deal-less builder', () => {
  it('is a button (no link to the builder) and only for a quotable package', async () => {
    mockQuoteOn = true
    load([pkg(), pkg({ id: 'p2', name: 'Free', pricing: { fields: [], tiers: [{ key: 'monthly', label: 'M', price: null, billingBasis: 'per_month', conditions: [] }], allowCustom: true } })])
    render(<PackagesCard />)
    await screen.findByText('Gold')
    expect(screen.getAllByRole('button', { name: 'Quote' })).toHaveLength(1)
    expect(document.querySelector('a[href^="/proposals/builder"]')).toBeNull()
  })
})

describe('PackageTile (the one package card)', () => {
  it('formats the price with formatMoney (cents only when there are any) and shows "+ tax" for a taxable package', async () => {
    const { default: PackageTile } = await import('@/components/service-plans/PackageTile')
    const { packageTileOf } = await import('@/lib/quotes/package-quote')
    const t = pkg({ taxable: true, pricing: { fields: [], tiers: [{ key: 'monthly', label: 'Monthly', price: 169.5, billingBasis: 'per_month', conditions: [] }], allowCustom: true } })
    render(<PackageTile pkg={packageTileOf(t as never)} />)
    expect(screen.getByText('$169.50')).toBeInTheDocument()
    expect(screen.getByText(/\/mo \+ tax/)).toBeInTheDocument()
  })
})
