/**
 * Lidar roof v2 helpers (v2 = resolveLidarVersion, lib/roof-measure-lidar-version.ts). Pure; used only from measureRoofOnce's
 * v2 branches. Works on the labelled 0.5 m grid in the house's own frame.
 *   - connected pieces: one plane split in two separate places becomes two sections (F1)
 *   - robust per-piece refit on interior points (P1)
 *   - shared, straight, axis-snapped boundaries: every boundary between two sections is traced
 *     once and used by both, interior folds lie on the real fold line (F3)
 */
export type LP = { x: number; y: number; z: number }
export type Coef = [number, number, number]
export type PlaneFit = { rms: number; inliers: number; pointCount: number; pitchSeDegrees: number; refit: boolean }
type Pt = { x: number; y: number }

import { axisKind, dpKeepIndices, ringSelfIntersects, ringsCross } from './ring-geometry'

export const CELL_M = 0.5
const key = (i: number, j: number) => `${i},${j}`
const unkey = (k: string) => k.split(',').map(Number) as [number, number]
const N4: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const N8: [number, number][] = [...N4, [1, 1], [-1, -1], [1, -1], [-1, 1]]

/** Smallest piece that stays its own section (m²); smaller crumbs fold into the touching neighbour. */
export const MIN_PIECE_M2 = 2

/**
 * Split every label into its 4-connected pieces (each piece gets a new label), then fold crumbs
 * into their best neighbour. Returns originOf[newLabel] = the label it came from. Mutates grid.
 */
export function splitIntoPieces(grid: Map<string, number>, minPieceM2 = MIN_PIECE_M2): number[] {
  const piece = new Map<string, number>()
  const originOf: number[] = []
  for (const k0 of Array.from(grid.keys())) {
    if (piece.has(k0)) continue
    const label = grid.get(k0)!
    const id = originOf.length
    originOf.push(label)
    const st = [k0]
    while (st.length) {
      const k = st.pop()!
      if (piece.has(k) || grid.get(k) !== label) continue
      piece.set(k, id)
      const [i, j] = unkey(k)
      for (const [di, dj] of N4) st.push(key(i + di, j + dj))
    }
  }
  grid.clear()
  for (const [k, id] of Array.from(piece.entries())) grid.set(k, id)
  const minCells = Math.ceil(minPieceM2 / (CELL_M * CELL_M))
  for (let pass = 0; pass < 4; pass++) {
    const size = new Map<number, number>()
    for (const id of Array.from(grid.values())) size.set(id, (size.get(id) || 0) + 1)
    const tiny = new Set(Array.from(size.entries()).filter(([, n]) => n < minCells).map(([id]) => id))
    if (!tiny.size) break
    let moved = 0
    const updates: [string, number][] = []
    for (const [k, id] of Array.from(grid.entries())) {
      if (!tiny.has(id)) continue
      const [i, j] = unkey(k)
      const cnt = new Map<number, number>()
      for (const [di, dj] of N4) {
        const o = grid.get(key(i + di, j + dj))
        if (o != null && o !== id && !tiny.has(o)) cnt.set(o, (cnt.get(o) || 0) + 1)
      }
      let best = -1, bn = 0
      for (const [o, n] of Array.from(cnt.entries())) if (n > bn) { bn = n; best = o }
      if (best >= 0) updates.push([k, best])
    }
    for (const [k, id] of updates) { grid.set(k, id); moved++ }
    if (!moved) break
  }
  return originOf
}

function fitPlaneW(pts: LP[], w: number[]): Coef | null {
  let sxx = 0, sxy = 0, sx = 0, syy = 0, sy = 0, n = 0, sxz = 0, syz = 0, sz = 0
  pts.forEach((p, i) => {
    const q = w[i]
    sxx += q * p.x * p.x; sxy += q * p.x * p.y; sx += q * p.x; syy += q * p.y * p.y; sy += q * p.y; n += q
    sxz += q * p.x * p.z; syz += q * p.y * p.z; sz += q * p.z
  })
  const m = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]]
  const v = [sxz, syz, sz]
  const det = (A: number[][]) =>
    A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) -
    A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) +
    A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0])
  const d = det(m)
  if (!(Math.abs(d) > 1e-9)) return null
  const col = (k: number) => m.map((row, r) => row.map((val, c) => (c === k ? v[r] : val)))
  const c: Coef = [det(col(0)) / d, det(col(1)) / d, det(col(2)) / d]
  return c.every(Number.isFinite) ? c : null
}

const vres = (c: Coef, p: LP) => p.z - (c[0] * p.x + c[1] * p.y + c[2])

/**
 * Tukey-biweight robust plane fit (a few reweighting passes) + quality stats. Starts from the
 * RANSAC plane `start` when given (an unweighted first fit is dragged by gutter / fold returns)
 * and works in coordinates centred on the points (conditioning; the 1e-9 determinant test
 * is meaningless on raw NC-frame metres).
 */
