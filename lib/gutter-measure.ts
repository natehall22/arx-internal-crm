/**
 * Measure gutters — the pure rules (no database, no Google, no React), shared by the screen, the save route, the quote
 * step, the crew view and the tests. Saved in the SAME table as Measure yard (`area_measurements`, shape type `gutter`);
 * a gutter row never holds a yard shape, and `loadAreaMeasurements` filters by kind inside the query.
 *
 * - Every drawn run is measured HERE from its points (the yard tool's port of Google computeLength); a browser number is
 *   never stored. A run is rounded to the whole foot and the total is the sum of the rounded runs, so the screen, the
 *   quote and the crew view always agree. No waste is added.
 * - A typed run (a side hidden by trees) has no points and is marked `typed`.
 * - A corner is a bend of 45 degrees or more inside a run. The person may correct the total; the correction is saved
 *   beside the counted number, never over it.
 * - Downspouts and corners are counts for the crew. They are part of the per-foot price and never a charge.
 */
import { pathLengthFeet } from '@/lib/area-measure'
import { localPlane, type LatLngPoint } from '@/lib/polygon-region'

export const GUTTER_SHAPE_TYPE = 'gutter'
export const GUTTER_SETTINGS_KEY = 'gutterMeasure'

export const CORNER_DEGREES = 45
/** A run whose last point is this close to its first is a closed loop. */
export const LOOP_SNAP_FEET = 6

export const GUTTER_LIMITS = { maxRuns: 60, maxPoints: 200, maxTypedFeet: 2000, maxDownspouts: 99, maxCorners: 999, maxNote: 120 } as const

/** Angi's usual range tops out at 35 ft (40 is its stated maximum): the starting suggestion, the company's to change. */
export const DOWNSPOUT_SPACING = { default: 35, min: 10, max: 100 } as const

export type GutterRun = {
  id: string
  type: typeof GUTTER_SHAPE_TYPE
  /** Empty for a typed run. */
  points: LatLngPoint[]
  typed: boolean
  feet: number
  downspouts: number
  /** The person changed the downspout number: it stays when the run changes. */
  downspoutsSet: boolean
  note: string | null
}

export type GutterTotals = {
  feet: number
  /** What everyone shows: the correction when there is one, else the count. */
  corners: number
  cornersCounted: number
  cornersSet: number | null
  downspouts: number
  runs: number
  typedRuns: number
}

export type GutterSettings = { priceItemId: string | null; downspoutSpacingFt: number }

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

export function resolveGutterSettings(stored: unknown): GutterSettings {
  const o = asObject(stored)
  const spacing = o.downspoutSpacingFt
  return {
    priceItemId: typeof o.priceItemId === 'string' && o.priceItemId ? o.priceItemId : null,
    downspoutSpacingFt: typeof spacing === 'number' && spacing >= DOWNSPOUT_SPACING.min && spacing <= DOWNSPOUT_SPACING.max ? spacing : DOWNSPOUT_SPACING.default,
  }
}

export const runFeet = (points: readonly LatLngPoint[]): number => Math.round(pathLengthFeet(points))

const samePoint = (a: LatLngPoint, b: LatLngPoint) => a.lat === b.lat && a.lng === b.lng

export const isLoop = (points: readonly LatLngPoint[]): boolean => points.length >= 4 && samePoint(points[0], points[points.length - 1])

/** "End on the first point": a last point within a few feet of the first becomes the first. */
export function closeLoop(points: readonly LatLngPoint[]): LatLngPoint[] {
  const out = [...points]
  if (out.length >= 4 && pathLengthFeet([out[0], out[out.length - 1]]) <= LOOP_SNAP_FEET) out[out.length - 1] = out[0]
  return out
}

