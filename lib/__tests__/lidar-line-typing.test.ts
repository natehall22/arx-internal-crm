/**
 * Line typing from how two planes meet (ROOF_MEASURE_LIDAR_LINE_TYPING, lidar v2 only). Lines only: areas and squares
 * never change. Thresholds (3σ, 0.10 m floor, 1.0 m band, 10 points) were fixed before any real-roof run.
 */
import { measureRoofFromLidar, type LidarRoofResult } from '@/lib/lidar/roof-planes'
import { FOLD_BAND_M, FOLD_FIT_FLOOR_M, FOLD_FIT_SIGMAS, FOLD_MIN_POINTS, typeBoundaryFromPoints, type FoldPlane } from '@/lib/lidar/roof-planes-v2'
import { buildLineScenes, buildOffGridScenes } from '../../scripts/lidar-eval-scenes'

const r6 = 0.5
let seed = 3
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const noise = () => (rnd() - 0.5) * 0.06

/** Points on [x0,x1] × [y0,y1] at height z(x, y), tagged A when y < boundaryY (the GRID boundary, not the crease). */
function band(z: (x: number, y: number) => number, boundaryY: number) {
  const pts: { x: number; y: number; z: number; side: 'A' | 'B' }[] = []
  for (let i = 0; i < 400; i++) {
    const x = -5 + rnd() * 10, y = boundaryY - FOLD_BAND_M + rnd() * 2 * FOLD_BAND_M
    pts.push({ x, y, z: z(x, y) + noise(), side: y < boundaryY ? 'A' : 'B' })
  }
  return pts
}
const samplesAt = (y: number) => Array.from({ length: 20 }, (_, i) => ({ x: -5 + i * 0.5, y, nx: 0, ny: 1 }))
const zOf = (p: FoldPlane, x: number, y: number) => p.a * x + p.b * y + p.c

describe('typeBoundaryFromPoints (pure)', () => {
  it('thresholds are the ones fixed before the real-roof run', () => {
    expect([FOLD_FIT_SIGMAS, FOLD_FIT_FLOOR_M, FOLD_BAND_M, FOLD_MIN_POINTS]).toEqual([3, 0.1, 1.0, 10])
  })
  // ridge along x at y = 0: A south (drains −y), B north (drains +y)
  const A: FoldPlane = { a: 0, b: r6, c: 10 }, B: FoldPlane = { a: 0, b: -r6, c: 10 }
  it('a ridge whose grid boundary sits 0.5 m off the crease is still a ridge (the old grid-gap test calls it a step)', () => {
    const shifted = 0.5
    const pts = band((x, y) => Math.min(zOf(A, x, y), zOf(B, x, y)), shifted)
    const oldGap = Math.abs(zOf(A, 0, shifted) - zOf(B, 0, shifted))
    expect(oldGap).toBeGreaterThan(0.35) // what made it 'step' before (no clear vote)
    expect(typeBoundaryFromPoints(A, B, samplesAt(shifted), pts, 0.03)).toBe('convex')
  })
  it('a valley is concave', () => {
    const Av: FoldPlane = { a: 0, b: -r6, c: 8 }, Bv: FoldPlane = { a: 0, b: r6, c: 8 }
    const pts = band((x, y) => Math.max(zOf(Av, x, y), zOf(Bv, x, y)), -0.4)
    expect(typeBoundaryFromPoints(Av, Bv, samplesAt(-0.4), pts, 0.03)).toBe('concave')
  })
  it('a wall step stays a step: the low side sits a wall height off the crease surface', () => {
    const Blow: FoldPlane = { ...B, c: B.c - 1.0 }
    const pts = band((x, y) => (y < 0 ? zOf(A, x, y) : zOf(Blow, x, y)), 0)
    expect(typeBoundaryFromPoints(A, Blow, samplesAt(0), pts, 0.03)).toBe('step')
  })
  it('both draining the same way is a pitch break (never cap)', () => {
    const steep: FoldPlane = { a: 0, b: 0.75, c: 10 }, shallow: FoldPlane = { a: 0, b: 0.17, c: 10 }
    const pts = band((x, y) => (y < 0 ? zOf(steep, x, y) : zOf(shallow, x, y)), 0)
    expect(typeBoundaryFromPoints(steep, shallow, samplesAt(0), pts, 0.03)).toBe('pitch_break')
  })
  it('no call (the old rule stays) on a flat plane, parallel planes or too few points', () => {
    const flat: FoldPlane = { a: 0, b: 0.01, c: 10 }
    expect(typeBoundaryFromPoints(flat, B, samplesAt(0), band(() => 10, 0), 0.03)).toBeNull()
    expect(typeBoundaryFromPoints(A, { ...A, c: 9 }, samplesAt(0), band(() => 10, 0), 0.03)).toBeNull()
    expect(typeBoundaryFromPoints(A, B, samplesAt(0), band((x, y) => Math.min(zOf(A, x, y), zOf(B, x, y)), 0).slice(0, 6), 0.03)).toBeNull()
  })
  it('noisier planes get a wider tolerance (3σ), never under 0.10 m', () => {
    const pts = band((x, y) => Math.min(zOf(A, x, y), zOf(B, x, y)) + (rnd() - 0.5) * 0.6, 0)
    expect(typeBoundaryFromPoints(A, B, samplesAt(0), pts, 0.01)).toBe('step') // 0.10 m floor: ±0.3 m scatter is not a crease
    expect(typeBoundaryFromPoints(A, B, samplesAt(0), pts, 0.08)).toBe('convex') // σ 0.08 → 0.24 m
  })
})

