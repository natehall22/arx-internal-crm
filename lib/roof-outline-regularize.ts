/**
 * Straight-edge regularization for Google Solar mask outlines (`solar_mask_plane` /
 * `solar_mask_whole`), behind ROOF_MEASURE_LIDAR_V2. The mask contour is a raster trace: edges
 * wobble, corners are not square, neighbouring faces do not share their seam. Humans look at the
 * photo and draw straight lines. This does the same, in order:
 *   1. find the house's own axes (edge-length-weighted circular mean of 4× the edge angle);
 *   2. simplify each ring (Douglas–Peucker) and square near-axis edges onto exact H/V lines,
 *      corners become exact intersections (hips stay diagonal);
 *   3. weld vertices of different faces that are within 0.6 m and drop a vertex that sits within
 *      0.5 m of a neighbour's edge onto that edge (so the seam is one shared line);
 *   4. refuse: a ring that crosses itself, moves its area by > 15%, or a result where faces now
 *      cross each other keeps its original outline (whole set reverts if faces newly cross).
 * Pure; lat/lng in, lat/lng out. Never touches manual drawing.
 */
import { ringSelfIntersects, ringsCross, signedArea, type P2 } from './lidar/ring-geometry'

export type LL = { lat: number; lng: number }
type VP = P2 & { fx?: boolean; fy?: boolean } // fx / fy: that coordinate sits on a squared line
type Ring = VP[]

const M_PER_DEG = 111_320
const AXIS_TOL_DEG = 12
const DP_TOL_M = 0.3
const WELD_M = 0.6
const EDGE_SNAP_M = 0.5
const MAX_AREA_CHANGE = 0.15
const MIN_AXIS_STRENGTH = 0.35
const ELIGIBLE = new Set(['solar_mask_plane', 'solar_mask_whole'])

function dp(p: P2[], tol: number): P2[] {
  if (p.length < 3) return p
  const a = p[0], b = p[p.length - 1]
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1e-9
  let md = 0, mi = -1
  for (let i = 1; i < p.length - 1; i++) {
    const d = Math.abs((b.x - a.x) * (a.y - p[i].y) - (a.x - p[i].x) * (b.y - a.y)) / len
    if (d > md) { md = d; mi = i }
  }
  if (md <= tol || mi < 0) return [a, b]
  return [...dp(p.slice(0, mi + 1), tol).slice(0, -1), ...dp(p.slice(mi), tol)]
}

function simplifyClosed(ring: Ring, tol: number): Ring {
  if (ring.length < 4) return ring
  let far = 1, fd = 0
  ring.forEach((p, i) => { const d = Math.hypot(p.x - ring[0].x, p.y - ring[0].y); if (d > fd) { fd = d; far = i } })
  const a = dp(ring.slice(0, far + 1), tol)
  const b = dp([...ring.slice(far), ring[0]], tol)
  return [...a.slice(0, -1), ...b.slice(0, -1)]
}

type Kind = 'H' | 'V' | 'D'
const kindOf = (a: P2, b: P2): Kind => {
  const ang = (Math.atan2(Math.abs(b.y - a.y), Math.abs(b.x - a.x)) * 180) / Math.PI
  return ang <= AXIS_TOL_DEG ? 'H' : ang >= 90 - AXIS_TOL_DEG ? 'V' : 'D'
}

type Seg = { kind: Kind; first: number; last: number; offset: number; lo: number; hi: number }
type Segmented = { pts: Ring; segs: Seg[] | null }

