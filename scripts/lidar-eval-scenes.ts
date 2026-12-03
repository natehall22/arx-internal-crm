/**
 * Synthetic roofs with an analytic truth, so `npm run lidar:eval` runs with no database
 * (offline tier). Same point density / noise as lib/__tests__/lidar-roof-planes.test.ts.
 */
import type { LocalPoint } from '../lib/lidar/roof-planes'

let seed = 7
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const noise = () => (rnd() - 0.5) * 0.06
/** ~9 returns per m² at RANDOM positions (a regular grid lines up with the 0.5 m cells and fakes a +6% edge bias). */
const DENSITY = 9
const rise = (r: number) => r / 12

function sample(x0: number, x1: number, y0: number, y1: number, z: (x: number, y: number) => number): LocalPoint[] {
  const pts: LocalPoint[] = []
  const n = Math.round((x1 - x0) * (y1 - y0) * DENSITY)
  for (let i = 0; i < n; i++) {
    const x = x0 + rnd() * (x1 - x0), y = y0 + rnd() * (y1 - y0)
    pts.push({ x, y, z: z(x, y) + noise() })
  }
  return pts
}

/**
 * A random multi-roof house: a main hip or gable block plus 1–2 gable wings at random sizes,
 * pitches and ridge heights (z = the highest roof over each point). Used to hunt for bad outlines.
 */
export function randomHouse(seedValue: number): LocalPoint[] {
  seed = seedValue * 7919 + 13
  const r = (a: number, b: number) => a + rnd() * (b - a)
  type Part = { x0: number; x1: number; y0: number; y1: number; z: (x: number, y: number) => number }
  const parts: Part[] = []
  const pitch = () => rise(Math.round(r(4, 9)))
  const mainW = r(7, 11), mainL = r(11, 16), top = r(9, 11), pm = pitch()
  const hip = rnd() < 0.5
  const hl = mainL / 2
  parts.push({
    x0: -hl, x1: hl, y0: -mainW / 2, y1: mainW / 2,
    z: (x, y) => top - pm * (hip ? Math.max(Math.abs(y), Math.abs(x) - (hl - mainW / 2)) : Math.abs(y)),
  })
  const wings = 1 + Math.floor(rnd() * 2)
  for (let i = 0; i < wings; i++) {
    const w = r(4, 6.5), len = r(5, 9), at = r(-hl + w / 2 + 1, hl - w / 2 - 1), south = rnd() < 0.5 ? -1 : 1
    const pw = pitch(), wtop = top + r(-1.2, 1.5)
    const y0 = south < 0 ? -mainW / 2 - len : 0, y1 = south < 0 ? 0 : mainW / 2 + len
    parts.push({ x0: at - w / 2, x1: at + w / 2, y0, y1, z: (x) => wtop - pw * Math.abs(x - at) })
  }
  const x0 = Math.min(...parts.map((p) => p.x0)), x1 = Math.max(...parts.map((p) => p.x1))
  const y0 = Math.min(...parts.map((p) => p.y0)), y1 = Math.max(...parts.map((p) => p.y1))
  const pts: LocalPoint[] = []
  const n = Math.round((x1 - x0) * (y1 - y0) * DENSITY * 1.6)
  for (let i = 0; i < n; i++) {
    const x = r(x0, x1), y = r(y0, y1)
    let best = -Infinity
    for (const p of parts) if (x >= p.x0 && x <= p.x1 && y >= p.y0 && y <= p.y1) best = Math.max(best, p.z(x, y))
    if (best > -Infinity) pts.push({ x, y, z: best + noise() })
  }
  return pts
}

export type Scene = { name: string; points: LocalPoint[]; trueSquares: number; truePitchRise?: number; note?: string; /** ridge + hip, metres (true 3D length). */ trueCapM?: number }

/** Rotate a scene about the origin (areas and lengths unchanged; the house is no longer on the grid axes). */
function rotate(points: LocalPoint[], deg: number): LocalPoint[] {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a)
  return points.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c, z: p.z }))
}

/** Random returns over the union of rectangles, z = the highest roof over each point. */
function sampleUnion(parts: { x0: number; x1: number; y0: number; y1: number; z: (x: number, y: number) => number }[]): LocalPoint[] {
  const x0 = Math.min(...parts.map((p) => p.x0)), x1 = Math.max(...parts.map((p) => p.x1))
  const y0 = Math.min(...parts.map((p) => p.y0)), y1 = Math.max(...parts.map((p) => p.y1))
  const pts: LocalPoint[] = []
  const n = Math.round((x1 - x0) * (y1 - y0) * DENSITY)
  for (let i = 0; i < n; i++) {
    const x = x0 + rnd() * (x1 - x0), y = y0 + rnd() * (y1 - y0)
    let best = -Infinity
    for (const p of parts) if (x >= p.x0 && x <= p.x1 && y >= p.y0 && y <= p.y1) best = Math.max(best, p.z(x, y))
    if (best > -Infinity) pts.push({ x, y, z: best + noise() })
  }
  return pts
}

