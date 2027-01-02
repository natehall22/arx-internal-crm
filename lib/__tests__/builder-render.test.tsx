/** The builder as rendered: the measured area prints as a number, and a tax-off quote with no stored rate loads with no tax. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

let search = 'opportunity_id=o1'
jest.mock('next/navigation', () => { const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }; return { useRouter: () => router, useSearchParams: () => new URLSearchParams(search), usePathname: () => '/proposals/builder' } })
jest.mock('@/components/Nav', () => function Stub() { return null })
jest.mock('@/hooks/useOrgFeatures', () => {
  const features = { squaresPricing: true, quoteApproval: true, servicePlans: false }
  const profile = jest.requireActual('@/lib/org-profile').resolveOrgProfile({})
  return { useOrgFeatures: () => features, useOrgProfile: () => profile, useOrgBrandNames: () => ({ original: false }), useRoofingWord: () => (a: string) => a }
})
jest.mock('@/components/ui/toast', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), undo: jest.fn(), dismiss: jest.fn() }) }))

import Builder from '@/app/proposals/builder/page'

const base = {
  role: 'admin', roofingTypes: [], pricebookItems: [], adders: [], priceLists: [], templates: [], financingPrograms: [],
  salesTax: { enabled: false, rates: [], defaultRateIds: [] },
  opportunity: { id: 'o1', contact_name: 'Pat Lee', contact_email: 'pat@example.com', contact_phone: '704-555-0100', address_text: '1 Main St' },
}
let data: Record<string, unknown> = base

beforeEach(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  window.scrollTo = (() => {}) as never
  global.fetch = jest.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (String(url).includes('/api/proposals/builder') ? data : {}) })) as never
})

it('prints the measured area as a rounded number after step 1', async () => {
  search = 'opportunity_id=o1'
  data = { ...base, measurement: { id: 'm1', total_squares: 28, total_area_sqft: 2800.4, predominant_pitch: '6/12', facet_count: 8, status: 'completed' } }
  render(<Builder />)
  await screen.findByDisplayValue('Pat Lee')
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  const line = await screen.findByTestId('measurement-banner')
  expect(line.textContent).toContain('2,800 sq ft')
  expect(line.textContent).not.toMatch(/formatMoney|\{|\$/)
})

it('a tax-off quote with no stored rate totals its lines, with no 8.25% added', async () => {
  search = 'proposal_id=p1'
  data = {
    ...base, opportunity: null,
    existingProposal: {
      proposal: { id: 'p1', status: 'draft', customer_name: 'Pat Lee', customer_email: 'pat@example.com', customer_phone: '704-555-0100', customer_address: '1 Main St', tax_rate: null, tax_lines: null, total: 1000 },
      lineItems: [{ id: 'l1', category: 'Other', name: 'Work', unit: 'each', quantity: 1, unit_price: 1000, line_total: 1000, is_adder: false }],
    },
  }
  render(<Builder />)
  await waitFor(() => expect(screen.getByTestId('builder-total').textContent).toContain('$1,000.00'))
  expect(document.body.textContent).not.toContain('$1,082.50')
})
