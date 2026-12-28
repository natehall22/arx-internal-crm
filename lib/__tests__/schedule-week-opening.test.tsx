/** @jest-environment jsdom */
import { render, screen, waitFor, fireEvent, act, createEvent } from '@testing-library/react'

import InstallScheduleClient from '@/app/ops/schedule/InstallScheduleClient'
import ScheduleMonth from '@/components/schedule/ScheduleMonth'
import VisitsBoard from '@/components/service-plans/VisitsBoard'
import type { ScheduleData } from '@/lib/schedule-load'
import { comingWeekStart, linkNamesItsPlace, weekSearch } from '@/lib/schedule-opening'
import { visitTiles } from '@/lib/visit-tiles'

jest.mock('next/link', () => ({ __esModule: true, default: ({ children, ...p }: { children: React.ReactNode }) => <a {...p}>{children}</a> }))
jest.mock('@/components/ops/JobPanel', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/customer-file/ThreadPanel', () => ({ __esModule: true, default: () => null }))
jest.mock('@/hooks/useOrgFeatures', () => ({ ...jest.requireActual('@/hooks/useOrgFeatures'), useOrgBrandNames: () => ({ name: 'Co', shortName: 'Co' }) }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }), usePathname: () => '/ops/schedule', useSearchParams: () => new URLSearchParams(window.location.search) }))

let scheduled: unknown[] = []
let visits: unknown[] = []
let hasMore = false
let reads: string[] = []
const job = (day: string) => ({ id: 'w1', job_id: 'j1', job_number: '1', trade: 'roofing', customer_name: 'Pat Lee', address_text: '2 Oak', scheduled_date: day, scheduled_time_start: null, install_days: 1, assigned_sub_id: 's1', status: 'scheduled' })

beforeAll(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
  global.fetch = jest.fn(async (url: string) => ({ ok: true, json: async () => (String(url).includes('install-schedule?') ? { subs: [{ id: 's1', company_name: 'Alex Crew' }], scheduled, unscheduled: [], orgTrades: [] } : String(url).includes('/api/ops/visits?') ? { from: new URL(url, 'http://x').searchParams.get('from'), today: '2026-12-27', visits, hasMore, total: visits.length, canEdit: true, crews: [] } : { subs: [] }) })) as unknown as typeof fetch
  const answer = global.fetch
  global.fetch = jest.fn((url: string) => (reads.push(String(url)), answer(url))) as unknown as typeof fetch
})
beforeEach(() => { scheduled = []; visits = []; hasMore = false; reads = []; window.history.replaceState(null, '', '/ops/schedule') })

const shownDay = (d: string) => document.querySelector(`[data-phone-day="${d}"]`)

// Sundays, the last day of a Monday-start week: an ordinary one, and both clock-change weekends.
describe.each([
  ['2026-12-27', '2026-12-28'],
  ['2027-03-14', '2027-03-15'],
  ['2026-11-01', '2026-11-02'],
])('opening Week on %s', (sunday, monday) => {
  it('shows the coming week when nobody is working, and Today goes back to today', async () => {
    render(<InstallScheduleClient today={sunday} weekStartDay={1} canEdit />)
    await waitFor(() => expect(shownDay(monday)).toBeTruthy())
    expect(shownDay(sunday)).toBeNull()
    await act(async () => void fireEvent.click(screen.getAllByRole('button', { name: 'Today' })[0]))
    await waitFor(() => expect(shownDay(sunday)).toBeTruthy())
  })

  it('stays on this week when someone is working, or a link named the day', async () => {
    scheduled = [job(sunday)]
    const busy = render(<InstallScheduleClient today={sunday} weekStartDay={1} canEdit />)
    await waitFor(() => expect(shownDay(sunday)).toBeTruthy())
    expect(shownDay(monday)).toBeNull()
    busy.unmount()
    scheduled = []
    render(<InstallScheduleClient today={sunday} initialDay={sunday} weekStartDay={1} canEdit />)
    await waitFor(() => expect(shownDay(sunday)).toBeTruthy())
  })
})

it('Month: visits with no hours are counted in words, never "0/8h" or room left', async () => {
  visits = ['a', 'b', 'c'].map((id) => ({ id, planName: 'Mowing', status: 'scheduled', scheduledDate: '2026-12-23', customerName: id, address: '1 St', subId: 's1', estimatedHours: null }))
  render(<ScheduleMonth today="2026-12-23" visitsOn canEdit canViewCosts={false} canViewBilling={false} />)
  await waitFor(() => expect(screen.getByTestId('no-hours').textContent).toBe('3 visits, no hours set'))
  expect(screen.queryByText('0/8h')).toBeNull()
  expect(screen.getByRole('button', { name: /^Wed, Dec 23: 3 items, 3 visits, no hours set/ })).toBeTruthy()
})

