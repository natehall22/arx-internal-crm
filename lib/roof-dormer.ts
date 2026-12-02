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
export const DORMER_ON_OUTLINE_M = 0.5
/** An edge whose angle to the downslope direction is under this runs "up the slope" (a cheek wall). (Valleys are found by topology, not by angle: a steep dormer on a low main roof has valleys well inside this.) */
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

export type EdgeRole = 'side' | 'front' | 'back'

/** Where a footprint edge sits relative to the main face's downslope direction `down`: along it (a cheek wall), the down-slope end, or the up-slope end. `c` is the footprint's centre. */
export function edgeRole(a: V, b: V, c: V, down: V): EdgeRole {
  const l = len(sub(b, a)) || 1e-9
  const eu = { x: (b.x - a.x) / l, y: (b.y - a.y) / l }
  if (Math.abs(dot(eu, down)) >= Math.cos((DORMER_SIDE_MAX_DEG * Math.PI) / 180)) return 'side'
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  let n = { x: -eu.y, y: eu.x }
  if (dot(n, sub(mid, c)) < 0) n = { x: -n.x, y: -n.y } // outward from the footprint
  return dot(n, down) > 0 ? 'front' : 'back'
}

/** Downslope unit vector: the face's own drain direction, else from the face's centre toward the dormer. */
function downslope(parentRing: V[], footRings: V[][], facing: number | null): V {
  if (facing != null && Number.isFinite(facing)) return bearingVec(facing)
  const pc = parentRing.reduce((s, p) => ({ x: s.x + p.x / parentRing.length, y: s.y + p.y / parentRing.length }), { x: 0, y: 0 })
  const all2 = footRings.flat()
  const fc = all2.reduce((s, p) => ({ x: s.x + p.x / all2.length, y: s.y + p.y / all2.length }), { x: 0, y: 0 })
  const d = sub(fc, pc)
  return len(d) > 1e-6 ? { x: d.x / len(d), y: d.y / len(d) } : { x: 0, y: -1 }
}

export type FootprintEdgeRole = EdgeRole | 'valley'

/**
 * Where the two faces of a gable dormer meet at the BACK of the footprint: the up-slope end of the edge the two faces share
 * (the dormer ridge). Every footprint edge that ends there is a valley, whatever its plan angle (a steep dormer on a low main
 * roof has valleys that run almost along the slope). Null for a dormer with fewer than two faces or no shared edge.
 */
export function ridgeBackPoint(faceRings: readonly (readonly V[])[], down: V): V | null {
  const near = (p: V, q: V) => len(sub(p, q)) < 0.05
  let best: V | null = null
  for (let i = 0; i < faceRings.length; i++) {
    for (let j = i + 1; j < faceRings.length; j++) {
      const A = faceRings[i], B = faceRings[j]
      for (let k = 0; k < A.length; k++) {
        const a = A[k], b = A[(k + 1) % A.length]
        for (let m = 0; m < B.length; m++) {
          const c = B[m], d = B[(m + 1) % B.length]
          if (!((near(a, c) && near(b, d)) || (near(a, d) && near(b, c)))) continue
          const back = dot(a, down) <= dot(b, down) ? a : b
          if (!best || dot(back, down) < dot(best, down)) best = back
        }
      }
    }
  }
  return best
}

/** Topology first (valley = ends at the ridge's back point), then the plain side / front / back rule. */
export function footprintEdgeRole(a: V, b: V, c: V, down: V, backPoints: readonly V[]): FootprintEdgeRole {
  if (backPoints.some((r) => len(sub(a, r)) < 0.15 || len(sub(b, r)) < 0.15)) return 'valley'
  return edgeRole(a, b, c, down)
}

export type DormerMeeting = { type: DormerLineType; a: LatLngPoint; b: LatLngPoint }
export type MeetingGroup = { rings: readonly (readonly LatLngPoint[])[]; kind: DormerKind }

