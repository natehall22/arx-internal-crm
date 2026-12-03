/**
 * Roof planes and measurements from lidar BUILDING points — ARX's in-house answer to
 * paid aerial reports for complex roofs.
 *
 * Input: building-class points around one property, in local metres (x east, y north,
 * z up) with the pin at the origin. Pipeline:
 *   1. keep the building connected to the pin (1 m occupancy flood fill);
 *   2. RANSAC roof planes (local 3-point samples so one face = one plane);
 *   3. merge near-duplicate planes (overlapping flight lines stripe one face in two),
 *      reassign every point to its best plane;
 *   4. label a 0.5 m grid, close gaps, majority-smooth, fold slivers < 3 m² into neighbours;
 *   5. measure: sloped area per plane; every boundary between two planes is typed from 3D
 *      geometry — step (planes don't meet), convex fold → ridge (level) or hip (descends),
 *      concave fold → valley; exterior boundaries → eave or rake by the plane's downslope.
 *
 * Scored against carrier reports with scripts/lidar-roof-eval.ts (2026-09-26, 5 roofs):
 * squares within ~5% (Corriher 74.7 vs 74.02), ridge+hip cap ~14%, ridge ~12%.
 * Pure and deterministic: seeded RANSAC, run over several fixed seeds by measureRoofFromLidar.
 */

import { ringSelfIntersects, ringsCross } from './ring-geometry'
import { FOLD_BAND_M, polylineLength, refitPieces, ringArea, sharedOutlinesDetailed, splitIntoPieces, typeBoundaryFromPoints, type LP, type PlaneFit } from './roof-planes-v2'

export type LocalPoint = { x: number; y: number; z: number }
export type LidarPlane = {
  id: number
  /** z = a·x + b·y + c in local metres. */
  a: number
  b: number
  c: number
  pitchDegrees: number
  /** Compass bearing water runs toward. */
  drainAzimuthDegrees: number
  flatAreaM2: number
  slopedAreaM2: number
  /** This plane's own exterior edges: eave (level) and rake (true sloped length). */
  eaveM: number
  rakeM: number
  /** Outline in local metres (outer boundary, simplified), counter-clockwise. */
  outline: { x: number; y: number }[]
  /** v2 only: robust-refit quality (RMS m, inlier count, pitch standard error °). */
  fit?: PlaneFit
  /** v2 only: the RANSAC plane this section was split from (pieces of one plane share it). */
  originId?: number
}
export type LidarEdgeType = 'ridge' | 'hip' | 'valley' | 'step' | 'unknown'
export type LidarEdge = {
  type: LidarEdgeType
  lengthM: number
  planeA: number
  planeB: number
  /** Plan-view segments (local metres, house frame undone) — one per continuous run. */
  segments: { x1: number; y1: number; x2: number; y2: number }[]
  /** Only with opts.explain (the eval): why the line got its type. Never set for the app or the Instant Estimate. */
  why?: string
}
export type LidarRoofResult = {
  planes: LidarPlane[]
  edges: LidarEdge[]
  totals: {
    squares: number
    flatSqft: number
    ridgeLf: number
    hipLf: number
    valleyLf: number
    eaveLf: number
    /** True (sloped) rake length. Ridge/eave are level; hip/valley are already sloped. */
    rakeLf: number
    /** Plane boundaries that are height steps (upper roof over lower) — wall/step flashing candidates. */
    stepLf: number
    unknownLf: number
  }
  buildingPoints: number
  pointsPerM2: number
  /** Set by the v2 pipeline. Absent on v1 results. */
  version?: 'v2'
  /** v2 with outline straightening (ROOF_MEASURE_STRAIGHTEN_OUTLINES): section areas are outline areas, cap LF from fold lines. */
  straightened?: true
  /** v2 with line typing from how the planes meet (ROOF_MEASURE_LIDAR_LINE_TYPING). Areas are unchanged by it. */
  lineTyped?: true
}

const CELL = 0.5
/** v2 merge: pitches within ~1.5° and drain directions within 10° (v1: 6°, no drain check). */
const V2_MERGE_NORMAL_DEG = 1.5
const V2_MERGE_DRAIN_DEG = 10
const M2_TO_SQFT = 10.7639
const M_TO_FT = 3.28084
const NEIGHBOURS_4: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const NEIGHBOURS_8: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]
const key = (i: number, j: number) => `${i},${j}`
const unkey = (k: string) => k.split(',').map(Number) as [number, number]

type Coef = [number, number, number]

function fitPlane(pts: LocalPoint[]): Coef | null {
  let sxx = 0, sxy = 0, sx = 0, syy = 0, sy = 0, n = 0, sxz = 0, syz = 0, sz = 0
  for (const p of pts) {
    sxx += p.x * p.x; sxy += p.x * p.y; sx += p.x; syy += p.y * p.y; sy += p.y; n++
    sxz += p.x * p.z; syz += p.y * p.z; sz += p.z
  }
  const m = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]]
  const v = [sxz, syz, sz]
  const det = (A: number[][]) =>
    A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) -
    A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) +
    A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0])
  const d = det(m)
  if (Math.abs(d) < 1e-9) return null
  const col = (k: number) => m.map((row, r) => row.map((val, c) => (c === k ? v[r] : val)))
  return [det(col(0)) / d, det(col(1)) / d, det(col(2)) / d]
}

const residual = (c: Coef, p: LocalPoint) => Math.abs(p.z - (c[0] * p.x + c[1] * p.y + c[2])) / Math.sqrt(1 + c[0] ** 2 + c[1] ** 2)
const zAt = (c: { a: number; b: number; c: number }, x: number, y: number) => c.a * x + c.b * y + c.c