/**
 * Off-grid scenes for outline straightening: edges NOT on the 0.5 m cell lines and the house turned off the axes, so a
 * cell trace over-reads the edges like on real roofs (an on-grid synthetic hides the ~6% edge-cell over-read). Each
 * has an analytic area and ridge + hip (cap) length.
 */
export function buildOffGridScenes(): Scene[] {
  seed = 101
  const r6 = rise(6)
  // rectangle gable: x -6.13..6.37, y -4.87..5.21, ridge along x at the middle
  const gy = (-4.87 + 5.21) / 2
  const gable = sampleUnion([{ x0: -6.13, x1: 6.37, y0: -4.87, y1: 5.21, z: (_x, y) => 10 - r6 * Math.abs(y - gy) }])
  // hip: 14.2 × 10.0, ridge 4.2
  const hxc = (-7.13 + 7.07) / 2, hyc = (-5.08 + 4.92) / 2
  const hip = sampleUnion([{ x0: -7.13, x1: 7.07, y0: -5.08, y1: 4.92, z: (x, y) => 10 - r6 * Math.max(Math.abs(y - hyc), Math.abs(x - hxc) - 2.1) }])
  const hipCap = 4.2 + 4 * Math.sqrt(5 * 5 + 5 * 5 + (5 * r6) ** 2)
  // L: main gable 14.5 × 8.4 (ridge along x) + a wing of the same width and ridge height running south
  const my = -0.01, wx = 3.17
  const lShape = sampleUnion([
    { x0: -7.13, x1: 7.37, y0: -4.21, y1: 4.19, z: (_x, y) => 10 - r6 * Math.abs(y - my) },
    { x0: -1.03, x1: 7.37, y0: -11.29, y1: my, z: (x) => 10 - r6 * Math.abs(x - wx) },
  ])
  // cross-gable: main gable 16.3 × 10.1, a taller 6.1 m wing splitting the south face
  const cMain = (_x: number, y: number) => 10 - r6 * Math.abs(y - 0.03)
  const cWing = (x: number) => 12 - r6 * Math.abs(x - 0.11)
  const cross = sampleUnion([
    { x0: -8.07, x1: 8.23, y0: -5.02, y1: 5.08, z: cMain },
    { x0: -2.94, x1: 3.16, y0: -11.13, y1: 0.03, z: (x, y) => (y < -5.02 || cWing(x) > cMain(x, y) ? cWing(x) : -Infinity) },
  ])
  // porch: gable 12.4 × 9.9 + a 2/12 porch 4.1 deep on the south side
  const py = 0.07
  const porch = sampleUnion([
    { x0: -6.21, x1: 6.19, y0: -4.88, y1: 5.02, z: (_x, y) => 10 - r6 * Math.abs(y - py) },
    { x0: -6.21, x1: 6.19, y0: -8.98, y1: -4.88, z: (_x, y) => 10 - r6 * 4.95 - rise(2) * (-4.88 - y) },
  ])
  const sqm = (flatM2: number, r: number) => (flatM2 * Math.sqrt(1 + rise(r) ** 2) * 10.7639) / 100
  return [
    { name: 'off-grid gable 6/12, turned 23°', points: rotate(gable, 23), trueSquares: sqm(12.5 * 10.08, 6), truePitchRise: 6, trueCapM: 12.5 },
    { name: 'off-grid hip 6/12, turned 37°', points: rotate(hip, 37), trueSquares: sqm(14.2 * 10.0, 6), truePitchRise: 6, trueCapM: hipCap },
    { name: 'off-grid L 6/12, turned 11°', points: rotate(lShape, 11), trueSquares: sqm(14.5 * 8.4 + 8.4 * 7.08, 6), truePitchRise: 6, trueCapM: 14.5 + (11.29 + my) },
    { name: 'off-grid cross-gable 6/12, turned 52°', points: rotate(cross, 52), trueSquares: sqm(16.3 * 10.1 + 6.1 * 6.11, 6), truePitchRise: 6, trueCapM: 16.3 - 6.1 + (11.13 + 0.03), note: 'taller wing over the south face (its gable end is a step, not cap)' },
    { name: 'off-grid gable + 2/12 porch, turned 68°', points: rotate(porch, 68), trueSquares: sqm(12.4 * 9.9, 6) + sqm(12.4 * 4.1, 2), truePitchRise: 6, trueCapM: 12.4 },
  ]
}
const sq = (flatM2: number, r: number) => (flatM2 * Math.sqrt(1 + rise(r) ** 2) * 10.7639) / 100

