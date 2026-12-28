/** @jest-environment jsdom */
/** On a deal that takes no more quotes, "New quote" makes a new deal the one existing way and opens the builder on it. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import CreateAddOnOpportunityButton from '@/components/customers/CreateAddOnOpportunityButton'
import { dealTakesNoMoreQuotes } from '@/lib/customer-file/stage'

const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: jest.fn() }) }))
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: async () => true }))
jest.mock('@/hooks/useQuotePackages', () => ({ useQuotePackages: () => [] }))

const lawn = { id: 'lawn', features: { quoteApproval: true } }
const roofing = { id: 'roofing', features: { quoteApproval: true } }
const none = { approvedQuoteOnly: false, signed: false, acceptedQuote: false }

it('an approved or signed deal at a company that sells by approval takes no more quotes', () => {
  expect(dealTakesNoMoreQuotes(lawn, none)).toBe(false)
  expect(dealTakesNoMoreQuotes(lawn, { ...none, signed: true })).toBe(true)
  expect(dealTakesNoMoreQuotes(lawn, { ...none, acceptedQuote: true })).toBe(true)
})

it('a roofing deal with signed paperwork keeps taking quotes; one approved online does not', () => {
  expect(dealTakesNoMoreQuotes(roofing, { ...none, signed: true, acceptedQuote: true })).toBe(false)
  expect(dealTakesNoMoreQuotes(roofing, { approvedQuoteOnly: true, signed: true, acceptedQuote: true })).toBe(true)
})

it('the button makes the deal, then opens the builder on the NEW deal', async () => {
  const calls: string[] = []
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    return { ok: true, json: async () => (init?.method === 'POST' ? { opportunity_id: 'new-deal-1', address_text: '1 Elm' } : { ready: true, properties: [] }) }
  }) as never
  render(<CreateAddOnOpportunityButton customerId="c1" customerName="Pat" quoteLabel="New quote for more work" />)
  fireEvent.click(screen.getByRole('button', { name: 'New quote for more work' }))
  await waitFor(() => expect(push).toHaveBeenCalled())
  expect(calls).toContain('POST /api/customers/c1/add-on-opportunity')
  expect(push.mock.calls[0][0]).toMatch(/^\/proposals\/builder\?.*new-deal-1/)
})