export function robustFit(raw: LP[], start?: Coef): { coef: Coef; fit: Omit<PlaneFit, 'refit' | 'pointCount'> } | null {
  if (raw.length < 6) return null
  const cx = raw.reduce((a, p) => a + p.x, 0) / raw.length
  const cy = raw.reduce((a, p) => a + p.y, 0) / raw.length
  const cz = raw.reduce((a, p) => a + p.z, 0) / raw.length
  const pts = raw.map((p) => ({ x: p.x - cx, y: p.y - cy, z: p.z - cz }))
  let c: Coef | null = start ? [start[0], start[1], start[0] * cx + start[1] * cy + start[2] - cz] : fitPlaneW(pts, pts.map(() => 1))
  if (!c) return null
  let w = pts.map(() => 1)
  for (let it = 0; it < 5; it++) {
    const r = pts.map((p) => vres(c!, p))
    const abs = r.map(Math.abs).sort((a, b) => a - b)
    const s = Math.max(0.02, 1.4826 * abs[Math.floor(abs.length / 2)])
    w = r.map((e) => { const u = e / (4.685 * s); return Math.abs(u) < 1 ? (1 - u * u) ** 2 : 0 })
    if (w.filter((q) => q > 0.5).length < 6) break
    const next = fitPlaneW(pts, w)
    if (!next) break
    c = next
  }
  const inl = pts.filter((p, i) => w[i] > 0.5)
  if (inl.length < 6) return null
  const norm = Math.sqrt(1 + c[0] ** 2 + c[1] ** 2)
  const rms = Math.sqrt(inl.reduce((s, p) => s + vres(c!, p) ** 2, 0) / inl.length) / norm
  const g = Math.hypot(c[0], c[1])
  const gx = g > 1e-3 ? c[0] / g : 1, gy = g > 1e-3 ? c[1] / g : 0
  const t = inl.map((p) => p.x * gx + p.y * gy)
  const mean = t.reduce((a, b) => a + b, 0) / t.length
  const spread = Math.sqrt(t.reduce((a, b) => a + (b - mean) ** 2, 0) / t.length)
  const seSlope = spread > 1e-6 ? rms / (Math.sqrt(inl.length) * spread) : 1
  const pitchSeDegrees = ((seSlope / (1 + g * g)) * 180) / Math.PI
  // back to the caller's coordinates: z = a·x + b·y + c
  const coef: Coef = [c[0], c[1], c[2] + cz - c[0] * cx - c[1] * cy]
  return { coef, fit: { rms, inliers: inl.length, pitchSeDegrees } }
}

/**
 * P1: refit every labelled piece on its OWN points, skipping a one-cell (0.5 m) band at its
 * boundary (folds, eaves, gutter returns). Falls back to a thinner band, then all points, for
 * small faces. A refit that moves the pitch by more than 8° is rejected (degenerate face).
 */
export function refitPieces(pts: LP[], grid: Map<string, number>, coefs: Coef[]): { coefs: Coef[]; fits: PlaneFit[] } {
  const full: LP[][] = coefs.map(() => [])
  const eroded8: LP[][] = coefs.map(() => [])
  const eroded4: LP[][] = coefs.map(() => [])
  const same = (i: number, j: number, id: number, nb: [number, number][]) => nb.every(([di, dj]) => grid.get(key(i + di, j + dj)) === id)
  const interior8 = new Map<string, boolean>(), interior4 = new Map<string, boolean>()
  for (const p of pts) {
    const i = Math.floor(p.x / CELL_M), j = Math.floor(p.y / CELL_M)
    const k = key(i, j)
    const id = grid.get(k)
    if (id == null) continue
    full[id].push(p)
    if (!interior8.has(k)) { interior8.set(k, same(i, j, id, N8)); interior4.set(k, same(i, j, id, N4)) }
    if (interior8.get(k)) eroded8[id].push(p)
    if (interior4.get(k)) eroded4[id].push(p)
  }
  const pitchOf = (c: Coef) => (Math.atan(Math.hypot(c[0], c[1])) * 180) / Math.PI
  const outC: Coef[] = []
  const fits: PlaneFit[] = []
  coefs.forEach((c0, id) => {
    const use = eroded8[id].length >= 20 ? eroded8[id] : eroded4[id].length >= 20 ? eroded4[id] : full[id]
    const res = robustFit(use, c0)
    if (res && Math.abs(pitchOf(res.coef) - pitchOf(c0)) <= 8) {
      outC.push(res.coef)
      fits.push({ ...res.fit, pointCount: use.length, refit: true })
    } else {
      outC.push(c0)
      fits.push({ rms: 0, inliers: use.length, pointCount: use.length, pitchSeDegrees: 99, refit: false })
    }
  })
  return { coefs: outC, fits }
}

// ── F3: shared, straight, axis-snapped outlines ─────────────────────────────────────────────
type Chain = { verts: [number, number][]; left: number; right: number; closed: boolean }
const DP_TOL_M = 0.5
const MAX_NODE_MOVE_M = 1.0