/**
 * The lines where the dormers of one host face meet it. `facing` is the compass azimuth the face drains toward
 * (null: the direction from the face's centre to the dormers is used). All dormers on the face are united first, so an
 * edge hidden under another dormer, or lying on top of its edge, makes ONE line, not two. An edge's kind (gable valley
 * vs shed headwall) comes from the dormer whose outline it lies on.
 */
export function dormerMeetingLines(
  parentPoints: readonly LatLngPoint[],
  groups: readonly MeetingGroup[],
  facing: number | null
): DormerMeeting[] {
  const all = [...parentPoints, ...groups.flatMap((g) => g.rings.flat())]
  if (parentPoints.length < 3 || groups.every((g) => g.rings.length === 0)) return []
  const plane = localPlane(all)
  const parent = plane.poly(parentPoints)
  const foot = plane.union(groups.flatMap((g) => g.rings.map((r) => plane.poly(r))))
  const parentRing = parent[0].map(xy)
  const rings = outerRings(foot)
  if (rings.length === 0) return []
  const groupRings = groups.map((g) => ({ kind: g.kind, rings: g.rings.map((r) => plane.poly(r)[0].map(xy)) }))
  const backPointsOf = (down: V): V[] =>
    groupRings.flatMap((g) => (g.kind === 'gable' ? [ridgeBackPoint(g.rings, down)] : [])).filter((x): x is V => x != null)
  const kindAt = (mid: V): DormerKind => {
    let best: DormerKind = groups[0].kind, bd = Infinity
    for (const g of groupRings) for (const r of g.rings) { const d = distToRing(mid, r); if (d < bd) { bd = d; best = g.kind } }
    return best
  }

  const down = downslope(parentRing, rings, facing)
  const backPts = backPointsOf(down)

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
        const role = footprintEdgeRole(a, b, c, down, backPts)
        const type: DormerLineType =
          role === 'valley' ? 'valley' : role === 'side' ? 'step_flashing' : role === 'front' ? 'wall_flashing' : kindAt(mid) === 'gable' ? 'valley' : 'wall_flashing'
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

/** Share (0..1) of the dormer's footprint that lies on the given roof faces. Under ~0.9 the dormer was probably drawn off its face. */
export function dormerCoverage(hostRings: readonly (readonly LatLngPoint[])[], faceRings: readonly (readonly LatLngPoint[])[]): number {
  if (faceRings.length === 0) return 1
  const plane = localPlane([...hostRings.flat(), ...faceRings.flat()])
  const foot = plane.union(faceRings.map((r) => plane.poly(r)))
  const total = regionsAreaSqft(plane.back(foot))
  if (total <= 0) return 1
  if (hostRings.length === 0) return 0
  const hosts = plane.union(hostRings.map((r) => plane.poly(r)))
  return Math.min(1, regionsAreaSqft(plane.back(plane.intersection(hosts, foot))) / total)
}
export const DORMER_MIN_COVERAGE = 0.9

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
  const hostIds = new Set(facets.filter((f) => !f.dormer_id).map((f) => f.id))
  // a dormer whose main face was deleted goes back to being an ordinary section
  const orphan = new Set(groups.filter((g) => !hostIds.has(g.parentId)).map((g) => g.id))
  const live = groups.filter((g) => !orphan.has(g.id))
  const ringsOf = (g: Group<F>) => g.faces.map((x) => x.points)

  let changed = false
  const hostsOfGroup = new Map<string, F[]>()
  const nextFacets = facets.map((f): F => {
    if (f.dormer_id) {
      if (!orphan.has(f.dormer_id)) return f
      changed = true
      const { dormer_id: _d, dormer_kind: _k, parent_facet_id: _p, ...rest } = f as F & Record<string, unknown>
      void _d; void _k; void _p
      return rest as unknown as F
    }
    const hadCut = Array.isArray(f.cut_regions) && f.cut_regions.length > 0
    // the dormer is cut from whichever face it really sits on, not only the face it was started from
    const gs = live.filter((g) => cutFace(f.points, ringsOf(g)).holes.length > 0)
    for (const g of gs) hostsOfGroup.set(g.id, [...(hostsOfGroup.get(g.id) ?? []), f])
    if (gs.length === 0 && !hadCut) return f
    if (gs.length === 0) {
      // its dormers are gone: back to the drawn outline's own area
      const flat = Math.max(0, Math.round(polygonAreaSqft(f.points)))
      changed = true
      const { cut_regions: _c, gross_flat_area_sqft: _g, ...rest } = f as F & { cut_regions?: unknown; gross_flat_area_sqft?: unknown }
      void _c; void _g
      return { ...(rest as F), flat_area_sqft: flat, area_sqft: opts.sloped(flat, f) }
    }
    const { holes, netSqft, grossSqft } = cutFace(f.points, gs.flatMap(ringsOf))
    const flat = Math.max(0, Math.round(netSqft))
    const area = opts.sloped(flat, f)
    const gross = Math.round(grossSqft)
    if (f.flat_area_sqft === flat && f.area_sqft === area && f.gross_flat_area_sqft === gross && JSON.stringify(f.cut_regions ?? null) === JSON.stringify(holes)) {
      return f
    }
    changed = true
    return { ...f, flat_area_sqft: flat, area_sqft: area, gross_flat_area_sqft: gross, cut_regions: holes }
  })

  // generated lines: rebuilt from the dormers that exist, on every face they sit on; everything else kept as is
  const kept = lines.filter((l) => !l.dormer_id)
  const generated: L[] = []
  const hostFacetIds = new Set<string>()
  hostsOfGroup.forEach((hs) => hs.forEach((h) => hostFacetIds.add(h.id)))
  for (const hostId of Array.from(hostFacetIds)) {
    const h = nextFacets.find((f) => f.id === hostId)!
    const gs = live.filter((g) => (hostsOfGroup.get(g.id) ?? []).some((x) => x.id === hostId))
    // lines are credited to the first dormer on the face (they are rebuilt together)
    const owner = gs[0].id
    dormerMeetingLines(h.points, gs.map((g) => ({ rings: ringsOf(g), kind: g.kind })), opts.facingOf(h)).forEach((m, k) => {
      generated.push({
        id: `dormer-${owner}-${h.id}-${k}`,
        type: m.type,
        points: [m.a, m.b],
        length_ft: Math.round(distanceMeters(m.a, m.b) * FT_PER_M),
        label: opts.labels[m.type],
        origin: 'manual_draw',
        dormer_id: owner,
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
 * Edges of a dormer face that the classifier would double count or mislabel where the footprint meets the main face:
 * the up-slope end (valleys / headwall: the meeting lines own those), anything lying on the main face's own outline,
 * and anything hidden under another dormer. The down-slope end (eave) and the cheek sides (rake) stay: they are real
 * drip edge / starter. The old cut-around-it way counted none of those (the notch made them shared boundary edges). An edge of a dormer face beyond the main face (an
 * overhang) and every edge between two dormer faces (ridge, hip) stay. No dormer = the same object back.
 */
export function dropDormerBoundaryEdges<R extends ClassificationLike>(
  result: R,
  facets: readonly (Pick<DormerFacetBase, 'id' | 'points' | 'dormer_id' | 'parent_facet_id' | 'dormer_kind'> & { facing_azimuth_degrees?: number | null })[],
  facingOf: (f: any) => number | null = (f) => (typeof f.facing_azimuth_degrees === 'number' ? f.facing_azimuth_degrees : null)
): R {
  const dormerFaces = facets.filter((f) => f.dormer_id && f.parent_facet_id && facets.some((p) => p.id === f.parent_facet_id))
  if (dormerFaces.length === 0) return result
  const faceById = new Map(dormerFaces.map((f) => [f.id, f]))
  const hosts = facets.filter((f) => !f.dormer_id)
  const isGable = (f: { dormer_kind?: DormerKind | null }) => f.dormer_kind !== 'shed'
  let touched = false
  const out: typeof result.classifiedEdges = []
  for (const e of result.classifiedEdges) {
    const face = faceById.get(e.facetIdA)
    // The seam between the two faces of one gable dormer is its ridge, whatever the faces' guessed drain directions made of it.
    if (e.facetIdB != null) {
      const fb = faceById.get(e.facetIdB)
      if (face && fb && face.dormer_id === fb.dormer_id && isGable(face) && e.type !== 'ridge') {
        out.push({ ...e, type: 'ridge' })
        touched = true
      } else out.push(e)
      continue
    }
    if (!face || !e.p1 || !e.p2) { out.push(e); continue }
    const sibs = dormerFaces.filter((f) => f.dormer_id === face.dormer_id)
    const others = dormerFaces.filter((f) => f.dormer_id !== face.dormer_id)
    const plane = localPlane([...hosts.flatMap((h) => h.points), ...dormerFaces.flatMap((f) => f.points)])
    const mid = xy(plane.toXY({ lat: (e.p1.lat + e.p2.lat) / 2, lng: (e.p1.lng + e.p2.lng) / 2 }))
    // hidden under another dormer: that dormer owns this edge
    const hidden = others.some((o) => {
      const r = o.points.map((p) => xy(plane.toXY(p)))
      return pointInRing(mid, r) && distToRing(mid, r) > DORMER_ON_OUTLINE_M
    })
    if (hidden) { touched = true; continue }
    // which roof face does it meet: any of them, not only the one the dormer was started from
    const hostRings = hosts.map((h) => ({ h, ring: h.points.map((p) => xy(plane.toXY(p))) }))
    const interior = hostRings.find(({ ring }) => pointInRing(mid, ring) && distToRing(mid, ring) > DORMER_ON_OUTLINE_M)
    const onOutline = !interior && hostRings.some(({ ring }) => distToRing(mid, ring) <= DORMER_ON_OUTLINE_M)
    if (!interior && !onOutline) { out.push(e); continue } // an overhang beyond the roof: stays
    // lying on the roof's own outline (a dormer touching the eave): that face already counts the edge
    if (onOutline) { touched = true; continue }
    const foot = plane.union(sibs.map((f) => plane.poly(f.points)))
    const rings = outerRings(foot)
    if (rings.length === 0) { out.push(e); continue }
    const ring = rings.reduce((b, r) => (distToRing(mid, r) < distToRing(mid, b) ? r : b), rings[0])
    const c = ring.reduce((sum, p) => ({ x: sum.x + p.x / ring.length, y: sum.y + p.y / ring.length }), { x: 0, y: 0 })
    const down = downslope(interior!.ring, rings, facingOf(interior!.h))
    const back = isGable(face) ? ridgeBackPoint(sibs.map((f) => f.points.map((p) => xy(plane.toXY(p)))), down) : null
    const role = footprintEdgeRole(xy(plane.toXY(e.p1)), xy(plane.toXY(e.p2)), c, down, back ? [back] : [])
    // up-slope end: the meeting lines own it (valley / headwall)
    if (role === 'valley' || role === 'back') { touched = true; continue }
    // Down-slope end and cheeks are real roof edges (drip edge, starter). By topology, not by guessed drain direction:
    // a gable dormer drains sideways, so its cheeks are eaves and its front is a rake; a shed dormer is the other way round.
    const type = isGable(face) ? (role === 'side' ? 'eave' : 'rake') : role === 'front' ? 'eave' : 'rake'
    if (type !== e.type) { out.push({ ...e, type }); touched = true } else out.push(e)
  }
  if (!touched) return result
  const sum = (types: string[]) => out.filter((e) => types.includes(e.type)).reduce((s, e) => s + e.lengthFt, 0)
  return {
    ...result,
    classifiedEdges: out,
    ridges_lf: Math.round(sum(['ridge'])),
    hips_lf: Math.round(sum(['hip'])),
    valleys_lf: Math.round(sum(['valley'])),
    eaves_lf: Math.round(sum(['eave'])),
    rakes_lf: Math.round(sum(['rake'])),
    unclassified_shared_lf: Math.round(sum(['unknown'])),
  } as R
}