function majority(counts: Map<number, number>): [number, number] | undefined {
  let best: [number, number] | undefined
  for (const e of Array.from(counts.entries())) if (!best || e[1] > best[1]) best = e
  return best
}

/** The connected building under (or nearest) the origin. */
function buildingUnderPin(points: LocalPoint[]): { pts: LocalPoint[]; footprintCells: number } {
  const occ = new Map<string, LocalPoint[]>()
  for (const p of points) {
    const k = key(Math.floor(p.x), Math.floor(p.y))
    const list = occ.get(k)
    if (list) list.push(p); else occ.set(k, [p])
  }
  let seed: string | null = null
  let best = Infinity
  for (const k of Array.from(occ.keys())) {
    const [i, j] = unkey(k)
    const d = Math.hypot(i + 0.5, j + 0.5)
    if (d < best) { best = d; seed = k }
  }
  // Nothing within ~12 m of the pin: the house isn't in this (2016–17) survey.
  if (!seed || best > 12) return { pts: [], footprintCells: 0 }
  const comp = new Set<string>()
  const stack = [seed]
  while (stack.length) {
    const k = stack.pop()!
    if (comp.has(k) || !occ.has(k)) continue
    comp.add(k)
    const [i, j] = unkey(k)
    for (const [di, dj] of NEIGHBOURS_8) stack.push(key(i + di, j + dj))
  }
  return { pts: Array.from(comp).flatMap((k) => occ.get(k)!), footprintCells: comp.size }
}

export type NearbyStructure = { footprintSqft: number; gapFt: number }

/**
 * Other buildings in the point cloud besides the one under the pin, for a "detached structure?"
 * flag. Only footprints of ~300–1,100 sq ft count: smaller is a shed/playhouse (ignored on
 * purpose), larger is almost always the neighbour's house. Gap = nearest 1 m cell to the main
 * building. Advisory only — never added to squares (no parcel lines, so ownership is unknown).
 */
export function nearbyStructures(
  points: LocalPoint[],
  opts: { minFootprintM2?: number; maxFootprintM2?: number; maxGapM?: number; clipRadiusM?: number } = {}
): NearbyStructure[] {
  const minM2 = opts.minFootprintM2 ?? 28
  const maxM2 = opts.maxFootprintM2 ?? 100
  const maxGap = opts.maxGapM ?? 25
  // Points arrive clipped to a box/circle around the pin (building-points.ts, 35 m). A
  // neighbour's house cut off at that edge looks garage-sized — drop anything touching it.
  const clip = opts.clipRadiusM ?? 35
  const touchesClip = (i: number, j: number) => Math.max(Math.abs(i + 0.5), Math.abs(j + 0.5)) >= clip - 1.5
  const { pts: main } = buildingUnderPin(points)
  if (main.length === 0) return []
  const occ = new Set<string>()
  for (const p of points) occ.add(key(Math.floor(p.x), Math.floor(p.y)))
  const mainCells = new Set(main.map((p) => key(Math.floor(p.x), Math.floor(p.y))))
  const seen = new Set<string>(mainCells)
  const mainList = Array.from(mainCells).map(unkey)
  const out: NearbyStructure[] = []
  for (const start of Array.from(occ)) {
    if (seen.has(start)) continue
    const comp: string[] = []
    const stack = [start]
    while (stack.length) {
      const k = stack.pop()!
      if (seen.has(k) || !occ.has(k)) continue
      seen.add(k)
      comp.push(k)
      const [i, j] = unkey(k)
      for (const [di, dj] of NEIGHBOURS_8) stack.push(key(i + di, j + dj))
    }
    if (comp.length < minM2 || comp.length > maxM2) continue
    if (comp.some((k) => { const [i, j] = unkey(k); return touchesClip(i, j) })) continue
    let gap = Infinity
    for (const k of comp) {
      const [i, j] = unkey(k)
      for (const [mi, mj] of mainList) {
        const d = Math.hypot(i - mi, j - mj)
        if (d < gap) gap = d
      }
    }
    if (gap <= maxGap) out.push({ footprintSqft: Math.round(comp.length * M2_TO_SQFT), gapFt: Math.round(gap * M_TO_FT) })
  }
  return out.sort((a, b) => a.gapFt - b.gapFt)
}