type Line = { nx: number; ny: number; d: number } // nx*x + ny*y = d, unit normal

function lineFromAxis(horizontal: boolean, offset: number): Line {
  return horizontal ? { nx: 0, ny: 1, d: offset } : { nx: 1, ny: 0, d: offset }
}

function lsPoint(lines: Line[], at: Pt): Pt | null {
  // minimise Σ (n·p − d)² ; need two clearly different directions
  let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0
  for (const l of lines) { a11 += l.nx * l.nx; a12 += l.nx * l.ny; a22 += l.ny * l.ny; b1 += l.nx * l.d; b2 += l.ny * l.d }
  let ok = false
  for (let i = 0; i < lines.length && !ok; i++) for (let j = i + 1; j < lines.length; j++) {
    const cross = Math.abs(lines[i].nx * lines[j].ny - lines[i].ny * lines[j].nx)
    if (cross > Math.sin((20 * Math.PI) / 180)) { ok = true; break }
  }
  if (!ok) return null
  const det = a11 * a22 - a12 * a12
  if (Math.abs(det) < 1e-9) return null
  const p = { x: (b1 * a22 - b2 * a12) / det, y: (a11 * b2 - a12 * b1) / det }
  return Math.hypot(p.x - at.x, p.y - at.y) <= MAX_NODE_MOVE_M ? p : null
}

export type FoldPlane = { a: number; b: number; c: number }

/** Closed-form signed area (shoelace) of a ring. */
export function ringArea(r: Pt[]): number {
  let s = 0
  for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; s += p.x * q.y - q.x * p.y }
  return s / 2
}

/**
 * Outline for every label in `grid`: each boundary between two sections (or a section and the
 * outside) is traced ONCE, straightened (Douglas–Peucker 0.5 m, near-axis segments snapped to
 * the house axes, interior folds put on the real fold line of the two planes) and shared by
 * both sides, so neighbours have no slivers or overlaps. A plane whose ring cannot be built or
 * whose area moves more than 25% from its cells is omitted (caller falls back to the raw trace).
 */
type Loops = { outer: Pt[]; holes: Pt[][] }

/** Zero-width cut from the outer ring to each hole so one ring carries the hole (shoelace area = outer − holes). */
function bridgeHoles(outer: Pt[], holes: Pt[][]): Pt[] {
  let ring = outer.slice()
  for (const hole of holes) {
    let bi = 0, bj = 0, bd = Infinity
    ring.forEach((p, i) => hole.forEach((q, j) => { const d = Math.hypot(p.x - q.x, p.y - q.y); if (d < bd) { bd = d; bi = i; bj = j } }))
    const h = [...hole.slice(bj), ...hole.slice(0, bj), hole[bj]]
    ring = [...ring.slice(0, bi + 1), ...h, ...ring.slice(bi)]
  }
  return ring
}

/**
 * Outline straightening (ROOF_MEASURE_STRAIGHTEN_OUTLINES, v2 only): the lidar points of each cell, in the house frame,
 * and the point density (returns per m²). With it, every exterior (eave / rake) edge is a straight line fit through
 * the OUTERMOST point of each boundary cell instead of the cell's outer side, which removes the edge-cell over-read.
 */
export type EdgePoints = { byCell: Map<string, LP[]>; density: number }

export type SharedOutlineResult = {
  outlines: Map<number, Pt[]>
  /** Final shared boundary between two sections, keyed `lo|hi` by section id (house frame, metres). Fold chains lie on the plane-plane intersection line. */
  pairChains: Map<string, Pt[][]>
}

export function sharedOutlines(grid: Map<string, number>, planes: FoldPlane[]): Map<number, Pt[]> {
  return sharedOutlinesDetailed(grid, planes).outlines
}

