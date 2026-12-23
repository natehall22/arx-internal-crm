/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import SendSchedule from '@/components/schedule/SendSchedule'

jest.mock('@/components/ui/toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const crew = (subId: string, name: string, channel: 'email' | null, lines: string[]) => ({ subId, name, channel, to: channel ? `${subId}@x.test` : null, items: lines.map((line, i) => ({ id: `${subId}-${i}`, line })) })
const CREWS = [crew('a', 'Alpha', 'email', ['Added: A', 'Added: B']), crew('b', 'Bravo', 'email', ['Added: C']), crew('n', 'Nomail', null, ['Added: D'])]

const posts: unknown[] = []
beforeEach(() => {
  posts.length = 0
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push(JSON.parse(String(init.body)))
    return { ok: true, json: async () => (init?.method === 'POST' ? { sent: [], failed: [] } : { ready: true, crews: CREWS }) }
  }) as unknown as typeof fetch
})

it('counts and sends only what can send; a crew with no email is shown apart', async () => {
  render(<SendSchedule />)
  await screen.findByText('3 changes')
  expect(screen.getByText('for 2 crews without the app')).toBeTruthy()
  expect(screen.getByText('1 can’t send')).toBeTruthy()

  // The header button sends the listed set, never "everything changed by now".
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Send' })))
  const listed = (c: (typeof CREWS)[number]) => ({ subId: c.subId, items: c.items })
  await waitFor(() => expect(posts).toEqual([{ crews: [listed(CREWS[0]), listed(CREWS[1])] }]))

  await act(async () => void fireEvent.click(screen.getByRole('button', { name: /^Send schedule/ })))
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  expect(screen.getByTestId('cant-send').textContent).toContain('Can’t send – no email')
  expect(screen.queryByRole('button', { name: 'Send to Nomail' })).toBeNull()
})
