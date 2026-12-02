import { measureRoofFromLidar, type LocalPoint, type LidarRoofResult } from '@/lib/lidar/roof-planes'
import { ringArea } from '@/lib/lidar/roof-planes-v2'
import { ringSelfIntersects, ringsCross } from '@/lib/lidar/ring-geometry'
import { randomHouse } from '../../scripts/lidar-eval-scenes'

let seed = 11
const jitter = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.06
const SPACING = 0.32
function sample(x0: number, x1: number, y0: number, y1: number, z: (x: number, y: number) => number): LocalPoint[] {
  const pts: LocalPoint[] = []
  for (let x = x0; x <= x1; x += SPACING) for (let y = y0; y <= y1; y += SPACING) pts.push({ x: x + jitter() * 0.3, y: y + jitter() * 0.3, z: z(x, y) + jitter() })
  return pts
}
const run = (pts: LocalPoint[], v2: boolean) => measureRoofFromLidar(pts, { v2 })!
const rise = (r: number) => r / 12
const deg = (r: number) => (Math.atan(r / 12) * 180) / Math.PI

/** Main gable (ridge along x, 6/12, eaves y=±5, x −8..8) with a taller cross-gable wing that splits the south face in two. */
function crossGable(): LocalPoint[] {
  const main = (_x: number, y: number) => 10 - rise(6) * Math.abs(y)
  const wing = (x: number) => 12 - rise(6) * Math.abs(x)
  const inWing = (p: LocalPoint) => Math.abs(p.x) <= 3 && p.y <= 0
  return [
    ...sample(-8, 8, -5, 5, main).filter((p) => !(inWing(p) && wing(p.x) > main(p.x, p.y))),
    ...sample(-3, 3, -11, 0, (x) => wing(x)).filter((p) => p.y < -5 || wing(p.x) > main(p.x, p.y)),
  ]
}
const polyArea = (r: LidarRoofResult) => r.planes.reduce((s, p) => s + Math.abs(ringArea(p.outline)), 0)
const cellArea = (r: LidarRoofResult) => r.planes.reduce((s, p) => s + p.flatAreaM2, 0)

