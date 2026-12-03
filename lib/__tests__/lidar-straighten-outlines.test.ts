/**
 * Outline straightening (ROOF_MEASURE_STRAIGHTEN_OUTLINES, lidar v2 only): eave / rake edges are straight lines through the
 * outermost lidar points, section area = outline area (no edge-cell over-read), ridge / hip / valley lengths come from the
 * final shared fold lines. Synthetic scenes are OFF the 0.5 m grid and turned off the axes (an on-grid scene hides the
 * over-read; lessons 2026-12-01).
 */
import { measureRoofFromLidar, type LidarRoofResult, type LocalPoint } from '@/lib/lidar/roof-planes'
import { edgeGapM, ringArea } from '@/lib/lidar/roof-planes-v2'
import { ringSelfIntersects, ringsCross } from '@/lib/lidar/ring-geometry'
import { buildOffGridScenes, randomHouse, type Scene } from '../../scripts/lidar-eval-scenes'

const SQFT = 10.7639
const scenes = buildOffGridScenes()
const scene = (part: string) => scenes.find((s) => s.name.includes(part))!
const run = (pts: LocalPoint[], straighten: boolean): LidarRoofResult => measureRoofFromLidar(pts, { v2: true, straighten })!
const squaresErr = (r: LidarRoofResult, s: Scene) => r.totals.squares / s.trueSquares - 1
const capM = (r: LidarRoofResult) => (r.totals.ridgeLf + r.totals.hipLf) / 3.28084
const capErr = (r: LidarRoofResult, s: Scene) => capM(r) / s.trueCapM! - 1
const pageFlat = (r: LidarRoofResult) => r.planes.reduce((a, p) => a + Math.abs(ringArea(p.outline)), 0)

function expectCleanRings(r: LidarRoofResult) {
  for (const p of r.planes) expect(ringSelfIntersects(p.outline)).toBe(false)
  for (let i = 0; i < r.planes.length; i++) for (let j = i + 1; j < r.planes.length; j++) expect(ringsCross(r.planes[i].outline, r.planes[j].outline)).toBe(false)
}

describe('outline straightening on off-grid synthetic roofs', () => {
  const cache = new Map<string, { v2: LidarRoofResult; s: LidarRoofResult }>()
  const both = (part: string) => {
    if (!cache.has(part)) { const sc = scene(part); cache.set(part, { v2: run(sc.points, false), s: run(sc.points, true) }) }
    return cache.get(part)!
  }

  it('rectangle (gable): the edge-cell over-read is gone, ridge length from the fold line', () => {
    const sc = scene('off-grid gable 6/12'), { v2, s } = both('off-grid gable 6/12')
    expect(squaresErr(v2, sc)).toBeGreaterThan(0.04) // the cell trace reads high off the grid
    expect(Math.abs(squaresErr(s, sc))).toBeLessThan(0.015)
    expect(Math.abs(capErr(s, sc))).toBeLessThan(0.02)
    expect(s.straightened).toBe(true)
    expectCleanRings(s)
  })
  it('L-shape: within 3% and better than the plain v2 trace; cap within 3%', () => {
    const sc = scene('off-grid L'), { v2, s } = both('off-grid L')
    expect(Math.abs(squaresErr(s, sc))).toBeLessThan(0.03)
    expect(Math.abs(squaresErr(s, sc))).toBeLessThan(Math.abs(squaresErr(v2, sc)))
    expect(Math.abs(capErr(s, sc))).toBeLessThan(0.03)
    expectCleanRings(s)
  })
  it('hip: never worse than plain v2 on area; cap from the fold lines is within 3% (v2 alone is ~6% short)', () => {
    const sc = scene('off-grid hip'), { v2, s } = both('off-grid hip')
    expect(Math.abs(squaresErr(s, sc))).toBeLessThanOrEqual(Math.abs(squaresErr(v2, sc)) + 0.005)
    expect(Math.abs(capErr(s, sc))).toBeLessThan(0.03)
    expect(Math.abs(capErr(s, sc))).toBeLessThan(Math.abs(capErr(v2, sc)))
    expectCleanRings(s)
  })
  it('cross-gable: within 2.5%, clean rings', () => {
    const sc = scene('off-grid cross-gable'), { s } = both('off-grid cross-gable')
    expect(Math.abs(squaresErr(s, sc))).toBeLessThan(0.025)
    expect(Math.abs(capErr(s, sc))).toBeLessThan(0.03)
    expectCleanRings(s)
  })
  it('gable + 2/12 porch: the porch stays, within 1.5%', () => {
    const sc = scene('porch'), { v2, s } = both('porch')
    expect(Math.abs(squaresErr(s, sc))).toBeLessThan(0.015)
    expect(Math.abs(squaresErr(s, sc))).toBeLessThan(Math.abs(squaresErr(v2, sc)))
    expect(s.planes.some((p) => p.pitchDegrees < 12)).toBe(true)
    expectCleanRings(s)
  })
  it('section area = its outline area (what the page shows), never the cell count', () => {
    const { s } = both('off-grid gable 6/12')
    for (const p of s.planes) expect(p.flatAreaM2).toBeCloseTo(Math.abs(ringArea(p.outline)), 6)
    expect(s.totals.flatSqft).toBe(Math.round(pageFlat(s) * SQFT))
  })
  it('ridge segments lie on the plane-plane intersection line, end to end', () => {
    const { s } = both('off-grid gable 6/12')
    const ridge = s.edges.find((e) => e.type === 'ridge')!
    const [A, B] = [s.planes[ridge.planeA], s.planes[ridge.planeB]]
    for (const sg of ridge.segments) for (const [x, y] of [[sg.x1, sg.y1], [sg.x2, sg.y2]]) {
      expect(Math.abs(A.a * x + A.b * y + A.c - (B.a * x + B.b * y + B.c))).toBeLessThan(0.05)
    }
    const segLen = ridge.segments.reduce((a, sg) => a + Math.hypot(sg.x2 - sg.x1, sg.y2 - sg.y1), 0)
    expect(segLen).toBeCloseTo(ridge.lengthM, 6)
  })
})

describe('straightening is safe and off unless asked for', () => {
  it('never a bow-tie or crossing on 15 random multi-wing houses', () => {
    for (let h = 1; h <= 15; h++) {
      const r = measureRoofFromLidar(randomHouse(h), { v2: true, straighten: true, seeds: [12345, 1] })
      if (r) expectCleanRings(r)
    }
  })
  it('v2 without straightening is unchanged (no flag, same totals and outlines as before the option existed)', () => {
    const pts = scene('off-grid L').points
    const a = measureRoofFromLidar(pts, { v2: true, seeds: [12345] })!
    const b = measureRoofFromLidar(pts, { v2: true, straighten: false, seeds: [12345] })!
    expect(a.straightened).toBeUndefined()
    expect(b).toEqual(a)
  })
  it('straightening never applies to v1', () => {
    const pts = scene('off-grid gable 6/12').points
    const a = measureRoofFromLidar(pts, { v2: false, straighten: true, seeds: [12345] })!
    const b = measureRoofFromLidar(pts, { seeds: [12345] })!
    expect(a).toEqual(b)
    expect(a.version).toBeUndefined()
  })
  it('expected edge gap: median of the last return, capped at half a cell', () => {
    expect(edgeGapM(9)).toBeCloseTo(Math.LN2 / 4.5, 6)
    expect(edgeGapM(1)).toBe(0.25)
    expect(edgeGapM(0)).toBe(0)
  })
})