export function buildScenes(): Scene[] {
  seed = 7
  const gable = sample(-6, 6, -5, 5, (_x, y) => 10 - rise(6) * Math.abs(y))
  const hip = sample(-7, 7, -5, 5, (x, y) => 10 - rise(6) * Math.max(Math.abs(y), Math.abs(x) - 2))
  const main = (_x: number, y: number) => 10 - rise(6) * Math.abs(y)
  const wing = (x: number) => 12 - rise(6) * Math.abs(x)
  const inWing = (p: LocalPoint) => Math.abs(p.x) <= 3 && p.y <= 0
  const cross = [
    ...sample(-8, 8, -5, 5, main).filter((p) => !(inWing(p) && wing(p.x) > main(p.x, p.y))),
    ...sample(-3, 3, -11, 0, (x) => wing(x)).filter((p) => p.y < -5 || wing(p.x) > main(p.x, p.y)),
  ]
  const stepZ = (_x: number, y: number) => (y >= 0 ? 12 - rise(6) * y : y >= -4 ? 12 + rise(7) * y : 12 - rise(7) * 4 + rise(8) * (y + 4) - 0.3)
  const bentStep = sample(-5, 5, -9, 5, stepZ)
  const porch = sample(-6, 6, -9, 5, (_x, y) => (y >= -5 ? 10 - rise(6) * Math.abs(y) : 10 - rise(6) * 5 - rise(2) * (-5 - y)))
  return [
    { name: 'gable 6/12', points: gable, trueSquares: sq(120, 6), truePitchRise: 6 },
    { name: 'hip 6/12', points: hip, trueSquares: sq(140, 6), truePitchRise: 6 },
    { name: 'cross-gable 6/12', points: cross, trueSquares: sq(196, 6), truePitchRise: 6, note: 'south face split in two by a taller wing' },
    { name: '7/12 + 8/12 same way', points: bentStep, trueSquares: sq(40, 7) + sq(50, 8) + sq(50, 6), note: 'two same-direction faces, 0.3 m step' },
    { name: 'gable + 2/12 porch', points: porch, trueSquares: sq(120, 6) + sq(48, 2), truePitchRise: 6, note: 'porch must stay in squares' },
  ]
}

/** Truth for line typing (metres; hips / valleys their true sloped length). */
export type LineScene = Scene & { trueLines: { ridge: number; hip: number; valley: number; step: number } }

/**
 * Scenes for typing the lines between planes (ROOF_MEASURE_LIDAR_LINE_TYPING): a hip, a ridge whose crease is off the
 * middle (unequal pitches), a narrow gable dormer with its two valleys, a taller wing whose gable end is a real wall step,
 * and a porch pitch break. Off the 0.5 m grid and turned, like buildOffGridScenes.
 */
export function buildLineScenes(): LineScene[] {
  seed = 202
  const r6 = rise(6)
  const sqm = (flatM2: number, r: number) => (flatM2 * Math.sqrt(1 + rise(r) ** 2) * 10.7639) / 100
  const og = buildOffGridScenes()
  const hip = og.find((s) => s.name.includes('hip'))!
  const cross = og.find((s) => s.name.includes('cross'))!
  const porch = og.find((s) => s.name.includes('porch'))!
  // unequal pitches: south 4/12 (5.47 m), north 10/12 (3.73 m), ridge off the middle at y = 0.4
  const ry = 0.4
  const asym = sampleUnion([{ x0: -6.17, x1: 6.13, y0: -5.07, y1: 4.13, z: (_x, y) => 10 - (y < ry ? rise(4) * (ry - y) : rise(10) * (y - ry)) }])
  // narrow 7/12 gable dormer, 4.2 m wide, on the south face of a 6/12 main gable; its ridge meets the main roof at
  // y = -1, its eaves meet it at |y| = 3.45 (valleys between), and its cheeks stand above the main roof south of that
  const yr = 1, rd = rise(7), hw = 2.1, dx = 0.03
  const H = 10 - r6 * yr
  const dormer = sampleUnion([
    { x0: -7.13, x1: 7.07, y0: -5.04, y1: 4.96, z: (_x, y) => 10 - r6 * Math.abs(y) },
    { x0: -hw + dx, x1: hw + dx, y0: -5.04, y1: -yr, z: (x) => H - rd * Math.abs(x - dx) },
  ])
  const yv = (10 - (H - rd * hw)) / r6 // where each valley meets the dormer's eave line
  const valley = Math.hypot(hw, yv - yr, rd * hw)
  return [
    { ...hip, name: 'lines: hip 6/12', trueLines: { ridge: 4.2, hip: 4 * Math.sqrt(50 + (5 * r6) ** 2), valley: 0, step: 0 } },
    { name: 'lines: ridge off the middle, 4/12 + 10/12', points: rotate(asym, 31), trueSquares: sqm(12.3 * 5.47, 4) + sqm(12.3 * 3.73, 10), trueLines: { ridge: 12.3, hip: 0, valley: 0, step: 0 } },
    { name: 'lines: narrow gable dormer, 2 valleys', points: rotate(dormer, 17), trueSquares: 0, trueLines: { ridge: 14.2 + (5.04 - yr), hip: 0, valley: 2 * valley, step: 2 * (5.04 - yv) }, note: 'the cheeks south of the valleys are walls (step)' },
    { ...cross, name: 'lines: taller wing, gable-end wall step', trueLines: { ridge: 16.3 - 6.1 + 11.16, hip: 0, valley: 0, step: 6.1 + 2 * 5.05 }, note: 'step = its gable end + both side walls over the main roof' },
    { ...porch, name: 'lines: porch pitch break', trueLines: { ridge: 12.4, hip: 0, valley: 0, step: 12.4 } },
  ]
}
