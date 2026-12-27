/** @jest-environment jsdom */
import { render, screen, waitFor, fireEvent, act, createEvent } from '@testing-library/react'

import DispatchDay from '@/components/schedule/DispatchDay'
import { MoveSheet, type ScheduleCrew } from '@/components/schedule/schedule-kit'
import ScheduleMonth from '@/components/schedule/ScheduleMonth'
import InstallScheduleClient from '@/app/ops/schedule/InstallScheduleClient'
import { companyHolidays } from '@/lib/company-holidays'
import { trayCards } from '@/lib/dispatch-week'

jest.mock('next/link', () => ({ __esModule: true, default: ({ children, ...p }: { children: React.ReactNode }) => <a {...p}>{children}</a> }))
jest.mock('@/components/ops/JobPanel', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/customer-file/ThreadPanel', () => ({ __esModule: true, default: () => null }))
jest.mock('@/hooks/useOrgFeatures', () => ({ ...jest.requireActual('@/hooks/useOrgFeatures'), useOrgBrandNames: () => ({ name: 'Co', shortName: 'Co' }) }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }), usePathname: () => '/ops/schedule', useSearchParams: () => new URLSearchParams() }))

const DAY = '2026-12-23'
const crews = [{ id: 's1', company_name: 'Alex Crew', services: ['roofing'] }, { id: 's2', company_name: 'Sparky Gutters', services: ['gutters'] }, { id: 's3', company_name: 'Hernandez', services: ['roofing'] }]
const job = (id: string, sub: string | null) => ({ id, job_id: `j${id}`, job_number: id, trade: 'roofing', customer_name: id, address_text: `${id} St`, scheduled_date: DAY, scheduled_time_start: null, install_days: 1, assigned_sub_id: sub, status: 'scheduled' })

beforeAll(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
  global.fetch = jest.fn(async (url: string) => ({ ok: true, json: async () => (String(url).includes('install-schedule?') ? { subs: crews, scheduled: [job('w1', 's1'), job('w2', null)], unscheduled: [], orgTrades: [{ slug: 'roofing', label: 'Roofing' }] } : { subs: [] }) })) as unknown as typeof fetch
})

it('Day and Month count the same crew-hours for the same date, work with no crew included', async () => {
  const day = render(<DispatchDay initialDay={DAY} today={DAY} visitsOn={false} canEdit canViewCosts={false} canViewBilling={false} />)
  await screen.findByText(/16 of 24 crew-hours planned \(8h needs crew\)/)
  day.unmount()
  render(<ScheduleMonth today={DAY} visitsOn={false} canEdit canViewCosts={false} canViewBilling={false} />)
  await waitFor(() => expect(screen.getByText('16/24h')).toBeTruthy())
})

const list: ScheduleCrew[] = crews.map((c) => ({ id: c.id, name: c.company_name, services: c.services, phone: null, schedulingEmail: null }))
const trades = [{ slug: 'roofing', label: 'Roofing' }]
const sheet = (card: Parameters<typeof MoveSheet>[0]['card'], cellCardsOn: Parameters<typeof MoveSheet>[0]['cellCardsOn'], fromDay: string | null) => (
  <MoveSheet card={card} fromDay={fromDay} crews={list} trades={trades} days={[DAY, '2026-12-24']} today={DAY} dayHours={8} cellCardsOn={cellCardsOn} onMove={() => undefined} onClose={() => undefined} />
)
const waiting = trayCards([{ id: 'q', job_id: 'jq', job_number: '9', trade: 'roofing', customer_name: 'Pat Lee', address_text: '2 Oak', job_status: 'sold' }], DAY, () => 'Roofing')[0]
const checked = () => screen.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent)

it('Move sheet: an unassigned card gets the Best crew, and a gutters crew says it is not this trade', async () => {
  const busy = { ...waiting, key: 'wo:x', column: 's1', start: DAY }
  await act(async () => void render(sheet(waiting, (d, c) => (d === DAY && c === 's1' ? [busy] : []), null)))
  expect(checked()).toEqual([expect.stringContaining('HernandezBest')])
  const gutters = screen.getByRole('radio', { name: /Sparky Gutters/ })
  expect(gutters.textContent).toContain('Not this trade')
  expect(gutters.textContent).not.toContain('Fits')
})

it('Move sheet: a two-day job gets no Best when its second day is not on screen', async () => {
  const two = { ...waiting, installDays: 2 as const }
  // The last day offered: the job would also work Dec 25, which this board never read.
  await act(async () => void render(<MoveSheet card={two} fromDay={null} crews={list} days={[DAY, '2026-12-24']} today={DAY} dayHours={8} cellCardsOn={() => []} initialDay="2026-12-24" trades={trades} onMove={() => undefined} onClose={() => undefined} />))
  expect(screen.queryByText('Best')).toBeNull()
  expect(checked()).toEqual([])
  // Dec 23 and 24 are both on screen.
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: /^Wed, Dec 23/ })))
  expect(screen.getByText('Best')).toBeTruthy()
})

it('Move sheet: a card keeps its current crew even when that day is over hours', async () => {
  const mine = { ...waiting, key: 'wo:m', column: 's1', start: '2026-12-24' }
  const other = { ...waiting, key: 'wo:o', column: 's1', start: DAY }
  await act(async () => void render(sheet(mine, (d, c) => (c === 's1' && d === DAY ? [other] : []), '2026-12-24')))
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: /^Wed, Dec 23/ })))
  expect(checked()).toEqual([expect.stringContaining('Alex Crew')])
  expect(screen.getByText('Over by 8h')).toBeTruthy()
})

