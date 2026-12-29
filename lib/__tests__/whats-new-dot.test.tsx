/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react'

import { useWhatsNewDot, WhatsNewDot } from '@/components/whats-new/seen'

function Menu() {
  return <WhatsNewDot show={useWhatsNewDot('/today')} />
}
const cookiesOn = (on: boolean) => Object.defineProperty(window.navigator, 'cookieEnabled', { configurable: true, get: () => on })

it('no dot when the browser keeps no cookies (it could never be cleared); blocked localStorage changes nothing', async () => {
  const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ unseen: true }) }))
  global.fetch = fetchMock as never
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  cookiesOn(false)
  const first = render(<Menu />)
  expect(screen.queryByTestId('whats-new-dot')).toBeNull()
  expect(fetchMock).not.toHaveBeenCalled()
  first.unmount()
  cookiesOn(true)
  render(<Menu />)
  await waitFor(() => expect(screen.getByTestId('whats-new-dot')).toBeTruthy())
})
