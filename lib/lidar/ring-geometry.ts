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