function measureRoofOnce(
  points: LocalPoint[],
  opts: { toleranceM?: number; minPlaneAreaM2?: number; seed?: number; v2?: boolean; straighten?: boolean; lineTyping?: boolean; explain?: boolean } = {}
): LidarRoofResult | null {
  const v2 = opts.v2 === true
  const straighten = v2 && opts.straighten === true
  const lineTyping = v2 && opts.lineTyping === true
  const tol = opts.toleranceM ?? 0.12
  const minArea = opts.minPlaneAreaM2 ?? 4
  const { pts, footprintCells } = buildingUnderPin(points)
  if (pts.length < 50) return null
  const density = pts.length / Math.max(1, footprintCells)
  const minPts = Math.max(12, Math.round(minArea * density * 0.6))

  // ── 2. RANSAC ──────────────────────────────────────────────────────────────
  let rng = opts.seed ?? 12345
  const rand = () => (rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  let pool = pts.slice()
  const found: Coef[] = []
  const members: LocalPoint[][] = []
  for (let iter = 0; iter < 60 && pool.length > minPts; iter++) {
    let bestC: Coef | null = null
    let bestCount = 0
    for (let t = 0; t < 400; t++) {
      const s0 = pool[Math.floor(rand() * pool.length)]
      const s1 = pool[Math.floor(rand() * pool.length)]
      const s2 = pool[Math.floor(rand() * pool.length)]
      if (Math.hypot(s0.x - s1.x, s0.y - s1.y) > 6 || Math.hypot(s0.x - s2.x, s0.y - s2.y) > 6) continue
      const c = fitPlane([s0, s1, s2])
      if (!c || Math.hypot(c[0], c[1]) > 2.2) continue // steeper than ~26/12: wall or noise
      let count = 0
      for (const p of pool) if (residual(c, p) < tol) count++
      if (count > bestCount) { bestCount = count; bestC = c }
    }
    if (!bestC || bestCount < minPts) break
    const refined = fitPlane(pool.filter((p) => residual(bestC!, p) < tol)) ?? bestC
    const inliers = pool.filter((p) => residual(refined, p) < tol)
    // Largest spatially connected patch only; coplanar faces elsewhere are found separately.
    const cells = new Map<string, LocalPoint[]>()
    for (const p of inliers) {
      const k = key(Math.floor(p.x / CELL), Math.floor(p.y / CELL))
      const list = cells.get(k)
      if (list) list.push(p); else cells.set(k, [p])
    }
    const seen = new Set<string>()
    let bestPatch: string[] = []
    for (const k0 of Array.from(cells.keys())) {
      if (seen.has(k0)) continue
      const patch: string[] = []
      const st = [k0]
      while (st.length) {
        const k = st.pop()!
        if (seen.has(k) || !cells.has(k)) continue
        seen.add(k); patch.push(k)
        const [i, j] = unkey(k)
        for (const [di, dj] of [...NEIGHBOURS_8, [2, 0], [-2, 0], [0, 2], [0, -2]] as [number, number][]) st.push(key(i + di, j + dj))
      }
      if (patch.length > bestPatch.length) bestPatch = patch
    }
    const patchPts = bestPatch.flatMap((k) => cells.get(k)!)
    // Only the patch leaves the pool — the plane's other inliers may be separate faces that
    // are coplanar with it, and must stay available to be found as their own planes.
    const taken = new Set<LocalPoint>(patchPts)
    if (patchPts.length >= minPts) {
      found.push(fitPlane(patchPts) ?? refined)
      members.push(patchPts)
    }
    pool = pool.filter((p) => !taken.has(p))
  }
  if (found.length === 0) return null

  // ── 2b. work in the house's own frame ────────────────────────────────────────
  // Roof planes drain square to the walls, so their drain directions cluster at one angle
  // (mod 90°). Rotating so the walls run along the grid axes turns staircase outlines into
  // straight ones. Circular mean of 4× the angle folds the four drain directions together.
  let sx4 = 0, sy4 = 0
  found.forEach((c, i) => {
    const phi = Math.atan2(-c[1], -c[0]) // math angle of the drain direction
    const w = members[i].length * Math.hypot(c[0], c[1]) // flat planes say nothing about walls
    sx4 += w * Math.cos(4 * phi)
    sy4 += w * Math.sin(4 * phi)
  })
  const theta = Math.atan2(sy4, sx4) / 4
  const cosT = Math.cos(theta), sinT = Math.sin(theta)
  const toFrame = (p: LocalPoint): LocalPoint => ({ x: p.x * cosT + p.y * sinT, y: -p.x * sinT + p.y * cosT, z: p.z })
  const rotated = new Map<LocalPoint, LocalPoint>()
  for (const p of pts) rotated.set(p, toFrame(p))
  pts.splice(0, pts.length, ...pts.map((p) => rotated.get(p)!))
  for (let i = 0; i < members.length; i++) members[i] = members[i].map((p) => rotated.get(p) ?? toFrame(p))
  for (let i = 0; i < found.length; i++) {
    const [a, b, c] = found[i]
    found[i] = [a * cosT + b * sinT, -a * sinT + b * cosT, c]
  }

  // ── 3. merge near-duplicates (normals ≤ 6°, surfaces ≤ 0.25 m apart) ──────────
  const normalAngle = (p: Coef, q: Coef) => {
    const dot = p[0] * q[0] + p[1] * q[1] + 1
    return (Math.acos(Math.min(1, Math.abs(dot) / (Math.hypot(p[0], p[1], 1) * Math.hypot(q[0], q[1], 1)))) * 180) / Math.PI
  }
  const parent = found.map((_, i) => i)
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])))
  for (let i = 0; i < found.length; i++) for (let j = i + 1; j < found.length; j++) {
    if (normalAngle(found[i], found[j]) > (v2 ? V2_MERGE_NORMAL_DEG : 6)) continue
    // v2: planes draining visibly different ways are different faces (low-pitch planes excluded)
    if (v2 && Math.min(Math.hypot(found[i][0], found[i][1]), Math.hypot(found[j][0], found[j][1])) > 0.1) {
      const az = (c: Coef) => (Math.atan2(-c[0], -c[1]) * 180) / Math.PI
      if (Math.abs(((az(found[i]) - az(found[j]) + 540) % 360) - 180) > V2_MERGE_DRAIN_DEG) continue
    }
    const sample = members[j].filter((_, k) => k % 5 === 0)
    const gap = sample.reduce((s, p) => s + Math.abs(p.z - (found[i][0] * p.x + found[i][1] * p.y + found[i][2])), 0) / Math.max(1, sample.length)
    if (gap < 0.25) parent[root(j)] = root(i)
  }
  const groups = new Map<number, LocalPoint[]>()
  members.forEach((ms, i) => {
    const r = root(i)
    const list = groups.get(r)
    if (list) list.push(...ms); else groups.set(r, [...ms])
  })
  let coefs: Coef[] = []
  for (const ms of Array.from(groups.values())) { const c = fitPlane(ms); if (c) coefs.push(c) }

  // ── 4. label grid ────────────────────────────────────────────────────────────
  const votes = new Map<string, Map<number, number>>()
  for (const p of pts) {
    let bestId = -1, bestR = tol * 2
    for (let id = 0; id < coefs.length; id++) { const r = residual(coefs[id], p); if (r < bestR) { bestR = r; bestId = id } }
    if (bestId < 0) continue
    const k = key(Math.floor(p.x / CELL), Math.floor(p.y / CELL))
    const v = votes.get(k) ?? new Map<number, number>()
    v.set(bestId, (v.get(bestId) || 0) + 1)
    votes.set(k, v)
  }
  const grid = new Map<string, number>()
  for (const [k, v] of Array.from(votes.entries())) grid.set(k, majority(v)![0])
  // close gaps between lidar returns (a cell with ≥3 labelled 4-neighbours)
  for (let pass = 0; pass < 2; pass++) {
    const cand = new Set<string>()
    for (const k of Array.from(grid.keys())) {
      const [i, j] = unkey(k)
      for (const [di, dj] of NEIGHBOURS_4) { const nk = key(i + di, j + dj); if (!grid.has(nk)) cand.add(nk) }
    }
    const add: [string, number][] = []
    for (const k of Array.from(cand)) {
      const [i, j] = unkey(k)
      const cnt = new Map<number, number>()
      let n = 0
      for (const [di, dj] of NEIGHBOURS_4) { const o = grid.get(key(i + di, j + dj)); if (o != null) { n++; cnt.set(o, (cnt.get(o) || 0) + 1) } }
      if (n >= 3) add.push([k, majority(cnt)![0]])
    }
    for (const [k, id] of add) grid.set(k, id)
  }
  // 3×3 majority smoothing
  for (let pass = 0; pass < 2; pass++) {
    const next = new Map(grid)
    for (const [k, id] of Array.from(grid.entries())) {
      const [i, j] = unkey(k)
      const cnt = new Map<number, number>()
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const o = grid.get(key(i + di, j + dj)); if (o != null) cnt.set(o, (cnt.get(o) || 0) + 1) }
      const top = majority(cnt)
      if (top && top[0] !== id && top[1] >= 5) next.set(k, top[0])
    }
    grid.clear()
    for (const [k, v] of Array.from(next.entries())) grid.set(k, v)
  }
  // fold slivers (< 3 m²: vents, dormer noise) into their largest neighbour
  const sizes = new Map<number, number>()
  for (const id of Array.from(grid.values())) sizes.set(id, (sizes.get(id) || 0) + 1)
  const tiny = new Set(Array.from(sizes.entries()).filter(([, n]) => n * CELL * CELL < (v2 ? 2 : 3)).map(([id]) => id))
  for (let pass = 0; pass < 3 && tiny.size; pass++) {
    for (const [k, id] of Array.from(grid.entries())) {
      if (!tiny.has(id)) continue
      const [i, j] = unkey(k)
      const cnt = new Map<number, number>()
      for (const [di, dj] of NEIGHBOURS_4) { const o = grid.get(key(i + di, j + dj)); if (o != null && !tiny.has(o)) cnt.set(o, (cnt.get(o) || 0) + 1) }
      const top = majority(cnt)
      if (top) grid.set(k, top[0])
    }
  }

  // ── v2: split each plane into its connected pieces, fold crumbs, refit each piece ───────
  let fitsByLabel: PlaneFit[] | null = null
  let originByLabel: number[] | null = null
  if (v2) {
    originByLabel = splitIntoPieces(grid)
    const pieceCoefs = originByLabel.map((o) => coefs[o])
    const refit = refitPieces(pts, grid, pieceCoefs)
    coefs = refit.coefs
    fitsByLabel = refit.fits
  }

  // ── 5a. planes (only those that still own cells), renumbered ──────────────────
  const cellsBy = new Map<number, string[]>()
  for (const [k, id] of Array.from(grid.entries())) { const l = cellsBy.get(id); if (l) l.push(k); else cellsBy.set(id, [k]) }
  const liveIds = Array.from(cellsBy.keys()).sort((m, n) => cellsBy.get(n)!.length - cellsBy.get(m)!.length)
  const renumber = new Map(liveIds.map((old, i) => [old, i]))
  for (const [k, id] of Array.from(grid.entries())) grid.set(k, renumber.get(id)!)
  const planes: LidarPlane[] = liveIds.map((old, id) => {
    const [a, b, c] = coefs[old]
    const pitch = Math.atan(Math.hypot(a, b))
    const flat = cellsBy.get(old)!.length * CELL * CELL
    return {
      id, a, b, c,
      pitchDegrees: (pitch * 180) / Math.PI,
      drainAzimuthDegrees: (((Math.atan2(-a, -b) * 180) / Math.PI) + 360) % 360,
      flatAreaM2: flat,
      slopedAreaM2: flat / Math.cos(pitch),
      eaveM: 0,
      rakeM: 0,
      outline: outlineOfCells(cellsBy.get(old)!),
      ...(fitsByLabel && originByLabel ? { fit: fitsByLabel[old], originId: originByLabel[old] } : {}),
    }
  })
  let pairChains: Map<string, { x: number; y: number }[][]> | null = null
  let cellPoints: { byCell: Map<string, LP[]>; density: number } | null = null
  const straightAreaIds = new Set<number>()
  if (v2) {
    // F3: shared, straight, axis-snapped boundaries (falls back to the raw trace per plane).
    // Straightening: eaves/rakes through the outermost points, and the section's area = its outline's area.
    if (straighten || lineTyping) cellPoints = edgePointsOf(pts, grid)
    const shared = sharedOutlinesDetailed(grid, planes, straighten ? cellPoints! : undefined)
    for (const pl of planes) { const o = shared.outlines.get(pl.id); if (o) pl.outline = o }
    if (straighten) {
      pairChains = shared.pairChains
      for (const pl of planes) {
        if (!shared.outlines.has(pl.id)) continue
        const flat = Math.abs(ringArea(pl.outline))
        if (!(flat > 0)) continue
        pl.flatAreaM2 = flat
        pl.slopedAreaM2 = flat / Math.cos((pl.pitchDegrees * Math.PI) / 180)
        straightAreaIds.add(pl.id)
      }
    }
  }

  // ── 5b. edges between planes ──────────────────────────────────────────────────
  type Sample = { x: number; y: number; ax: number; ay: number; bx: number; by: number }
  const pairSamples = new Map<string, Sample[]>()
  const exterior = new Map<number, { x: number; y: number; nx: number; ny: number }[]>()
  for (const [k, id] of Array.from(grid.entries())) {
    const [i, j] = unkey(k)
    for (const [di, dj] of NEIGHBOURS_4) {
      const o = grid.get(key(i + di, j + dj))
      const cx = (i + 0.5) * CELL, cy = (j + 0.5) * CELL
      const mx = cx + (di * CELL) / 2, my = cy + (dj * CELL) / 2
      if (o == null) {
        const l = exterior.get(id) ?? []
        l.push({ x: mx, y: my, nx: di, ny: dj })
        exterior.set(id, l)
        continue
      }
      if (o === id || o < id) continue // each shared cell-edge once, from the lower id
      if (v2 && planes[id].originId === planes[o].originId) continue // pieces of one plane: not a fold
      // step 1.5 m into each side — right at the edge the two planes are nearly equal
      const s: Sample = { x: mx, y: my, ax: mx - di * 1.5, ay: my - dj * 1.5, bx: mx + di * 1.5, by: my + dj * 1.5 }
      const pk = `${id}|${o}`
      const l = pairSamples.get(pk) ?? []
      l.push(s)
      pairSamples.set(pk, l)
    }
  }
  const edges: LidarEdge[] = []
  for (const [pk, samples] of Array.from(pairSamples.entries())) {
    if (samples.length < 4) continue // < ~2 m shared
    const [ia, ib] = pk.split('|').map(Number)
    const A = planes[ia], B = planes[ib]
    const gaps = samples.map((q) => Math.abs(zAt(A, q.x, q.y) - zAt(B, q.x, q.y))).sort((m, n) => m - n)
    const medianGap = gaps[Math.floor(gaps.length / 2)]
    let convex = 0, concave = 0
    for (const q of samples) {
      const dA = zAt(B, q.ax, q.ay) - zAt(A, q.ax, q.ay)
      const dB = zAt(A, q.bx, q.by) - zAt(B, q.bx, q.by)
      if (dA > 0.05 && dB > 0.05) convex++
      else if (dA < -0.05 && dB < -0.05) concave++
    }
    // fold line direction: cross product of the plane normals
    // n = (a, b, -1) for each plane; d = nA × nB
    let d = [A.b * -1 - -1 * B.b, -1 * B.a - A.a * -1, A.a * B.b - A.b * B.a]
    const dl = Math.hypot(d[0], d[1])
    if (dl < 1e-6) continue
    d = d.map((v) => v / dl)
    // span along the fold, split wherever the shared boundary breaks for > 1.5 m
    const along = samples.map((q) => ({ t: q.x * d[0] + q.y * d[1], q })).sort((m, n) => m.t - n.t)
    const proj = along.map((e) => e.t)
    let len = 0
    const segments: LidarEdge['segments'] = []
    let runStart = 0
    for (let t = 1; t <= proj.length; t++) {
      if (t === proj.length || proj[t] - proj[t - 1] > 1.5) {
        len += proj[t - 1] - proj[runStart] + CELL
        // run endpoints: the fold line through the run's mean position, spanning its extent
        const run = along.slice(runStart, t)
        const mx = run.reduce((acc, e) => acc + e.q.x, 0) / run.length
        const my = run.reduce((acc, e) => acc + e.q.y, 0) / run.length
        const mt = mx * d[0] + my * d[1]
        const t1 = proj[runStart] - CELL / 2 - mt, t2 = proj[t - 1] + CELL / 2 - mt
        segments.push({ x1: mx + d[0] * t1, y1: my + d[1] * t1, x2: mx + d[0] * t2, y2: my + d[1] * t2 })
        runStart = t
      }
    }
    const cosAng = (A.a * B.a + A.b * B.b + 1) / (Math.hypot(A.a, A.b, 1) * Math.hypot(B.a, B.b, 1))
    const dihedral = (Math.acos(Math.min(1, cosAng)) * 180) / Math.PI
    const edgeSlope = (Math.atan(Math.abs(d[2])) * 180) / Math.PI
    let type: LidarEdgeType
    // A clear convex/concave vote means the planes fold into each other even when their
    // extrapolated heights disagree a little at the seam (fits drift near edges); only a big
    // gap with no clear fold is a true step (upper roof over lower).
    const clearFold = Math.max(convex, concave) >= samples.length * 0.6 && Math.min(convex, concave) <= samples.length * 0.15
    // Planes draining the same way (within 45°) fold at a pitch change — steep main roof onto
    // a shallow porch roof — which carriers don't count as valley, hip or ridge. Count it with
    // the steps (it's a flashing line, not a cap or valley line).
    const azGap = Math.abs(((A.drainAzimuthDegrees - B.drainAzimuthDegrees + 540) % 360) - 180)
    const sameDirection = azGap < 45 && Math.min(A.pitchDegrees, B.pitchDegrees) >= 2
    let why = dihedral < 8 ? 'step:near_parallel' : sameDirection ? 'step:same_direction' : medianGap > (clearFold ? 0.9 : 0.35) ? 'step:grid_gap' : 'vote'
    if (dihedral < 8 || sameDirection || medianGap > (clearFold ? 0.9 : 0.35)) type = 'step'
    else if (convex >= concave * 2 && convex >= samples.length * 0.4) {
      // A ridge runs level; a hip descends at roughly pitch/√2 — judge against the flatter plane.
      type = edgeSlope < Math.max(3, Math.min(A.pitchDegrees, B.pitchDegrees) * 0.35) ? 'ridge' : 'hip'
    } else if (concave >= convex * 2 && concave >= samples.length * 0.4) type = 'valley'
    else type = 'unknown'
    if (lineTyping && cellPoints && dihedral >= 8) {
      // Type the line from how the two planes meet (drain directions + the points on the crease surface), not from
      // the height gap at the grid boundary, which reads a crease 0.5 m off the cell edge as a step.
      const call = typeBoundaryFromPoints(A, B, samples.map((q) => ({ x: q.x, y: q.y, nx: (q.bx - q.x) / 1.5, ny: (q.by - q.y) / 1.5 })), nearBoundaryPoints(samples, grid, cellPoints.byCell, ia, ib), Math.max(A.fit?.rms ?? 0, B.fit?.rms ?? 0))
      why = call ? `typed:${call}` : `typed:no_call/${why}`
      if (call === 'convex') type = edgeSlope < Math.max(3, Math.min(A.pitchDegrees, B.pitchDegrees) * 0.35) ? 'ridge' : 'hip'
      else if (call === 'concave') type = 'valley'
      else if (call === 'step' || call === 'pitch_break') type = 'step'
    }
    // Straightening: the length is the final shared boundary itself (fold chains lie on the plane-plane intersection,
    // ends at the corner where the lines meet) instead of a span of grid samples.
    const chains = pairChains?.get(ia < ib ? `${ia}|${ib}` : `${ib}|${ia}`)
    if (chains && chains.length) {
      const planLen = chains.reduce((acc, c) => acc + polylineLength(c), 0)
      if (planLen > 0) {
        len = planLen
        segments.length = 0
        for (const c of chains) for (let t = 1; t < c.length; t++) segments.push({ x1: c[t - 1].x, y1: c[t - 1].y, x2: c[t].x, y2: c[t].y })
      }
    }
    const sloped = type === 'hip' || type === 'valley' ? len * Math.sqrt(1 + d[2] ** 2) : len
    edges.push({ type, lengthM: sloped, planeA: ia, planeB: ib, segments, ...(opts.explain ? { why } : {}) })
  }

  // No edge-cell area correction: a 0.5 m grid reads a synthetic gable ~6% high, but on
  // real roofs (vs carrier squares, which include the drip-edge overhang the lidar also
  // hits) removing half a cell made the error worse (4.7% → 6%, 2026-09-26). Re-check
  // with `npm run lidar:eval` before adding one.

  // ── 5c. eaves and rakes: exterior cell-edges, by the plane's downslope ───────
  // A cell-edge whose outward normal points downslope is eave; across-slope is rake. Length is
  // the span along the line (split at gaps > 1.5 m), not a count of grid steps — a slightly
  // ragged edge adds steps but not span.
  const span = (vals: number[]) => {
    if (vals.length === 0) return 0
    const v = vals.slice().sort((m, n) => m - n)
    let total = 0
    let start = v[0]
    for (let t = 1; t <= v.length; t++) {
      if (t === v.length || v[t] - v[t - 1] > 1.5) { total += v[t - 1] - start + CELL; if (t < v.length) start = v[t] }
    }
    return total
  }
  for (const [id, segs] of Array.from(exterior.entries())) {
    const pl = planes[id]
    if (pl.pitchDegrees < 2) continue // flat: no eave/rake distinction
    const rad = (pl.drainAzimuthDegrees * Math.PI) / 180
    const down = { x: Math.sin(rad), y: Math.cos(rad) }
    const along = { x: down.y, y: -down.x }
    // Group by side (downslope / upslope / left / right) so opposite eaves don't merge into one span.
    const sides = new Map<string, number[]>()
    for (const s of segs) {
      const dn = s.nx * down.x + s.ny * down.y
      const al = s.nx * along.x + s.ny * along.y
      const side = Math.abs(dn) >= Math.abs(al) ? (dn > 0 ? 'eave+' : 'eave-') : al > 0 ? 'rake+' : 'rake-'
      const pos = side.startsWith('eave') ? s.x * along.x + s.y * along.y : s.x * down.x + s.y * down.y
      const l = sides.get(side) ?? []
      l.push(pos)
      sides.set(side, l)
    }
    const cos = Math.cos((pl.pitchDegrees * Math.PI) / 180)
    for (const [side, vals] of Array.from(sides.entries())) {
      // the upslope 'eave-' side of a lone plane is a ridge/wall line with no neighbour — not an eave
      if (side === 'eave-') continue
      if (side === 'eave+') pl.eaveM += span(vals)
      else pl.rakeM += span(vals) / cos // rakes run up the slope: true length = plan ÷ cos(pitch)
    }
  }

  // ── back to the original (east/north) frame for everything callers see ───────
  for (const pl of planes) {
    const a = pl.a * cosT - pl.b * sinT
    const b = pl.a * sinT + pl.b * cosT
    pl.a = a
    pl.b = b
    pl.drainAzimuthDegrees = (((Math.atan2(-a, -b) * 180) / Math.PI) + 360) % 360
    pl.outline = pl.outline.map((q) => ({ x: q.x * cosT - q.y * sinT, y: q.x * sinT + q.y * cosT }))
  }
  if (v2) {
    // Last guard (0 bow-ties): a plane whose ring crosses itself or a neighbour's gets the exact
    // cell staircase instead of a simplified ring — staircases of different planes never cross.
    // Repeats because a freshly staircased plane can cross a still-simplified third plane.
    const stair = new Set<number>()
    for (let pass = 0; pass <= planes.length; pass++) {
      const hit = new Set<number>()
      planes.forEach((pl, i) => {
        if (ringSelfIntersects(pl.outline)) hit.add(i)
        for (let j = i + 1; j < planes.length; j++) if (ringsCross(pl.outline, planes[j].outline)) { hit.add(i); hit.add(j) }
      })
      const fresh = Array.from(hit).filter((i) => !stair.has(i))
      if (fresh.length === 0) break
      for (const i of fresh) {
        stair.add(i)
        planes[i].outline = outlineOfCells(cellsBy.get(liveIds[i])!, 0).map((q) => ({ x: q.x * cosT - q.y * sinT, y: q.x * sinT + q.y * cosT }))
        if (straightAreaIds.has(i)) {
          // back on the cell staircase: the area goes back to the cells too
          const flat = cellsBy.get(liveIds[i])!.length * CELL * CELL
          planes[i].flatAreaM2 = flat
          planes[i].slopedAreaM2 = flat / Math.cos((planes[i].pitchDegrees * Math.PI) / 180)
        }
      }
    }
  }
  const unrotate = (x: number, y: number) => ({ x: x * cosT - y * sinT, y: x * sinT + y * cosT })
  for (const e of edges) {
    e.segments = e.segments.map((sg) => {
      const p1 = unrotate(sg.x1, sg.y1), p2 = unrotate(sg.x2, sg.y2)
      return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y }
    })
  }

  const sumLf = (t: LidarEdgeType) => Math.round(edges.filter((e) => e.type === t).reduce((s, e) => s + e.lengthM, 0) * M_TO_FT)
  const flatM2 = planes.reduce((s, p) => s + p.flatAreaM2, 0)
  const slopedM2 = planes.reduce((s, p) => s + p.slopedAreaM2, 0)
  return {
    planes,
    edges,
    totals: {
      squares: Math.round((slopedM2 * M2_TO_SQFT) / 10) / 10,
      flatSqft: Math.round(flatM2 * M2_TO_SQFT),
      ridgeLf: sumLf('ridge'),
      hipLf: sumLf('hip'),
      valleyLf: sumLf('valley'),
      eaveLf: Math.round(planes.reduce((s, p) => s + p.eaveM, 0) * M_TO_FT),
      rakeLf: Math.round(planes.reduce((s, p) => s + p.rakeM, 0) * M_TO_FT),
      stepLf: sumLf('step'),
      unknownLf: sumLf('unknown'),
    },
    buildingPoints: pts.length,
    pointsPerM2: Math.round(density * 10) / 10,
    ...(v2 ? { version: 'v2' as const } : {}),
    ...(straighten ? { straightened: true as const } : {}),
    ...(lineTyping ? { lineTyped: true as const } : {}),
  }
}

