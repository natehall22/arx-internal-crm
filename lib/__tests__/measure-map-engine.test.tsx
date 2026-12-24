/** The measure screens' shared map (yard and gutters): every tap counts once, and a guessed address is never the pin. */
import { act, render, screen } from '@testing-library/react'

import { ADDRESS_NOT_EXACT, isExactAddress, useMeasureMap } from '@/components/area-measure/map-engine'

jest.mock('@/lib/google-maps-client', () => ({ loadGoogleMaps: () => Promise.resolve() }))

const ll = (lat: number, lng: number) => ({ lat: () => lat, lng: () => lng })
let listeners: Record<string, (e: unknown) => void>
let center = ll(0, 0)
let zoom = 0
let found: unknown[]

beforeEach(() => {
  listeners = {}
  jest.spyOn(Date, 'now').mockReturnValue(1_000)
  ;(window as any).google = {
    maps: {
      Map: function () {
        return {
          addListener: (name: string, fn: (e: unknown) => void) => (listeners[name] = fn),
          getZoom: () => zoom,
          setZoom: (z: number) => (zoom = z),
          getCenter: () => center,
          setCenter: (c: any) => (center = typeof c.lat === 'function' ? c : ll(c.lat, c.lng)),
        }
      },
      Geocoder: function () {
        return { geocode: (_q: unknown, done: (r: unknown[], s: string) => void) => done(found, found.length ? 'OK' : 'ZERO_RESULTS') }
      },
    },
  }
})
afterEach(() => jest.restoreAllMocks())

const onTap = jest.fn()
let engine: ReturnType<typeof useMeasureMap>
function Screen({ address, lat = null, lng = null }: { address: string; lat?: number | null; lng?: number | null }) {
  const [hint, setHint] = require('react').useState('')
  engine = useMeasureMap({
    lat, lng, address, initialPoints: [], onTap,
    onAddressFound: () => setHint(''),
    onAddressNotExact: () => setHint(ADDRESS_NOT_EXACT),
    onAddressNotFound: () => setHint('not found'),
  })
  return (
    <>
      <div ref={engine.mapDivRef} />
      <p data-testid="hint">{hint}</p>
    </>
  )
}
const open = async (props: Parameters<typeof Screen>[0]) => {
  render(<Screen {...props} />)
  await act(async () => {})
}

const rooftop = { types: ['street_address'], geometry: { location: ll(30.5, -84.2), location_type: 'ROOFTOP' } }
const capitol = { types: ['locality'], partial_match: true, geometry: { location: ll(30.438, -84.281), location_type: 'APPROXIMATE' } }

describe('taps', () => {
  const PX = 360 / (256 * 2 ** 20) // degrees of longitude in one screen pixel at zoom 20
  const tap = (name: 'click' | 'dblclick', px: number) => listeners[name]({ latLng: ll(30, -84 + px * PX) })
  beforeEach(async () => {
    onTap.mockClear()
    found = []
    await open({ address: '', lat: 30, lng: -84 })
    zoom = 20
  })

  it('counts three quick taps in three places, however Google names them', () => {
    tap('click', 0)
    tap('dblclick', 60)
    tap('click', 120)
    tap('dblclick', 180)
    expect(onTap).toHaveBeenCalledTimes(4)
  })

  it('counts a double tap on one spot once, also when Google sends both clicks first', () => {
    tap('click', 0)
    tap('click', 2)
    tap('dblclick', 2)
    expect(onTap).toHaveBeenCalledTimes(1)
  })

  it('counts the same spot again after a moment, and listens to nothing a pan sends', () => {
    tap('click', 0)
    jest.spyOn(Date, 'now').mockReturnValue(2_000)
    tap('click', 0)
    expect(onTap).toHaveBeenCalledTimes(2)
    expect(Object.keys(listeners).sort()).toEqual(['click', 'dblclick'])
  })
})

describe('an address Google cannot place', () => {
  it('knows a house from a guess', () => {
    expect(isExactAddress(rooftop)).toBe(true)
    expect(isExactAddress({ types: ['street_address'], geometry: { location_type: 'RANGE_INTERPOLATED' } })).toBe(true)
    expect(isExactAddress({ ...rooftop, partial_match: true })).toBe(false)
    expect(isExactAddress({ types: ['route'], geometry: { location_type: 'GEOMETRIC_CENTER' } })).toBe(false)
    expect(isExactAddress(capitol)).toBe(false)
  })

  it('says so and saves no pin until something is drawn on the house', async () => {
    found = [capitol]
    await open({ address: '3310 Gold Finch Trail, Tallahassee, FL' })
    expect(screen.getByTestId('hint')).toHaveTextContent(ADDRESS_NOT_EXACT)
    expect(zoom).toBe(17)
    expect(engine.pointToSave([])).toEqual({ lat: null, lng: null })
    expect(engine.pointToSave([{ lat: 30.51, lng: -84.21 }])).toEqual({ lat: 30.51, lng: -84.21 })
  })

  it('drops the earlier pin when a typed address is only a guess', async () => {
    found = [capitol]
    await open({ address: '', lat: 30, lng: -84 })
    act(() => engine.findAddress('somewhere new'))
    expect(engine.pointToSave([])).toEqual({ lat: null, lng: null })
  })

  it('saves the house Google did find', async () => {
    found = [rooftop]
    await open({ address: '1 Elm St' })
    expect(screen.getByTestId('hint')).toHaveTextContent('')
    expect(engine.pointToSave([])).toEqual({ lat: 30.5, lng: -84.2 })
  })
})
