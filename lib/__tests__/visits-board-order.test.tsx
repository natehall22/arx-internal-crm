/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import VisitsBoard from '@/components/service-plans/VisitsBoard'

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push() {}, replace() {} }), usePathname: () => '/ops/schedule' }))
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgFeatures: () => ({ reminders: false }), useOrgProfile: () => ({ terms: { visit: 'Visit', visits: 'Visits' } }) }))
jest.mock('@/components/service-plans/NewCustomerPlan', () => () => null)
jest.mock('@/components/service-plans/OneOffVisit', () => () => null)
// The filter bar stands in as one button that searches for "a".
jest.mock('@/components/schedule/ScheduleFilterBar', () =>
  function SearchStandIn({ value, onChange }: { value: object; onChange: (v: object) => void }) {
    return <button onClick={() => onChange({ ...value, q: 'Cedar' })}>search</button>
  })

const visit = (id: string, over: Record<string, unknown> = {}) => ({ id, planName: 'Mowing', step: 'service', status: 'scheduled', scheduledDate: '2027-03-10', plannedDate: '2027-03-10', customerName: id, customerId: null, address: '1 Elm', subId: 'c1', subName: 'Green', userId: null, userName: null, lat: null, lng: null, routePosition: null, resultOptions: [], checklist: [], rolls: 0, ...over })
const load = (visits: unknown[]) => ({ today: '2027-03-10', from: '2027-03-08', to: '2027-03-14', visits, total: visits.length, hasMore: false, canEdit: true, crews: [{ id: 'c1', name: 'Green', hasPhoneLink: false, phone: null }] })

function serve(visits: unknown[]) {
  global.fetch = jest.fn((url: string) => Promise.resolve({ ok: !url.includes('/stats'), json: () => Promise.resolve(load(visits)) })) as never
}
const pickCrew = async () => fireEvent.click(await screen.findByRole('button', { name: 'Reorder · Green' }))

it('numbers the stops after the finished ones, and leaving with an unsaved order asks first', async () => {
  serve([visit('done1', { status: 'completed' }), visit('a'), visit('b')])
  const ask = jest.spyOn(window, 'confirm').mockReturnValue(false)
  render(<><a href="/elsewhere">away</a><VisitsBoard /></>)
  await pickCrew()
  fireEvent.click(await screen.findByRole('button', { name: 'Move a down' }))
  expect(screen.getByText('Order not saved')).toBeInTheDocument()
  expect(screen.getByText('2.')).toBeInTheDocument()
  expect(screen.getByText('3.')).toBeInTheDocument()
  expect(fireEvent.click(screen.getByText('away'))).toBe(false)
  expect(ask).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByText('away'))
  expect(ask).toHaveBeenCalledTimes(1)
  ask.mockRestore()
})

it('arranging is off, with the reason, while a filter hides open stops', async () => {
  serve([visit('a', { address: '9 Cedar' }), visit('b', { address: '8 Cedar' }), visit('c')])
  render(<VisitsBoard />)
  await pickCrew()
  expect(await screen.findByRole('button', { name: 'Move a down' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'search' }))
  expect(screen.queryByRole('button', { name: /Move a down/ })).toBeNull()
  expect(screen.getByText(/Some stops are hidden by a filter/)).toBeInTheDocument()
})

it('several crews share one Stop order button', async () => {
  serve([visit('a'), visit('b'), visit('c', { subId: 'c2', subName: 'Blue' }), visit('d', { subId: 'c2', subName: 'Blue' })])
  render(<VisitsBoard />)
  fireEvent.click(await screen.findByRole('button', { name: 'Stop order' }))
  expect(screen.queryByRole('button', { name: 'Reorder · Green' })).not.toBeNull()
})

it('an order whose day can no longer be arranged is dropped: nothing asks, and it does not come back', async () => {
  serve([visit('a', { address: '9 Cedar' }), visit('b', { address: '8 Cedar' }), visit('c')])
  const ask = jest.spyOn(window, 'confirm').mockReturnValue(false)
  render(<><a href="/elsewhere">away</a><VisitsBoard /></>)
  await pickCrew()
  fireEvent.click(await screen.findByRole('button', { name: 'Move a down' }))
  fireEvent.click(screen.getByRole('button', { name: 'search' }))
  expect(screen.queryByText('Order not saved')).toBeNull()
  fireEvent.click(screen.getByText('away'))
  expect(ask).not.toHaveBeenCalled()
  ask.mockRestore()
})