/** Bends of `CORNER_DEGREES` or more along a run (and at the join of a closed loop). */
export function runCorners(points: readonly LatLngPoint[]): number {
  if (points.length < 3) return 0
  const loop = isLoop(points)
  const plane = localPlane([...points])
  const xy: Array<[number, number]> = []
  for (const p of points) {
    const q = plane.toXY(p)
    const last = xy[xy.length - 1]
    // A double tap leaves two points on one spot: it is not a bend.
    if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) > 0.3) xy.push([q[0], q[1]])
  }
  if (loop && xy.length > 2 && Math.hypot(xy[0][0] - xy[xy.length - 1][0], xy[0][1] - xy[xy.length - 1][1]) <= 0.3) xy.pop()
  const n = xy.length
  if (n < 3) return 0
  const bend = (a: [number, number], b: [number, number], c: [number, number]) => {
    const t = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0])
    return Math.abs(Math.atan2(Math.sin(t), Math.cos(t))) * (180 / Math.PI)
  }
  let corners = 0
  for (let i = loop ? 0 : 1; i < (loop ? n : n - 1); i++) {
    if (bend(xy[(i + n - 1) % n], xy[i], xy[(i + 1) % n]) >= CORNER_DEGREES - 0.5) corners++
  }
  return corners
}

export type Side = { feet: number; a: LatLngPoint; b: LatLngPoint }

/** The longest map segment of a path: where a label about it sits. */
function longestSegment(points: readonly LatLngPoint[]): { a: LatLngPoint; b: LatLngPoint } {
  let best = { a: points[0], b: points[1] ?? points[0] }
  let length = 0
  for (let i = 1; i < points.length; i++) {
    const d = pathLengthFeet([points[i - 1], points[i]])
    if (d > length) {
      length = d
      best = { a: points[i - 1], b: points[i] }
    }
  }
  return best
}

/** The straight pieces of a run, split at its corners (the same bends `runCorners` counts), each with its whole feet. */
export function straightSides(points: readonly LatLngPoint[]): Side[] {
  if (points.length < 2) return []
  const loop = isLoop(points)
  let ring = loop ? points.slice(0, -1) : [...points]
  const bendsAt = (i: number) => runCorners([ring[(i + ring.length - 1) % ring.length], ring[i], ring[(i + 1) % ring.length]]) > 0
  if (loop) {
    // Start a closed loop at a corner, so the side across the join is one side.
    const first = ring.findIndex((_, i) => bendsAt(i))
    if (first > 0) ring = [...ring.slice(first), ...ring.slice(0, first)]
    ring = [...ring, ring[0]]
  }
  const sides: Array<Side & { raw: number }> = []
  let from = 0
  for (let i = 1; i < ring.length; i++) {
    if (i < ring.length - 1 && runCorners([ring[i - 1], ring[i], ring[i + 1]]) === 0) continue
    const piece = ring.slice(from, i + 1)
    const raw = pathLengthFeet(piece)
    sides.push({ raw, feet: Math.floor(raw), ...longestSegment(piece) })
    from = i
  }
  // Whole feet that add up to the run's own number: the feet left over go to the sides cut the most.
  let over = runFeet(points) - sides.reduce((a, s) => a + s.feet, 0)
  for (const s of [...sides].sort((x, y) => y.raw - y.feet - (x.raw - x.feet))) if (over-- > 0) s.feet++
  return sides.filter((s) => s.feet > 0).map(({ feet, a, b }) => ({ feet, a, b }))
}

/** "1 · 95 ft": the label beside a run, on the map, in the list and on the crew's photo. */
export const runLabel = (n: number, r: Pick<GutterRun, 'feet'>): string => `${n} · ${r.feet.toLocaleString('en-US')} ft`

export const autoDownspouts = (feet: number, spacingFt: number): number => (feet > 0 ? Math.max(1, Math.ceil(feet / spacingFt)) : 0)

