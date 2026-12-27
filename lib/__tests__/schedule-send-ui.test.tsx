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
  const button = await screen.findByRole('button', { name: 'Send schedule, 3 to send, 1 can’t send' })
  // Nothing is sent from the button itself: it opens who and what first.
  await act(async () => void fireEvent.click(button))
  expect(posts).toHaveLength(0)
  expect(screen.getByText('3 to send for 2 crews · 1 can’t send')).toBeTruthy()
  expect(screen.getByTestId('cant-send').textContent).toContain('Can’t send – no email on file')
  expect(screen.queryByRole('button', { name: 'Send to Nomail' })).toBeNull()

  // "Send to all" sends the listed set, never "everything changed by now".
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Send to all 2 crews' })))
  const listed = (c: (typeof CREWS)[number]) => ({ subId: c.subId, items: c.items })
  await waitFor(() => expect(posts).toEqual([{ crews: [listed(CREWS[0]), listed(CREWS[1])] }]))
})
