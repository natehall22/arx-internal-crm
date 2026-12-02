'use client'

/**
 * Measure yard — the screen. Satellite map at the property, the crew lead taps points to draw shapes (lawn, bed, cut-out,
 * line), sees live square feet / acres / feet, a mulch / pine straw estimate for beds ("est."), and saves.
 *
 * Layout: wide screens = big map + right side panel (tools, details, Save), Full screen / Esc; phones + tablets = the map takes the
 * whole screen, tools + Save in a bottom bar, details in a sheet. Crosshair cursor while a tool is active.
 * Phone rules: every control is a normal button / input OUTSIDE the map (opaque cards — no text is ever drawn on the
 * satellite photo), 44 px taps, 16 px inputs, Save in a bar at the bottom of the screen. Points are tapped on the map
 * (a tap that did not drag); round 28 px handles are dragged to adjust. The map never gets a control of ours on top of it.
 *
 * Cut-outs work like a cookie cutter: the lawn / bed fill gets a real hole where a cut-out sits (lib/area-measure.ts `cookieCutter`,
 * the same geometry the totals use). A line that crosses itself is shown in red on the map and never forces a redraw: undo the
 * last point or drag any point; the points are never thrown away.
 *
 * Pure rules: lib/area-measure.ts. Map loading + Google's computeArea / computeLength: lib/google-maps-client.ts.
 * Roof measuring code is never imported here (jest guard: lib/__tests__/area-measure-isolation.test.ts).
 */
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import * as React from 'react'

import { Button, Input } from '@/components/ui'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import {
  AREA_MEASURE_DEFAULTS,
  AREA_MEASURE_SETTING_FIELDS,
  GEOMETRY_FAILED_MESSAGE,
  HOUSE_ON_LAWN_MIN_SQFT,
  HOUSE_ON_LAWN_NOTE,
  HOUSE_STORIES,
  LINES_CROSS_DRAFT_MESSAGE,
  LINES_CROSS_MESSAGE,
  SHAPE_TYPES,
  SHAPE_TYPE_HELP,
  SHAPE_TYPE_LABELS,
  SHAPE_TYPE_SHORT,
  bedMaterials,
  computeTotals,
  cookieCutter,
  formatAcres,
  formatCuYd,
  formatFeet,
  formatSqft,
  houseEstimate,
  houseOnLawnSqft,
  houseOutlinePerimeterFeet,
  houseSummaryText,
  isPolygonType,
  metersToFeet,
  minPoints,
  polygonCrossings,
  type CookieCutter,
  type Crossing,
  shapeLabel,
  sqmToSqft,
  type AreaMeasureSettings,
  type AreaShape,
  type HouseStories,
  type LatLngPoint,
  type ShapeType,
  type TakesFrom,
} from '@/lib/area-measure'
import { loadGoogleMaps, measureLineMeters, measurePolygonSqm } from '@/lib/google-maps-client'

export type AreaMeasureRefs = { customerId: string | null; propertyId: string | null; opportunityId: string | null; leadId: string | null }

export type AreaMeasureClientProps = {
  /** Address the map opens on (property / deal / lead / customer address); the person can type another. */
  address: string | null
  lat: number | null
  lng: number | null
  refs: AreaMeasureRefs
  /** Who this is for, in words ("Pat Lee"), shown above the map. */
  forLabel: string | null
  canSave: boolean
  /** Why Save is off (typed address with nothing to save it to, or a field role). */
  cannotSaveReason: string | null
  settings: AreaMeasureSettings
  canEditSettings: boolean
  /** Shapes of an earlier measurement to adjust (Re-measure). */
  initialShapes?: AreaShape[]
  backHref: string
  /** The dev harness passes a fake key; the app reads NEXT_PUBLIC_GOOGLE_MAPS_API_KEY. */
  mapsApiKey?: string
}

const COLORS: Record<ShapeType, string> = { lawn: '#2e7d32', bed: '#a65e00', cutout: '#c62828', line: '#1565c0', house: '#6a1b9a' }
/** A line that crosses itself: solid red, brighter than the cut-out outline. */
const CROSS_COLOR = '#d50000'

/** Closest useful satellite zoom: a house fills the screen. Google's imagery is often missing past 20, so never ask for more. */
const CUTOUT_NEEDS_LAWN = 'Draw the lawn or a bed first, then cut out the house'
const PROPERTY_ZOOM = 20
const COMPACT_QUERY = '(max-width: 1023px)'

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

