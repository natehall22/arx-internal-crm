/**
 * "Add dormer" for the manual roof measure (Nathan, 2026-12). The rep draws the main face straight across (no awkward
 * cutting around the dormer), taps Add dormer and draws the dormer's own roof faces. This module then does the rest:
 *
 *  1. CUT. The dormer's plan footprint (union of its faces) is taken out of the main face: the main face keeps its
 *     drawn outline for editing, but its measured area is outline minus footprint (cookie-cutter on the neutral
 *     `lib/polygon-region.ts`, the same union / difference + spherical area the Measure yard tool uses). Each dormer
 *     face is an ordinary section with its own pitch.
 *  2. MEETING LINES. Where the footprint meets the main face (not where it lies on the main outline, i.e. a dormer
 *     touching the eave) lines are generated, relative to the main face's downslope direction:
 *       - sides (run up/down the slope)           -> step flashing
 *       - front (down-slope end)                  -> wall flashing (apron)
 *       - back  (up-slope end), GABLE dormer      -> valley (the two dormer roofs meet the main roof here)
 *       - back  (up-slope end), SHED dormer       -> wall flashing (headwall)
 *     They are normal linear features (marked `dormer_id`), so they feed the existing totals and the materials order.
 *  3. The 2D edge classifier would call the dormer / main boundary a hip or an eave. `dropDormerBoundaryEdges` removes
 *     those edges from its result so nothing is counted twice; dormer ridges / hips between dormer faces stay.
 *
 * Strictly additive: facets without `dormer_id` / `cut_regions` are returned untouched (same objects), so every saved
 * measurement and the old "cut around it" way measure exactly as before. Pure, client-safe.
 */
import {
  distanceMeters,
  localPlane,
  polygonAreaSqft,
  regionsAreaSqft,
  type LatLngPoint,
  type Multi,
  type Pair,
} from './polygon-region'

export type DormerKind = 'gable' | 'shed'
export const DORMER_KIND_LABELS: Record<DormerKind, string> = { gable: 'Gable dormer', shed: 'Shed dormer' }
export type DormerLineType = 'valley' | 'step_flashing' | 'wall_flashing'

/** A line closer than this (m) to an outline counts as lying on it. */
export const DORMER_ON_OUTLINE_M = 0.3
/** An edge whose angle to the downslope direction is under this runs "up the slope" (a side). */
export const DORMER_SIDE_MAX_DEG = 45
/** Pieces of a footprint edge shorter than this (m) make no line. */
export const DORMER_MIN_LINE_M = 0.3

const FT_PER_M = 3.280839895013123

export interface DormerFacetBase {
  id: string
  points: LatLngPoint[]
  flat_area_sqft: number
  area_sqft: number
  dormer_id?: string | null
  dormer_kind?: DormerKind | null
  parent_facet_id?: string | null
  /** Rings (lat/lng) of the dormer footprint that lie inside this face: the shaded hole. Absent on every older save. */
  cut_regions?: LatLngPoint[][] | null
  /** The drawn outline's own area, kept when `flat_area_sqft` holds the net (after the cut). */
  gross_flat_area_sqft?: number | null
}

export interface DormerLine {
  id: string
  type: string
  points: LatLngPoint[]
  length_ft: number
  label?: string
  origin?: 'ai_draft' | 'manual_draw'
  dormer_id?: string | null
}

export type DormerOptions<F> = {
  /** Sloped (roof surface) area for a flat area: the page's own `slopedAreaSqft` rule. */
  sloped: (flatSqft: number, facet: F) => number
  /** Compass azimuth (deg) the main face drains toward, or null. */
  facingOf: (facet: F) => number | null
  labels: Record<DormerLineType, string>
}

export const isDormerFace = (f: { dormer_id?: string | null }): boolean => !!f.dormer_id

/** True when any facet takes part in the dormer feature (otherwise nothing here does anything). */
export const hasDormers = (facets: readonly { dormer_id?: string | null; cut_regions?: unknown }[]): boolean =>
  facets.some((f) => !!f.dormer_id || (Array.isArray(f.cut_regions) && f.cut_regions.length > 0))

type Group<F> = { id: string; kind: DormerKind; parentId: string; faces: F[] }

export function dormerGroups<F extends DormerFacetBase>(facets: readonly F[]): Group<F>[] {
  const map = new Map<string, Group<F>>()
  for (const f of facets) {
    if (!f.dormer_id || !f.parent_facet_id) continue
    const g = map.get(f.dormer_id) ?? { id: f.dormer_id, kind: f.dormer_kind === 'shed' ? 'shed' : 'gable', parentId: f.parent_facet_id, faces: [] }
    g.faces.push(f)
    map.set(f.dormer_id, g)
  }
  return Array.from(map.values())
}

