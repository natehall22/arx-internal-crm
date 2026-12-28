/** @jest-environment jsdom */
/**
 * "Draft" and "sent" say nothing about whether the customer can see a quote: a live link does. While a quote has nothing to charge,
 * the one door says so for every customer page, whatever the status; pricing it brings the same link back.
 */
import { staffPdfUnpriced } from '@/lib/quotes/pricing'
import { act, render, screen } from '@testing-library/react'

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

const line = (price: number, over: Record<string, unknown> = {}) => ({ id: 'i1', org_id: ORG, proposal_id: 'p1', name: 'Gutters', unit: 'each', quantity: 1, unit_price: price, line_total: price, sort_order: 0, ...over })

function db(status: string, lines: Array<Record<string, unknown>>, total: number) {
  return createFakeDb({
    orgs: [{ id: ORG, settings: {} }],
    proposals: [{ id: 'p1', org_id: ORG, status, total, opportunity_id: null, customer_name: 'Pat', customer_address: '1 Elm', small_order_rules: null }],
    proposal_line_items: lines,
  }).client
}
const seed = (status: string, price: number) => db(status, [line(price)], price)

beforeEach(() => {
  approval = null
})

it.each(['draft', 'sent', 'viewed'])('a %s quote at $0 with a live link is "being updated", and shows again once priced', async (status) => {
  expect((await openCustomerQuote(seed(status, 0), 't'))?.hold).toBe('unpriced')
  expect((await openCustomerQuote(seed(status, 120), 't'))?.hold).toBeNull()
})

it('an approved or closed quote keeps its own page', async () => {
  expect((await openCustomerQuote(seed('declined', 0), 't'))?.hold).toBeNull()
  approval = { id: 'a1' }
  expect((await openCustomerQuote(seed('sent', 0), 't'))?.hold).toBeNull()
})

const company = { name: 'Green Lawn', phone: '555-0100', email: 'office@green.test', logoHref: null, color: undefined, word: 'Quote' }

it('the quote page shows the sentence and the company phone, and nothing to approve or pay', () => {
  render(<QuoteClient token="t" view={null} held={{ why: 'unpriced', company: company as never }} />)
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

// What the customer may SEE is its own rule, not the send gate's.
it.each([
  ['no line has a price', [line(0), line(0, { id: 'i2', is_optional: true })], 0, 'unpriced'],
  ['priced options with none ticked show, so the customer can choose', [line(90, { is_optional: true })], 0, null],
  ['a recurring line whose plan is off or unreadable keeps its page', [line(45, { unit: 'visit', service_plan_template_id: '11111111-1111-4111-8111-111111111111' })], 0, null],
  ['a saved total with no lines is a save half way, not unpriced', [], 500, 'saving'],
  ['no lines and no total (a recurring-only quote half saved) is a save half way too', [], 0, 'saving'],
  ['a small-order fee alone works out above $0, so it shows', [line(0, { line_total: 75 })], 75, null],
  ['a rate too small to print shows by what it works out to', [line(0, { unit: 'sq_ft', quantity: 4000, line_total: 18 })], 18, null],
  ['a saved total above $0 whose lines work out to nothing is a save half way', [line(0)], 75, 'saving'],
  ['an unticked option with a rate too small to print is priced', [line(0, { unit: 'sq_ft', quantity: 4000, line_total: 18, is_optional: true })], 0, null],
])('%s', async (_row, lines, total, hold) => {
  expect((await openCustomerQuote(db('sent', lines, total), 't'))?.hold).toBe(hold)
})

it('a half-saved quote reloads once by itself, then asks them to try again', () => {
  jest.useFakeTimers()
  window.sessionStorage.clear()
  const first = render(<QuoteClient token="t" view={null} held={{ why: 'saving', company: company as never }} />)
  expect(screen.getByRole('status').textContent).toBe('One moment, this quote is being saved')
  act(() => {
    jest.advanceTimersByTime(3000) // jsdom only logs the reload
  })
  expect(window.sessionStorage.getItem('quote-saving:t')).not.toBeNull()
  first.unmount()
  render(<QuoteClient token="t" view={null} held={{ why: 'saving', company: company as never }} />)
  expect(screen.getByRole('status').textContent).toContain('try again')
  jest.useRealTimers()
})

it('the staff PDF says "Draft, not priced" only when the lines work out to nothing to show', () => {
  const flag = (lines: Array<Record<string, unknown>>, total: number) => staffPdfUnpriced(lines as never, total)
  expect(flag([line(0, { unit: 'sq_ft', quantity: 4000, line_total: 18 })], 18)).toBe(false)
  expect(flag([line(0, { unit: 'sq_ft', quantity: 4000, line_total: 18, is_optional: true })], 0)).toBe(false)
  expect(flag([line(0)], 0)).toBe(true)
  expect(flag([line(0)], 75)).toBe(true)
  expect(flag([], 500)).toBe(false)
  expect(flag([], 0)).toBe(true)
})
