/** Team Coaching on screen: a failed load or save is said, never "Saved!" or a 0; one person's form never starts from another's numbers. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('@/components/Nav', () => function Stub() { return null })
jest.mock('recharts', () => new Proxy({}, { get: () => () => null }))
import CoachingClient from '@/app/reports/coaching/CoachingClient'

const counts = { sets: 4, booked: 4, sits: 2, sales: 1 }
const rep = (id: string, name: string) => ({ id, name, role: 'rep', trend: 'flat', totals: counts, buckets: [{ label: 'Dec', ...counts }] })
let put: { ok: boolean; body: Record<string, unknown> }
let trendOk = true
let goalsOk = true
let sent: Array<Record<string, unknown>> = []
beforeEach(() => {
  put = { ok: true, body: { goals: {} } }; trendOk = true; goalsOk = true; sent = []
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const reply = (ok: boolean, body: unknown) => ({ ok, status: ok ? 200 : 500, json: async () => body })
    if (init?.method === 'PUT') { sent.push(JSON.parse(String(init.body))); return reply(put.ok, put.body) }
    if (url.includes('/trend')) return trendOk ? reply(true, { members: [rep('a', 'Ana'), rep('b', 'Ben')], team: rep('t', 'Team'), regions: {} }) : reply(false, { error: 'The numbers could not be loaded. Try again.' })
    if (!goalsOk) return reply(false, { error: 'The goals could not be loaded. Try again.' })
    return reply(true, { goals: url.includes('userId=a') ? { annual_income_goal: 90000, avg_deal_value: 12000 } : null, commissionRate: null })
  }) as never
})
afterEach(() => jest.restoreAllMocks())
const show = () => render(<CoachingClient currentUserId="m" currentUserName="Max" currentUserRole="sales_manager" isManager />)
const open = async (name: RegExp) => { fireEvent.click(await screen.findByRole('button', { name })); return screen.findByRole('button', { name: 'Save Goals' }) }

it('a failed save shows the server’s reason; a good one says Saved!', async () => {
  show()
  put = { ok: false, body: { error: 'numeric field overflow' } }
  fireEvent.click(await open(/Ana/))
  expect((await screen.findByRole('alert')).textContent).toBe('Not saved. numeric field overflow')
  expect(screen.queryByText('Saved!')).toBeNull()
  put = { ok: true, body: { goals: {} } }
  fireEvent.click(screen.getByRole('button', { name: 'Save Goals' }))
  await screen.findByText('Saved!')
  expect(screen.queryByRole('alert')).toBeNull()
})
it('the next person’s form starts empty, not with the last one’s goal', async () => {
  show()
  await open(/Ana/)
  await screen.findByDisplayValue('90000')
  fireEvent.click(screen.getByRole('button', { name: /Back/ }))
  fireEvent.click(await open(/Ben/))
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]).toMatchObject({ userId: 'b', annual_income_goal: null })
})
it('goals that did not load cannot be saved over', async () => {
  goalsOk = false
  show()
  const button = await open(/Ana/)
  await screen.findByText('The goals could not be loaded. Try again.')
  expect((button as HTMLButtonElement).disabled).toBe(true)
})
it('numbers that did not load: the reason and Try again, no table', async () => {
  trendOk = false
  show()
  await screen.findByText('The numbers could not be loaded. Try again.')
  expect([screen.queryByText('Sets'), screen.queryByText('No team members found.')]).toEqual([null, null])
  trendOk = true
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await screen.findByRole('button', { name: /Ana/ })
})
