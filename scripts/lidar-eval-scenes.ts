/**
 * Synthetic roofs with an analytic truth, so `npm run lidar:eval` runs with no database
 * (offline tier). Same point density / noise as lib/__tests__/lidar-roof-planes.test.ts.
 */
import type { LocalPoint } from '../lib/lidar/roof-planes'

let seed = 7
const jitter = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.06
const SPACING = 0.32
const rise = (r: number) => r / 12

function sample(x0: number, x1: number, y0: number, y1: number, z: (x: number, y: number) => number): LocalPoint[] {
  const pts: LocalPoint[] = []
  for (let x = x0; x <= x1; x += SPACING) for (let y = y0; y <= y1; y += SPACING) pts.push({ x: x + jitter() * 0.3, y: y + jitter() * 0.3, z: z(x, y) + jitter() })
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
