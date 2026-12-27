/** @jest-environment jsdom */
/** Staff are cards with a live line (only what the server handed in); company contacts are a list with none; the shared poll refreshes. */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn() }), usePathname: () => '/team', useSearchParams: () => new URLSearchParams() }))
let beat: number | undefined
jest.mock('@/hooks/useRealtimeUpdates', () => ({ usePollBeat: () => beat }))

import TeamDirectory from '@/components/team/TeamDirectory'
import { HARNESS_BOARD, HARNESS_DIRECTORY } from '@/e2e/team-fixtures'

const NOTHING = { statuses: {}, next: {} }
beforeEach(() => {
  beat = undefined
})

it('each card reads status, next and phone without opening; who is on comes first', () => {
  render(<TeamDirectory directory={HARNESS_DIRECTORY} board={HARNESS_BOARD} />)
  expect(screen.getByText('On job · Golden Lot 18 · since 7:00 AM')).toBeInTheDocument()
  expect(screen.getByText(/^Next: 4:30 PM · Appointment/)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Call Amelia Duren' })).toHaveAttribute('href', 'tel:+17045550101')
  const names = screen.getAllByRole('button', { name: /,/ }).map((b) => b.getAttribute('aria-label'))
  expect(names[0]).toMatch(/^Jordan Blake/)
  expect(names[names.length - 1]).toMatch(/^Morgan Lee/)
  expect(screen.queryByText('ABC Supply')).not.toBeInTheDocument()
})

it('with no statuses (team status off): name, role and phone only, no counts', () => {
  render(<TeamDirectory directory={HARNESS_DIRECTORY} board={NOTHING} />)
  expect(screen.getByRole('button', { name: 'Amelia Duren Sales Rep · Charlotte' })).toBeInTheDocument()
  expect(screen.queryByText(/On a job|this week|At appointment|Last seen/)).not.toBeInTheDocument()
})

it('contacts have no status or hours', () => {
  const { container } = render(<TeamDirectory directory={HARNESS_DIRECTORY} board={HARNESS_BOARD} />)
  fireEvent.click(screen.getByRole('button', { name: 'Contacts 5' }))
  expect(screen.getByRole('heading', { name: 'Suppliers' })).toBeInTheDocument()
  expect(screen.getByText('Peak Crew')).toBeInTheDocument()
  expect(container.querySelector('[data-status]')).toBeNull()
  expect(screen.queryByText(/this week|On job/)).not.toBeInTheDocument()
})

it('re-reads on the next poll beat, not the first', async () => {
  const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ statuses: { 'staff:u1': { status: { tier: 'online', text: 'Online now', tone: 'green', online: true, alert: false }, hours: null } }, next: {} }) }))
  global.fetch = fetchMock as never
  beat = 1
  const view = render(<TeamDirectory directory={HARNESS_DIRECTORY} board={HARNESS_BOARD} />)
  expect(fetchMock).not.toHaveBeenCalled()
  beat = 2
  await act(async () => view.rerender(<TeamDirectory directory={HARNESS_DIRECTORY} board={HARNESS_BOARD} />))
  expect(fetchMock).toHaveBeenCalledWith('/api/team/status', { cache: 'no-store' })
  expect(screen.getByText('Online now')).toBeInTheDocument()
})