/** Simplify one closed ring and split it into runs of H / V / diagonal edges (rotated frame: axes are x and y). */
function segmentRing(ring: Ring, snap: boolean): Segmented {
  const pts = simplifyClosed(ring, DP_TOL_M)
  const n = pts.length
  if (n < 3 || !snap) return { pts, segs: null }
  const kinds = pts.map((p, i) => kindOf(p, pts[(i + 1) % n]))
  // start at an edge whose kind differs from the previous so runs do not wrap
  let start = 0
  for (let i = 0; i < n; i++) if (kinds[i] !== kinds[(i + n - 1) % n] || kinds[i] === 'D') { start = i; break }
  const segs: Seg[] = []
  let i = 0
  while (i < n) {
    const e = (start + i) % n
    const k = kinds[e]
    let j = i
    if (k !== 'D') while (j + 1 < n && kinds[(start + j + 1) % n] === k) j++
    // run covers edges i..j
    let wsum = 0, osum = 0, lo = Infinity, hi = -Infinity
    for (let t = i; t <= j; t++) {
      const a = pts[(start + t) % n], b = pts[(start + t + 1) % n]
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      wsum += len
      osum += len * (k === 'H' ? (a.y + b.y) / 2 : (a.x + b.x) / 2)
      const u = k === 'H' ? [a.x, b.x] : [a.y, b.y]
      lo = Math.min(lo, u[0], u[1]); hi = Math.max(hi, u[0], u[1])
    }
    segs.push({ kind: k, first: (start + i) % n, last: (start + j + 1) % n, offset: k === 'D' ? 0 : osum / (wsum || 1), lo, hi })
    i = j + 1
  }
  // a short diagonal between two axis runs is a chamfered corner from the raster trace: drop it so
  // the corner becomes the exact intersection of its two lines
  const SHORT_D_M = 1.2
  let kept = segs
  for (let guard = 0; guard < segs.length; guard++) {
    const idxShort = kept.findIndex((sg, k) => {
      if (sg.kind !== 'D' || kept.length <= 3) return false
      const a = pts[sg.first], b = pts[sg.last]
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      return len < SHORT_D_M && (kept[(k + kept.length - 1) % kept.length].kind !== 'D' || kept[(k + 1) % kept.length].kind !== 'D')
    })
    if (idxShort < 0) break
    kept = kept.filter((_, k) => k !== idxShort)
  }
  return kept.length < 3 ? { pts, segs: null } : { pts, segs: kept }
}

/**
 * Lines of different faces that run the same way, lie within WELD_M of each other and overlap along
 * their length are ONE line: they get the length-weighted mean offset (this is the shared seam /
 * the shared gable end), so the squared rings keep exact right angles after sharing.
 */
function shareLines(all: Segmented[]): void {
  const refs: { s: Seg; w: number; ring: number }[] = []
  all.forEach((g, r) => g.segs?.forEach((s) => { if (s.kind !== 'D') refs.push({ s, w: Math.max(0.1, s.hi - s.lo), ring: r }) }))
  const parent = refs.map((_, k) => k)
  const root = (k: number): number => (parent[k] === k ? k : (parent[k] = root(parent[k])))
  for (let a = 0; a < refs.length; a++) for (let b = a + 1; b < refs.length; b++) {
    const A = refs[a], B = refs[b]
    if (A.ring === B.ring || A.s.kind !== B.s.kind) continue
    if (Math.abs(A.s.offset - B.s.offset) > WELD_M) continue
    if (Math.min(A.s.hi, B.s.hi) - Math.max(A.s.lo, B.s.lo) < -WELD_M) continue
    parent[root(a)] = root(b)
  }
  const acc = new Map<number, { o: number; w: number }>()
  refs.forEach((r, k) => { const g = root(k); const c = acc.get(g) ?? { o: 0, w: 0 }; c.o += r.s.offset * r.w; c.w += r.w; acc.set(g, c) })
  refs.forEach((r, k) => { const c = acc.get(root(k))!; r.s.offset = c.o / c.w })
}

/** Where the diagonal line a→b crosses the squared line (kind, offset); null if near-parallel or far from `near`. */
function hitAxis(kind: Kind, offset: number, a: P2, b: P2, near: P2): P2 | null {
  const d = kind === 'H' ? b.y - a.y : b.x - a.x
  if (Math.abs(d) < 1e-6) return null
  const t = ((kind === 'H' ? offset - a.y : offset - a.x)) / d
  const q = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }
  return Math.hypot(q.x - near.x, q.y - near.y) <= 1.5 ? q : null
}

/** Rebuild a ring from its (possibly shared) squared lines: exact intersections, diagonals free. */
function squareRing(g: Segmented): Ring {
  const { pts, segs } = g
  const n = pts.length
  if (!segs) return pts
  // each segment has a start point and an end point; consecutive segments share a vertex
  const out: Ring = []
  for (let s = 0; s < segs.length; s++) {
    const prev = segs[(s + segs.length - 1) % segs.length]
    const cur = segs[s]
    const v = pts[cur.first] // the vertex where prev ends and cur starts
    let p: VP = { ...v }
    if (prev.kind !== 'D' && cur.kind !== 'D' && prev.kind !== cur.kind) {
      p = prev.kind === 'H' ? { x: cur.offset, y: prev.offset } : { x: prev.offset, y: cur.offset }
      p.fx = true; p.fy = true
    } else if (prev.kind !== 'D' && cur.kind === 'D') {
      p = prev.kind === 'H' ? { x: v.x, y: prev.offset, fy: true } : { x: prev.offset, y: v.y, fx: true }
      const hit = hitAxis(prev.kind, prev.offset, pts[cur.first], pts[cur.last], v)
      if (hit) p = { ...hit, fx: prev.kind === 'V', fy: prev.kind === 'H' }
    } else if (cur.kind !== 'D' && prev.kind === 'D') {
      p = cur.kind === 'H' ? { x: v.x, y: cur.offset, fy: true } : { x: cur.offset, y: v.y, fx: true }
      const hit = hitAxis(cur.kind, cur.offset, pts[prev.first], pts[prev.last], v)
      if (hit) p = { ...hit, fx: cur.kind === 'V', fy: cur.kind === 'H' }
    } else if (prev.kind !== 'D' && prev.kind === cur.kind) {
      p = prev.kind === 'H' ? { x: v.x, y: prev.offset, fy: true } : { x: prev.offset, y: v.y, fx: true }
    }
    out.push(p)
    // a run's far end is the next segment's start; an H/V run with interior vertices drops them
  }
  const dedup = out.filter((p, k) => Math.hypot(p.x - out[(k + out.length - 1) % out.length].x, p.y - out[(k + out.length - 1) % out.length].y) > 0.05)
  return dedup.length >= 3 ? dedup : pts
}