export function gutterTotals(runs: readonly GutterRun[], cornersSet: number | null): GutterTotals {
  const cornersCounted = runs.reduce((a, r) => a + (r.typed ? 0 : runCorners(r.points)), 0)
  return {
    feet: runs.reduce((a, r) => a + r.feet, 0),
    corners: cornersSet ?? cornersCounted,
    cornersCounted,
    cornersSet,
    downspouts: runs.reduce((a, r) => a + r.downspouts, 0),
    runs: runs.length,
    typedRuns: runs.filter((r) => r.typed).length,
  }
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/
const wholeIn = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max

/** A browser's runs → clean runs measured here, or the first plain-words problem. Its feet are ignored for drawn runs. */
export function parseGutterInput(runsInput: unknown, cornersInput: unknown, spacingFt: number): { runs: GutterRun[]; totals: GutterTotals } | { error: string } {
  if (!Array.isArray(runsInput) || runsInput.length === 0) return { error: 'Add a run first' }
  if (runsInput.length > GUTTER_LIMITS.maxRuns) return { error: `Too many runs (most is ${GUTTER_LIMITS.maxRuns})` }
  const out: GutterRun[] = []
  const seen = new Set<string>()
  for (let i = 0; i < runsInput.length; i++) {
    const raw = asObject(runsInput[i])
    const label = `Run ${i + 1}`
    const typed = raw.typed === true
    const points: LatLngPoint[] = []
    let feet: number
    if (typed) {
      if (!wholeIn(raw.feet, 1, GUTTER_LIMITS.maxTypedFeet)) return { error: `${label}: type a length from 1 to ${GUTTER_LIMITS.maxTypedFeet} feet` }
      feet = raw.feet
    } else {
      if (!Array.isArray(raw.points) || raw.points.length < 2) return { error: `${label}: needs at least 2 points` }
      if (raw.points.length > GUTTER_LIMITS.maxPoints) return { error: `${label}: too many points` }
      for (const p of raw.points) {
        const { lat, lng } = asObject(p)
        if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
          return { error: `${label}: a point is not a map location` }
        }
        points.push({ lat: Math.round(lat * 1e7) / 1e7, lng: Math.round(lng * 1e7) / 1e7 })
      }
      feet = runFeet(points)
      if (feet < 1 || feet > GUTTER_LIMITS.maxTypedFeet) return { error: `${label}: the length is not right, draw it again` }
    }
    const downspoutsSet = raw.downspoutsSet === true
    if (downspoutsSet && !wholeIn(raw.downspouts, 0, GUTTER_LIMITS.maxDownspouts)) return { error: `${label}: downspouts must be 0 to ${GUTTER_LIMITS.maxDownspouts}` }
    const note = typeof raw.note === 'string' ? raw.note.trim() : ''
    if (note.length > GUTTER_LIMITS.maxNote) return { error: `${label}: the note is too long` }
    const id = typeof raw.id === 'string' && ID_PATTERN.test(raw.id) && !seen.has(raw.id) ? raw.id : `g${i + 1}`
    seen.add(id)
    out.push({ id, type: GUTTER_SHAPE_TYPE, points, typed, feet, downspouts: downspoutsSet ? (raw.downspouts as number) : autoDownspouts(feet, spacingFt), downspoutsSet, note: note || null })
  }
  if (cornersInput !== null && cornersInput !== undefined && !wholeIn(cornersInput, 0, GUTTER_LIMITS.maxCorners)) return { error: 'Corners must be a whole number' }
  return { runs: out, totals: gutterTotals(out, (cornersInput as number | null | undefined) ?? null) }
}

// ---- one saved measurement, as the screens read it ----
export type GutterMeasurement = { id: string; savedAt: string; runs: GutterRun[]; totals: GutterTotals }

/** A saved row → a gutter measurement, or null when it is not one. */
export function gutterFromRow(row: { id: string; created_at: string; shapes: unknown; totals: unknown }): GutterMeasurement | null {
  const totals = asObject(asObject(row.totals).gutter) as Partial<GutterTotals>
  if (typeof totals.feet !== 'number' || !Array.isArray(row.shapes)) return null
  const runs = (row.shapes as GutterRun[]).filter((s) => s?.type === GUTTER_SHAPE_TYPE)
  return { id: row.id, savedAt: row.created_at, runs, totals: totals as GutterTotals }
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** "159 ft, 4 corners, 4 downspouts" — the one wording of the totals. */
export const gutterSummary = (t: Pick<GutterTotals, 'feet' | 'corners' | 'downspouts'>): string =>
  `${t.feet.toLocaleString('en-US')} ft, ${plural(t.corners, 'corner')}, ${plural(t.downspouts, 'downspout')}`

export const runSummary = (r: Pick<GutterRun, 'feet' | 'downspouts' | 'typed'>): string =>
  `${r.feet.toLocaleString('en-US')} ft${r.typed ? ' (typed)' : ''}, ${plural(r.downspouts, 'downspout')}`
