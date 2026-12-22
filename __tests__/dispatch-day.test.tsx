/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import DispatchDay from '@/components/schedule/DispatchDay'

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }))
jest.mock('@/components/ops/JobPanel', () => () => null)

const answer = (body: unknown, ok = true) => Promise.resolve({ ok, status: ok ? 200 : 403, json: () => Promise.resolve(body) })
const board = { subs: [{ id: 'c1', company_name: 'Crew One' }, { id: 'c2', company_name: 'Crew Two' }], unscheduled: [], orgTrades: [], scheduled: [{ id: 't1', job_id: 'j1', job_number: '26-0001', trade: 'roofing', customer_name: 'A', address_text: '1 Elm', scheduled_date: '2027-03-13', scheduled_time_start: null, install_days: 1, assigned_sub_id: 'c1', status: 'scheduled' }] }

const calls: Array<{ url: string; body?: string }> = []
function serve(assignOk: boolean) {
  calls.length = 0
  global.fetch = jest.fn((url: string, init?: { body?: string }) => {
    calls.push({ url, body: init?.body })
    if (url.includes('/assign')) return answer(assignOk ? { calendar: 'synced' } : { error: 'Forbidden' }, assignOk)
    if (url.includes('/availability')) return answer({ subs: [] })
    return answer(board)
  }) as never
}
const show = (canEdit: boolean) => render(<DispatchDay initialDay="2027-03-13" today="2027-03-13" visitsOn={false} canEdit={canEdit} canViewCosts={false} canViewBilling={false} />)
const column = (name: string) => screen.getByRole('region', { name })

it('without jobs:edit there is nothing to move with', async () => {
  serve(true)
  show(false)
  await screen.findByText('1 Elm')
  expect(screen.queryByRole('button', { name: 'Move to crew…' })).toBeNull()
  expect(document.querySelector('[data-card="wo:t1"]')).toHaveAttribute('draggable', 'false')
})

it('Move to crew posts once to the assign route', async () => {
  serve(true)
  show(true)
  fireEvent.click(await screen.findByRole('button', { name: 'Move to crew…' }))
  const target = screen.getByRole('button', { name: 'Crew Two' })
  fireEvent.click(target)
  fireEvent.click(target)
  await waitFor(() => expect(calls.filter((c) => c.url === '/api/ops/install-schedule/assign')).toHaveLength(1))
  expect(JSON.parse(calls.find((c) => c.url.endsWith('/assign'))!.body!)).toEqual({ workOrderId: 't1', subId: 'c2' })
})

it('a refused move puts the card back', async () => {
  serve(false)
  show(true)
  fireEvent.click(await screen.findByRole('button', { name: 'Move to crew…' }))
  fireEvent.click(screen.getByRole('button', { name: 'Crew Two' }))
  await waitFor(() => expect(calls.some((c) => c.url.endsWith('/assign'))).toBe(true))
  await waitFor(() => expect(column('Crew One')).toHaveTextContent('1 Elm'))
  expect(column('Crew Two')).not.toHaveTextContent('1 Elm')
})
