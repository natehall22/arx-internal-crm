/** The Measure gutters screen: it shows what the server saved, and names a draft quote before touching it. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type * as React from 'react'

import GutterMeasureClient from '@/components/area-measure/GutterMeasureClient'

const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))
jest.mock('@/lib/google-maps-client', () => ({ loadGoogleMaps: () => new Promise(() => {}) }))
let tapMap: (p: { lat: number; lng: number }) => void
let mapOpts: { isDrawing: () => boolean; closeAt: () => unknown }
jest.mock('@/components/area-measure/map-engine', () => {
  const actual = jest.requireActual('@/components/area-measure/map-engine')
  return { ...actual, useMeasureMap: (o: { onTap: typeof tapMap } & typeof mapOpts) => ((tapMap = o.onTap), (mapOpts = o), actual.useMeasureMap(o)) }
})
const confirm = jest.fn(async (_opts: unknown) => false)
jest.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: (o: unknown) => confirm(o) }))

const typed = (feet: number, downspouts: number) => ({ id: 'g1', type: 'gutter' as const, points: [], typed: true, feet, downspouts, downspoutsSet: false, note: null })
const show = (over: Partial<React.ComponentProps<typeof GutterMeasureClient>> = {}) =>
  render(
    <GutterMeasureClient
      address="5 Elm St" lat={null} lng={null} refs={{ customerId: 'c1', propertyId: null, opportunityId: 'd1', leadId: null }} forLabel="Ann" canQuote canSave cannotSaveReason={null}
      settings={{ priceItemId: 'gut', downspoutSpacingFt: 35 }} items={[{ id: 'gut', name: 'Seamless Gutters' }]} canEditSettings={false} roofWords backHref="/today"
      initial={{ runs: [typed(40, 2)], cornersSet: null }}
      {...over}
    />
  )
const answer = (body: unknown) => ({ ok: true, json: async () => body })

beforeEach(() => {
  push.mockClear()
  confirm.mockClear()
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

const ft = 0.3048 / 111_320
const at = (n: number, e: number) => ({ lat: 30 + n * ft, lng: -84 + (e * ft) / Math.cos((30 * Math.PI) / 180) })
const tap = (p: { lat: number; lng: number }) => act(() => tapMap(p))
const fresh = () => show({ initial: null })
const openingScreen = () => {
  expect(screen.getByTestId('gutter-status')).toHaveTextContent('Tap each end and corner of the gutter.')
  expect(screen.getByRole('button', { name: 'Add point' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Add a run' })).toBeNull()
}

it('Back in the middle of a run asks before dropping the points', () => {
  fresh()
  tap(at(0, 0))
  fireEvent.click(screen.getByRole('link', { name: 'Back' }))
  expect(confirm).toHaveBeenCalledTimes(1)
})

it('tells the map when a run is being drawn, and where it closes', () => {
  fresh()
  tap(at(0, 0))
  tap(at(0, 40))
  expect([mapOpts.isDrawing(), mapOpts.closeAt()]).toEqual([true, null])
  tap(at(30, 40))
  expect(mapOpts.closeAt()).toEqual(at(0, 0))
  tap(at(0, 0))
  expect([mapOpts.isDrawing(), mapOpts.closeAt()]).toEqual([false, null])
})

it('tapping the first point closes the loop and finishes the run', () => {
  fresh()
  for (const p of [at(0, 0), at(0, 40), at(30, 40), at(30, 0), at(1, 1)]) tap(p)
  expect(screen.getByRole('button', { name: 'Add a run' })).toBeInTheDocument()
  expect(screen.getByTestId('gutter-total')).toHaveTextContent('140 ft, 4 corners')
})

it('undoing the only point, or cancelling a typed length, lands on the opening screen', () => {
  fresh()
  tap(at(0, 0))
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  openingScreen()
  fireEvent.click(screen.getByRole('button', { name: 'Type a length' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  openingScreen()
})

it('a later run with no points says Cancel', () => {
  show()
  fireEvent.click(screen.getByRole('button', { name: 'Add a run' }))
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('someone barred from sales documents is not offered a quote', () => {
  show({ canQuote: false })
  expect(screen.queryByRole('button', { name: 'Put on quote' })).toBeNull()
  expect(screen.getByRole('button', { name: /^Save/ })).toBeInTheDocument()
})
