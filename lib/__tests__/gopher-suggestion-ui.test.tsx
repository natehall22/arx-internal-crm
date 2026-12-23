/** The suggestion inside the bell / Notifications page: links, the two answers, and that a failed save keeps the buttons. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import GopherSuggestion from '@/components/gopher/GopherSuggestion'

const n = { id: 'n1', body: 'Crews worked at 9 homes.', link_url: '/customers?view=everyone&area=n1', data: { map_url: '/canvass?at=30.1,-84.3' } }
const post = jest.fn()
beforeEach(() => {
  post.mockReset().mockResolvedValue({ ok: true })
  ;(global as unknown as { fetch: unknown }).fetch = post
})

it('opens the customers and the map, and saves "Not useful" with a reason', async () => {
  render(<GopherSuggestion n={n} />)
  expect(screen.getByText('See customers').closest('a')?.getAttribute('href')).toBe(n.link_url)
  expect(screen.getByText('Open map').closest('a')?.getAttribute('href')).toBe('/canvass?at=30.1,-84.3')
  fireEvent.click(screen.getByText('Not useful'))
  fireEvent.change(screen.getByLabelText('Why? (optional)'), { target: { value: 'we live there' } })
  fireEvent.click(screen.getByText('Send'))
  await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/long while/))
  expect(post).toHaveBeenCalledWith('/api/gopher/suggestions/n1', expect.objectContaining({ body: JSON.stringify({ answer: 'not_useful', reason: 'we live there' }) }))
  expect(screen.queryByText('Not now')).toBeNull()
})
it('a failed save says so and keeps the buttons; an answered one shows no buttons', async () => {
  post.mockResolvedValue({ ok: false })
  const { unmount } = render(<GopherSuggestion n={{ ...n, link_url: n.data.map_url }} />)
  expect(screen.queryByText('See customers')).toBeNull()
  fireEvent.click(screen.getByText('Not now'))
  await waitFor(() => screen.getByRole('alert'))
  expect(screen.getByText('Not now')).toBeTruthy()
  unmount()
  render(<GopherSuggestion n={{ ...n, resolution: 'not_now' }} />)
  expect(screen.queryByText('Not now')).toBeNull()
})