const SUNDAY = '2026-12-27'
const at = (search: string) => window.history.replaceState(null, '', `/ops/schedule${search}`)

it.each(['?open=job-1', '?day=2026-12-27', '?at=wo%3Aw1', '?open=visit%3Av1&view=week'])('a link that points somewhere (%s) is not moved on', async (search) => {
  at(search)
  render(<InstallScheduleClient today={SUNDAY} weekStartDay={1} canEdit />)
  await waitFor(() => expect(shownDay(SUNDAY)).toBeTruthy())
  expect(shownDay('2026-12-28')).toBeNull()
})

const MONDAY = '2026-12-28'
const press = async (name: RegExp | string) => act(async () => void fireEvent.click(screen.getAllByRole('button', { name })[0]))

describe('a saved address, opened the next day', () => {
  const week = (today: string) => render(<InstallScheduleClient today={today} weekStartDay={1} canEdit />)

  it('the page’s own choice writes nothing', async () => {
    week(SUNDAY)
    await waitFor(() => expect(shownDay(MONDAY)).toBeTruthy())
    expect(window.location.search).toBe('')
  })

  it('Today on Sunday, opened Monday, is Monday’s week; reload on Sunday stays', async () => {
    const first = week(SUNDAY)
    await waitFor(() => expect(shownDay(MONDAY)).toBeTruthy())
    await press('Today')
    expect(window.location.search).toBe('?week=this')
    first.unmount()
    const again = week(SUNDAY)
    await waitFor(() => expect(shownDay(SUNDAY)).toBeTruthy())
    again.unmount()
    week(MONDAY)
    await waitFor(() => expect(shownDay(MONDAY)).toBeTruthy())
    expect(shownDay(SUNDAY)).toBeNull()
  })

  it('the current week has no date; another week picked by hand is kept', async () => {
    const first = week('2026-12-23')
    await waitFor(() => expect(shownDay('2026-12-23')).toBeTruthy())
    await press(/next week/i)
    expect(window.location.search).toBe('?week=2026-12-28')
    await press('Today')
    expect(window.location.search).toBe('')
    await press(/next week/i)
    first.unmount()
    week('2026-12-24')
    await waitFor(() => expect(shownDay(MONDAY)).toBeTruthy())
  })

  it('the same day link tapped again after moving weeks goes back to that day', async () => {
    at('?view=week&day=2026-12-23')
    const board = week('2026-12-23')
    await waitFor(() => expect(shownDay('2026-12-23')).toBeTruthy())
    await press(/next week/i)
    await waitFor(() => expect(shownDay(MONDAY)).toBeTruthy())
    at('?view=week&day=2026-12-23')
    await act(async () => void board.rerender(<InstallScheduleClient today="2026-12-23" weekStartDay={1} canEdit />))
    await waitFor(() => expect(shownDay('2026-12-23')).toBeTruthy())
  })

  it('Visits: the same', async () => {
    const visitsBoard = (today: string) => render(<VisitsBoard initialFrom="2026-12-21" weekStartDay={1} today={today} />)
    const lastRead = () => reads.filter((u) => u.startsWith('/api/ops/visits?') && !u.includes('readOnly')).map((u) => new URL(u, 'http://x').searchParams.get('from')).pop()
    at('?view=visits')
    const first = visitsBoard(SUNDAY)
    await waitFor(() => expect(lastRead()).toBe(MONDAY))
    expect(window.location.search).toBe('?view=visits')
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Today' }).length).toBeGreaterThan(0))
    await press('Today')
    expect(window.location.search).toBe('?view=visits&week=this')
    first.unmount()
    visitsBoard(MONDAY)
    await waitFor(() => expect(lastRead()).toBe(MONDAY))
  })
})

const data = (over: Partial<ScheduleData>): ScheduleData => ({ start: '2026-12-21', end: SUNDAY, crews: [], scheduled: [], queue: [], visits: [], trades: [], rollEnabled: false, moreVisits: false, visitsFailed: false, holidays: {}, ...over })

