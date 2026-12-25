/** The measure screens' shared map (yard and gutters): every tap counts once, and a guessed address is never the pin. */
import { act, render, screen } from '@testing-library/react'

import { ADDRESS_NOT_EXACT, isExactAddress, latBelow, useMeasureMap } from '@/components/area-measure/map-engine'

jest.mock('@/lib/google-maps-client', () => ({ loadGoogleMaps: () => Promise.resolve() }))

const ll = (lat: number, lng: number) => ({ lat: () => lat, lng: () => lng })
/** What the stand-in Google map itself called a "click". */
let googleClicks: number
let mapEvents: Record<string, Array<(e?: unknown) => void>>
let drawing: boolean
let closing: { lat: number; lng: number } | null
let pane: HTMLElement
let center = ll(0, 0)
let zoom = 0
let found: unknown[]

beforeEach(() => {
  googleClicks = 0
  mapEvents = {}
  drawing = true
  closing = null
  jest.spyOn(Date, 'now').mockReturnValue(1_000)
  ;(window as any).google = {
    maps: {
      // Like Google: the DOM click always happens; the map's own "click" is silently dropped for a tap within 300 ms of one.
      Map: function (this: any, div: HTMLElement) {
        let reported = -Infinity
        div.addEventListener('click', (e) => {
          if (Date.now() - reported < 300) return void (reported = -Infinity)
          reported = Date.now()
          googleClicks++
          mapEvents.click?.forEach((f) => f({ latLng: ll(1, e.clientX) }))
        })
        pane = div.appendChild(document.createElement('div'))
        return {
          div,
          addListener: (name: string, f: (e?: unknown) => void) => (mapEvents[name] ??= []).push(f),
          getZoom: () => zoom,
          setZoom: (z: number) => (zoom = z),
          getCenter: () => center,
          setCenter: (c: any) => (center = typeof c.lat === 'function' ? c : ll(c.lat, c.lng)),
        }
      },
      Point: function (this: any, x: number, y: number) {
        return { x, y }
      },
      LatLng: function (this: any, lat: number, lng: number) {
        return ll(lat, lng)
      },
      OverlayView: function () {
        let map: any
        return {
          setMap: (m: unknown) => (map = m),
          getPanes: () => ({ overlayMouseTarget: pane }),
          // Web Mercator about the centre of a 390 x 500 map.
          getProjection: () => ({
            fromLatLngToContainerPixel: (q: ReturnType<typeof ll>) => {
              const z = map.getZoom()
              const world = 256 * 2 ** z
              const y = (lat: number) => Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI)
              return { x: 195 + ((q.lng() - map.getCenter().lng()) * world) / 360, y: 250 + (y(map.getCenter().lat()) - y(q.lat())) * world }
            },
            fromContainerPixelToLatLng: (p: { x: number; y: number }) => {
              const z = map.getZoom()
              return ll(latBelow(map.getCenter().lat(), z, p.y - 250), map.getCenter().lng() + ((p.x - 195) * 360) / (256 * 2 ** z))
            },
          }),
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
    isDrawing: () => drawing,
    closeAt: () => closing,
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
  /** The map sits 60 px down the page, under a header. */
  const TOP = 60
  let map: HTMLElement
  let now = 1_000
  const pointer = (type: string, on: Element, x: number, y: number, isPrimary = true) => {
    const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y + TOP })
    Object.defineProperty(e, 'isPrimary', { value: isPrimary })
    on.dispatchEvent(e)
  }
  const later = (ms: number) => jest.spyOn(Date, 'now').mockReturnValue((now += ms))
  const tap = (x: number, y = 250, on: Element = map) => {
    pointer('pointerdown', on, x, y)
    pointer('click', on, x, y)
  }
  beforeEach(async () => {
    onTap.mockClear()
    found = []
    zoom = 20
    await open({ address: '', lat: 30, lng: -84 })
    map = pane.parentElement!
    map.getBoundingClientRect = () => ({ left: 0, top: TOP }) as DOMRect
    now += 10_000
  })

  it('counts three quick taps in three places, where Google reports only two', () => {
    later(0)
    tap(40)
    later(95)
    tap(140)
    later(85)
    tap(240)
    expect(googleClicks).toBe(2)
    expect(onTap).toHaveBeenCalledTimes(3)
  })

  it('counts a tap 250 ms after another elsewhere', () => {
    later(0)
    tap(40)
    later(250)
    tap(300)
    expect([googleClicks, onTap.mock.calls.length]).toEqual([1, 2])
  })

  it.each([
    [4, 25],
    [17, 35],
    [20, 30],
    [21, 48],
  ])('places the tap where it landed (zoom %i, latitude %i)', (z, lat) => {
    center = ll(lat, -84)
    zoom = z
    later(0)
    tap(295, 150)
    const p = onTap.mock.calls[0][0]
    expect(p.lat).toBeCloseTo(latBelow(lat, z, -100), 10)
    expect(p.lng).toBeCloseTo(-84 + (100 * 360) / (256 * 2 ** z), 10)
    expect(p.lat).toBeGreaterThan(lat)
  })

  it('counts a double tap on one spot once, and the same spot again after a moment', () => {
    later(0)
    tap(100)
    later(120)
    tap(103)
    expect(onTap).toHaveBeenCalledTimes(1)
    later(1_000)
    tap(100)
    expect(onTap).toHaveBeenCalledTimes(2)
  })

  it('adds nothing for a pan, a drag that comes back, or a pinch', () => {
    later(0)
    pointer('pointerdown', map, 100, 100)
    pointer('click', map, 160, 100)
    pointer('pointerdown', map, 100, 100)
    pointer('pointermove', map, 180, 100)
    pointer('click', map, 101, 100)
    pointer('pointerdown', map, 100, 100)
    pointer('pointerdown', map, 200, 200, false)
    pointer('click', map, 100, 100)
    expect(onTap).not.toHaveBeenCalled()
  })

  const inside = (html: string, parent: Element = map) => {
    const box = parent.appendChild(document.createElement('div'))
    box.innerHTML = html
    return box.querySelector('[data-hit]')!
  }

  it('adds a point over a finished line, however Google draws it', () => {
    later(0)
    tap(100, 100, inside('<svg><path data-hit></path></svg>'))
    later(1_000)
    tap(200, 100, inside('<svg><path data-hit></path></svg>', pane))
    later(1_000)
    tap(300, 100, inside('<canvas data-hit></canvas>'))
    expect(onTap).toHaveBeenCalledTimes(3)
  })

  it('leaves idle taps to Google, so a tap on a line, label or shape selects it', () => {
    drawing = false
    later(0)
    tap(100, 100, inside('<svg><path data-hit></path></svg>'))
    // One tap, and it is the one Google reported (its stand-in point), not one of ours.
    expect(onTap.mock.calls).toEqual([[{ lat: 1, lng: 100 }]])
  })

  it('does not hear the tap that ends a drawing a second time through Google', () => {
    onTap.mockImplementationOnce(() => (drawing = false))
    later(0)
    tap(100)
    expect(googleClicks).toBe(1)
    expect(onTap).toHaveBeenCalledTimes(1)
  })

  it('counts a double tap once when the first tap starts a drawing', () => {
    drawing = false
    onTap.mockImplementationOnce(() => (drawing = true))
    later(0)
    tap(100)
    later(150)
    tap(101)
    expect(onTap).toHaveBeenCalledTimes(1)
  })

  it('closes on the first point by distance, on its ring or beside it', () => {
    const ring = pane.appendChild(document.createElement('div'))
    later(0)
    tap(200, 100, ring)
    expect(onTap).not.toHaveBeenCalled()
    // Where x = 200, y = 100 is on the ground.
    closing = { lat: latBelow(30, 20, -150), lng: -84 + (5 * 360) / (256 * 2 ** 20) }
    later(1_000)
    tap(215, 110, ring)
    later(1_000)
    tap(182, 100)
    expect(onTap.mock.calls).toEqual([[closing], [closing]])
    later(1_000)
    tap(240, 100)
    expect(onTap.mock.calls[2][0]).not.toEqual(closing)
  })

  it('adds nothing for the tap that stops a gliding map, and counts the next one', () => {
    const moved = () => mapEvents.center_changed.forEach((f) => f())
    later(0)
    moved()
    later(16)
    moved()
    later(16)
    tap(100)
    expect(onTap).not.toHaveBeenCalled()
    later(400)
    // One jump of the centre (the panel changing height) is not a glide.
    moved()
    later(20)
    tap(100)
    expect(onTap).toHaveBeenCalledTimes(1)
  })

  it('adds nothing for a handle or label, a zoom button or a Google link, or a click with no press', () => {
    const handle = pane.appendChild(document.createElement('div'))
    later(0)
    for (const el of [handle, inside('<button><img data-hit></button>'), inside('<a href="#"><img data-hit></a>'), inside('<div class="gm-style-cc"><span data-hit></span></div>')]) {
      tap(100, 100, el)
      later(1_000)
    }
    pointer('click', map, 100, 100)
    expect(onTap).not.toHaveBeenCalled()
  })

  it('still adds nothing when the handle was redrawn before the click arrived', () => {
    const handle = pane.appendChild(document.createElement('div'))
    later(0)
    pointer('pointerdown', handle, 100, 100)
    handle.remove()
    pointer('click', map, 100, 100)
    expect(onTap).not.toHaveBeenCalled()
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
