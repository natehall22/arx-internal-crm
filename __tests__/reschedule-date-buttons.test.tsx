/** H3: the day printed on a Reschedule button is the day that gets booked, late in the evening too. */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ScheduleView from '@/components/appointments/ScheduleView'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }), useSearchParams: () => new URLSearchParams() }))
jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))

afterEach(() => jest.useRealTimers())

test.each([
  ['2026-12-23T04:30:00Z', '23', '2026-12-23'], // 11:30pm Eastern on the 22nd: first button is the 23rd
  ['2026-03-08T04:30:00Z', '8', '2026-03-08'],
  ['2026-11-01T03:30:00Z', '1', '2026-11-01'],
])('at %s the first button reads and books the same day', async (now, dayNum, ymd) => {
  jest.useFakeTimers({ now: new Date(now), advanceTimers: true })
  const bodies: string[] = []
  global.fetch = jest.fn(async (_u: unknown, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') bodies.push(String(init.body))
    return { ok: true, json: async () => ({}) }
  }) as unknown as typeof fetch
  render(<ScheduleView />)
  const first = screen.getAllByRole('button').find((b) => /^\w{3}\d{1,2}\w{3}$/.test(b.textContent ?? ''))!
  expect(first.textContent).toContain(dayNum)
  fireEvent.click(first)
  fireEvent.click(screen.getByRole('button', { name: /9:00 AM/ }))
  fireEvent.click(screen.getByRole('button', { name: /confirm|schedule|save|reschedule/i }))
  await waitFor(() => expect(bodies.length).toBe(1))
  expect(JSON.parse(bodies[0]).new_scheduled_for).toBe(`${ymd}T09:00`)
})