/** Lidar points of planes A and B within FOLD_BAND_M of a shared boundary (house frame), each tagged with its side. */
function nearBoundaryPoints(samples: { x: number; y: number }[], grid: Map<string, number>, byCell: Map<string, LP[]>, ia: number, ib: number): { x: number; y: number; z: number; side: 'A' | 'B' }[] {
  const r = Math.ceil(FOLD_BAND_M / CELL)
  const cells = new Set<string>()
  for (const q of samples) {
    const i0 = Math.floor(q.x / CELL), j0 = Math.floor(q.y / CELL)
    for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++) cells.add(key(i0 + di, j0 + dj))
  }
  const out: { x: number; y: number; z: number; side: 'A' | 'B' }[] = []
  for (const k of Array.from(cells)) {
    const label = grid.get(k)
    if (label !== ia && label !== ib) continue
    for (const p of byCell.get(k) ?? []) out.push({ x: p.x, y: p.y, z: p.z, side: label === ia ? 'A' : 'B' })
  }
  return out
}

/** Points per labelled cell (house frame) and the return density over interior cells (all four neighbours labelled). */
function edgePointsOf(pts: LocalPoint[], grid: Map<string, number>): { byCell: Map<string, LP[]>; density: number } {
  const byCell = new Map<string, LP[]>()
  for (const p of pts) {
    const k = key(Math.floor(p.x / CELL), Math.floor(p.y / CELL))
    if (!grid.has(k)) continue
    const l = byCell.get(k)
    if (l) l.push(p); else byCell.set(k, [p])
  }
  let n = 0, cells = 0
  for (const [k, l] of Array.from(byCell.entries())) {
    const [i, j] = unkey(k)
    if (!NEIGHBOURS_4.every(([di, dj]) => grid.has(key(i + di, j + dj)))) continue
    n += l.length
    cells++
  }
  return { byCell, density: cells > 0 ? n / (cells * CELL * CELL) : 0 }
}