/** Weld near vertices of different rings; drop vertices lying near another ring's edge onto it. */
function weld(rings: Ring[]): Ring[] {
  const flat: { r: number; i: number }[] = []
  rings.forEach((ring, r) => ring.forEach((_, i) => flat.push({ r, i })))
  const parent = flat.map((_, k) => k)
  const root = (k: number): number => (parent[k] === k ? k : (parent[k] = root(parent[k])))
  for (let a = 0; a < flat.length; a++) for (let b = a + 1; b < flat.length; b++) {
    if (flat[a].r === flat[b].r) continue
    const pa = rings[flat[a].r][flat[a].i], pb = rings[flat[b].r][flat[b].i]
    if (Math.hypot(pa.x - pb.x, pa.y - pb.y) <= WELD_M) parent[root(a)] = root(b)
  }
  // a merged vertex keeps a coordinate that lies on a squared line exactly (mean of the members
  // that have one), so welding never tilts a right-angled edge
  const sum = new Map<number, { x: number; y: number; n: number; fxs: number; fxn: number; fys: number; fyn: number }>()
  flat.forEach((f, k) => {
    const g = root(k)
    const p = rings[f.r][f.i]
    const s = sum.get(g) ?? { x: 0, y: 0, n: 0, fxs: 0, fxn: 0, fys: 0, fyn: 0 }
    s.x += p.x; s.y += p.y; s.n++
    if (p.fx) { s.fxs += p.x; s.fxn++ }
    if (p.fy) { s.fys += p.y; s.fyn++ }
    sum.set(g, s)
  })
  const out: Ring[] = rings.map((r) => r.map((p) => ({ ...p })))
  flat.forEach((f, k) => {
    const s = sum.get(root(k))!
    if (s.n > 1) {
      out[f.r][f.i] = {
        x: s.fxn ? s.fxs / s.fxn : s.x / s.n,
        y: s.fyn ? s.fys / s.fyn : s.y / s.n,
        ...(s.fxn ? { fx: true } : {}),
        ...(s.fyn ? { fy: true } : {}),
      }
    }
  })
  // T-junctions: a vertex near another ring's edge is moved onto it and inserted there
  for (let r = 0; r < out.length; r++) {
    for (let i = 0; i < out[r].length; i++) {
      const v = out[r][i]
      for (let o = 0; o < out.length; o++) {
        if (o === r) continue
        const ring = out[o]
        for (let e = 0; e < ring.length; e++) {
          const a = ring[e], b = ring[(e + 1) % ring.length]
          const dx = b.x - a.x, dy = b.y - a.y
          const l2 = dx * dx + dy * dy
          if (l2 < 1e-9) continue
          const t = ((v.x - a.x) * dx + (v.y - a.y) * dy) / l2
          if (t <= 0.02 || t >= 0.98) continue
          const q = { x: a.x + t * dx, y: a.y + t * dy }
          if (Math.hypot(q.x - v.x, q.y - v.y) > EDGE_SNAP_M) continue
          out[r][i] = q
          ring.splice(e + 1, 0, { ...q })
          break
        }
      }
    }
  }
  return out.map((ring) => ring.filter((p, k) => Math.hypot(p.x - ring[(k + ring.length - 1) % ring.length].x, p.y - ring[(k + ring.length - 1) % ring.length].y) > 0.02))
}

