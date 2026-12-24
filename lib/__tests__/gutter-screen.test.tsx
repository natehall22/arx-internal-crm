/** The Measure gutters screen: it shows what the server saved, and names a draft quote before touching it. */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import GutterMeasureClient from '@/components/area-measure/GutterMeasureClient'

const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))
jest.mock('@/lib/google-maps-client', () => ({ loadGoogleMaps: () => new Promise(() => {}) }))

const typed = (feet: number, downspouts: number) => ({ id: 'g1', type: 'gutter' as const, points: [], typed: true, feet, downspouts, downspoutsSet: false, note: null })
const show = () =>
  render(
    <GutterMeasureClient
      address="5 Elm St" lat={null} lng={null} refs={{ customerId: 'c1', propertyId: null, opportunityId: 'd1', leadId: null }} forLabel="Ann" canSave cannotSaveReason={null}
      settings={{ priceItemId: 'gut', downspoutSpacingFt: 35 }} items={[{ id: 'gut', name: 'Seamless Gutters' }]} canEditSettings={false} roofWords backHref="/today"
      initial={{ runs: [typed(40, 2)], cornersSet: null }}
    />
  )
const answer = (body: unknown) => ({ ok: true, json: async () => body })

beforeEach(() => {
  push.mockClear()
  window.matchMedia = jest.fn(() => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as never
})

it("takes the server's saved feet and downspouts as its own", async () => {
  global.fetch = jest.fn(async () => answer({ measurement: { id: 'm', runs: [typed(41, 7)], totals: { cornersSet: null } } })) as never
  show()
  fireEvent.click(screen.getByRole('button', { name: 'One more downspout on run 1' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(screen.getByTestId('gutter-total')).toHaveTextContent('41 ft, 0 corners, 7 downspouts'))
  expect(screen.getByRole('button', { name: 'Saved' })).toBeDisabled()
})

it('names the draft it would update before touching it, and offers a new quote', async () => {
  global.fetch = jest.fn(async () => answer({ measurement: { feet: 40 }, item: { name: 'Seamless Gutters' }, draft: { withOther: { id: 'p1', number: 'P-00192', total: 6478.96 }, gutterOnly: null } })) as never
  show()
  fireEvent.click(screen.getByRole('button', { name: 'Put on quote' }))
  const choice = await screen.findByTestId('gutter-choice')
  expect(within(choice).getByRole('button', { name: /Gutters only/ })).toHaveTextContent('New quote')
  expect(within(choice).getByRole('button', { name: /^With the roof Update/ })).toHaveTextContent('Update P-00192, $6,478.96')
  fireEvent.click(within(choice).getByRole('button', { name: 'With the roof: new quote' }))
  expect(push).toHaveBeenLastCalledWith('/proposals/builder?opportunity_id=d1&gutters=roof')
})

it('a deleted run can be brought back', () => {
  show()
  fireEvent.click(screen.getByRole('button', { name: 'Delete run 1' }))
  expect(screen.queryByTestId('gutter-run')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(screen.getByTestId('gutter-run')).toHaveTextContent('1 · 40 ft (typed)')
})