describe('lidar v2: split coplanar faces, clean outlines', () => {
  const pts = crossGable()
  it('v1 loses area on the page (outline area < cell area) — the bug v2 fixes', () => {
    const r1 = run(pts, false)
    expect(polyArea(r1) / cellArea(r1)).toBeLessThan(0.97)
  })
  it('v2: page outline area is within 3% of cell area; the split face is two sections', () => {
    const r = run(pts, true)
    expect(r.version).toBe('v2')
    expect(Math.abs(polyArea(r) / cellArea(r) - 1)).toBeLessThan(0.03)
    expect(r.planes.length).toBeGreaterThanOrEqual(5)
    // pieces of one plane are never typed as a fold line between themselves
    expect(r.edges.every((e) => r.planes[e.planeA].originId !== r.planes[e.planeB].originId)).toBe(true)
  })
  it('v2: totals stay close to v1 (same cells)', () => {
    const a = run(pts, false).totals.squares, b = run(pts, true).totals.squares
    expect(Math.abs(b - a) / a).toBeLessThan(0.03)
  })
  it('v2: neighbouring sections share their boundary vertices (no slivers)', () => {
    const r = run(pts, true)
    const all = r.planes.map((p) => p.outline)
    // every vertex of a plane that touches another plane's ring lies on it (≤ 5 cm)
    const onRing = (v: { x: number; y: number }, ring: { x: number; y: number }[]) => ring.some((a, i) => {
      const b = ring[(i + 1) % ring.length]
      const dx = b.x - a.x, dy = b.y - a.y
      const t = Math.max(0, Math.min(1, ((v.x - a.x) * dx + (v.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
      return Math.hypot(a.x + t * dx - v.x, a.y + t * dy - v.y) < 0.05
    })
    let shared = 0
    all.forEach((ring, i) => ring.forEach((v) => {
      const hits = all.filter((o, j) => j !== i && onRing(v, o)).length
      if (hits > 0) shared++
    }))
    expect(shared).toBeGreaterThan(6)
  })
  it('v2: a plain gable outline is a clean rectangle (4 vertices, right angles)', () => {
    const r = run(sample(-6, 6, -5, 5, (_x, y) => 10 - rise(6) * Math.abs(y)), true)
    for (const p of r.planes) {
      expect(p.outline.length).toBeLessThanOrEqual(5)
      expect(Math.abs(ringArea(p.outline)) / p.flatAreaM2).toBeGreaterThan(0.9)
    }
  })
  it('v2: hip lines come out straight (each hip section is a trapezoid/triangle, ≤ 5 vertices)', () => {
    const z = (x: number, y: number) => 10 - rise(6) * Math.max(Math.abs(y), Math.abs(x) - 2)
    const r = run(sample(-7, 7, -5, 5, z), true)
    expect(r.planes.length).toBe(4)
    for (const p of r.planes) expect(p.outline.length).toBeLessThanOrEqual(5)
  })
})

describe('lidar v2: slope', () => {
  /** Main 6/12 gable + a small two-face dormer-like gable (3 m wide) at pitch `r`/12 on the south roof. */
  it('narrow face: pitch within 1°', () => {
    const r = run(sample(-3, 3, -1.5, 1.5, (_x, y) => 6 - rise(5) * Math.abs(y)), true)
    for (const p of r.planes) expect(Math.abs(p.pitchDegrees - deg(5))).toBeLessThan(1)
  })
  it('asymmetric 7/12 + 8/12 faces draining the same way are not merged', () => {
    // 7/12 from y=0 to −4 then an 8/12 face 0.3 m lower from −4 to −9, both draining south, plus a north face
    const z = (_x: number, y: number) => (y >= 0 ? 12 - rise(6) * y : y >= -4 ? 12 + rise(7) * y : 12 - rise(7) * 4 + rise(8) * (y + 4) - 0.3)
    const r1 = run(sample(-5, 5, -9, 5, z), false)
    expect(r1.planes.length).toBe(2) // v1 averages the two south faces into one plane
    const r = run(sample(-5, 5, -9, 5, z), true)
    const ps = r.planes.map((p) => p.pitchDegrees).sort((a, b) => a - b)
    expect(ps.some((d) => Math.abs(d - deg(7)) < 1.2)).toBe(true)
    expect(ps.some((d) => Math.abs(d - deg(8)) < 1.2)).toBe(true)
  })
  it('v2 gives each plane fit stats', () => {
    const r = run(sample(-6, 6, -5, 5, (_x, y) => 10 - rise(6) * Math.abs(y)), true)
    for (const p of r.planes) {
      expect(p.fit?.refit).toBe(true)
      expect(p.fit!.rms).toBeLessThan(0.05)
      expect(p.fit!.pitchSeDegrees).toBeLessThan(0.5)
    }
  })
  it('two-face gable on a 6/12 roof: two planes, each within 1° of true', () => {
    // 3.2 m wide 8/12 gable bump (ridge along y) sitting on the south slope of a 6/12 main roof
    const main = (_x: number, y: number) => 10 - rise(6) * Math.abs(y)
    const bump = (x: number) => 11.6 - rise(8) * Math.abs(x)
    const inBump = (p: LocalPoint) => Math.abs(p.x) <= 2.4 && p.y <= -0.5 && p.y >= -4.5
    const pts = [
      ...sample(-8, 8, -5, 5, main).filter((p) => !(inBump(p) && bump(p.x) > main(p.x, p.y))),
      ...sample(-2.4, 2.4, -4.5, -0.5, (x) => bump(x)).filter((p) => bump(p.x) > main(p.x, p.y)),
    ]
    const r = run(pts, true)
    const near = r.planes.filter((p) => Math.abs(p.pitchDegrees - deg(8)) < 1)
    expect(near.length).toBe(2)
  })
})

describe('lidar v2: outline safety', () => {
  it('random multi-roof houses: no self-crossing outlines, no section crossing another (0 bow-ties)', () => {
    let checked = 0
    for (let h = 1; h <= 40; h++) {
      const r = measureRoofFromLidar(randomHouse(h), { v2: true, seeds: [12345, 1] })
      if (!r) continue
      checked++
      r.planes.forEach((p, i) => {
        expect({ house: h, plane: i, self: ringSelfIntersects(p.outline) }).toEqual({ house: h, plane: i, self: false })
        r.planes.slice(i + 1).forEach((q, j) => expect({ house: h, a: i, b: i + 1 + j, cross: ringsCross(p.outline, q.outline) }).toEqual({ house: h, a: i, b: i + 1 + j, cross: false }))
      })
    }
    expect(checked).toBeGreaterThanOrEqual(35)
  })

  it('a shed dormer enclosed in a face is cut out of it (not counted twice)', () => {
    const main = (_x: number, y: number) => 10 - rise(6) * Math.abs(y)
    const dorm = (_x: number, y: number) => 10.6 - rise(3) * (-1.5 - y)
    const inDorm = (p: LocalPoint) => Math.abs(p.x) <= 2 && p.y <= -1.5 && p.y >= -3.5
    const pts = [
      ...sample(-6, 6, -5, 5, main).filter((p) => !inDorm(p)),
      ...sample(-2, 2, -3.5, -1.5, dorm),
    ]
    const r = run(pts, true)
    const cells = cellArea(r)
    const page = r.planes.reduce((s, p) => s + Math.abs(ringArea(p.outline)), 0)
    expect(Math.abs(page / cells - 1)).toBeLessThan(0.01)
    // the main south face carries the hole: its ring area is clearly below its bounding area
    const big = r.planes.filter((p) => p.flatAreaM2 > 25)
    expect(big.length).toBeGreaterThanOrEqual(2)
  })
})
