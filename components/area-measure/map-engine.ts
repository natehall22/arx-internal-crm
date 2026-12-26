'use client'

/**
 * The measure screens' drawing engine (Measure yard and Measure gutters share it; there is no second one): the satellite
 * map opened on the property, find-an-address, tap handling, and the round draggable point handles.
 */
import * as React from 'react'

import type { LatLngPoint } from '@/lib/area-measure'
import { loadGoogleMaps } from '@/lib/google-maps-client'

/** Closest useful satellite zoom: a house fills the screen. Google's imagery is often missing past 20, so never ask for more. */
const PROPERTY_ZOOM = 20
const COMPACT_QUERY = '(max-width: 1023px)'

export const ADDRESS_NOT_EXACT = "Couldn't find that exact address. Move the map to the house."
/** Near enough to see the street, far enough to find the house from there. */
const NEARBY_ZOOM = 17

/** Did the geocoder find this house, and not just something like it (a partial match, a street, a town)? */
export function isExactAddress(result: any): boolean {
  if (!result || result.partial_match) return false
  if (result.geometry?.location_type === 'ROOFTOP') return true
  return (result.types ?? []).some((t: string) => t === 'street_address' || t === 'premise' || t === 'subpremise')
}

/** A finger or mouse that travels further than this was panning. Also how near a second tap is to be the same spot. */
const TAP_SLOP_PX = 8
const DOUBLE_TAP_MS = 500
/** Google's buttons and links. */
const CONTROLS = 'a, button, [role="button"], .gmnoprint, .gm-style-cc'
/** A tap this near the first point closes the shape: the reach of its ring. */
const CLOSE_PX = 22
/** The map moved twice this recently: it is still gliding, and a touch on it only stops it. */
const GLIDE_MS = 100

/**
 * Every tap on the map counts once.
 *
 * Idle, the tap is Google's map "click": Google knows its own lines, labels and shapes, which take the click to be selected.
 * While drawing it is the DOM click, placed by the map's own projection, because Google's "click" drops a tap that follows
 * another within about 300 ms, wherever it lands. Which of the two counts is settled as the pointer goes down, so a tap
 * that ends a drawing is not heard twice. A pan, a pinch, a press that stops a gliding map, and a press on a handle, label
 * or control are not taps (a line is: a new point may sit on a finished one). The same spot twice in a moment is one.
 */
function listenForTaps(
  g: any,
  map: any,
  el: HTMLElement,
  opts: { onTap: (p: LatLngPoint) => void; isDrawing: () => boolean; closeAt: () => LatLngPoint | null }
): () => void {
  // Only here for its projection and its panes.
  const view = new g.OverlayView()
  view.onAdd = view.draw = view.onRemove = () => {}
  view.setMap(map)
  /** Handles and clickable labels take their events in these panes. */
  const onOverlay = (t: Element) => {
    if (t.closest('svg')) return false
    const panes = view.getPanes?.()
    return !!panes?.overlayMouseTarget?.contains(t) || !!panes?.floatPane?.contains(t)
  }
  let movedAt = 0
  let movedBefore = 0
  map.addListener('center_changed', () => {
    movedBefore = movedAt
    movedAt = Date.now()
  })
  let down: { x: number; y: number; still: boolean; drawing: boolean; control: boolean; overlay: boolean } | null = null
  /** The press in progress (or the last one) began while drawing, so Google's click for it is not ours. */
  let drawingPress = false
  let last: { x: number; y: number; at: number } | null = null
  const near = (a: { x: number; y: number }, b: { x: number; y: number }, px = TAP_SLOP_PX) => Math.hypot(b.x - a.x, b.y - a.y) <= px
  const at = (e: MouseEvent) => ({ x: e.clientX, y: e.clientY })
  const once = (spot: { x: number; y: number } | null, p: LatLngPoint) => {
    const now = Date.now()
    if (spot && last && now - last.at < DOUBLE_TAP_MS && near(last, spot)) return
    last = spot ? { ...spot, at: now } : null
    opts.onTap(p)
  }
  // What is under the pointer is judged as it goes down: it may have been redrawn by the time it comes up.
  const pointerdown = (e: PointerEvent) => {
    if (e.isPrimary === false) {
      if (down) down.still = false
      return
    }
    const t = e.target instanceof Element ? e.target : null
    const gliding = Date.now() - movedBefore < GLIDE_MS
    drawingPress = opts.isDrawing()
    down = { ...at(e), still: !gliding, drawing: drawingPress, control: !!t?.closest(CONTROLS), overlay: !!t && onOverlay(t) }
  }
  const pointermove = (e: PointerEvent) => {
    if (down && e.isPrimary !== false && !near(down, at(e))) down.still = false
  }
  const click = (e: MouseEvent) => {
    const press = down
    if (!press?.drawing || !press.still || press.control || !near(press, at(e))) return
    const projection = view.getProjection()
    if (!projection) return
    const box = el.getBoundingClientRect()
    const pixel = { x: e.clientX - box.left, y: e.clientY - box.top }
    // The first point closes the shape, whether or not Google would report a click on its ring.
    const first = opts.closeAt()
    if (first && near(projection.fromLatLngToContainerPixel(new g.LatLng(first.lat, first.lng)), pixel, CLOSE_PX)) return once(at(e), first)
    if (press.overlay) return
    const p = projection.fromContainerPixelToLatLng(new g.Point(pixel.x, pixel.y))
    if (p) once(at(e), { lat: p.lat(), lng: p.lng() })
  }
  map.addListener('click', (e: any) => {
    if (drawingPress || !e?.latLng) return
    once(down, { lat: e.latLng.lat(), lng: e.latLng.lng() })
  })
  // Capture: Google's own handlers must not be able to keep an event from us.
  el.addEventListener('pointerdown', pointerdown, true)
  el.addEventListener('pointermove', pointermove, true)
  el.addEventListener('click', click, true)
  return () => {
    el.removeEventListener('pointerdown', pointerdown, true)
    el.removeEventListener('pointermove', pointermove, true)
    el.removeEventListener('click', click, true)
    view.setMap(null)
  }
}

