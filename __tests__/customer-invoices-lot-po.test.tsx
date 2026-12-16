import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import CustomerInvoicesCard from '@/components/billing/CustomerInvoicesCard'

jest.mock('@/components/billing/CardOnFile', () => () => null)

const answer = (lotPo: unknown) => ({ invoices: [], addresses: {}, ready: true, defaultPo: null, poReady: true, lotPo, terms: null })

function mockFetch(lotPo: unknown) {
  const calls: Array<{ url: string; body?: string }> = []
  global.fetch = jest.fn(async (url: string, init?: { body?: string }) => {
    calls.push({ url, body: init?.body })
    return { ok: true, status: 200, json: async () => (String(url).includes('/default-po') ? { ok: true } : answer(lotPo)) } as Response
  }) as never
  return calls
}

describe('CustomerInvoicesCard: Requires a PO to invoice', () => {
  it('a builder with lots sees the checkbox, and ticking it saves lotPoRequired', async () => {
    const calls = mockFetch({ required: false })
    render(<CustomerInvoicesCard customerId="c1" />)
    const box = await screen.findByRole('checkbox', { name: 'Requires a PO to invoice' })
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    await waitFor(() => expect(calls.some((c) => c.url === '/api/customers/c1/default-po' && c.body === JSON.stringify({ lotPoRequired: true }))).toBe(true))
  })
  it('no lots (lotPo null): no checkbox', async () => {
    mockFetch(null)
    render(<CustomerInvoicesCard customerId="c1" />)
    await screen.findByLabelText('Default PO number')
    expect(screen.queryByRole('checkbox', { name: 'Requires a PO to invoice' })).toBeNull()
  })
})