export function sharedOutlinesDetailed(grid: Map<string, number>, planes: FoldPlane[], edgePoints?: EdgePoints): SharedOutlineResult {
  const cellCount = new Map<number, number>()
  for (const id of Array.from(grid.values())) cellCount.set(id, (cellCount.get(id) || 0) + 1)
  const loopArea = (l: Loops) => ringArea(l.outer) + l.holes.reduce((a, h) => a + ringArea(h), 0)
  // planes whose rings cross themselves, their own holes, or a neighbour's ring ("bow-ties")
  const badPlanes = (m: Map<number, Loops>): Set<number> => {
    const bad = new Set<number>()
    const ids = Array.from(m.keys())
    for (const id of ids) {
      const l = m.get(id)!
      if (ringSelfIntersects(l.outer) || l.holes.some((h) => ringSelfIntersects(h) || ringsCross(l.outer, h))) bad.add(id)
      const cells = (cellCount.get(id) || 0) * CELL_M * CELL_M
      if (!(cells > 0) || Math.abs(loopArea(l) - cells) / cells > 0.15) bad.add(id)
    }
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      if (bad.has(ids[i]) && bad.has(ids[j])) continue
      if (ringsCross(m.get(ids[i])!.outer, m.get(ids[j])!.outer)) { bad.add(ids[i]); bad.add(ids[j]) }
    }
    return bad
  }
  // 1) straightened (axis snap, fold lines, moved junctions; with edgePoints: eaves/rakes through the outermost
  // points); 2) if anything crosses, plain simplification with every junction left on the grid; 3) still bad →
  // that plane is omitted (the caller keeps its raw traced outline).
  let built = buildLoops(grid, planes, false, edgePoints)
  let bad = badPlanes(built.loops)
  if (bad.size && edgePoints) {
    // the point-fitted edges made something cross: the same straight build without them (plain v2) first
    built = buildLoops(grid, planes, false)
    bad = badPlanes(built.loops)
  }
  if (bad.size) {
    built = buildLoops(grid, planes, true)
    bad = badPlanes(built.loops)
  }
  const outlines = new Map<number, Pt[]>()
  for (const [id, l] of Array.from(built.loops.entries())) {
    if (bad.has(id)) continue
    outlines.set(id, l.holes.length ? bridgeHoles(l.outer, l.holes) : l.outer)
  }
  const pairChains = new Map<string, Pt[][]>()
  for (const [k, list] of Array.from(built.pairs.entries())) {
    const [a, b] = k.split('|').map(Number)
    if (bad.has(a) || bad.has(b)) continue
    pairChains.set(k, list)
  }
  return { outlines, pairChains }
}

/** Expected gap between the outermost return in a 0.5 m boundary cell and the true edge: median of an exponential with rate density × CELL. */
export function edgeGapM(density: number): number {
  if (!(density > 0)) return 0
  return Math.min(CELL_M / 2, Math.LN2 / (density * CELL_M))
}

type EdgeSample = { e: number; cellE: number; out: Pt }

/** One sample per unit boundary step of an exterior chain between raw vertices lo..hi: the outermost point of the inside cell. */
function exteriorSamples(chain: Chain, lo: number, hi: number, label: number, grid: Map<string, number>, ep: EdgePoints): EdgeSample[] {
  const onLeft = chain.left === label
  const out: EdgeSample[] = []
  for (let t = lo; t < hi; t++) {
    const [ai, aj] = chain.verts[t], [bi, bj] = chain.verts[t + 1]
    const dx = bi - ai, dy = bj - aj
    if (Math.abs(dx) + Math.abs(dy) !== 1) continue
    const n = onLeft ? { x: -dy, y: dx } : { x: dy, y: -dx } // into the section
    const ci = Math.floor((ai + bi) / 2 + n.x * 0.5), cj = Math.floor((aj + bj) / 2 + n.y * 0.5)
    const ck = key(ci, cj)
    if (grid.get(ck) !== label) continue
    const pts = ep.byCell.get(ck)
    if (!pts || pts.length === 0) continue
    const o = { x: -n.x, y: -n.y }
    let be = -Infinity
    for (const p of pts) { const e = p.x * o.x + p.y * o.y; if (e > be) be = e }
    const cellE = (((ai + bi) / 2) * o.x + ((aj + bj) / 2) * o.y) * CELL_M
    out.push({ e: be, cellE, out: o })
  }
  return out
}

const medianOf = (xs: number[]) => { const v = xs.slice().sort((a, b) => a - b); return v[Math.floor(v.length / 2)] }

/** At least 3 m of edge before its points move it (short jogs at hip corners stay on the cell trace). */
const MIN_EDGE_SAMPLES = 6
/** A point fit may move an edge at most this far from the cell trace. */
const MAX_EDGE_SHIFT_M = 0.35
/** Straightening: junctions closer than this after moving are one point. */
const NODE_MERGE_M = 0.15

/**
 * The straight line an axis (H / V in the house frame) exterior edge runs along: same direction, moved to the outermost
 * points + the expected gap, never past the cells' outer side. Diagonal exterior edges keep the cell trace (fitting them
 * made bow-ties at hip corners on the synthetic scenes).
 */
function exteriorLine(kind: 'H' | 'V', samples: EdgeSample[], gap: number): Line | null {
  const want = kind === 'H' ? 'y' : 'x'
  const sel = samples.filter((s) => (want === 'y' ? s.out.x === 0 : s.out.y === 0))
  if (sel.length < MIN_EDGE_SAMPLES) return null
  const sign = medianOf(sel.map((s) => (want === 'y' ? s.out.y : s.out.x)))
  const same = sel.filter((s) => (want === 'y' ? s.out.y : s.out.x) === sign)
  if (same.length < MIN_EDGE_SAMPLES) return null
  const d = Math.min(medianOf(same.map((s) => s.e)) + gap, medianOf(same.map((s) => s.cellE)))
  return want === 'y' ? { nx: 0, ny: sign, d } : { nx: sign, ny: 0, d }
}