/** Outer boundary of a set of grid cells, traced and simplified (Douglas–Peucker, 0.35 m). */
function outlineOfCells(cellKeys: string[], simplifyTol = 0.45): { x: number; y: number }[] {
  const cells = new Set(cellKeys)
  // directed boundary edges with the cell on the left (counter-clockwise)
  const next = new Map<string, string[]>()
  const push = (a: [number, number], b: [number, number]) => {
    const ka = key(a[0], a[1])
    const l = next.get(ka) ?? []
    l.push(key(b[0], b[1]))
    next.set(ka, l)
  }
  for (const k of cellKeys) {
    const [i, j] = unkey(k)
    if (!cells.has(key(i, j - 1))) push([i, j], [i + 1, j])
    if (!cells.has(key(i + 1, j))) push([i + 1, j], [i + 1, j + 1])
    if (!cells.has(key(i, j + 1))) push([i + 1, j + 1], [i, j + 1])
    if (!cells.has(key(i - 1, j))) push([i, j + 1], [i, j])
  }
  // walk every loop; keep the one enclosing the most area (the outer ring)
  let bestLoop: [number, number][] = []
  let bestArea = 0
  const used = new Set<string>()
  for (const start of Array.from(next.keys())) {
    for (const firstTo of next.get(start)!) {
      const ek = `${start}>${firstTo}`
      if (used.has(ek)) continue
      const loop: [number, number][] = [unkey(start)]
      let from = start, to = firstTo
      for (let guard = 0; guard < 100000; guard++) {
        used.add(`${from}>${to}`)
        if (to === start) break
        loop.push(unkey(to))
        const outs = (next.get(to) ?? []).filter((n) => !used.has(`${to}>${n}`))
        if (outs.length === 0) break
        from = to
        to = outs[0]
      }
      let area = 0
      for (let t = 0; t < loop.length; t++) {
        const p = loop[t], q = loop[(t + 1) % loop.length]
        area += p[0] * q[1] - q[0] * p[1]
      }
      if (area / 2 > bestArea) { bestArea = area / 2; bestLoop = loop }
    }
  }
  const pts = bestLoop.map(([i, j]) => ({ x: i * CELL, y: j * CELL }))
  // 0.45 m: removes the half-cell steps left on diagonal (hip) edges, keeps real corners
  return simplifyTol > 0 ? douglasPeucker(pts, simplifyTol) : pts
}