it('never moves on when the read cannot show that nobody is working', () => {
  expect(comingWeekStart(SUNDAY, 1, data({}))).toBe('2026-12-28')
  expect(comingWeekStart(SUNDAY, 1, data({ moreVisits: true }))).toBeNull()
  expect(comingWeekStart(SUNDAY, 1, data({ visitsFailed: true }))).toBeNull()
  expect(comingWeekStart('2026-12-26', 1, data({}))).toBeNull()
  expect(linkNamesItsPlace(new URLSearchParams('view=week'))).toBe(false)
  expect(weekSearch('focus=done&from=2026-12-21&at=x', '2026-12-14', SUNDAY, 1)).toBe('focus=done&view=visits&week=2026-12-14')
})

describe('Visits opens by the same rule as Week', () => {
  const board = () => render(<VisitsBoard initialFrom="2026-12-21" weekStartDay={1} today={SUNDAY} />)
  const listed = () => reads.filter((u) => u.startsWith('/api/ops/visits?') && !u.includes('readOnly')).map((u) => new URL(u, 'http://x').searchParams.get('from'))

  it('the coming week when nobody is working, counted by the tiles', async () => {
    board()
    await waitFor(() => expect(reads).toContain('/api/ops/visits/stats?from=2026-12-28'))
    expect(listed()).toEqual(['2026-12-28'])
    expect(window.location.search).toBe('')
  })

  it.each([
    ['a job today', () => { scheduled = [job(SUNDAY)] }],
    ['more visits than were read', () => { hasMore = true }],
    ['a link to a visit', () => at('?at=visit%3Av1')],
  ])('stays with %s', async (_name, arrange) => {
    arrange()
    board()
    await waitFor(() => expect(listed()).toEqual(['2026-12-21']))
  })
})

it('a tile still loading says so; one that failed shows the dash', () => {
  const week = { weekStart: '2026-12-21', today: SUNDAY }
  expect(visitTiles(null, week, { loading: true }).map((t) => t.value)).toEqual(['Loading', 'Loading', 'Loading', 'Loading'])
  expect(visitTiles(null, week).every((t) => t.value === null)).toBe(true)
})

it('the pinned crew names are no day: the drop highlight goes, and nothing lands', async () => {
  scheduled = [job('2026-12-23')]
  render(<InstallScheduleClient today="2026-12-23" weekStartDay={1} canEdit />)
  await waitFor(() => expect(document.querySelector('[data-card] [draggable="true"], [data-card][draggable="true"]')).toBeTruthy())
  const card = document.querySelector('[data-card] [draggable="true"], [data-card][draggable="true"]') as HTMLElement
  await act(async () => void fireEvent.dragStart(card, { dataTransfer: { setData: () => undefined, setDragImage: () => undefined } }))
  const row = document.querySelector('[data-row="s1"]') as HTMLElement
  const scroller = row.closest('.overflow-x-auto') as HTMLElement
  row.getBoundingClientRect = () => ({ left: -300, width: 1140 }) as DOMRect
  scroller.getBoundingClientRect = () => ({ left: 0, width: 800 }) as DOMRect
  const drag = async (x: number, kind: 'dragOver' | 'drop') => {
    const e = createEvent[kind](row, { dataTransfer: { dropEffect: '' } })
    Object.defineProperty(e, 'clientX', { value: x })
    await act(async () => void fireEvent(row, e))
  }
  await drag(500, 'dragOver')
  expect(screen.queryByRole('status')).toBeTruthy()
  await drag(60, 'dragOver')
  expect(screen.queryByRole('status')).toBeNull()
  reads = []
  await drag(60, 'drop')
  expect(reads.filter((u) => u.includes('assign'))).toEqual([])
})

it('Not assigned is judged when the board appears and on a window resize, not when the week changes', async () => {
  let width = 2000
  const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width })
  render(<InstallScheduleClient today="2026-12-23" weekStartDay={1} canEdit />)
  await waitFor(() => expect(screen.getByRole('complementary', { name: 'Not assigned' })).toBeTruthy())
  width = 900
  await act(async () => void fireEvent.click(screen.getAllByRole('button', { name: /next week/i })[0]))
  await waitFor(() => expect(shownDay('2026-12-28')).toBeTruthy())
  expect(screen.getByRole('complementary', { name: 'Not assigned' })).toBeTruthy()
  await act(async () => void window.dispatchEvent(new Event('resize')))
  expect(screen.getByRole('button', { name: /^Show Not assigned/ })).toBeTruthy()
  if (had) Object.defineProperty(HTMLElement.prototype, 'clientWidth', had)
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
})
