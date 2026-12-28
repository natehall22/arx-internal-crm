/** @jest-environment jsdom */
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'

import InstallScheduleClient from '@/app/ops/schedule/InstallScheduleClient'
import ScheduleMonth from '@/components/schedule/ScheduleMonth'

jest.mock('next/link', () => ({ __esModule: true, default: ({ children, ...p }: { children: React.ReactNode }) => <a {...p}>{children}</a> }))
jest.mock('@/components/ops/JobPanel', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/customer-file/ThreadPanel', () => ({ __esModule: true, default: () => null }))
jest.mock('@/hooks/useOrgFeatures', () => ({ ...jest.requireActual('@/hooks/useOrgFeatures'), useOrgBrandNames: () => ({ name: 'Co', shortName: 'Co' }) }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }), usePathname: () => '/ops/schedule', useSearchParams: () => new URLSearchParams() }))

let scheduled: unknown[] = []
let visits: unknown[] = []
const job = (day: string) => ({ id: 'w1', job_id: 'j1', job_number: '1', trade: 'roofing', customer_name: 'Pat Lee', address_text: '2 Oak', scheduled_date: day, scheduled_time_start: null, install_days: 1, assigned_sub_id: 's1', status: 'scheduled' })

beforeAll(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
  global.fetch = jest.fn(async (url: string) => ({ ok: true, json: async () => (String(url).includes('install-schedule?') ? { subs: [{ id: 's1', company_name: 'Alex Crew' }], scheduled, unscheduled: [], orgTrades: [] } : String(url).includes('/api/ops/visits?') ? { visits } : { subs: [] }) })) as unknown as typeof fetch
})
beforeEach(() => { scheduled = []; visits = [] })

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