it('Dec 25 from the board read is flagged in Week, Month, a drag over it and the move sheet', async () => {
  const was = global.fetch
  const holidays = companyHolidays({ off: [], extra: [] }, '2026-12-01', '2027-01-10')
  expect(holidays['2026-12-25']).toBe('Christmas Day')
  global.fetch = jest.fn(async (url: string) => ({ ok: true, json: async () => (String(url).includes('install-schedule?') ? { subs: crews, scheduled: [], unscheduled: [{ id: 'q', job_id: 'jq', job_number: '9', trade: 'roofing', customer_name: 'Pat Lee', address_text: '2 Oak', job_status: 'sold' }], orgTrades: trades, holidays } : { subs: [] }) })) as unknown as typeof fetch

  const week = render(<InstallScheduleClient today={DAY} weekStartDay={1} canEdit />)
  expect((await screen.findAllByText(/Christmas Day/)).length).toBeGreaterThan(0)
  await act(async () => void fireEvent.dragStart(document.querySelector('[data-card] [draggable="true"], [data-card][draggable="true"]') as HTMLElement, { dataTransfer: { setData: () => undefined, setDragImage: () => undefined } }))
  await waitFor(() => expect(screen.getAllByText('Holiday · will ask').length).toBeGreaterThan(0))
  week.unmount()

  render(<ScheduleMonth today={DAY} visitsOn={false} canEdit canViewCosts={false} canViewBilling={false} />)
  expect((await screen.findAllByText('Christmas Day')).length).toBeGreaterThan(0)
  const card = document.querySelector('[data-card] [draggable="true"], [data-card][draggable="true"]') as HTMLElement
  await act(async () => void fireEvent.dragStart(card, { dataTransfer: { setData: () => undefined, setDragImage: () => undefined } }))
  await waitFor(() => expect(screen.getAllByText('Holiday · will ask').length).toBeGreaterThan(0))
  // Over Friday (the 5th of 7 columns): jsdom has no layout or DragEvent, so the week row's box and the pointer are given.
  const row = (document.querySelector('[data-day="2026-12-25"]') as HTMLElement).parentElement as HTMLElement
  row.getBoundingClientRect = () => ({ left: 0, width: 700 }) as DOMRect
  const over = createEvent.dragOver(row)
  Object.defineProperty(over, 'clientX', { value: 450 })
  await act(async () => void fireEvent(row, over))
  expect(screen.getByRole('status').className).toContain('amber')

  await act(async () => void render(<MoveSheet card={waiting} fromDay={null} crews={list} trades={trades} days={[DAY, '2026-12-25']} holidays={holidays} today={DAY} dayHours={8} cellCardsOn={() => []} onMove={() => undefined} onClose={() => undefined} />))
  expect(screen.getByRole('button', { name: 'Fri, Dec 25, Christmas Day' })).toBeTruthy()
  global.fetch = was
})

it('Week says how many cards the remembered filter hides, and nothing when it hides none', async () => {
  const was = global.fetch
  const serve = (slug: string) => jest.fn(async (url: string) => ({ ok: true, json: async () => (String(url).includes('table-views') ? { views: [{ id: 'v', name: '__last', state: { search: '', filters: { trades: slug } } }] } : String(url).includes('install-schedule?') ? { subs: crews, scheduled: [job('w1', 's1'), job('w2', null)], unscheduled: [], orgTrades: trades } : { subs: [] }) })) as unknown as typeof fetch
  global.fetch = serve('gutters')
  const hidden = render(<InstallScheduleClient today={DAY} weekStartDay={1} canEdit />)
  expect(await screen.findByText('Filtered — 2 hidden')).toBeTruthy()
  hidden.unmount()
  global.fetch = serve('roofing')
  render(<InstallScheduleClient today={DAY} weekStartDay={1} canEdit />)
  await screen.findByRole('button', { name: 'Remove filter Roofing' })
  expect(screen.queryByText(/hidden$/)).toBeNull()
  global.fetch = was
})

it('a weather tap opens the week unfiltered and leaves the saved filter for the next visit', async () => {
  const was = global.fetch
  const fetched = jest.fn(async (url: string) => ({ ok: true, json: async () => (String(url).includes('table-views') ? { views: [{ id: 'v', name: '__last', state: { search: '', filters: { trades: 'gutters' } } }] } : String(url).includes('install-schedule?') ? { subs: crews, scheduled: [job('w1', 's1'), job('w2', null)], unscheduled: [], orgTrades: trades } : { subs: [] }) }))
  global.fetch = fetched as unknown as typeof fetch
  const tapped = render(<InstallScheduleClient today={DAY} weekStartDay={1} canEdit weatherTap />)
  expect((await screen.findAllByText('w1')).length).toBeGreaterThan(0)
  await act(async () => void (await new Promise((r) => setTimeout(r, 900))))
  expect(screen.queryByText(/hidden$/)).toBeNull()
  expect(fetched.mock.calls.filter((c) => (c as unknown as [string, RequestInit?])[1]?.method === 'POST')).toHaveLength(0)
  tapped.unmount()
  // The next normal visit: their filter is back.
  render(<InstallScheduleClient today={DAY} weekStartDay={1} canEdit />)
  expect(await screen.findByText('Filtered — 2 hidden')).toBeTruthy()
  global.fetch = was
})