function buildLoops(grid: Map<string, number>, planes: FoldPlane[], plain: boolean, edgePoints?: EdgePoints): { loops: Map<number, Loops>; pairs: Map<string, Pt[][]> } {
  const straighten = !plain && edgePoints != null
  const gap = edgePoints ? edgeGapM(edgePoints.density) : 0
  // directed boundary edges, label on the left
  type DEdge = { u: string; v: string; left: number; right: number }
  const edges: DEdge[] = []
  const ensureVert = (i: number, j: number) => key(i, j)
  for (const [k, L] of Array.from(grid.entries())) {
    const [i, j] = unkey(k)
    const sides: [number, number, number, number, number, number][] = [
      [i, j - 1, i, j, i + 1, j], [i + 1, j, i + 1, j, i + 1, j + 1], [i, j + 1, i + 1, j + 1, i, j + 1], [i - 1, j, i, j + 1, i, j],
    ]
    for (const [ni, nj, ax, ay, bx, by] of sides) {
      const N = grid.get(key(ni, nj))
      if (N === L) continue
      edges.push({ u: ensureVert(ax, ay), v: ensureVert(bx, by), left: L, right: N ?? -1 })
    }
  }
  // undirected segments: collapse twins (u>v with v>u)
  const seg = new Map<string, { a: string; b: string; left: number; right: number }>()
  for (const e of edges) {
    const fwd = `${e.u}>${e.v}`, rev = `${e.v}>${e.u}`
    if (seg.has(rev)) continue
    seg.set(fwd, { a: e.u, b: e.v, left: e.left, right: e.right })
  }
  const pairKey = (s: { left: number; right: number }) => (s.left < s.right ? `${s.left}|${s.right}` : `${s.right}|${s.left}`)
  const inc = new Map<string, string[]>()
  for (const [sk, s] of Array.from(seg.entries())) {
    for (const v of [s.a, s.b]) { const l = inc.get(v) ?? []; l.push(sk); inc.set(v, l) }
  }
  const isNode = (v: string) => {
    const l = inc.get(v)!
    if (l.length !== 2) return true
    return pairKey(seg.get(l[0])!) !== pairKey(seg.get(l[1])!)
  }
  const used = new Set<string>()
  const chains: Chain[] = []
  const walk = (start: string, firstSeg: string) => {
    const verts = [start]
    let cur = start, sk = firstSeg
    const s0 = seg.get(sk)!
    const forward = s0.a === start
    const left = forward ? s0.left : s0.right
    const right = forward ? s0.right : s0.left
    for (let guard = 0; guard < 200000; guard++) {
      used.add(sk)
      const s = seg.get(sk)!
      const nxt = s.a === cur ? s.b : s.a
      verts.push(nxt)
      cur = nxt
      if (isNode(cur) || cur === start) break
      const nextSeg = inc.get(cur)!.find((x) => !used.has(x))
      if (!nextSeg) break
      sk = nextSeg
    }
    chains.push({ verts: verts.map((v) => unkey(v) as [number, number]), left, right, closed: cur === start })
  }
  for (const v of Array.from(inc.keys())) {
    if (!isNode(v)) continue
    for (const sk of inc.get(v)!) if (!used.has(sk)) walk(v, sk)
  }
  for (const [sk, s] of Array.from(seg.entries())) if (!used.has(sk)) walk(s.a, sk) // pure loops

  const toM = ([i, j]: [number, number]): Pt => ({ x: i * CELL_M, y: j * CELL_M })
  const foldLine = (A: number, B: number): Line | null => {
    if (A < 0 || B < 0) return null
    const pa = planes[A], pb = planes[B]
    if (!pa || !pb) return null
    const gx = pa.a - pb.a, gy = pa.b - pb.b
    const g = Math.hypot(gx, gy)
    if (g < 0.05) return null // near-parallel planes: a step, not a fold
    return { nx: gx / g, ny: gy / g, d: (pb.c - pa.c) / g }
  }

  type Built = { chain: Chain; raw: Pt[]; keepIdx: number[]; pts: Pt[]; fold: Line | null; kinds: ('H' | 'V' | 'D')[]; lines: (Line | null)[] }
  const built: Built[] = chains.map((chain) => {
    const raw = chain.verts.map(toM)
    const keepIdx = chain.closed ? [0, raw.length - 1] : dpKeepIndices(raw, DP_TOL_M)
    let idx = keepIdx
    if (chain.closed) {
      // closed loop with no node: split at the farthest vertex so both halves simplify
      let far = 1, fd = 0
      raw.forEach((p, i) => { const d = Math.hypot(p.x - raw[0].x, p.y - raw[0].y); if (d > fd) { fd = d; far = i } })
      const a = dpKeepIndices(raw.slice(0, far + 1), DP_TOL_M)
      const b = dpKeepIndices(raw.slice(far), DP_TOL_M).map((i) => i + far)
      idx = Array.from(new Set([...a, ...b])).sort((x, y) => x - y)
    }
    const pts = idx.map((i) => ({ ...raw[i] }))
    // interior fold: use the real fold line when the whole chain lies on it
    let fold: Line | null = foldLine(chain.left, chain.right)
    if (fold) {
      const dev = Math.max(...raw.map((p) => Math.abs(fold!.nx * p.x + fold!.ny * p.y - fold!.d)))
      if (dev > 0.8) fold = null
    }
    const kinds: ('H' | 'V' | 'D')[] = []
    const lines: (Line | null)[] = []
    for (let s = 0; s + 1 < pts.length; s++) {
      const k = fold ? 'D' : axisKind(pts[s], pts[s + 1])
      kinds.push(k)
      if (fold) { lines.push(fold); continue }
      if (k === 'D') { lines.push(null); continue }
      const lo = idx[s], hi = idx[s + 1]
      const exteriorLabel = chain.right < 0 ? chain.left : chain.left < 0 ? chain.right : -1
      if (straighten && edgePoints && exteriorLabel >= 0) {
        // eave / rake: a straight line through the outermost lidar points (falls back to the cell trace below)
        const fit = exteriorLine(k, exteriorSamples(chain, lo, hi, exteriorLabel, grid, edgePoints), gap)
        if (fit) {
          const span = raw.slice(lo, hi + 1)
          const traced = lineFromAxis(k === 'H', span.reduce((a, p) => a + (k === 'H' ? p.y : p.x), 0) / span.length)
          // same line in the traced form (normal +1): how far the points moved it
          const fitD = (k === 'H' ? fit.ny : fit.nx) * fit.d
          if (Math.abs(fitD - traced.d) <= MAX_EDGE_SHIFT_M) { lines.push(fit); continue }
        }
      }
      // axis line offset: mean of the raw points between the two kept vertices
      const span = raw.slice(lo, hi + 1)
      const off = span.reduce((a, p) => a + (k === 'H' ? p.y : p.x), 0) / span.length
      lines.push(lineFromAxis(k === 'H', off))
    }
    return { chain, raw, keepIdx: idx, pts, fold, kinds, lines }
  })

  // node relocation: intersect the lines of the segments that end at each node
  const nodeLines = new Map<string, Line[]>()
  const nodePos = new Map<string, Pt>()
  const addLine = (v: [number, number], l: Line | null) => {
    if (!l) return
    const k = key(v[0], v[1])
    const arr = nodeLines.get(k) ?? []
    arr.push(l)
    nodeLines.set(k, arr)
  }
  for (const b of built) {
    if (b.chain.closed || b.pts.length < 2) continue
    addLine(b.chain.verts[0], b.lines[0])
    addLine(b.chain.verts[b.chain.verts.length - 1], b.lines[b.lines.length - 1])
  }
  for (const [k, ls] of plain ? [] : Array.from(nodeLines.entries())) {
    const orig = toM(unkey(k) as [number, number])
    const p = lsPoint(ls, orig)
    if (p) nodePos.set(k, p)
  }
  if (straighten) {
    // two junctions moved onto (almost) the same spot become one point, or the rings around them pinch into slivers
    const ends = new Set<string>()
    for (const b of built) {
      if (b.chain.closed) continue
      const v0 = b.chain.verts[0], v1 = b.chain.verts[b.chain.verts.length - 1]
      ends.add(key(v0[0], v0[1]))
      ends.add(key(v1[0], v1[1]))
    }
    const all = Array.from(ends).map((k) => ({ k, p: nodePos.get(k) ?? toM(unkey(k) as [number, number]) }))
    const parent = all.map((_, i) => i)
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      if (Math.hypot(all[i].p.x - all[j].p.x, all[i].p.y - all[j].p.y) <= NODE_MERGE_M) parent[find(j)] = find(i)
    }
    const groups = new Map<number, number[]>()
    all.forEach((_, i) => { const r = find(i); const g = groups.get(r); if (g) g.push(i); else groups.set(r, [i]) })
    for (const g of Array.from(groups.values())) {
      if (g.length < 2) continue
      const m = { x: g.reduce((a, i) => a + all[i].p.x, 0) / g.length, y: g.reduce((a, i) => a + all[i].p.y, 0) / g.length }
      for (const i of g) nodePos.set(all[i].k, m)
    }
  }
  const nodeAt = (v: [number, number]) => nodePos.get(key(v[0], v[1])) ?? toM(v)

  // final chain geometry
  const finalChain = new Map<Chain, Pt[]>()
  for (const b of built) {
    const { chain } = b
    let pts = b.pts.map((p) => ({ ...p }))
    if (!chain.closed) { pts[0] = nodeAt(chain.verts[0]); pts[pts.length - 1] = nodeAt(chain.verts[chain.verts.length - 1]) }
    if (plain) {
      // DP simplification only: junctions stay on the grid, nothing is moved
    } else if (b.fold && !chain.closed) {
      pts = [pts[0], pts[pts.length - 1]]
    } else {
      // snap interior vertices onto their axis lines; H/V corners become exact intersections
      const L = b.lines
      for (let v = 1; v < pts.length - 1; v++) {
        const before = L[v - 1], after = L[v]
        const kb = b.kinds[v - 1], ka = b.kinds[v]
        if (before && after && kb !== ka && kb !== 'D' && ka !== 'D') {
          const det = before.nx * after.ny - before.ny * after.nx
          if (Math.abs(det) > 1e-6) pts[v] = { x: (before.d * after.ny - before.ny * after.d) / det, y: (before.nx * after.d - before.d * after.nx) / det }
        } else if (before && kb !== 'D') {
          // straightening's point-fit lines may face either way; the traced lines always face +x / +y (unchanged maths)
          pts[v] = straighten ? projectOnto(before, pts[v]) : kb === 'H' ? { x: pts[v].x, y: before.d } : { x: before.d, y: pts[v].y }
        } else if (after && ka !== 'D') {
          pts[v] = straighten ? projectOnto(after, pts[v]) : ka === 'H' ? { x: pts[v].x, y: after.d } : { x: after.d, y: pts[v].y }
        }
      }
      // a closed loop's start vertex is a corner too: square it, then close the ring on the same point
      if (chain.closed && L.length >= 2) {
        const before = L[L.length - 1], after = L[0]
        const kb = b.kinds[L.length - 1], ka = b.kinds[0]
        if (before && after && kb !== ka && kb !== 'D' && ka !== 'D') {
          const det = before.nx * after.ny - before.ny * after.nx
          if (Math.abs(det) > 1e-6) pts[0] = { x: (before.d * after.ny - before.ny * after.d) / det, y: (before.nx * after.d - before.d * after.nx) / det }
        }
        pts[pts.length - 1] = { ...pts[0] }
      }
      // drop vertices that became collinear duplicates
      pts = pts.filter((p, i) => i === 0 || i === pts.length - 1 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 0.05)
    }
    finalChain.set(chain, pts)
  }

  // assemble each plane's rings from the chains that have it on the left: the biggest
  // counter-clockwise loop is the outer ring, clockwise loops are holes (an enclosed dormer)
  const out = new Map<number, Loops>()
  const byLabel = new Map<number, { chain: Chain; pts: Pt[] }[]>()
  for (const b of built) {
    const pts = finalChain.get(b.chain)!
    const push = (label: number, p: Pt[]) => {
      if (label < 0) return
      const l = byLabel.get(label) ?? []
      l.push({ chain: b.chain, pts: p })
      byLabel.set(label, l)
    }
    push(b.chain.left, pts)
    push(b.chain.right, pts.slice().reverse())
  }
  const pairs = new Map<string, Pt[][]>()
  for (const b of built) {
    const { left, right } = b.chain
    if (left < 0 || right < 0) continue
    const pk = left < right ? `${left}|${right}` : `${right}|${left}`
    const l = pairs.get(pk) ?? []
    l.push(finalChain.get(b.chain)!)
    pairs.set(pk, l)
  }
  for (const [label, list] of Array.from(byLabel.entries())) {
    const q = (p: Pt) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`
    const unusedIdx = new Set(list.map((_, i) => i))
    const startMap = new Map<string, number[]>()
    list.forEach((c, i) => { const k = q(c.pts[0]); const l = startMap.get(k) ?? []; l.push(i); startMap.set(k, l) })
    let outer: Pt[] = []
    const holes: Pt[][] = []
    let broken = false
    while (unusedIdx.size) {
      const first = unusedIdx.values().next().value as number
      unusedIdx.delete(first)
      const ring: Pt[] = [...list[first].pts]
      let endKey = q(list[first].pts[list[first].pts.length - 1])
      const startKey = q(list[first].pts[0])
      for (let g = 0; g < list.length + 2 && endKey !== startKey; g++) {
        const nxt = (startMap.get(endKey) ?? []).find((i) => unusedIdx.has(i))
        if (nxt == null) break
        unusedIdx.delete(nxt)
        ring.push(...list[nxt].pts.slice(1))
        endKey = q(list[nxt].pts[list[nxt].pts.length - 1])
      }
      if (endKey !== startKey) { broken = true; continue }
      ring.pop() // closing duplicate
      if (straighten) {
        // drop repeated points (merged junctions, zero-length fold ends)
        for (let i = ring.length - 1; i >= 0 && ring.length > 3; i--) {
          const q = ring[(i + 1) % ring.length]
          if (Math.hypot(ring[i].x - q.x, ring[i].y - q.y) < 0.02) ring.splice(i, 1)
        }
      }
      if (ring.length < 3) continue
      const a = ringArea(ring)
      if (a > 0) { if (outer.length) broken = true; outer = ring } else if (a < 0) holes.push(ring)
    }
    if (outer.length >= 3 && !broken) out.set(label, { outer, holes })
  }
  return { loops: out, pairs }
}

/** Foot of the perpendicular from p onto line l. */
function projectOnto(l: Line, p: Pt): Pt {
  const r = l.nx * p.x + l.ny * p.y - l.d
  return { x: p.x - r * l.nx, y: p.y - r * l.ny }
}

/** Plan length of a polyline (metres). */
export function polylineLength(pts: Pt[]): number {
  let l = 0
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  return l
}

// ── Line typing from how two planes meet (ROOF_MEASURE_LIDAR_LINE_TYPING, v2 only) ─────────────────────────────
/**
 * Fixed before any real-roof run (2026-12-02): a fold holds when the points near the line sit on the crease surface
 * within max(FOLD_FIT_SIGMAS × σ, FOLD_FIT_FLOOR_M), σ = the larger of the two planes' own fit RMS. USGS QL1 vertical
 * noise is ~0.05–0.10 m, so this lands at ~0.15–0.30 m; a real step is a wall, whose low side sits a wall height off
 * any crease surface.
 */
export const FOLD_FIT_SIGMAS = 3
export const FOLD_FIT_FLOOR_M = 0.1
/** Points within this distance of the shared boundary (each side) are the evidence. */
export const FOLD_BAND_M = 1.0
/** Fewer points than this → no call (the caller keeps its old rule). */
export const FOLD_MIN_POINTS = 10
/** Below this pitch a plane has no reliable downslope direction → no call. */
export const FOLD_MIN_PITCH_DEG = 2

export type BoundarySample = { x: number; y: number; /** unit normal from A's side to B's side */ nx: number; ny: number }
export type FoldCall = 'convex' | 'concave' | 'step' | 'pitch_break' | null

/**
 * Type one shared boundary between plane A and plane B from how they meet, not from where the grid put the boundary:
 *  - downslope of both planes points AWAY from the line → convex candidate (ridge / hip);
 *  - both point TOWARD it → concave candidate (valley);
 *  - one toward, one away (both drain the same way) → 'pitch_break' (a step / flashing line, never cap);
 *  - a candidate fold holds only if the lidar points near the line (each side) sit on the crease surface — the LOWER of
 *    the two planes for a convex fold, the HIGHER for a concave one — else 'step' (a wall between them).
 * The crease surface does not care where the label boundary sits, so a boundary 0.5 m off the true crease (cells,
 * smoothing) no longer reads as a height gap. Pure.
 */
export function typeBoundaryFromPoints(
  A: FoldPlane,
  B: FoldPlane,
  samples: BoundarySample[],
  near: { x: number; y: number; z: number; side: 'A' | 'B' }[],
  sigma: number
): FoldCall {
  if (samples.length === 0) return null
  const pitch = (p: FoldPlane) => (Math.atan(Math.hypot(p.a, p.b)) * 180) / Math.PI
  if (pitch(A) < FOLD_MIN_PITCH_DEG || pitch(B) < FOLD_MIN_PITCH_DEG) return null
  // The line's own normal (plan): perpendicular to where the two planes are equal, turned to point from A's side to B's
  // (the mean of the grid samples' normals). Per-sample grid normals are axis steps on a diagonal line, useless for this.
  const gx = A.a - B.a, gy = A.b - B.b
  const g = Math.hypot(gx, gy)
  if (g < 1e-3) return null
  const mx = samples.reduce((t, s) => t + s.nx, 0), my = samples.reduce((t, s) => t + s.ny, 0)
  const sign = gx * mx + gy * my >= 0 ? 1 : -1
  const nx = (sign * gx) / g, ny = (sign * gy) / g
  // downslope = −gradient; A drains away from the line when it points against n (A → B), B when it points along n
  const aOut = -(A.a * nx + A.b * ny) < 0
  const bOut = -(B.a * nx + B.b * ny) > 0
  if (aOut !== bOut) return 'pitch_break'
  const nearA = near.filter((p) => p.side === 'A'), nearB = near.filter((p) => p.side === 'B')
  if (nearA.length < FOLD_MIN_POINTS / 2 || nearB.length < FOLD_MIN_POINTS / 2 || near.length < FOLD_MIN_POINTS) return null
  const convex = aOut && bOut
  const crease = (x: number, y: number) => {
    const za = A.a * x + A.b * y + A.c, zb = B.a * x + B.b * y + B.c
    return convex ? Math.min(za, zb) : Math.max(za, zb)
  }
  const med = (xs: number[]) => { const v = xs.slice().sort((p, q) => p - q); return v[Math.floor(v.length / 2)] }
  const off = (pts: typeof near) => med(pts.map((p) => Math.abs(p.z - crease(p.x, p.y))))
  const tol = Math.max(FOLD_FIT_SIGMAS * (Number.isFinite(sigma) && sigma > 0 ? sigma : 0), FOLD_FIT_FLOOR_M)
  // each side on its own: on a wall step only the low side is off the crease, which a pooled median could hide
  if (Math.max(off(nearA), off(nearB)) > tol) return 'step'
  return convex ? 'convex' : 'concave'
}
