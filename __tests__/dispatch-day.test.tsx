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
const show = (canEdit: boolean, visitsOn = false, dayHours?: number) => render(<DispatchDay initialDay="2027-03-13" today="2027-03-13" visitsOn={visitsOn} canEdit={canEdit} canViewCosts={false} canViewBilling={false} dayHours={dayHours} />)
const column = (name: string) => screen.getByRole('region', { name })

it('without jobs:edit there is nothing to move with', async () => {
  serve(true)
  show(false)
  await screen.findByText('1 Elm')
  expect(screen.queryByRole('button', { name: /^Move .+ to another crew$/ })).toBeNull()
  expect(document.querySelector('[data-card="wo:t1"]')).toHaveAttribute('draggable', 'false')
})

it('Move to crew posts once to the assign route', async () => {
  serve(true)
  show(true)
  fireEvent.click(await screen.findByRole('button', { name: /^Move .+ to another crew$/ }))
  const target = screen.getByRole('button', { name: /^Crew Two/ })
  fireEvent.click(target)
  fireEvent.click(target)
  await waitFor(() => expect(calls.filter((c) => c.url === '/api/ops/install-schedule/assign')).toHaveLength(1))
  expect(JSON.parse(calls.find((c) => c.url.endsWith('/assign'))!.body!)).toEqual({ workOrderId: 't1', subId: 'c2', expect: { scheduledDate: '2027-03-13', subId: 'c1' } })
})

it('a refused move puts the card back', async () => {
  serve(false)
  show(true)
  fireEvent.click(await screen.findByRole('button', { name: /^Move .+ to another crew$/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Crew Two/ }))
  await waitFor(() => expect(calls.some((c) => c.url.endsWith('/assign'))).toBe(true))
  await waitFor(() => expect(column('Crew One')).toHaveTextContent('1 Elm'))
  expect(column('Crew Two')).not.toHaveTextContent('1 Elm')
})

it('a second drop while the move is still saving sends nothing more', async () => {
  serve(true)
  const served = global.fetch as unknown as (url: string, init?: { body?: string }) => Promise<unknown>
  let release = () => {}
  global.fetch = jest.fn((url: string, init?: { body?: string }) => {
    const res = served(url, init)
    return url.includes('/assign') ? new Promise((done) => (release = () => done(res))) : res
  }) as never
  show(true)
  await screen.findByText('1 Elm')
  const drag = () => {
    fireEvent.dragStart(document.querySelector('[data-card="wo:t1"]')!, { dataTransfer: { setData: () => {} } })
    fireEvent.drop(column('Crew Two'))
  }
  drag()
  drag()
  await waitFor(() => expect(column('Crew Two')).toHaveTextContent('Saving…'))
  drag()
  expect(calls.filter((c) => c.url.endsWith('/assign'))).toHaveLength(1)
  release()
  await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull())
})

const visit = { id: 'v1', planName: 'Mowing', step: 'service', status: 'scheduled', scheduledDate: '2027-03-13', customerName: 'C', address: '3 Pine', subId: 'c1', estimatedHours: 2 }

it('moving a visit posts the assign action to the visit route', async () => {
  serve(true)
  const served = global.fetch as unknown as (url: string, init?: { body?: string }) => Promise<unknown>
  global.fetch = jest.fn((url: string, init?: { body?: string }) => {
    if (url.startsWith('/api/ops/visits')) {
      calls.push({ url, body: init?.body })
      return answer(url.includes('?') ? { visits: [visit] } : { ok: true })
    }
    return served(url, init)
  }) as never
  show(true, true)
  await screen.findByText('3 Pine')
  fireEvent.dragStart(document.querySelector('[data-card="visit:v1"]')!, { dataTransfer: { setData: () => {} } })
  fireEvent.drop(column('Crew Two'))
  await waitFor(() => expect(calls.some((c) => c.url === '/api/ops/visits/v1')).toBe(true))
  expect(JSON.parse(calls.find((c) => c.url === '/api/ops/visits/v1')!.body!)).toEqual({ action: 'assign', subId: 'c2', expect: { date: '2027-03-13', subId: 'c1' } })
})

it('a failed visits read still shows the job crews, with a notice; free time follows the company crew day', async () => {
  serve(true)
  const served = global.fetch as unknown as (url: string) => Promise<unknown>
  global.fetch = jest.fn((url: string) => (url.startsWith('/api/ops/visits') ? answer({ error: 'x' }, false) : served(url))) as never
  show(true, true, 10)
  expect(await screen.findByText(/Visits couldn’t load/)).toBeInTheDocument()
  expect(column('Crew One')).toHaveTextContent('10h planned')
  expect(column('Crew Two')).toHaveTextContent('10h unbooked')
  expect(screen.getByText(/10 of 20 crew-hours planned/)).toBeInTheDocument()
})

it.each([1.5, 2])('a %s-day job never says Fits: the next day is not loaded here', async (installDays) => {
  serve(true)
  const served = global.fetch as unknown as (url: string) => Promise<unknown>
  global.fetch = jest.fn((url: string) =>
    url.includes('/assign') || url.includes('/availability') ? served(url) : answer({ ...board, scheduled: [{ ...board.scheduled[0], install_days: installDays }] })
  ) as never
  show(true)
  fireEvent.click(await screen.findByRole('button', { name: /^Move .+ to another crew$/ }))
  const target = screen.getByRole('button', { name: /^Crew Two/ })
  expect(target).toHaveTextContent('Next day not checked')
  expect(target).not.toHaveTextContent('Fits')
})