// ---- small plane geometry (metres) ----
type V = { x: number; y: number }
const sub = (a: V, b: V): V => ({ x: a.x - b.x, y: a.y - b.y })
const len = (a: V) => Math.hypot(a.x, a.y)
const dot = (a: V, b: V) => a.x * b.x + a.y * b.y
const xy = (p: Pair): V => ({ x: p[0], y: p[1] })

function pointInRing(p: V, ring: V[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

function distToSegment(p: V, a: V, b: V): number {
  const d = sub(b, a)
  const l2 = dot(d, d)
  const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), d) / l2))
  return len(sub(p, { x: a.x + t * d.x, y: a.y + t * d.y }))
}

const distToRing = (p: V, ring: V[]): number => {
  let best = Infinity
  for (let i = 0; i < ring.length; i++) best = Math.min(best, distToSegment(p, ring[i], ring[(i + 1) % ring.length]))
  return best
}

/** Parameters (0..1) where segment a→b crosses the ring's edges. */
function crossingParams(a: V, b: V, ring: V[]): number[] {
  const out: number[] = []
  const r = sub(b, a)
  for (let i = 0; i < ring.length; i++) {
    const c = ring[i], d = ring[(i + 1) % ring.length]
    const s = sub(d, c)
    const den = r.x * s.y - r.y * s.x
    if (Math.abs(den) < 1e-12) continue
    const ac = sub(c, a)
    const t = (ac.x * s.y - ac.y * s.x) / den
    const u = (ac.x * r.y - ac.y * r.x) / den
    if (t > 1e-9 && t < 1 - 1e-9 && u >= 0 && u <= 1) out.push(t)
  }
  return out
}

const bearingVec = (azDeg: number): V => ({ x: Math.sin((azDeg * Math.PI) / 180), y: Math.cos((azDeg * Math.PI) / 180) })

/** The outer ring of every polygon of a union, as plane vectors. */
const outerRings = (m: Multi): V[][] => m.map((poly) => poly[0].slice(0, -1).map(xy))

export type DormerMeeting = { type: DormerLineType; a: LatLngPoint; b: LatLngPoint }

/**
 * The lines where one dormer meets its main face. `facing` is the compass azimuth the main face drains toward
 * (null: taken from the main face's own shape: away from the middle of the dormer's side of it is unknowable, so the
 * direction from the face's centre to the dormer is used).
 */
export function dormerMeetingLines(
  parentPoints: readonly LatLngPoint[],
  faceRings: readonly (readonly LatLngPoint[])[],
  kind: DormerKind,
  facing: number | null
): DormerMeeting[] {
  const all = [...parentPoints, ...faceRings.flat()]
  if (parentPoints.length < 3 || faceRings.length === 0) return []
  const plane = localPlane(all)
  const parent = plane.poly(parentPoints)
  const foot = plane.union(faceRings.map((r) => plane.poly(r)))
  const parentRing = parent[0].map(xy)
  const rings = outerRings(foot)
  if (rings.length === 0) return []

  // downslope direction
  let down: V
  if (facing != null && Number.isFinite(facing)) down = bearingVec(facing)
  else {
    const pc = parentRing.reduce((s, p) => ({ x: s.x + p.x / parentRing.length, y: s.y + p.y / parentRing.length }), { x: 0, y: 0 })
    const all2 = rings.flat()
    const fc = all2.reduce((s, p) => ({ x: s.x + p.x / all2.length, y: s.y + p.y / all2.length }), { x: 0, y: 0 })
    const d = sub(fc, pc)
    down = len(d) > 1e-6 ? { x: d.x / len(d), y: d.y / len(d) } : { x: 0, y: -1 }
  }

  const out: DormerMeeting[] = []
  for (const ring of rings) {
    const c = ring.reduce((s, p) => ({ x: s.x + p.x / ring.length, y: s.y + p.y / ring.length }), { x: 0, y: 0 })
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      const l = len(sub(b, a))
      if (l < DORMER_MIN_LINE_M) continue
      const ts = [0, ...crossingParams(a, b, parentRing).sort((p, q) => p - q), 1]
      for (let k = 0; k + 1 < ts.length; k++) {
        const pa = { x: a.x + (b.x - a.x) * ts[k], y: a.y + (b.y - a.y) * ts[k] }
        const pb = { x: a.x + (b.x - a.x) * ts[k + 1], y: a.y + (b.y - a.y) * ts[k + 1] }
        if (len(sub(pb, pa)) < DORMER_MIN_LINE_M) continue
        const mid = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }
        // only the part that really crosses the main face; a piece lying on its outline (touching the eave) or outside it makes no line
        if (!pointInRing(mid, parentRing) || distToRing(mid, parentRing) <= DORMER_ON_OUTLINE_M) continue
        const e = sub(b, a)
        const eu = { x: e.x / l, y: e.y / l }
        const along = Math.abs(dot(eu, down))
        let type: DormerLineType
        if (along >= Math.cos((DORMER_SIDE_MAX_DEG * Math.PI) / 180)) type = 'step_flashing'
        else {
          let n = { x: -eu.y, y: eu.x }
          if (dot(n, sub(mid, c)) < 0) n = { x: -n.x, y: -n.y } // outward from the footprint
          const front = dot(n, down) > 0
          type = front ? 'wall_flashing' : kind === 'gable' ? 'valley' : 'wall_flashing'
        }
        out.push({ type, a: plane.toLatLng([pa.x, pa.y]), b: plane.toLatLng([pb.x, pb.y]) })
      }
    }
  }
  return out
}

