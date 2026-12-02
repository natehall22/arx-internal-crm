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

export type Scene = { name: string; points: LocalPoint[]; trueSquares: number; truePitchRise?: number; note?: string }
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