/** True below 1024 px (phones and tablets): the map takes the whole screen with a bottom tool bar instead of a side panel. */
function useCompactLayout(): boolean {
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

type Draft = { type: ShapeType; takesFrom: TakesFrom; name: string; points: LatLngPoint[]; stories: HouseStories }

/** Two stories is the usual house; the picker is always shown for a house outline, so it is never an unseen guess. */
const DEFAULT_STORIES: HouseStories = 2

let idCounter = 0
const newId = () => `s${Date.now().toString(36)}${(idCounter++).toString(36)}`

/** Measure one shape the way Google does (needs the map script loaded). */
function withMeasure(shape: AreaShape): AreaShape {
  if (isPolygonType(shape.type)) {
    const sqft = shape.points.length >= 3 ? sqmToSqft(measurePolygonSqm(shape.points)) : 0
    if (shape.type === 'house') {
      // Perimeter = the closed ring, measured the way Google measures a line.
      const per = shape.points.length >= 3 ? metersToFeet(measureLineMeters([...shape.points, shape.points[0]])) : 0
      return { ...shape, sqft: Math.round(sqft * 10) / 10, perimeterFeet: Math.round(per * 10) / 10 }
    }
    return { ...shape, sqft: Math.round(sqft * 10) / 10 }
  }
  const feet = shape.points.length >= 2 ? metersToFeet(measureLineMeters(shape.points)) : 0
  return { ...shape, feet: Math.round(feet * 10) / 10 }
}

function valueText(s: Pick<AreaShape, 'type' | 'sqft' | 'feet' | 'perimeterFeet'>): string {
  if (s.type === 'house') return `Footprint ${formatSqft(s.sqft ?? 0)} · around ${formatFeet(s.perimeterFeet ?? 0)}`
  return s.type === 'line' ? formatFeet(s.feet ?? 0) : `${formatSqft(s.sqft ?? 0)} · ${formatAcres(s.sqft ?? 0)}`
}

const chip = (active: boolean) =>
  `min-h-tap rounded-ui border px-1 py-2 text-ui-sm font-semibold lg:px-3 lg:text-ui-base ${active ? 'border-brand-700 bg-brand-700 text-white' : 'border-surface-line bg-surface text-ink'}`

export default function AreaMeasureClient(props: AreaMeasureClientProps) {
  const { refs, canSave, cannotSaveReason, canEditSettings, backHref, mapsApiKey } = props
  const router = useRouter()
  const mapDivRef = React.useRef<HTMLDivElement>(null)
  const mapRef = React.useRef<any>(null)
  const overlaysRef = React.useRef<any[]>([])

  const [mapReady, setMapReady] = React.useState(false)
  const [mapError, setMapError] = React.useState<string | null>(null)
  const [addressText, setAddressText] = React.useState(props.address ?? '')
  const [shapes, setShapes] = React.useState<AreaShape[]>(props.initialShapes ?? [])
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [hint, setHint] = React.useState<string | null>(null)
  const [settings, setSettings] = React.useState<AreaMeasureSettings>(props.settings)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [settingsDraft, setSettingsDraft] = React.useState<Record<keyof AreaMeasureSettings, string>>({
    mulchDepthIn: String(props.settings.mulchDepthIn),
    strawSqftPerBale: String(props.settings.strawSqftPerBale),
    storyHeightFt: String(props.settings.storyHeightFt),
    wallCalibration: String(props.settings.wallCalibration),
  })
  const [settingsMsg, setSettingsMsg] = React.useState<string | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [saveMsg, setSaveMsg] = React.useState<{ ok: boolean; text: string } | null>(null)
  const [savedSig, setSavedSig] = React.useState<string | null>(null)

  const fitCapped = React.useRef(false)
  // The property's own point (its saved coordinates, else the geocoded address). Saved with the measurement; the map centre is only the last resort.
  const propertyPoint = React.useRef<LatLngPoint | null>(props.lat !== null && props.lng !== null ? { lat: props.lat, lng: props.lng } : null)
  const initialSig = React.useMemo(() => JSON.stringify(props.initialShapes ?? []), [props.initialShapes])
  const draftRef = React.useRef<Draft | null>(null)
  draftRef.current = draft

  const sig = React.useMemo(() => JSON.stringify(shapes), [shapes])
  const dirty = savedSig !== sig
  // "Unsaved" means changed since it was opened (a reopened measurement is not unsaved until something changes) or since the last save.
  const unsaved = sig !== (savedSig ?? initialSig)

  // ---- map ----
  React.useEffect(() => {
    let cancelled = false
    loadGoogleMaps({ apiKey: mapsApiKey })
      .then(() => {
        if (cancelled || !mapDivRef.current) return
        const g = (window as any).google.maps
        const hasCenter = props.lat !== null && props.lng !== null
        const map = new g.Map(mapDivRef.current, {
          center: hasCenter ? { lat: props.lat, lng: props.lng } : { lat: 39.5, lng: -98.35 },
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
        map.addListener('click', (e: any) => {
          if (!e?.latLng) return
          const p = { lat: e.latLng.lat(), lng: e.latLng.lng() }
          if (!draftRef.current) {
            setHint('Pick Lawn, Bed, Cut-out, Line or House first, then tap the map.')
            return
          }
          setHint(null)
          setDraft((d) => (d ? { ...d, points: [...d.points, p] } : d))
        })
        if (shapes.length > 0) {
          // Re-opened measurement: fit the drawn shapes (with a margin), but never closer than the photo goes.
          const b = new g.LatLngBounds()
          for (const s of shapes) for (const p of s.points) b.extend(p)
          map.fitBounds(b, 48)
          map.addListener('idle', () => {
            if (fitCapped.current) return
            fitCapped.current = true
            if (typeof map.getZoom === 'function' && map.getZoom() > PROPERTY_ZOOM) map.setZoom(PROPERTY_ZOOM)
            capZoomToImagery(g, map)
          })
        } else if (hasCenter) {
          zoomToProperty(g, map, { lat: props.lat, lng: props.lng })
        } else if (addressText.trim()) {
          findAddress(addressText)
        }
        setMapReady(true)
      })
      .catch((e: unknown) => setMapError(e instanceof Error ? e.message : 'The map could not load'))
    return () => {
      cancelled = true
    }
    // The map is created once; props only seed it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function findAddress(text: string) {
    const g = (window as any).google?.maps
    const map = mapRef.current
    if (!g || !map || !text.trim()) return
    new g.Geocoder().geocode({ address: text.trim() }, (results: any[], status: string) => {
      if (status === 'OK' && results?.[0]?.geometry?.location) {
        const loc = results[0].geometry.location
        propertyPoint.current = { lat: loc.lat(), lng: loc.lng() }
        zoomToProperty(g, map, loc)
        setHint(null)
      } else {
        setHint('Could not find that address. Check it and try again.')
      }
    })
  }

  // The cookie-cutter geometry (lawn / bed with holes). Same function the totals use. It never throws into the screen.
  const cutter = React.useMemo<CookieCutter | null>(() => {
    try {
      return cookieCutter(shapes)
    } catch {
      return null
    }
  }, [shapes])

  // ---- totals ----
  // The geometry is done once (`cutter`, shared with the map). If the clipping library could not handle the drawing, lawn / bed
  // totals are not shown as numbers and save is off until a point is moved (lines still total).
  const geometryFailed = cutter === null
  const totals = React.useMemo(
    () => (cutter ? computeTotals(shapes, settings, cutter) : computeTotals(shapes.filter((s) => !isPolygonType(s.type) || s.type === 'house'), settings)),
    [shapes, settings, cutter]
  )
  // While a cut-out is being drawn over a lawn / bed: the hole the lawn fill would get right now, and how much comes out.
  const preview = React.useMemo(() => {
    if (!draft || draft.type !== 'cutout' || draft.points.length < 3 || !cutter || polygonCrossings(draft.points).length > 0) return null
    try {
      const all: AreaShape[] = [...shapes, { id: 'draft', type: 'cutout', name: null, points: draft.points, takesFrom: draft.takesFrom }]
      const cc = cookieCutter(all)
      const before = totals
      const after = computeTotals(all, settings, cc)
      const removed = draft.takesFrom === 'bed' ? after.cutoutBedSqft - before.cutoutBedSqft : after.cutoutLawnSqft - before.cutoutLawnSqft
      return { cc, removed: Math.max(0, removed) }
    } catch {
      return null
    }
  }, [draft, shapes, settings, cutter, totals])

  // Overlays for every finished shape and the one being drawn. Rebuilt on any change (a yard has a handful of shapes).
  // Lawn / bed: one fill per region WITH its holes (z 1, not clickable), the outline on top (z 2, clickable); cut-outs on top of that (z 3)
  // as a red outline so they stay visible and editable; crossings in solid red (z 6).
  React.useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map) return
    const g = (window as any).google.maps
    overlaysRef.current.forEach((o) => o.setMap(null))
    overlaysRef.current = []
    const drawing = !!draft
    const keep = (o: any) => overlaysRef.current.push(o)
    const make = (type: ShapeType, pts: LatLngPoint[], selected: boolean, isDraft: boolean, onClick?: () => void) => {
      const color = COLORS[type]
      const asPolygon = isPolygonType(type) && pts.length >= 3
      const fillOpacity = isDraft ? 0.2 : type === 'cutout' || type === 'house' ? 0.12 : 0.02
      const zIndex = type === 'cutout' || type === 'house' ? 3 : 2
      const o = asPolygon
        ? new g.Polygon({ map, paths: pts, strokeColor: color, strokeWeight: selected ? 4 : 2, fillColor: color, fillOpacity, clickable: !drawing, zIndex })
        : new g.Polyline({ map, path: pts, strokeColor: color, strokeWeight: selected ? 6 : 4, clickable: !drawing, zIndex })
      if (onClick && !drawing) o.addListener('click', onClick)
      keep(o)
    }
    const fill = (regions: Array<LatLngPoint[][]>, color: string) => {
      for (const paths of regions) keep(new g.Polygon({ map, paths, strokeWeight: 0, fillColor: color, fillOpacity: 0.3, clickable: false, zIndex: 1 }))
    }
    const fillFrom = preview?.cc ?? cutter
    if (fillFrom) {
      fill(fillFrom.lawnNet, COLORS.lawn)
      fill(fillFrom.bedNet, COLORS.bed)
    }
    for (const s of shapes) make(s.type, s.points, s.id === selectedId, false, () => setSelectedId(s.id))
    if (draft) make(draft.type, draft.points, true, true)
    // Where an outline crosses itself: the two edges and a red square on the spot.
    const showCrossing = (pts: LatLngPoint[], list: readonly Crossing[]) => {
      for (const c of list) {
        for (const e of [c.edgeA, c.edgeB]) {
          keep(new g.Polyline({ map, path: [pts[e], pts[(e + 1) % pts.length]], strokeColor: CROSS_COLOR, strokeWeight: 7, clickable: false, zIndex: 6 }))
        }
        const d = 0.00002
        const box = [
          { lat: c.at.lat - d, lng: c.at.lng - d },
          { lat: c.at.lat - d, lng: c.at.lng + d },
          { lat: c.at.lat + d, lng: c.at.lng + d },
          { lat: c.at.lat + d, lng: c.at.lng - d },
        ]
        keep(new g.Polygon({ map, paths: box, strokeColor: '#ffffff', strokeWeight: 2, fillColor: CROSS_COLOR, fillOpacity: 1, clickable: false, zIndex: 7 }))
      }
    }
    for (const s of shapes) if (isPolygonType(s.type)) showCrossing(s.points, polygonCrossings(s.points))
    if (draft && isPolygonType(draft.type)) showCrossing(draft.points, polygonCrossings(draft.points))
  }, [shapes, draft, selectedId, mapReady, cutter, preview])

  // Round drag handles on the points of the shape being drawn or adjusted.
  const selected = shapes.find((s) => s.id === selectedId) ?? null
  const editKey = draft ? 'draft' : selected ? selected.id : null
  const editPoints = draft ? draft.points : selected ? selected.points : []
  const editType: ShapeType | null = draft ? draft.type : selected ? selected.type : null
  const editPointsRef = React.useRef(editPoints)
  editPointsRef.current = editPoints
  React.useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || !editKey || !editType) return
    const g = (window as any).google.maps
    const color = COLORS[editType]
    let raf = 0
    let pending: LatLngPoint | null = null
    const markers = editPointsRef.current.map((p, i) => {
      const m = new g.Marker({
        map,
        position: p,
        draggable: true,
        cursor: 'move',
        optimized: false,
        zIndex: 10,
        title: `Point ${i + 1}`,
        icon: { path: g.SymbolPath.CIRCLE, scale: 14, fillColor: '#ffffff', fillOpacity: 1, strokeColor: color, strokeWeight: 4 },
      })
      const apply = (np: LatLngPoint) => {
        if (editKey === 'draft') setDraft((d) => (d ? { ...d, points: d.points.map((q, j) => (j === i ? np : q)) } : d))
        else setShapes((list) => list.map((s) => (s.id === editKey ? withMeasure({ ...s, points: s.points.map((q, j) => (j === i ? np : q)) }) : s)))
      }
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
  }, [editKey, editType, editPoints.length, mapReady])

  // A tool is active: crosshair instead of the hand (the grab hand while panning is Google's default and stays).
  const toolActive = !!draft
  React.useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || typeof map.setOptions !== 'function') return
    map.setOptions({ draggableCursor: toolActive ? 'crosshair' : null })
  }, [toolActive, mapReady])

  // Warn before leaving with an unsaved measurement.
  React.useEffect(() => {
    if (!unsaved || shapes.length === 0) return
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [unsaved, shapes.length])

  // ---- drawing actions ----
  function pickType(t: ShapeType) {
    setSaveMsg(null)
    setHint(null)
    // A cut-out is cut out OF something: with no lawn or bed yet it would show as a lone red shape with its own area.
    const hasLawn = shapes.some((x) => x.type === 'lawn')
    if (t === 'cutout' && !hasLawn && !shapes.some((x) => x.type === 'bed')) {
      setHint(CUTOUT_NEEDS_LAWN)
      return
    }
    // With only beds drawn, a cut-out comes out of the beds.
    const from: TakesFrom = t === 'cutout' && !hasLawn ? 'bed' : 'lawn'
    if (draft) setDraft({ ...draft, type: t, takesFrom: t === 'cutout' ? from : draft.takesFrom })
    else {
      setSelectedId(null)
      setDraft({ type: t, takesFrom: from, name: '', points: [], stories: DEFAULT_STORIES })
    }
  }
  const undoPoint = () => setDraft((d) => (d && d.points.length > 0 ? { ...d, points: d.points.slice(0, -1) } : d))
  function closeShape() {
    if (!draft || draft.points.length < minPoints(draft.type)) return
    if (draftCrosses) {
      setHint(LINES_CROSS_DRAFT_MESSAGE)
      return
    }
    const shape = withMeasure({
      id: newId(),
      type: draft.type,
      name: draft.name.trim() || null,
      points: draft.points,
      ...(draft.type === 'cutout' ? { takesFrom: draft.takesFrom } : {}),
      ...(draft.type === 'house' ? { stories: draft.stories } : {}),
    })
    setShapes((s) => [...s, shape])
    setSelectedId(shape.id)
    setDraft(null)
    setHint(null)
  }
  const cancelDraft = () => {
    setDraft(null)
    setHint(null)
  }
  function removeShape(id: string) {
    setShapes((s) => s.filter((x) => x.id !== id))
    if (selectedId === id) setSelectedId(null)
  }
  function patchSelected(patch: Partial<AreaShape>) {
    if (!selected) return
    setShapes((list) => list.map((s) => (s.id === selected.id ? { ...s, ...patch } : s)))
  }

  const draftMeasure = React.useMemo(() => {
    if (!draft || !mapReady) return null
    const need = minPoints(draft.type)
    if (draft.points.length < need) return null
    return withMeasure({ id: 'draft', type: draft.type, name: null, points: draft.points, ...(draft.type === 'house' ? { stories: draft.stories } : {}) })
  }, [draft, mapReady])
  const hasBeds = totals.counts.bed > 0
  // An outline that crosses itself has no single area, so it cannot be finished or saved. It is never thrown away: the crossing is
  // shown in red and the person undoes the last point or drags any point until it no longer crosses.
  const draftCrosses = !!draft && isPolygonType(draft.type) && polygonCrossings(draft.points).length > 0
  const crossingIds = React.useMemo(() => shapes.filter((x) => isPolygonType(x.type) && polygonCrossings(x.points).length > 0).map((x) => x.id), [shapes])
  const hasCrossing = draftCrosses || crossingIds.length > 0
  const saveBlocked = hasCrossing || geometryFailed
  const crossingText = crossingIds.map((id) => `${shapeLabel(shapes.find((x) => x.id === id)!, shapes)}: ${LINES_CROSS_MESSAGE}`).join('. ')
  // A saved or re-opened shape that crosses is selected, so its drag points are there to fix it.
  React.useEffect(() => {
    if (!draft && !selectedId && crossingIds.length > 0) setSelectedId(crossingIds[0])
  }, [draft, selectedId, crossingIds])

  // ---- room to measure ----
  // Wide screens: map beside a side panel, "Full screen" and Esc. Phones / tablets: the map takes the whole screen with a bottom tool bar
  // and the details (name, shapes, totals) in a sheet. The map element is the same one in every mode (never remounted), so drawing survives.
  const compact = useCompactLayout()
  const [full, setFull] = React.useState(false)
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const takesScreen = full || compact
  React.useEffect(() => {
    if (!full) return
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // Esc inside the address box (or any field) is for that field, not for leaving full screen.
      const t = e.target
      if (t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      setFull(false)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [full])
  // While the map owns the screen the page behind it must not scroll under a drawing finger.
  React.useEffect(() => {
    if (!takesScreen) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [takesScreen])
  // Real sizes, measured: where the workspace starts on the page (a "What's new" banner or a taller top bar moves it) and how much
  // room the details sheet has (the screen, minus the header, minus the tool bar) so it can never cover Back / the address box.
  const wsRef = React.useRef<HTMLDivElement>(null)
  const bodyRef = React.useRef<HTMLDivElement>(null)
  const asideRef = React.useRef<HTMLElement>(null)
  const [topOffset, setTopOffset] = React.useState<number | null>(null)
  const [sheetMax, setSheetMax] = React.useState<number | null>(null)
  React.useLayoutEffect(() => {
    const measure = () => {
      if (wsRef.current && !full && !compact) setTopOffset(Math.max(0, Math.round(wsRef.current.getBoundingClientRect().top + window.scrollY)))
      if (bodyRef.current && asideRef.current) setSheetMax(Math.max(0, bodyRef.current.clientHeight - asideRef.current.offsetHeight))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(document.body)
    if (bodyRef.current) ro.observe(bodyRef.current)
    if (asideRef.current) ro.observe(asideRef.current)
    return () => ro.disconnect()
  }, [full, compact])

  // ---- save ----
  async function save() {
    if (!canSave || shapes.length === 0 || saving || saveBlocked) return
    setSaving(true)
    setSaveMsg(null)
    const c = mapRef.current?.getCenter?.()
    try {
      const res = await fetch('/api/area-measure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...refs,
          address: addressText.trim() || null,
          lat: propertyPoint.current ? propertyPoint.current.lat : c ? c.lat() : props.lat,
          lng: propertyPoint.current ? propertyPoint.current.lng : c ? c.lng() : props.lng,
          shapes: shapes.map((s) => ({ id: s.id, type: s.type, name: s.name, points: s.points, sqft: s.sqft, feet: s.feet, takesFrom: s.takesFrom, stories: s.stories, perimeterFeet: s.perimeterFeet })),
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) setSaveMsg({ ok: false, text: data.error || 'Could not save. Try again.' })
      else {
        setSavedSig(sig)
        setSaveMsg({ ok: true, text: 'Saved. The older measurements are kept.' })
      }
    } catch {
      setSaveMsg({ ok: false, text: 'No connection. Nothing was saved — try again.' })
    }
    setSaving(false)
  }

  async function saveSettings() {
    setSettingsMsg(null)
    const body = Object.fromEntries((Object.keys(AREA_MEASURE_SETTING_FIELDS) as Array<keyof AreaMeasureSettings>).map((k) => [k, Number(settingsDraft[k])]))
    try {
      const res = await fetch('/api/area-measure/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const data = (await res.json().catch(() => ({}))) as { error?: string; settings?: AreaMeasureSettings }
      if (!res.ok || !data.settings) return setSettingsMsg(data.error || 'Could not save')
      setSettings(data.settings)
      setSettingsMsg('Saved for the whole company.')
    } catch {
      setSettingsMsg('No connection. Try again.')
    }
  }

  const editName = draft ? draft.name : selected?.name ?? ''
  const editTakesFrom = draft ? draft.takesFrom : selected?.takesFrom ?? 'lawn'
  const editStories: HouseStories = draft ? draft.stories : selected?.stories ?? DEFAULT_STORIES
  const status = draftCrosses
    ? LINES_CROSS_DRAFT_MESSAGE
    : draft
    ? draft.points.length === 0
      ? `Tap the map to place the first point of the ${SHAPE_TYPE_LABELS[draft.type].toLowerCase()}.`
      : draft.points.length < minPoints(draft.type)
        ? `${draft.points.length} point${draft.points.length === 1 ? '' : 's'}. Keep tapping.`
        : `${draft.points.length} points. Tap more, or press Done.`
    : crossingIds.length > 0
      ? `${crossingText}. Drag the round points to fix it.`
      : selected
      ? 'Drag the round points to adjust this shape.'
      : shapes.length === 0
        ? 'Pick what you are measuring, then tap points around it on the map.'
        : 'Pick another shape to add, or tap one on the map or in the list.'

  const summaryBtn = shapes.length > 0 ? `Totals · ${shapes.length} shape${shapes.length === 1 ? '' : 's'}` : 'Totals'

  return (
    <div
      ref={wsRef}
      data-testid="yard-workspace"
      style={!takesScreen && topOffset !== null ? { height: `max(480px, calc(100dvh - ${topOffset}px - 0.75rem))` } : undefined}
      className={`flex flex-col overflow-hidden overscroll-contain bg-surface-subtle text-ink ${
        full ? 'fixed inset-0 z-50' : 'max-lg:fixed max-lg:inset-0 max-lg:z-50 lg:m-3 lg:h-[calc(100dvh-3.5rem-1.5rem)] lg:min-h-[480px] lg:rounded-ui lg:border lg:border-surface-line'
      }`}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-surface-line bg-surface px-2 pb-1.5 pt-[max(0.375rem,env(safe-area-inset-top))] lg:gap-3 lg:px-3">
        <Link
          href={backHref}
          onClick={(e) => {
            if (!unsaved || shapes.length === 0) return
            e.preventDefault()
            void confirmDialog({ title: 'Leave without saving this measurement?', confirmLabel: 'Leave', cancelLabel: 'Keep measuring' }).then((leave) => {
              if (leave) router.push(backHref)
            })
          }}
          className="inline-flex min-h-tap shrink-0 items-center px-2 text-ui-base font-semibold text-brand-800 underline">
          Back
        </Link>
        <div className="min-w-0 max-lg:sr-only">
          <h1 className="text-ui-base font-semibold text-ink">Measure yard</h1>
          {props.forLabel ? <p className="truncate text-ui-sm text-ink">For {props.forLabel}</p> : null}
        </div>
        <form
          className="flex min-w-0 flex-1 gap-2 lg:ml-auto lg:max-w-xl"
          onSubmit={(e) => {
            e.preventDefault()
            findAddress(addressText)
          }}
        >
          <Input aria-label="Address to show on the map" placeholder="Type an address" value={addressText} onChange={(e) => setAddressText(e.target.value)} />
          <Button type="submit" variant="secondary" disabled={!mapReady}>
            Find
          </Button>
        </form>
        <button
          type="button"
          aria-pressed={full}
          onClick={() => setFull((v) => !v)}
          className="hidden min-h-tap shrink-0 items-center rounded-ui border border-surface-line bg-surface px-3 text-ui-base font-semibold text-ink lg:inline-flex"
        >
          {full ? 'Exit full screen (Esc)' : 'Full screen'}
        </button>
      </header>

      {/* Phones / tablets: the map fills the whole body and the tool bar overlays its bottom edge, so picking a tool (rows appearing in the
          bar) never resizes the map or moves the drawing under a finger. Wide screens: map and side panel sit side by side. */}
      <div ref={bodyRef} className="relative min-h-0 flex-1 lg:flex lg:flex-row">
        {/* The map has no text or buttons of ours on it: every label and button lives in the panel / bar (solid backgrounds). */}
        <div className="absolute inset-0 bg-surface-subtle lg:relative lg:min-h-0 lg:flex-1">
          {mapError ? (
            <div className="flex h-full items-center justify-center p-4 text-center text-ui-base text-ink">{mapError}</div>
          ) : (
            <div ref={mapDivRef} data-testid="yard-map" className="absolute inset-0" style={{ touchAction: 'none' }} />
          )}
        </div>

        <aside ref={asideRef} aria-label="Measuring tools" className="absolute inset-x-0 bottom-0 z-10 flex flex-col border-t border-surface-line bg-surface lg:relative lg:inset-auto lg:z-auto lg:min-h-0 lg:w-[23rem] lg:shrink-0 lg:border-l lg:border-t-0">
          <div className="flex shrink-0 flex-col gap-2 p-2 lg:gap-3 lg:p-3">
            <p className={`text-ui-sm font-semibold lg:text-ui-base ${hasCrossing ? 'text-danger' : 'text-ink'}`} role="status" data-testid="yard-status">
              {hint ?? status}
            </p>
            <div className="grid grid-cols-5 gap-1.5 lg:grid-cols-2 lg:gap-2" role="group" aria-label="What are you measuring">
              {SHAPE_TYPES.map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={editType === t}
                  aria-label={draft ? SHAPE_TYPE_LABELS[t] : `+ ${SHAPE_TYPE_LABELS[t]}`}
                  className={`${chip(editType === t && !!draft)} whitespace-nowrap`}
                  onClick={() => pickType(t)}
                >
                  {/* Five chips share a 375 px phone: the one long word (Cut-out) is shortened there so no chip wraps. */}
                  <span aria-hidden className="lg:hidden">{draft ? '' : '+ '}{SHAPE_TYPE_SHORT[t]}</span>
                  <span aria-hidden className="max-lg:hidden">{draft ? SHAPE_TYPE_LABELS[t] : `+ ${SHAPE_TYPE_LABELS[t]}`}</span>
                </button>
              ))}
            </div>
            {editType ? <p className="text-ui-sm text-ink max-lg:hidden">{SHAPE_TYPE_HELP[editType]}</p> : null}

            {draft ? (
              <>
                {draft.type === 'house' ? (
                  draftMeasure && draft.points.length >= 3 ? (
                    <p className="text-ui-base font-semibold text-ink" data-testid="yard-live">
                      {houseSummaryText({ ...houseEstimate(houseOutlinePerimeterFeet(draft.points), draft.stories, settings), stories: [draft.stories] })}
                      {houseOnLawnSqft(draft.points, cutter?.lawnNet ?? []) > HOUSE_ON_LAWN_MIN_SQFT ? <span data-testid="yard-house-on-lawn" className="block">{HOUSE_ON_LAWN_NOTE}</span> : null}
                    </p>
                  ) : null
                ) : draft.type === 'cutout' ? (
                  preview ? (
                    <p className="text-ui-base font-semibold text-ink" data-testid="yard-live">
                      Comes out of {draft.takesFrom === 'bed' ? 'beds' : 'lawn'}: {formatSqft(preview.removed)}
                    </p>
                  ) : null
                ) : draftMeasure ? (
                  <p className="text-ui-base font-semibold text-ink" data-testid="yard-live">
                    {valueText(draftMeasure)}
                  </p>
                ) : null}
                <div className="grid grid-cols-3 gap-1.5 lg:gap-2">
                  <Button variant="secondary" onClick={undoPoint} disabled={draft.points.length === 0}>
                    Undo point
                  </Button>
                  <Button variant="secondary" onClick={cancelDraft}>
                    Cancel
                  </Button>
                  <Button onClick={closeShape} disabled={draft.points.length < minPoints(draft.type) || draftCrosses}>
                    Done
                  </Button>
                </div>
              </>
            ) : null}

            {editType === 'house' ? (
              <div role="group" aria-label="Stories" className="flex flex-col gap-1.5">
                <span className="text-ui-sm font-semibold text-ink">How many stories?</span>
                <div className="grid grid-cols-4 gap-1.5 lg:gap-2">
                  {HOUSE_STORIES.map((n) => (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={editStories === n}
                      className={chip(editStories === n)}
                      onClick={() => (draft ? setDraft({ ...draft, stories: n }) : patchSelected({ stories: n }))}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {editType === 'cutout' ? (
              <div role="group" aria-label="Take this out of" className="flex flex-col gap-1.5">
                <span className="text-ui-sm font-semibold text-ink">Take this out of</span>
                <div className="grid grid-cols-2 gap-1.5 lg:gap-2">
                  {(['lawn', 'bed'] as const).map((v) => (
                    <button
                      key={v}
                      type="button"
                      aria-pressed={editTakesFrom === v}
                      className={chip(editTakesFrom === v)}
                      onClick={() => (draft ? setDraft({ ...draft, takesFrom: v }) : patchSelected({ takesFrom: v }))}
                    >
                      {v === 'lawn' ? 'The lawn' : 'The beds'}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          {/* Details: a sheet above the bottom bar on phones / tablets, the scrolling middle of the side panel on wide screens. */}
          <div
            id="yard-details"
            data-testid="yard-details"
            style={compact && sheetMax !== null ? { maxHeight: sheetMax } : undefined}
            className={`${sheetOpen ? '' : 'max-lg:hidden'} flex flex-col gap-4 overflow-y-auto border-t border-surface-line bg-surface p-3 max-lg:absolute max-lg:inset-x-0 max-lg:bottom-full max-lg:shadow-lg lg:min-h-0 lg:flex-1`}
          >
            {props.forLabel ? <p className="break-words text-ui-base font-semibold text-ink lg:hidden">Measure yard for {props.forLabel}</p> : null}

            {draft || selected ? (
              <label className="flex flex-col gap-1.5">
                <span className="text-ui-sm font-semibold text-ink">Name (optional)</span>
                <Input
                  value={editName}
                  maxLength={80}
                  placeholder="Front yard, Rose bed, House ..."
                  onChange={(e) => (draft ? setDraft({ ...draft, name: e.target.value }) : patchSelected({ name: e.target.value || null }))}
                />
              </label>
            ) : null}

            {shapes.length > 0 ? (
              <section className="flex flex-col gap-2" aria-label="Shapes">
                <h2 className="text-ui-base font-semibold text-ink">Shapes</h2>
                {shapes.map((sh) => {
                  const m = sh.type === 'bed' ? bedMaterials(sh.sqft ?? 0, settings) : null
                  return (
                    <div key={sh.id} className={`flex items-stretch gap-2 rounded-ui border p-2 ${sh.id === selectedId ? 'border-brand-700 bg-brand-50' : 'border-surface-line'}`}>
                      <button type="button" className="min-h-tap min-w-0 flex-1 text-left" onClick={() => !draft && setSelectedId(sh.id === selectedId ? null : sh.id)} aria-pressed={sh.id === selectedId}>
                        <span className="flex items-center gap-2 text-ui-base font-semibold text-ink">
                          <span aria-hidden className="inline-block h-3 w-3 shrink-0 rounded-full" style={{ background: COLORS[sh.type] }} />
                          <span className="break-words">{shapeLabel(sh, shapes)}</span>
                        </span>
                        <span className="block text-ui-base text-ink">
                          {SHAPE_TYPE_LABELS[sh.type]}
                          {sh.type === 'cutout' ? ` (out of ${sh.takesFrom === 'bed' ? 'beds' : 'lawn'})` : ''}: {valueText(sh)}
                        </span>
                        {crossingIds.includes(sh.id) ? (
                          <span className="block text-ui-base font-semibold text-danger" data-testid="yard-crossing">
                            {LINES_CROSS_MESSAGE}
                          </span>
                        ) : null}
                        {sh.type === 'house' && sh.stories ? (
                          <span className="block text-ui-sm text-ink">
                            {houseSummaryText({ ...houseEstimate(houseOutlinePerimeterFeet(sh.points), sh.stories, settings), stories: [sh.stories] })}
                          </span>
                        ) : null}
                        {m ? (
                          <span className="block text-ui-sm text-ink">
                            est. {formatCuYd(m.mulchCuYd)} mulch · est. {m.strawBales} bale{m.strawBales === 1 ? '' : 's'} pine straw
                          </span>
                        ) : null}
                      </button>
                      <Button variant="secondary" onClick={() => removeShape(sh.id)} aria-label={`Delete ${shapeLabel(sh, shapes)}`}>
                        Delete
                      </Button>
                    </div>
                  )
                })}
              </section>
            ) : null}

            <section className="flex flex-col gap-3" aria-label="Totals">
              <h2 className="text-ui-base font-semibold text-ink">Totals</h2>
              <div className="flex flex-col gap-3" data-testid="yard-totals">
                <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 text-ui-base text-ink">
                  <dt className="font-semibold">Lawn{totals.cutoutLawnSqft > 0 ? ' (after cut-outs)' : ''}</dt>
                  <dd className="text-right">{formatSqft(totals.lawnSqft)} · {formatAcres(totals.lawnSqft)}</dd>
                  <dt className="font-semibold">Beds{totals.cutoutBedSqft > 0 ? ' (after cut-outs)' : ''}</dt>
                  <dd className="text-right">{formatSqft(totals.bedSqft)} · {formatAcres(totals.bedSqft)}</dd>
                  {totals.counts.cutout > 0 ? (
                    <>
                      <dt className="font-semibold">Cut out of lawn / beds</dt>
                      <dd className="text-right">{formatSqft(totals.cutoutSqft)}</dd>
                    </>
                  ) : null}
                  <dt className="font-semibold">Edging / lines</dt>
                  <dd className="text-right">{formatFeet(totals.lineFeet)}</dd>
                </dl>
                {totals.house ? (
                  <div className="rounded-ui border border-surface-line bg-surface-subtle p-3" data-testid="yard-house-totals">
                    <p className="text-ui-base font-semibold text-ink">House (est.)</p>
                    <p className="text-ui-base text-ink">{houseSummaryText(totals.house)}</p>
                    {totals.house.onLawnSqft > HOUSE_ON_LAWN_MIN_SQFT ? (
                      <p className="text-ui-base font-semibold text-ink" data-testid="yard-house-on-lawn-total">
                        {HOUSE_ON_LAWN_NOTE}
                      </p>
                    ) : null}
                    <p className="text-ui-sm text-ink">
                      {totals.house.storyHeightFt} ft per story, calibration {totals.house.wallCalibration}, no window deduction. Eaves are the whole outline.
                    </p>
                  </div>
                ) : null}
                {hasBeds ? (
                  <div className="rounded-ui border border-surface-line bg-surface-subtle p-3" data-testid="yard-materials">
                    <p className="text-ui-base font-semibold text-ink">Bed materials (est.)</p>
                    <p className="text-ui-base text-ink">Mulch: est. {formatCuYd(totals.materials.mulchCuYd)} at {settings.mulchDepthIn} in deep</p>
                    <p className="text-ui-base text-ink">
                      Pine straw: est. {totals.materials.strawBales} bale{totals.materials.strawBales === 1 ? '' : 's'} at {settings.strawSqftPerBale} sq ft per bale
                    </p>
                  </div>
                ) : null}
                <div>
                  <button type="button" className="min-h-tap text-left text-ui-base font-semibold text-brand-800 underline" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((v) => !v)}>
                    {canEditSettings ? 'Change the estimate numbers (mulch, pine straw, house walls)' : 'How the estimates are worked out'}
                  </button>
                  {settingsOpen ? (
                    <div className="mt-2 flex flex-col gap-3 rounded-ui border border-surface-line p-3">
                      {(Object.keys(AREA_MEASURE_SETTING_FIELDS) as Array<keyof AreaMeasureSettings>).map((k) => {
                        const f = AREA_MEASURE_SETTING_FIELDS[k]
                        return (
                          <label key={k} className="flex flex-col gap-1.5">
                            <span className="text-ui-sm font-semibold text-ink">{f.label}</span>
                            <Input
                              inputMode="decimal"
                              value={settingsDraft[k]}
                              disabled={!canEditSettings}
                              onChange={(e) => setSettingsDraft((d) => ({ ...d, [k]: e.target.value }))}
                              aria-describedby={`${k}-help`}
                            />
                            <span id={`${k}-help`} className="text-ui-sm text-ink">
                              {f.help} Your company uses {settings[k]} now{settings[k] === AREA_MEASURE_DEFAULTS[k] ? ' (the starting number)' : ` (starting number ${AREA_MEASURE_DEFAULTS[k]})`}.
                            </span>
                          </label>
                        )
                      })}
                      {canEditSettings ? (
                        <Button onClick={saveSettings}>Save for the company</Button>
                      ) : (
                        <p className="text-ui-sm text-ink">Only an owner can change these.</p>
                      )}
                      {settingsMsg ? <p className="text-ui-base text-ink" role="status">{settingsMsg}</p> : null}
                    </div>
                  ) : null}
                </div>
              </div>
            </section>
          </div>

          {/* Save: always in thumb reach (bottom of the screen / bottom of the side panel). */}
          <div data-testid="yard-save-bar" className="flex shrink-0 flex-col gap-2 border-t border-surface-line bg-surface p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:p-3">
            {saveMsg ? (
              <p className={`text-ui-base font-semibold ${saveMsg.ok ? 'text-ink' : 'text-danger'}`} role="status" data-testid="yard-save-msg">
                {saveMsg.text}{' '}
                {saveMsg.ok ? (
                  <Link href={backHref} className="underline">
                    Back
                  </Link>
                ) : null}
              </p>
            ) : hasCrossing && !draft ? (
              <p className="text-ui-base font-semibold text-danger" data-testid="yard-save-blocked">
                Cannot save yet. {crossingText}. Your points are kept.
              </p>
            ) : geometryFailed && !draft ? (
              <p className="text-ui-base font-semibold text-danger" data-testid="yard-save-blocked">
                Cannot save yet. {GEOMETRY_FAILED_MESSAGE} Your points are kept.
              </p>
            ) : !canSave && cannotSaveReason ? (
              <p className="text-ui-base text-ink">{cannotSaveReason}</p>
            ) : null}
            <div className="flex gap-2">
              <button
                type="button"
                aria-expanded={sheetOpen}
                aria-controls="yard-details"
                onClick={() => setSheetOpen((v) => !v)}
                className="inline-flex min-h-tap shrink-0 items-center gap-1 rounded-ui border border-surface-line bg-surface px-3 text-ui-sm font-semibold text-ink lg:hidden"
              >
                <span>{summaryBtn}</span>
                <span aria-hidden>{sheetOpen ? '▼' : '▲'}</span>
              </button>
              <Button className="min-w-0 flex-1" onClick={save} disabled={!canSave || shapes.length === 0 || !dirty || !!draft || saveBlocked} loading={saving}>
                {!dirty && shapes.length > 0 ? 'Saved' : 'Save measurement'}
              </Button>
            </div>
          </div>
        </aside>
      </div>
    </div>
  )
}