/** Centre on a point at the closest zoom the satellite photo really has there (MaxZoomService), never past PROPERTY_ZOOM. */
function zoomToProperty(g: any, map: any, center: any) {
  map.setCenter(center)
  map.setZoom(PROPERTY_ZOOM)
  capZoomToImagery(g, map)
}

/**
 * Where the map is now, ask how far the satellite photo goes and zoom out to that if the view is closer (no grey tiles). The answer
 * arrives later: if the person has zoomed or panned since, it is ignored.
 */
function capZoomToImagery(g: any, map: any) {
  if (typeof g.MaxZoomService !== 'function' || typeof map.getZoom !== 'function') return
  const at = map.getCenter()
  const z0 = map.getZoom()
  const lat0 = at.lat()
  const lng0 = at.lng()
  new g.MaxZoomService().getMaxZoomAtLatLng(at, (r: any) => {
    if (r?.status !== 'OK' || typeof r.zoom !== 'number') return
    const now = map.getCenter()
    if (map.getZoom() !== z0 || Math.abs(now.lat() - lat0) > 2e-7 || Math.abs(now.lng() - lng0) > 2e-7) return
    if (r.zoom < z0) map.setZoom(r.zoom)
  })
}

/** The latitude `px` screen pixels below `lat` at a zoom (Web Mercator, as Google draws it). */
export function latBelow(lat: number, zoom: number, px: number): number {
  const world = 256 * 2 ** zoom
  const s = Math.sin((lat * Math.PI) / 180)
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world + px
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / world))) * 180) / Math.PI
}

/**
 * Keeps the ground where it is on screen when the panel under the map changes height: the map's top edge stays put, so the
 * centre has to move by half the change. The centre before the change is remembered (not read back), so it does not matter
 * what Google itself does on a resize.
 */
function keepGroundStill(map: any, el: HTMLElement): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {}
  let height = el.clientHeight
  let center = map.getCenter?.()
  map.addListener('idle', () => {
    center = map.getCenter?.()
  })
  const watch = new ResizeObserver(() => {
    const now = el.clientHeight
    if (!center || now === height || !height || !now) {
      height = now || height
      return
    }
    map.setCenter({ lat: latBelow(center.lat(), map.getZoom(), (now - height) / 2), lng: center.lng() })
    center = map.getCenter()
    height = now
  })
  watch.observe(el)
  return () => watch.disconnect()
}