function douglasPeucker(ring: { x: number; y: number }[], tol: number): { x: number; y: number }[] {
  if (ring.length < 4) return ring
  const simplify = (pts: { x: number; y: number }[]): { x: number; y: number }[] => {
    if (pts.length < 3) return pts
    const a = pts[0], b = pts[pts.length - 1]
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1e-9
    let maxD = 0, idx = 0
    for (let i = 1; i < pts.length - 1; i++) {
      const d = Math.abs((b.x - a.x) * (a.y - pts[i].y) - (a.x - pts[i].x) * (b.y - a.y)) / len
      if (d > maxD) { maxD = d; idx = i }
    }
    if (maxD <= tol) return [a, b]
    const left = simplify(pts.slice(0, idx + 1))
    return [...left.slice(0, -1), ...simplify(pts.slice(idx))]
  }
  // split the closed ring at its farthest-apart pair so both halves simplify well
  let far = 1, farD = 0
  for (let i = 1; i < ring.length; i++) {
    const d = Math.hypot(ring[i].x - ring[0].x, ring[i].y - ring[0].y)
    if (d > farD) { farD = d; far = i }
  }
  const first = simplify(ring.slice(0, far + 1))
  const second = simplify([...ring.slice(far), ring[0]])
  return [...first.slice(0, -1), ...second.slice(0, -1)]
}

