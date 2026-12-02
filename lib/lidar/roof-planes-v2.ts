/**
 * Lidar roof v2 helpers (behind ROOF_MEASURE_LIDAR_V2). Pure; used only from measureRoofOnce's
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

/** Tukey-biweight robust plane fit (a few reweighting passes) + quality stats. */
export function robustFit(pts: LP[], start?: Coef): { coef: Coef; fit: Omit<PlaneFit, 'refit' | 'pointCount'> } | null {
  if (pts.length < 6) return null
  let c = fitPlaneW(pts, pts.map(() => 1)) ?? start ?? null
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
  return { coef: c, fit: { rms, inliers: inl.length, pitchSeDegrees } }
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
const AXIS_TOL_DEG = 12
const DP_TOL_M = 0.5
const MAX_NODE_MOVE_M = 1.0

function dpOpen(p: Pt[], tol: number): number[] {
  const keep = new Set<number>([0, p.length - 1])
  const rec = (a: number, b: number) => {
    if (b <= a + 1) return
    const dx = p[b].x - p[a].x, dy = p[b].y - p[a].y
    const len = Math.hypot(dx, dy) || 1e-9
    let md = 0, mi = -1
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dx * (p[a].y - p[i].y) - (p[a].x - p[i].x) * dy) / len
      if (d > md) { md = d; mi = i }
    }
    if (md > tol && mi >= 0) { keep.add(mi); rec(a, mi); rec(mi, b) }
  }
  rec(0, p.length - 1)
  return Array.from(keep).sort((a, b) => a - b)
}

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
export function sharedOutlines(grid: Map<string, number>, planes: FoldPlane[]): Map<number, Pt[]> {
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
  const axisKind = (a: Pt, b: Pt): 'H' | 'V' | 'D' => {
    const ang = (Math.atan2(Math.abs(b.y - a.y), Math.abs(b.x - a.x)) * 180) / Math.PI
    if (ang <= AXIS_TOL_DEG) return 'H'
    if (ang >= 90 - AXIS_TOL_DEG) return 'V'
    return 'D'
  }

  type Built = { chain: Chain; raw: Pt[]; keepIdx: number[]; pts: Pt[]; fold: Line | null; kinds: ('H' | 'V' | 'D')[]; lines: (Line | null)[] }
  const built: Built[] = chains.map((chain) => {
    const raw = chain.verts.map(toM)
    const keepIdx = chain.closed ? [0, raw.length - 1] : dpOpen(raw, DP_TOL_M)
    let idx = keepIdx
    if (chain.closed) {
      // closed loop with no node: split at the farthest vertex so both halves simplify
      let far = 1, fd = 0
      raw.forEach((p, i) => { const d = Math.hypot(p.x - raw[0].x, p.y - raw[0].y); if (d > fd) { fd = d; far = i } })
      const a = dpOpen(raw.slice(0, far + 1), DP_TOL_M)
      const b = dpOpen(raw.slice(far), DP_TOL_M).map((i) => i + far)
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
      // axis line offset: mean of the raw points between the two kept vertices
      const lo = idx[s], hi = idx[s + 1]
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
  for (const [k, ls] of Array.from(nodeLines.entries())) {
    const orig = toM(unkey(k) as [number, number])
    const p = lsPoint(ls, orig)
    if (p) nodePos.set(k, p)
  }
  const nodeAt = (v: [number, number]) => nodePos.get(key(v[0], v[1])) ?? toM(v)

  // final chain geometry
  const finalChain = new Map<Chain, Pt[]>()
  for (const b of built) {
    const { chain } = b
    let pts = b.pts.map((p) => ({ ...p }))
    if (!chain.closed) { pts[0] = nodeAt(chain.verts[0]); pts[pts.length - 1] = nodeAt(chain.verts[chain.verts.length - 1]) }
    if (b.fold && !chain.closed) {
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
          pts[v] = kb === 'H' ? { x: pts[v].x, y: before.d } : { x: before.d, y: pts[v].y }
        } else if (after && ka !== 'D') {
          pts[v] = ka === 'H' ? { x: pts[v].x, y: after.d } : { x: after.d, y: pts[v].y }
        }
      }
      // drop vertices that became collinear duplicates
      pts = pts.filter((p, i) => i === 0 || i === pts.length - 1 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 0.05)
    }
    finalChain.set(chain, pts)
  }

  // assemble each plane's outer ring from the chains that have it on the left
  const out = new Map<number, Pt[]>()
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
  const cellCount = new Map<number, number>()
  for (const id of Array.from(grid.values())) cellCount.set(id, (cellCount.get(id) || 0) + 1)
  for (const [label, list] of Array.from(byLabel.entries())) {
    const q = (p: Pt) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`
    const unusedIdx = new Set(list.map((_, i) => i))
    const startMap = new Map<string, number[]>()
    list.forEach((c, i) => { const k = q(c.pts[0]); const l = startMap.get(k) ?? []; l.push(i); startMap.set(k, l) })
    let best: Pt[] = [], bestA = 0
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
      if (endKey !== startKey) continue
      ring.pop() // closing duplicate
      const a = ringArea(ring)
      if (a > bestA) { bestA = a; best = ring }
    }
    const cellsM2 = (cellCount.get(label) || 0) * CELL_M * CELL_M
    if (best.length >= 3 && cellsM2 > 0 && Math.abs(bestA - cellsM2) / cellsM2 <= 0.25) out.set(label, best)
  }
  return out
}
