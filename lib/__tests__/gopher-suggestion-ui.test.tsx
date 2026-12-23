/** The suggestion inside the bell / Notifications page: links, the two answers, and that a failed save keeps the buttons. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import GopherSettingsCard from '@/components/gopher/GopherSettingsCard'
import GopherSuggestion from '@/components/gopher/GopherSuggestion'

const n = { id: 'n1', body: 'Crews worked at 9 homes.', link_url: '/customers?view=everyone&area=n1', data: { map_url: '/canvass?at=30.1,-84.3' } }
const post = jest.fn()
beforeEach(() => {
  post.mockReset().mockResolvedValue({ ok: true })
  ;(global as unknown as { fetch: unknown }).fetch = post
})

it('opens the customers and the map, and saves "Not useful" in one tap', async () => {
  render(<GopherSuggestion n={n} />)
  expect(screen.getByText('Customers').closest('a')?.getAttribute('href')).toBe(n.link_url)
  expect(screen.getByText('Map').closest('a')?.getAttribute('href')).toBe('/canvass?at=30.1,-84.3')
  fireEvent.click(screen.getByText('Not useful'))
  await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/long while/))
  expect(post).toHaveBeenCalledWith('/api/gopher/suggestions/n1', expect.objectContaining({ body: JSON.stringify({ answer: 'not_useful' }) }))
  expect(screen.queryByText('Not now')).toBeNull()
})
it('a failed save says so and keeps the buttons; an answered one shows no buttons', async () => {
  post.mockResolvedValue({ ok: false })
  const { unmount } = render(<GopherSuggestion n={{ ...n, link_url: n.data.map_url }} />)
  expect(screen.queryByText('Customers')).toBeNull()
  fireEvent.click(screen.getByText('Not now'))
  await waitFor(() => screen.getByRole('alert'))
  expect(screen.getByText('Not now')).toBeTruthy()
  unmount()
  render(<GopherSuggestion n={{ ...n, resolution: 'not_now' }} />)
  expect(screen.queryByText('Not now')).toBeNull()
})
it('the settings card is one switch, saved at once; a failed save puts it back', async () => {
  post.mockResolvedValue({ ok: true, json: async () => ({ areas: true }) })
  render(<GopherSettingsCard />)
  const box = (await screen.findByRole('switch')) as HTMLInputElement
  expect(box.checked).toBe(true)
  fireEvent.click(box)
  await waitFor(() => expect(post).toHaveBeenLastCalledWith('/api/admin/gopher', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ areas: false }) })))
  await waitFor(() => expect(box.disabled).toBe(false))
  expect(box.checked).toBe(false)
  post.mockResolvedValue({ ok: false })
  fireEvent.click(box)
  await screen.findByRole('alert')
  expect(box.checked).toBe(false)
})
