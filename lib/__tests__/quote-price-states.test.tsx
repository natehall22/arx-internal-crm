/** Line prices off: the total comes from the server, so a failed or hung request must show, offer Retry and never leave a stale agreement ticked. */
import React from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'

import QuoteClient from '@/components/quotes/QuoteClient'
import type { QuoteView } from '@/lib/quotes/load'

const view: QuoteView = {
  state: 'open', company: { name: 'Co', phone: '', email: '', logoHref: null }, customerName: 'Pat', address: '1 Oak', title: 'Beds', number: 'P-1', scope: '',
  hideLinePrices: true,
  price: { totalCents: 10000, discountCents: 0, taxRows: [], autoLines: [] },
  required: [{ id: 'a', name: 'Mulch', description: '' }],
  options: [{ id: 'b', name: 'Wash', description: '', defaultOn: false }],
  recurring: [], recurringTerms: [], hasOneTime: true, lines: [], tax: { kind: 'legacy', percent: 0 }, discountPercent: 0, discountAmount: 0,
  depositMode: 'none', depositPercent: 0, depositFixedCents: 0, terms: '', fingerprint: 'f1', approval: null,
}

const agreeBox = () => screen.getByRole('checkbox', { name: /I approve/ }) as HTMLInputElement
const approve = () => screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement

describe('quote total from the server', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('a hung request times out; the error and Retry show in the Total box and the bottom bar; a good total clears them', async () => {
    const fetchMock = jest.fn((_url: string, init: { signal: AbortSignal }) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))))
    global.fetch = fetchMock as unknown as typeof fetch
    render(<QuoteClient token="t" view={view} />)
    fireEvent.click(agreeBox())
    expect(agreeBox().checked).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: /Wash/ }))
    // Options changed: unticked, no old amount in the sentence, nothing to approve yet.
    expect(agreeBox().checked).toBe(false)
    expect(agreeBox().parentElement!.textContent).not.toContain('$')
    expect(approve().disabled).toBe(true)
    expect(screen.getByTestId('quote-total').textContent).toBe('Updating…')

    await act(async () => { jest.advanceTimersByTime(10_000) })
    expect(screen.getAllByTestId('price-failed')).toHaveLength(2)
    expect(screen.getByTestId('quote-total').textContent).toBe('Not updated')

    fetchMock.mockImplementation(() => Promise.resolve({ ok: true, status: 200, json: async () => ({ fingerprint: 'f1', price: { totalCents: 12500, discountCents: 0, taxRows: [], autoLines: [] } }) }) as never)
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[1]) })
    expect(screen.queryByTestId('price-failed')).toBeNull()
    expect(screen.getByTestId('quote-total').textContent).toBe('$125.00')
    expect(approve().disabled).toBe(false)
  })

  it('a reload after the office edited the quote says so and keeps the typed name', () => {
    window.sessionStorage.setItem('quote-changed:t', 'Pat Doe')
    render(<QuoteClient token="t" view={view} />)
    expect(screen.getByRole('status').textContent).toContain('We changed this quote')
    expect((screen.getByLabelText('Type your full name to approve') as HTMLInputElement).value).toBe('Pat Doe')
  })
})
