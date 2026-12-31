/** A deal the inside sales list let go of: the button that puts it back, and the route behind it. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const mockRefresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mockRefresh }) }))

import PutBackOnList from '@/components/opportunities/PutBackOnList'

const answer = (ok: boolean, body: unknown) => { global.fetch = jest.fn(async () => ({ ok, json: async () => body })) as never }

it('puts it back and refreshes', async () => {
  answer(true, {})
  render(<PutBackOnList opportunityId="d1" />)
  fireEvent.click(screen.getByRole('button', { name: 'Put back on the list' }))
  await waitFor(() => expect(mockRefresh).toHaveBeenCalled())
  expect(global.fetch).toHaveBeenCalledWith('/api/opportunities/d1/inside-sales-follow-up', expect.objectContaining({ method: 'POST', body: '{"action":"put_back"}' }))
})
it('says what went wrong and can be tried again', async () => {
  answer(false, { error: 'Someone just changed this deal. Refresh to see it.' })
  render(<PutBackOnList opportunityId="d1" />)
  fireEvent.click(screen.getByRole('button', { name: 'Put back on the list' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Someone just changed this deal. Refresh to see it.')
  expect(screen.getByRole('button', { name: 'Put back on the list' })).toHaveProperty('disabled', false)
})
