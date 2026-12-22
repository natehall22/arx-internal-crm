// Today's panels (2026-12-22): Financial performance and the Operations pulse, drawn from numbers the server computed. Plain-word
// empty states, the "Set a target" link only for people who may set it, "Couldn’t load" never $0, and the pulse replacing Today's crews.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }))

import { FinancialPerformance } from '@/components/today/FinancialPerformance'
import { OperationsPulse, PULSE_RANGE_KEY, pulseArcs } from '@/components/today/OperationsPulse'
import { TodayTop } from '@/components/today/TodayTop'
import type { PulseData } from '@/lib/dashboard-cards'
import { buildPerformance } from '@/lib/financial-performance'

const spans = { week: { start: '2026-12-20', end: '2026-12-26' }, month: { start: '2026-12-01', end: '2026-12-31' }, quarter: { start: '2026-10-01', end: '2026-12-31' }, year: { start: '2026-01-01', end: '2026-12-31' } }
const perf = (over: Partial<Parameters<typeof buildPerformance>[0]> = {}) => buildPerformance({
  key: 'financial-performance', label: 'Financial performance', today: '2026-12-22', spans,
  daily: { sold: new Map([['2026-12-02', 12000], ['2026-12-21', 3000]]), collected: new Map(), profit: new Map([['2026-10-20', 900]]) },
  goals: new Map([['2026-12', 31000]]), ...over,
})