/** True below 1024 px (phones and tablets): the map takes the whole screen with a bottom tool bar instead of a side panel. */
export function useCompactLayout(): boolean {
  const [compact, setCompact] = React.useState(false)
  React.useEffect(() => {
    const q = window.matchMedia(COMPACT_QUERY)
    const on = () => setCompact(q.matches)
    on()
    q.addEventListener('change', on)
    return () => q.removeEventListener('change', on)
  }, [])
  return compact
}

/**
 * The map, created once (the element is never remounted). `initialPoints` = a re-opened drawing to fit; else the property's
 * point; else the address is looked up.
 */
export function useMeasureMap(opts: {
  lat: number | null
  lng: number | null
  address: string
  initialPoints: LatLngPoint[]
  mapsApiKey?: string
  /** The ground stays still on screen when the panel changes the map's height. */
  keepGround?: boolean
  onTap: (p: LatLngPoint) => void
  /** A shape or run is being drawn (read as the pointer goes down). */
  isDrawing: () => boolean
  /** While drawing: the point that closes the shape when tapped (`onTap` gets exactly it), or null. */
  closeAt?: () => LatLngPoint | null
  onAddressFound: () => void
  /** The map went near the address, not to the house (`ADDRESS_NOT_EXACT`). */
  onAddressNotExact: () => void
  onAddressNotFound: () => void
}) {
  const mapDivRef = React.useRef<HTMLDivElement>(null)
  const mapRef = React.useRef<any>(null)
  const [mapReady, setMapReady] = React.useState(false)
  const [mapError, setMapError] = React.useState<string | null>(null)
  const fitCapped = React.useRef(false)
  // The property's own point (its saved coordinates, else the geocoded address). Saved with the measurement; the map centre is only the last resort.
  const propertyPoint = React.useRef<LatLngPoint | null>(opts.lat !== null && opts.lng !== null ? { lat: opts.lat, lng: opts.lng } : null)
  /** The last address looked up did not lead to a house, so the map's centre says nothing about where the property is. */
  const lost = React.useRef(false)
  const optsRef = React.useRef(opts)
  optsRef.current = opts

  function findAddress(text: string) {
    const g = (window as any).google?.maps
    const map = mapRef.current
    if (!g || !map || !text.trim()) return
    new g.Geocoder().geocode({ address: text.trim() }, (results: any[], status: string) => {
      const found = status === 'OK' ? results?.[0] : null
      const loc = found?.geometry?.location
      if (!loc) {
        lost.current = !propertyPoint.current
        optsRef.current.onAddressNotFound()
      } else if (isExactAddress(found)) {
        lost.current = false
        propertyPoint.current = { lat: loc.lat(), lng: loc.lng() }
        zoomToProperty(g, map, loc)
        optsRef.current.onAddressFound()
      } else {
        lost.current = true
        propertyPoint.current = null
        map.setCenter(loc)
        map.setZoom(NEARBY_ZOOM)
        optsRef.current.onAddressNotExact()
      }
    })
  }

  React.useEffect(() => {
    let cancelled = false
    let stopKeeping = () => {}
    let stopTaps = () => {}
    const { lat, lng, address, initialPoints, mapsApiKey, keepGround } = optsRef.current
    loadGoogleMaps({ apiKey: mapsApiKey })
      .then(() => {
        if (cancelled || !mapDivRef.current) return
        const g = (window as any).google.maps
        const hasCenter = lat !== null && lng !== null
        const map = new g.Map(mapDivRef.current, {
          center: hasCenter ? { lat, lng } : { lat: 39.5, lng: -98.35 },
          zoom: hasCenter ? PROPERTY_ZOOM : 4,
          mapTypeId: 'satellite',
          tilt: 0,
          disableDefaultUI: true,
          zoomControl: true,
          gestureHandling: 'greedy',
          clickableIcons: false,
          keyboardShortcuts: false,
          // A quick second tap while placing points must not zoom the map.
          disableDoubleClickZoom: true,
        })
        mapRef.current = map
        stopTaps = listenForTaps(g, map, mapDivRef.current, {
          onTap: (p) => optsRef.current.onTap(p),
          isDrawing: () => optsRef.current.isDrawing(),
          closeAt: () => optsRef.current.closeAt?.() ?? null,
        })
        if (initialPoints.length > 0) {
          // Re-opened measurement: fit the drawn shapes (with a margin), but never closer than the photo goes.
          const b = new g.LatLngBounds()
          for (const p of initialPoints) b.extend(p)
          map.fitBounds(b, 48)
          map.addListener('idle', () => {
            if (fitCapped.current) return
            fitCapped.current = true
            if (typeof map.getZoom === 'function' && map.getZoom() > PROPERTY_ZOOM) map.setZoom(PROPERTY_ZOOM)
            capZoomToImagery(g, map)
          })
        } else if (hasCenter) {
          zoomToProperty(g, map, { lat, lng })
        } else if (address.trim()) {
          findAddress(address)
        }
        if (keepGround) stopKeeping = keepGroundStill(map, mapDivRef.current)
        setMapReady(true)
      })
      .catch((e: unknown) => setMapError(e instanceof Error ? e.message : 'The map could not load'))
    return () => {
      cancelled = true
      stopKeeping()
      stopTaps()
    }
    // The map is created once; props only seed it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /**
   * The point to save with a drawing: the property's own; else the map's centre. After an address that was not found
   * exactly, only a point the person drew (it is on the house) or nothing: never the wrong place.
   */
  function pointToSave(drawn: LatLngPoint[]): { lat: number | null; lng: number | null } {
    if (propertyPoint.current) return propertyPoint.current
    if (lost.current) return drawn[0] ?? { lat: null, lng: null }
    const c = mapRef.current?.getCenter?.()
    return c ? { lat: c.lat(), lng: c.lng() } : { lat: optsRef.current.lat, lng: optsRef.current.lng }
  }

  return { mapDivRef, mapRef, mapReady, mapError, findAddress, pointToSave }
}

/** A 14 px ring (white on the outline colour) with a clear middle, centred in a 44 px image. */
const ringIcon = (outline: string) =>
  `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" fill="none"><circle cx="22" cy="22" r="7" stroke="${outline}" stroke-width="5"/><circle cx="22" cy="22" r="7" stroke="#fff" stroke-width="2"/></svg>`)}`

/**
 * Round 28 px drag handles on the points of the shape being drawn or adjusted. Rebuilt when the shape or its point count
 * changes.
 */
export function useDragHandles(opts: {
  mapRef: React.MutableRefObject<any>
  mapReady: boolean
  editKey: string | null
  points: LatLngPoint[]
  /** The outline colour of the round handles (on the satellite photo, not screen text). null = no handles. */
  stroke: string | null
  /** 'ring': a small ring with a clear middle (the corner under it stays visible) on a 44 px touch area. */
  handle?: 'ring'
  onMove: (key: string, index: number, to: LatLngPoint) => void
}) {
  const { mapRef, mapReady, editKey, points, stroke, handle } = opts
  const optsRef = React.useRef(opts)
  optsRef.current = opts
  React.useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || !editKey || !stroke) return
    const g = (window as any).google.maps
    let raf = 0
    let pending: LatLngPoint | null = null
    const markers = optsRef.current.points.map((p, i) => {
      const m = new g.Marker({
        map,
        position: p,
        draggable: true,
        cursor: 'move',
        optimized: false,
        zIndex: 10,
        title: `Point ${i + 1}`,
        icon:
          handle === 'ring'
            ? { url: ringIcon(stroke), anchor: new g.Point(22, 22) }
            : { path: g.SymbolPath.CIRCLE, scale: 14, fillColor: '#ffffff', fillOpacity: 1, strokeColor: stroke, strokeWeight: 4 },
      })
      const apply = (np: LatLngPoint) => optsRef.current.onMove(editKey, i, np)
      // While dragging, the clipping + totals are redone at most once per frame; the drop applies at once.
      m.addListener('drag', (e: any) => {
        if (!e?.latLng) return
        pending = { lat: e.latLng.lat(), lng: e.latLng.lng() }
        if (!raf) {
          raf = requestAnimationFrame(() => {
            raf = 0
            if (pending) apply(pending)
            pending = null
          })
        }
      })
      m.addListener('dragend', (e: any) => {
        if (!e?.latLng) return
        if (raf) cancelAnimationFrame(raf)
        raf = 0
        pending = null
        apply({ lat: e.latLng.lat(), lng: e.latLng.lng() })
      })
      return m
    })
    return () => {
      if (raf) cancelAnimationFrame(raf)
      markers.forEach((m: any) => m.setMap(null))
    }
  }, [mapRef, editKey, stroke, handle, points.length, mapReady])
}