/**
 * Dominant axis (radians) of a set of rings and how strong it is (share of edge length that lies
 * within the window around it). Angles are taken mod 90°, edges weighted by length; the peak of a
 * ±6° sliding window wins and is refined by the length-weighted mean of the edges inside it. (A 4×
 * circular mean is wrong here: 45° hips cancel the eaves.)
 */
function dominantAxis(rings: Ring[]): { theta: number; strength: number } {
  const edges: { a: number; w: number }[] = []
  const seen: [P2, P2][] = []
  const near = (u: P2, v: P2) => Math.hypot(u.x - v.x, u.y - v.y) <= WELD_M
  let total = 0
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length]
    const w = Math.hypot(q.x - p.x, q.y - p.y)
    if (w < 0.3) continue
    // an edge shared by two faces (hips, valleys, the gable seam) counts once, not twice
    if (seen.some(([u, v]) => (near(u, p) && near(v, q)) || (near(u, q) && near(v, p)))) continue
    seen.push([p, q])
    let a = (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI
    a = ((a % 90) + 90) % 90
    edges.push({ a, w })
    total += w
  }
  if (total <= 0) return { theta: 0, strength: 0 }
  const WIN = 6
  const dist = (x: number, c: number) => { let d = Math.abs(x - c) % 90; if (d > 45) d = 90 - d; return d }
  let best = 0, bw = -1
  for (let c = 0; c < 90; c += 0.5) {
    let wsum = 0
    for (const e of edges) if (dist(e.a, c) <= WIN) wsum += e.w
    if (wsum > bw) { bw = wsum; best = c }
  }
  let num = 0, den = 0
  for (const e of edges) {
    const d = dist(e.a, best)
    if (d > WIN) continue
    let off = e.a - best
    if (off > 45) off -= 90
    if (off < -45) off += 90
    num += e.w * off; den += e.w
  }
  const theta = best + (den > 0 ? num / den : 0)
  return { theta: (theta * Math.PI) / 180, strength: bw / total }
}

/**
 * Regularize the outlines of mask-derived facets. Facets of any other source, rings that cannot be
 * improved safely, and a set that would start crossing keep their original vertices.
 */
export function regularizeSolarFacetOutlines<T extends { lat_lng_vertices: LL[]; facet_source?: string | null }>(facets: T[]): T[] {
  const idx = facets.map((f, i) => (ELIGIBLE.has(String(f.facet_source)) && f.lat_lng_vertices.length >= 3 ? i : -1)).filter((i) => i >= 0)
  if (idx.length === 0) return facets
  const all = idx.flatMap((i) => facets[i].lat_lng_vertices)
  const lat0 = all.reduce((s, p) => s + p.lat, 0) / all.length
  const lng0 = all.reduce((s, p) => s + p.lng, 0) / all.length
  const kx = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180)
  const toLocal = (p: LL): P2 => ({ x: (p.lng - lng0) * kx, y: (p.lat - lat0) * M_PER_DEG })
  const original = idx.map((i) => facets[i].lat_lng_vertices.map(toLocal))
  // raw traces have many tiny noisy edges: measure the axis on the simplified rings
  const { theta, strength } = dominantAxis(original.map((r) => simplifyClosed(r, DP_TOL_M)))
  const snap = strength >= MIN_AXIS_STRENGTH
  const c = Math.cos(theta), s = Math.sin(theta)
  const rot = (p: P2): P2 => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c })
  const unrot = (p: P2): P2 => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c })
  const origRot = original.map((r) => r.map(rot))
  const segmented = origRot.map((r) => segmentRing(r, snap))
  shareLines(segmented)
  const squared = segmented.map(squareRing)
  const welded = weld(squared)
  // per-ring safety
  const final: Ring[] = welded.map((ring, k) => {
    const o = origRot[k]
    const oa = Math.abs(signedArea(o))
    const na = Math.abs(signedArea(ring))
    const bad = ring.length < 3 || !(oa > 0) || Math.abs(na - oa) / oa > MAX_AREA_CHANGE || (ringSelfIntersects(ring) && !ringSelfIntersects(o))
    return bad ? o : ring
  })
  // faces that did not cross before must not cross now
  for (let a = 0; a < final.length; a++) for (let b = a + 1; b < final.length; b++) {
    if (ringsCross(final[a], final[b]) && !ringsCross(origRot[a], origRot[b])) return facets
  }
  const toLL = (p: P2): LL => { const q = unrot(p); return { lat: lat0 + q.y / M_PER_DEG, lng: lng0 + q.x / kx } }
  const out = facets.slice()
  idx.forEach((fi, k) => { out[fi] = { ...facets[fi], lat_lng_vertices: final[k].map(toLL) } })
  return out
}
