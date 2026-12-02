/** Small pure polygon checks shared by the lidar v2 outlines and the Solar-mask regularizer. */
export type P2 = { x: number; y: number }

const EPS = 1e-9
const orient = (a: P2, b: P2, c: P2) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
const same = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-6

/** True when the open segments cross at a single interior point (touching ends / collinear overlap do not count). */
export function segmentsCross(a: P2, b: P2, c: P2, d: P2): boolean {
  if (same(a, c) || same(a, d) || same(b, c) || same(b, d)) return false
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b)
  return ((o1 > EPS && o2 < -EPS) || (o1 < -EPS && o2 > EPS)) && ((o3 > EPS && o4 < -EPS) || (o3 < -EPS && o4 > EPS))
}

/** A ring that crosses itself ("bow-tie"). Neighbouring edges never count. */
export function ringSelfIntersects(ring: P2[]): boolean {
  const n = ring.length
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n]
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      if (segmentsCross(a, b, ring[j], ring[(j + 1) % n])) return true
    }
  }
  return false
}

/** Two different rings whose edges cross each other. */
export function ringsCross(a: P2[], b: P2[]): boolean {
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = a[(i + 1) % a.length]
    for (let j = 0; j < b.length; j++) if (segmentsCross(p, q, b[j], b[(j + 1) % b.length])) return true
  }
  return false
}

export function signedArea(r: P2[]): number {
  let s = 0
  for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; s += p.x * q.y - q.x * p.y }
  return s / 2
}

/** Edges within this many degrees of the house axes count as horizontal / vertical (rotated frame). */
export const AXIS_TOL_DEG = 12

/** H / V when the segment a→b runs within AXIS_TOL_DEG of an axis, else D (diagonal). One rule for every outline straightener. */
export function axisKind(a: P2, b: P2): 'H' | 'V' | 'D' {
  const ang = (Math.atan2(Math.abs(b.y - a.y), Math.abs(b.x - a.x)) * 180) / Math.PI
  return ang <= AXIS_TOL_DEG ? 'H' : ang >= 90 - AXIS_TOL_DEG ? 'V' : 'D'
}

/** Douglas-Peucker on an open polyline: the indices to keep (ends always kept), ascending. */
export function dpKeepIndices(p: P2[], tol: number): number[] {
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