/** Seeds for the ensemble — fixed, so the same points always give the same roof. */
const ENSEMBLE_SEEDS = [12345, 1, 2, 3, 4, 5, 6]

/**
 * Measure a roof from lidar building points.
 *
 * RANSAC is the most accurate plane finder we tested, but one run's lines swing with the
 * random samples (Corriher's ridge+hip ranged 226–328 ft over 8 seeds on identical points,
 * while squares stayed within 1%). So it runs over fixed seeds and returns the run whose
 * totals sit closest to the median of all runs: repeatable, far steadier, and still one
 * self-consistent set of planes/sections. Region growing was tried as the deterministic
 * alternative and split real faces, reading ridges ~20% short (2026-09-26).
 */
export function measureRoofFromLidar(
  points: LocalPoint[],
  opts: { toleranceM?: number; minPlaneAreaM2?: number; seeds?: number[]; v2?: boolean; straighten?: boolean; lineTyping?: boolean; explain?: boolean } = {}
): LidarRoofResult | null {
  // Explicit opt-in only (the route passes resolveLidarVersion's answer; the Instant Estimate passes v2:false).
  const v2 = opts.v2 === true
  // Line typing changes only lines, but the ensemble picks its run by lines too: pick the run exactly as without it
  // (so planes, outlines and squares are the same run), then type that run's lines.
  const lineTyping = v2 && opts.lineTyping === true
  const seeds = opts.seeds ?? ENSEMBLE_SEEDS
  const runs = seeds
    .map((seed) => ({ seed, r: measureRoofOnce(points, { ...opts, seed, v2, lineTyping: false }) }))
    .filter((x): x is { seed: number; r: LidarRoofResult } => x.r != null)
  if (runs.length === 0) return null
  const best = pickMedianRun(runs.map((x) => x.r))
  if (!lineTyping) return best
  return measureRoofOnce(points, { ...opts, seed: runs[runs.findIndex((x) => x.r === best)].seed, v2, lineTyping: true })
}

/** The run whose totals sit closest to the median of all runs. */
function pickMedianRun(runs: LidarRoofResult[]): LidarRoofResult {
  const keys: (keyof LidarRoofResult['totals'])[] = ['squares', 'ridgeLf', 'hipLf', 'valleyLf', 'eaveLf', 'rakeLf']
  const median = (xs: number[]) => { const v = xs.slice().sort((a, b) => a - b); return v[Math.floor(v.length / 2)] }
  const med = Object.fromEntries(keys.map((k) => [k, median(runs.map((r) => r.totals[k]))])) as Record<string, number>
  const scale = Object.fromEntries(keys.map((k) => [k, Math.max(1, med[k])])) as Record<string, number>
  let best = runs[0]
  let bestScore = Infinity
  for (const r of runs) {
    const score = keys.reduce((s, k) => s + Math.abs(r.totals[k] - med[k]) / scale[k], 0)
    if (score < bestScore) { bestScore = score; best = r }
  }
  return best
}