/** The part of a face's outline that the dormer footprint covers: rings for the shaded hole, and the net area. */
export function cutFace(
  parentPoints: readonly LatLngPoint[],
  faceRings: readonly (readonly LatLngPoint[])[]
): { holes: LatLngPoint[][]; netSqft: number; grossSqft: number } {
  const grossSqft = polygonAreaSqft(parentPoints)
  if (parentPoints.length < 3 || faceRings.length === 0) return { holes: [], netSqft: grossSqft, grossSqft }
  const plane = localPlane([...parentPoints, ...faceRings.flat()])
  const parent = plane.union([plane.poly(parentPoints)])
  const foot = plane.union(faceRings.map((r) => plane.poly(r)))
  const covered = plane.intersection(parent, foot)
  const net = plane.difference(parent, foot)
  const holes = plane.back(covered).map((region) => region[0])
  return { holes, netSqft: regionsAreaSqft(plane.back(net)), grossSqft }
}

const sameRing = (a: readonly LatLngPoint[] | null | undefined, b: readonly LatLngPoint[] | null | undefined) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/**
 * Bring every face that has dormers up to date: net area, the shaded hole, and the generated meeting lines. Idempotent:
 * run on its own output it returns `changed: false`. With no dormer anywhere it returns the inputs untouched.
 */
export function reconcileDormers<F extends DormerFacetBase, L extends DormerLine>(
  facets: readonly F[],
  lines: readonly L[],
  opts: DormerOptions<F>
): { facets: F[]; lines: L[]; changed: boolean } {
  const hadGeneratedLines = lines.some((l) => !!l.dormer_id)
  if (!hasDormers(facets) && !hadGeneratedLines) return { facets: facets as F[], lines: lines as L[], changed: false }

  const groups = dormerGroups(facets)
  const byParent = new Map<string, Group<F>[]>()
  for (const g of groups) {
    // a dormer whose main face was deleted is left alone as an ordinary section
    if (!facets.some((f) => f.id === g.parentId)) continue
    byParent.set(g.parentId, [...(byParent.get(g.parentId) ?? []), g])
  }

  let changed = false
  const nextFacets = facets.map((f): F => {
    const gs = byParent.get(f.id)
    const hadCut = Array.isArray(f.cut_regions) && f.cut_regions.length > 0
    if (!gs && !hadCut) return f
    if (!gs) {
      // its dormers are gone: back to the drawn outline's own area
      const flat = Math.max(0, Math.round(polygonAreaSqft(f.points)))
      changed = true
      const { cut_regions: _c, gross_flat_area_sqft: _g, ...rest } = f as F & { cut_regions?: unknown; gross_flat_area_sqft?: unknown }
      void _c; void _g
      return { ...(rest as F), flat_area_sqft: flat, area_sqft: opts.sloped(flat, f) }
    }
    const rings = gs.flatMap((g) => g.faces.map((x) => x.points))
    const { holes, netSqft, grossSqft } = cutFace(f.points, rings)
    const flat = Math.max(0, Math.round(netSqft))
    const area = opts.sloped(flat, f)
    const gross = Math.round(grossSqft)
    if (f.flat_area_sqft === flat && f.area_sqft === area && f.gross_flat_area_sqft === gross && JSON.stringify(f.cut_regions ?? null) === JSON.stringify(holes)) {
      return f
    }
    changed = true
    return { ...f, flat_area_sqft: flat, area_sqft: area, gross_flat_area_sqft: gross, cut_regions: holes }
  })

  // generated lines: rebuilt from the dormers that exist, everything else kept as is
  const kept = lines.filter((l) => !l.dormer_id)
  const generated: L[] = []
  for (const g of groups) {
    const parent = nextFacets.find((f) => f.id === g.parentId)
    if (!parent) continue
    const meetings = dormerMeetingLines(parent.points, g.faces.map((x) => x.points), g.kind, opts.facingOf(parent))
    meetings.forEach((m, k) => {
      generated.push({
        id: `dormer-${g.id}-${k}`,
        type: m.type,
        points: [m.a, m.b],
        length_ft: Math.round(distanceMeters(m.a, m.b) * FT_PER_M),
        label: opts.labels[m.type],
        origin: 'manual_draw',
        dormer_id: g.id,
      } as L)
    })
  }
  const oldGenerated = lines.filter((l) => !!l.dormer_id)
  const sameLines =
    oldGenerated.length === generated.length &&
    oldGenerated.every((o, i) => o.id === generated[i].id && o.type === generated[i].type && o.length_ft === generated[i].length_ft && sameRing(o.points, generated[i].points))
  if (!sameLines) changed = true
  return { facets: changed ? nextFacets : (facets as F[]), lines: sameLines ? (lines as L[]) : [...kept, ...generated], changed }
}

