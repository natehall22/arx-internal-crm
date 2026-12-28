/**
 * Jobs board: Schedule books the job's one unscheduled crew in the existing modal (else the job page), Call and Map are in the
 * touch menu, and "To collect" says what it counts.
 * @jest-environment jsdom
 */
import '@/lib/test-helpers/jsdom-text-encoder'
import { act, fireEvent, render, screen } from '@testing-library/react'

const push = jest.fn()
const toastSpy = jest.fn()
jest.mock('@/components/ui/toast', () => ({ ...jest.requireActual('@/components/ui/toast'), toast: Object.assign((m: string) => toastSpy(m), { error: jest.fn(), success: jest.fn() }) }))
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
  usePathname: () => '/ops',
  useSearchParams: () => new URLSearchParams(),
}))

import OpsClient from '@/app/ops/OpsClient'
import { HARNESS_OPS_JOBS } from '@/e2e/fixtures'

const BASE = HARNESS_OPS_JOBS[0] as unknown as Record<string, unknown>
const job = (over: Record<string, unknown> = {}) => ({
  ...BASE, id: 'j1', job_number: '26-1', customer: { id: 'c1', name: 'Pat Doe', phone: '7045550100' }, address_text: '1 Oak St, Concord, NC 28027',
  development: null, catch_up: null, priority: 'normal', trades: [], status: 'sold', scheduled_date: null, assigned_crew: null, assigned_sub: null,
  sale_amount: 1000, collected_cents: 0, invoice_tax_cents: 0, tm_invoiced_cents: null, tm_pending: null, ...over,
})
const trade = (id: string, scheduled_date: string | null, status = 'scheduled') => ({ id, trade: 'roofing', status, scheduled_date, scheduled_time_start: null, install_days: 1, sub: null })
let trades: unknown[] = []
const fetched: string[] = []
beforeEach(() => {
  push.mockClear()
  fetched.length = 0
  global.fetch = jest.fn(async (url: string) => {
    fetched.push(url)
    if (url.endsWith('/trades')) return { ok: true, json: async () => ({ trades, orgTrades: [] }) }
    return { ok: true, json: async () => ({ subs: [], jobs: [] }) }
  }) as never
})

const board = (props: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
  render(<OpsClient initialJobs={[job(over)] as never} orgId="o" canViewProfitability canViewCompanyTotals canEditJobs {...props} />)
const tapSchedule = async () => {
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Schedule' })[0]) })
}

describe('Schedule on a job card', () => {
  it('one unscheduled crew: the schedule form opens on the board', async () => {
    trades = [trade('w1', null), trade('w2', '2026-12-30'), trade('w3', null, 'completed')]
    board()
    await tapSchedule()
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(document.querySelector('[role="dialog"] input[type="date"]')).toBeTruthy()
    expect(fetched).toContain('/api/ops/jobs/j1/trades')
    expect(push).not.toHaveBeenCalled()
  })
  it.each([['no', [trade('w1', '2026-12-30')]], ['two', [trade('w1', null), trade('w2', null)]]])('%s unscheduled crews: the job page, as before', async (_n, rows) => {
    trades = rows
    board()
    await tapSchedule()
    expect(push).toHaveBeenCalledWith('/ops/jobs/j1#job-trades')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('without edit rights: straight to the job page, nothing read', async () => {
    board({ canEditJobs: false })
    await tapSchedule()
    expect(push).toHaveBeenCalledWith('/ops/jobs/j1#job-trades')
    expect(fetched).not.toContain('/api/ops/jobs/j1/trades')
  })
})

it('Call and Map are on the card itself, no menu or hover', () => {
  const { container } = board()
  const card = container.querySelector('[data-job-id="j1"]')!
  expect(card.querySelector('a[aria-label^="Call "]')?.getAttribute('href')).toBe('tel:+17045550100')
  const map = card.querySelector('a[aria-label^="Map of "]')!
  expect(map.getAttribute('href')).toContain('http')
  expect(map.getAttribute('target')).toBe('_blank')
  expect(card.querySelector('a[aria-label^="Call "]')!.closest('.opacity-0')).toBeNull()
})

it('To collect says it is the balance on finished jobs', () => {
  const { container } = board({}, { status: 'complete' })
  expect(container.querySelector('[data-testid="filter-tiles"]')!.textContent).toContain('Balance on 1 finished')
})

it('no Call for a number that cannot be dialled', () => {
  const { container } = board({}, { customer: { id: 'c1', name: 'Pat Doe', phone: '555-01' } })
  expect(container.querySelector('[data-job-id="j1"] a[href^="tel:"]')).toBeNull()
})

it('a failed refresh after booking says so', async () => {
  trades = [trade('w1', null)]
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/trades')) return { ok: true, json: async () => ({ trades, orgTrades: [] }) }
    if (url.startsWith('/api/ops/jobs') && !init?.method) return { ok: false, json: async () => ({}) }
    return { ok: true, json: async () => ({ subs: [{ id: 's1', company_name: 'Crew', services: ['Roofing'] }], jobs: [] }) }
  }) as never
  board()
  await tapSchedule()
  const dialog = await screen.findByRole('dialog')
  await act(async () => { fireEvent.change(dialog.querySelector('input[type="date"]')!, { target: { value: '2027-01-05' } }) })
  await act(async () => { fireEvent.click(dialog.querySelector('input[type="radio"]')!) })
  await act(async () => { fireEvent.click(Array.from(dialog.querySelectorAll('button')).find((b) => /^(Schedule|Save|Book)/.test(b.textContent!.trim()))!) })
  expect(toastSpy).toHaveBeenCalledWith('Booked. Refresh to see it.')
})

describe('a builder’s lot', () => {
  const lot = { development: { name: 'Oak Ridge', key: 'oak ridge', lot: '12' } }
  it('the schedule dialog is titled with the lot, not the builder', async () => {
    trades = [trade('w1', null)]
    board({}, lot)
    await tapSchedule()
    expect((await screen.findByRole('dialog')).textContent).toContain('Lot 12 · Oak Ridge')
  })
  it.each(['Lot 12', 'oak ridge'])('search finds it by "%s"', async (query) => {
    render(<OpsClient initialJobs={[job(lot), job({ id: 'j2', job_number: '26-2', customer: { id: 'c2', name: 'Sam Other' } })] as never} orgId="o" canViewProfitability canViewCompanyTotals />)
    await act(async () => { fireEvent.change(screen.getByPlaceholderText('Name or address'), { target: { value: query } }) })
    expect(document.querySelector('[data-job-id="j1"]')).toBeTruthy()
    expect(document.querySelector('[data-job-id="j2"]')).toBeNull()
  })
})
