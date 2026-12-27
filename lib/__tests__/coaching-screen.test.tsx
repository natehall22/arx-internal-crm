/** Team Coaching on screen: a failed load or save is said, never "Saved!" or a 0; one person's form never starts from another's numbers. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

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
it('a slow answer for one person never lands on the next person’s form, and the save names who the form is for', async () => {
  const slow: Array<() => void> = []
  const real = global.fetch as unknown as (u: string, i?: RequestInit) => Promise<unknown>
  global.fetch = jest.fn((u: string, i?: RequestInit) => (!i?.method && u.includes('goals?userId=a') ? new Promise((done) => slow.push(() => done(real(u, i)))) : real(u, i))) as never
  show()
  fireEvent.click(await screen.findByRole('button', { name: /Ana/ }))
  expect(screen.queryByRole('button', { name: 'Save Goals' })).toBeNull() // nothing to save while Ana's form loads
  fireEvent.click(screen.getByRole('button', { name: /Back/ }))
  const button = await open(/Ben/)
  await act(async () => { slow.forEach((go) => go()) })
  expect(screen.queryByDisplayValue('90000')).toBeNull()
  fireEvent.click(button)
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]).toMatchObject({ userId: 'b', annual_income_goal: null })
})
it('a slow answer for the old period never replaces the new one', async () => {
  show()
  await screen.findByRole('button', { name: /Ana/ })
  const slow: Array<() => void> = []
  const reply = (name: string) => ({ ok: true, json: async () => ({ members: [rep('z', name)], team: rep('t', 'Team'), regions: {} }) })
  global.fetch = jest.fn((u: string) => (u.includes('lookback=6mo') ? new Promise((done) => slow.push(() => done(reply('Old period')))) : Promise.resolve(u.includes('/trend') ? reply('New period') : { ok: true, json: async () => ({ goals: null }) }))) as never
  fireEvent.change(screen.getByLabelText('Period'), { target: { value: '6mo' } })
  fireEvent.change(screen.getByLabelText('Period'), { target: { value: '4w' } })
  await screen.findByRole('button', { name: /New period/ })
  await act(async () => { slow.forEach((go) => go()) })
  expect(screen.queryByRole('button', { name: /Old period/ })).toBeNull()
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