// ---- the 2D edge classifier must not see the dormer boundary ----
type ClassifiedLike = { type: string; lengthFt: number; facetIdA: string; facetIdB: string | null; p1?: LatLngPoint; p2?: LatLngPoint }
type ClassificationLike = {
  ridges_lf: number
  hips_lf: number
  valleys_lf: number
  eaves_lf: number
  rakes_lf: number
  unclassified_shared_lf: number
  classifiedEdges: ClassifiedLike[]
}

/**
 * Drop the classifier edges that run along the dormer footprint where it meets the main face (or lies on its outline):
 * those are an unshared edge of a dormer face, which the classifier calls an eave / rake, or a "hip" against the main
 * face. Meeting lines come from `dormerMeetingLines` instead. An edge of a dormer face beyond the main face (an
 * overhang) and every edge between two dormer faces (ridge, hip) stay. No dormer = the same object back.
 */
export function dropDormerBoundaryEdges<R extends ClassificationLike>(
  result: R,
  facets: readonly Pick<DormerFacetBase, 'id' | 'points' | 'dormer_id' | 'parent_facet_id'>[]
): R {
  const dormerFaces = facets.filter((f) => f.dormer_id && f.parent_facet_id && facets.some((p) => p.id === f.parent_facet_id))
  if (dormerFaces.length === 0) return result
  const faceById = new Map(dormerFaces.map((f) => [f.id, f]))
  const parentOf = (f: { parent_facet_id?: string | null }) => facets.find((p) => p.id === f.parent_facet_id)!
  const kept = result.classifiedEdges.filter((e) => {
    const face = faceById.get(e.facetIdA)
    if (!face || e.facetIdB != null || !e.p1 || !e.p2) return true
    const parent = parentOf(face)
    const plane = localPlane([...parent.points, ...face.points])
    const mid = plane.toXY({ lat: (e.p1.lat + e.p2.lat) / 2, lng: (e.p1.lng + e.p2.lng) / 2 })
    const parentRing = parent.points.map((p) => xy(plane.toXY(p)))
    const m = xy(mid)
    const meets = pointInRing(m, parentRing) || distToRing(m, parentRing) <= DORMER_ON_OUTLINE_M
    return !meets
  })
  if (kept.length === result.classifiedEdges.length) return result
  const sum = (types: string[]) => kept.filter((e) => types.includes(e.type)).reduce((s, e) => s + e.lengthFt, 0)
  return {
    ...result,
    classifiedEdges: kept,
    ridges_lf: Math.round(sum(['ridge'])),
    hips_lf: Math.round(sum(['hip'])),
    valleys_lf: Math.round(sum(['valley'])),
    eaves_lf: Math.round(sum(['eave'])),
    rakes_lf: Math.round(sum(['rake'])),
    unclassified_shared_lf: Math.round(sum(['unknown'])),
  } as R
}