describe('Financial performance', () => {
  it('headline, range and pace against the monthly goal; the period and measure switch on tap', () => {
    render(<FinancialPerformance data={perf()} />)
    expect(screen.getByText('$15,000')).toBeTruthy()
    expect(screen.getByText(/Dec 1 – Dec 31/)).toBeTruthy()
    expect(screen.getByText('Target $31,000 · 68% of target to date ($22,000)')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('$3,000')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Measure'), { target: { value: 'collected' } })
    expect(screen.getByText('$0')).toBeTruthy()
    expect(screen.getByText('Nothing yet this week.')).toBeTruthy()
    // Collected has no goal store: no target line and no "Set a target" link.
    expect(screen.queryByText(/Target/)).toBeNull()
    expect(screen.queryByText('Set a target')).toBeNull()
  })

  it('no goal: the actual line only, with "Set a target" for people who may set it', () => {
    const { unmount } = render(<FinancialPerformance data={perf({ goals: new Map(), setTargetHref: '/admin/goals' })} />)
    expect(screen.getByText('Set a target').getAttribute('href')).toBe('/admin/goals')
    expect(screen.queryByText('Target')).toBeNull()
    unmount()
    render(<FinancialPerformance data={perf({ goals: new Map() })} />)
    expect(screen.getByText('No target set')).toBeTruthy()
    expect(screen.queryByText('Set a target')).toBeNull()
  })

  it('a measure that failed to load says so (a dash, never $0)', () => {
    render(<FinancialPerformance data={perf({ daily: { sold: null, collected: new Map(), profit: new Map() } })} />)
    expect(screen.getByText('—')).toBeTruthy()
    expect(screen.getByText('Couldn’t load this number.')).toBeTruthy()
  })
})

const pulse = (over: Partial<PulseData> = {}): PulseData => ({
  kind: 'pulse', key: 'operations-pulse', label: 'Operations pulse', total: 2,
  rows: [
    { id: 'w1', time: '7:00 AM', where: 'Golden Lot 18', crew: 'Site Crew A', pill: 'on_site', href: '/ops/jobs/j1', trade: 'Roofing' },
    { id: 'j3', time: null, where: 'Pafford Lot 22', crew: 'No crew assigned', pill: 'needs_crew', href: '/ops/jobs/j3' },
  ],
  counts: { on_site: 1, scheduled: 0, needs_crew: 1, done: 3 }, ...over,
})

describe('Operations pulse', () => {
  it('the donut total in the middle, a count per status, the crew dispatch rows and the full calendar link', () => {
    render(<OperationsPulse data={pulse()} />)
    const card = screen.getByRole('region', { name: 'Operations pulse' })
    expect(within(card).getByRole('img').getAttribute('aria-label')).toBe('5 on today: 1 in progress, 0 scheduled, 1 needs a crew, 3 done')
    expect(within(card).getByText('Roofing · Site Crew A')).toBeTruthy()
    expect(within(card).getByText('Full calendar').getAttribute('href')).toBe('/ops/schedule')
    expect(pulseArcs({ on_site: 1, scheduled: 0, needs_crew: 1, done: 2 }).map((a) => a.pill)).toEqual(['on_site', 'needs_crew', 'done'])
  })

  it('nothing on today: a plain sentence and an empty ring', () => {
    render(<OperationsPulse data={pulse({ rows: [], total: 0, counts: { on_site: 0, scheduled: 0, needs_crew: 0, done: 0 } })} />)
    expect(screen.getByText('Nothing on the schedule today.')).toBeTruthy()
    expect(pulseArcs({ on_site: 0, scheduled: 0, needs_crew: 0, done: 0 })).toEqual([])
  })

  it('Week / Month / Quarter / Year load on tap, show one row per crew, and the choice is remembered on this device', async () => {
    const week = { range: 'week', rangeLabel: 'Dec 20 – Dec 26', dayHours: 8, total: 3, counts: { on_site: 0, scheduled: 2, needs_crew: 0, done: 1 },
      crews: [{ id: 's1', crew: 'Site Crew A', jobs: 3, planned: 44, noHours: 0, capacity: 40, done: 1, pct: 100 }] }
    const fetchMock = jest.fn(async () => ({ ok: true, json: async () => week }))
    ;(global as unknown as { fetch: unknown }).fetch = fetchMock
    window.localStorage.removeItem(PULSE_RANGE_KEY)
    const { unmount } = render(<OperationsPulse data={pulse()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    expect(fetchMock).toHaveBeenCalledWith('/api/today/pulse?range=week', { cache: 'no-store' })
    await waitFor(() => expect(screen.getByText('Site Crew A')).toBeTruthy())
    expect(screen.getByText('1 of 3 done')).toBeTruthy()
    expect(screen.getByText('3 jobs · 44h of 40h planned')).toBeTruthy()
    expect(window.localStorage.getItem(PULSE_RANGE_KEY)).toBe('week')
    unmount()
    // Next open: the remembered range is loaded after the first paint (which shows Today, like the server).
    render(<OperationsPulse data={pulse()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true'))
    await waitFor(() => expect(screen.getByText('Site Crew A')).toBeTruthy())
  })

  it('a failed range says so; blocked storage never breaks the card', async () => {
    ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }))
    const getItem = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    render(<OperationsPulse data={pulse()} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Year' })) })
    await waitFor(() => expect(screen.getByText('Couldn’t load this range. Try again.')).toBeTruthy())
    getItem.mockRestore()
    setItem.mockRestore()
  })

  it('on Today the pulse takes the place of Today’s crews (one list, never two)', () => {
    const crews = { rows: pulse().rows, total: 2 }
    const { unmount } = render(<TodayTop eyebrow="Tue" greeting="Hi" tiles={[]} tilesLabel="x" strip={[]} team={null} crews={crews} pulse={pulse()} performance={perf()} />)
    expect(screen.queryByRole('region', { name: "Today's crews" })).toBeNull()
    expect(screen.getByRole('region', { name: 'Operations pulse' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Financial performance' })).toBeTruthy()
    unmount()
    render(<TodayTop eyebrow="Tue" greeting="Hi" tiles={[]} tilesLabel="x" strip={[]} team={null} crews={crews} />)
    expect(screen.getByRole('region', { name: "Today's crews" })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Financial performance' })).toBeNull()
  })
})