const M = 3.28084
const run = (pts: Parameters<typeof measureRoofFromLidar>[0], lineTyping: boolean) => measureRoofFromLidar(pts, { v2: true, lineTyping })!
const ft = (m: number) => m * M

describe('line typing on synthetic roofs', () => {
  const scenes = buildLineScenes()
  const cache = new Map<string, { off: LidarRoofResult; on: LidarRoofResult }>()
  const both = (part: string) => {
    if (!cache.has(part)) { const sc = scenes.find((s) => s.name.includes(part))!; cache.set(part, { off: run(sc.points, false), on: run(sc.points, true) }) }
    return { ...cache.get(part)!, truth: scenes.find((s) => s.name.includes(part))!.trueLines }
  }
  it('hip: ridge + hips stay ridge + hips (within 12% of the true cap), nothing becomes step', () => {
    const { on, truth } = both('hip')
    const cap = on.totals.ridgeLf + on.totals.hipLf
    expect(Math.abs(cap / ft(truth.ridge + truth.hip) - 1)).toBeLessThan(0.12)
    expect(on.totals.stepLf).toBe(0)
  })
  it('ridge off the middle (4/12 + 10/12): one ridge, no step', () => {
    const { on, truth } = both('off the middle')
    expect(Math.abs(on.totals.ridgeLf / ft(truth.ridge) - 1)).toBeLessThan(0.06)
    expect(on.totals.stepLf + on.totals.hipLf).toBe(0)
  })
  it('narrow gable dormer: its valleys are valleys (never folded into ridge)', () => {
    const { on, truth } = both('dormer')
    expect(on.totals.valleyLf).toBeGreaterThan(ft(truth.valley) * 0.7)
    expect(on.totals.ridgeLf).toBeLessThanOrEqual(Math.round(ft(truth.ridge) * 1.05))
  })
  it('taller wing: its gable-end wall stays a step', () => {
    const { off, on } = both('wall step')
    expect(on.totals.stepLf).toBeGreaterThan(0)
    expect(on.totals.stepLf).toBeGreaterThanOrEqual(off.totals.stepLf)
  })
  it('porch pitch break stays step, adds no cap', () => {
    const { off, on } = both('pitch break')
    expect(on.totals.stepLf).toBe(off.totals.stepLf)
    expect(on.totals.ridgeLf + on.totals.hipLf).toBe(off.totals.ridgeLf + off.totals.hipLf)
  })
})

describe('lines only: squares, areas and outlines never change', () => {
  it('every line + off-grid scene: planes and area totals identical with typing on or off', () => {
    for (const sc of [...buildLineScenes(), ...buildOffGridScenes()]) {
      const off = measureRoofFromLidar(sc.points, { v2: true, seeds: [12345] })!
      const on = measureRoofFromLidar(sc.points, { v2: true, lineTyping: true, seeds: [12345] })!
      expect(on.planes).toEqual(off.planes)
      expect(on.totals.squares).toBe(off.totals.squares)
      expect(on.totals.flatSqft).toBe(off.totals.flatSqft)
      expect(on.totals.eaveLf).toBe(off.totals.eaveLf)
      expect(on.totals.rakeLf).toBe(off.totals.rakeLf)
    }
  })
  it('full 7-seed ensemble: the same run is picked with typing on (squares, planes, outlines identical)', () => {
    for (const sc of [buildLineScenes()[0], buildLineScenes()[3]]) {
      const off = measureRoofFromLidar(sc.points, { v2: true })!
      const on = measureRoofFromLidar(sc.points, { v2: true, lineTyping: true })!
      expect(on.planes).toEqual(off.planes)
      expect(on.totals.squares).toBe(off.totals.squares)
    }
  })
  it('v1 ignores it (byte-identical), and the result says when it ran', () => {
    const pts = buildOffGridScenes()[0].points
    expect(measureRoofFromLidar(pts, { v2: false, lineTyping: true, seeds: [12345] })).toEqual(measureRoofFromLidar(pts, { seeds: [12345] }))
    expect(measureRoofFromLidar(pts, { v2: true, lineTyping: true, seeds: [12345] })!.lineTyped).toBe(true)
    expect(measureRoofFromLidar(pts, { v2: true, seeds: [12345] })!.lineTyped).toBeUndefined()
  })
  it('the eval-only explanation never reaches a normal call', () => {
    const r = measureRoofFromLidar(buildOffGridScenes()[1].points, { v2: true, lineTyping: true, seeds: [12345] })!
    expect(r.edges.every((e) => e.why === undefined)).toBe(true)
  })
})
