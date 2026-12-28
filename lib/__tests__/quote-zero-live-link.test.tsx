/** @jest-environment jsdom */
/**
 * "Draft" and "sent" say nothing about whether the customer can see a quote: a live link does. While a quote has nothing to charge,
 * the one door says so for every customer page, whatever the status; pricing it brings the same link back.
 */
import { render, screen } from '@testing-library/react'

import QuoteClient from '@/components/quotes/QuoteClient'
import PortalHomeView from '@/components/portal/PortalHomeView'
import { openCustomerQuote } from '@/lib/quotes/customer-quote'
import { QUOTE_BEING_UPDATED } from '@/lib/quotes/customer-wording'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
let approval: unknown = null

jest.mock('@/lib/org-features', () => ({ loadOrgFeatures: async () => ({ quoteApproval: true, softWash: false, servicePlans: true }) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/sales-tax-server', () => ({ loadOrgSalesTax: async () => null, loadCustomerTaxExemption: async () => ({ exempt: false }) }))
jest.mock('@/lib/quotes/links', () => ({ resolvePublicQuoteLink: async () => ({ id: 'l1', org_id: 'org-1', proposal_id: 'p1' }) }))
jest.mock('@/lib/service-plans-db', () => ({ loadTemplates: async () => ({ ready: true, templates: [] }) }))
jest.mock('@/lib/quotes/approve', () => ({ loadApproval: async () => approval }))

function seed(status: string, price: number) {
  return createFakeDb({
    orgs: [{ id: ORG, settings: {} }],
    proposals: [{ id: 'p1', org_id: ORG, status, opportunity_id: null, customer_name: 'Pat', customer_address: '1 Elm', small_order_rules: null }],
    proposal_line_items: [{ id: 'i1', org_id: ORG, proposal_id: 'p1', name: 'Gutters', unit: 'each', quantity: 1, unit_price: price, line_total: price, sort_order: 0 }],
  }).client
}

beforeEach(() => {
  approval = null
})

it.each(['draft', 'sent', 'viewed'])('a %s quote at $0 with a live link is "being updated", and shows again once priced', async (status) => {
  expect((await openCustomerQuote(seed(status, 0), 't'))?.updating).toBe(true)
  expect((await openCustomerQuote(seed(status, 120), 't'))?.updating).toBe(false)
})

it('an approved or closed quote keeps its own page', async () => {
  expect((await openCustomerQuote(seed('declined', 0), 't'))?.updating).toBe(false)
  approval = { id: 'a1' }
  expect((await openCustomerQuote(seed('sent', 0), 't'))?.updating).toBe(false)
})

const company = { name: 'Green Lawn', phone: '555-0100', email: 'office@green.test', logoHref: null, color: undefined, word: 'Quote' }

it('the quote page shows the sentence and the company phone, and nothing to approve or pay', () => {
  render(<QuoteClient token="t" view={null} updating={company as never} />)
  expect(screen.getByRole('heading', { name: QUOTE_BEING_UPDATED })).toBeTruthy()
  expect(screen.getByText('555-0100')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  expect(document.body.textContent).not.toContain('$')
})

it('the portal shows the sentence and the phone, with no price or approve button', () => {
  const home = { customerName: 'Pat', today: '2026-12-27', visits: { upcoming: [], recent: [] }, invoices: [], contracts: [], documents: [], paperwork: [], jobs: [], checkups: [], plans: [], card: { available: false, label: null, autopay: false, expired: false }, messages: [], quotes: [{ id: 'p1', number: '12', title: 'Gutters', address: '1 Elm', totalCents: 0, expiresAt: '2099-01-01T00:00:00Z', date: '2026-12-01T00:00:00Z', updating: true as const }] }
  render(<PortalHomeView company={company} home={home} payOnline={false} />)
  expect(document.body.textContent).toContain(QUOTE_BEING_UPDATED)
  expect(screen.queryByRole('button', { name: 'Review and approve' })).toBeNull()
  expect(document.body.textContent).not.toContain('Waiting for your approval')
  expect(screen.getAllByText('555-0100').length).toBeGreaterThan(0)
})
