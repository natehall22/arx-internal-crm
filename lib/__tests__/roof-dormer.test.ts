import { classifyRoofEdges } from '@/lib/roof-measure-edge-classification'
import { slopedAreaSqft } from '@/lib/roof-measure-geometry'
import { polygonAreaSqft, type LatLngPoint } from '@/lib/polygon-region'
import {
  dormerMeetingLines,
  dropDormerBoundaryEdges,
  hasDormers,
  reconcileDormers,
  type DormerFacetBase,
  type DormerKind,
  type DormerLine,
} from '@/lib/roof-dormer'

const BASE = { lat: 35.4, lng: -80.6 }
const ft = (north: number, east: number): LatLngPoint => ({
  lat: BASE.lat + north / 364000,
  lng: BASE.lng + east / 364000 / Math.cos((BASE.lat * Math.PI) / 180),
})
/** Rectangle in feet: x east, y north. */
const rect = (x0: number, y0: number, x1: number, y1: number): LatLngPoint[] => [ft(y1, x0), ft(y1, x1), ft(y0, x1), ft(y0, x0)]

type F = DormerFacetBase & { pitch_rise: number; facing_azimuth_degrees: number }
const mk = (id: string, pts: LatLngPoint[], rise: number, facing: number, extra: Partial<F> = {}): F => {
  const flat = Math.round(polygonAreaSqft(pts))
  return { id, points: pts, flat_area_sqft: flat, area_sqft: slopedAreaSqft({ flat_area_sqft: flat, pitch_rise: rise, suggested_sloped_area_sqft: null, geometry_source: null }), pitch_rise: rise, facing_azimuth_degrees: facing, ...extra }
}
const OPTS = {
  sloped: (flat: number, f: F) => slopedAreaSqft({ flat_area_sqft: flat, pitch_rise: f.pitch_rise, suggested_sloped_area_sqft: null, geometry_source: null }),
  facingOf: (f: F) => f.facing_azimuth_degrees,
  labels: { valley: 'Valley', step_flashing: 'Step flashing', wall_flashing: 'Wall flashing' },
}

const MAIN_FLAT = Math.round(polygonAreaSqft(rect(-20, 0, 20, 20)))
const MAIN = () => mk('main', rect(-20, 0, 20, 20), 6, 180)
const gableFaces = (id: string, x0: number, x1: number, y0: number, y1: number): F[] => {
  const xm = (x0 + x1) / 2
  const g = { dormer_id: id, dormer_kind: 'gable' as DormerKind, parent_facet_id: 'main' }
  return [mk(`${id}-l`, rect(x0, y0, xm, y1), 8, 270, g), mk(`${id}-r`, rect(xm, y0, x1, y1), 8, 90, g)]
}
const shedFace = (id: string, x0: number, x1: number, y0: number, y1: number): F[] => [
  mk(`${id}-s`, rect(x0, y0, x1, y1), 3, 180, { dormer_id: id, dormer_kind: 'shed', parent_facet_id: 'main' }),
]

const squares = (fs: F[]) => fs.reduce((s, f) => s + f.area_sqft, 0) / 100
const lf = (lines: DormerLine[], t: string) => lines.filter((l) => l.type === t).reduce((s, l) => s + l.length_ft, 0)

/** The "awkward" way: the main face cut into rectangles around the dormer footprint(s), each its own section. */
function awkwardPieces(footprints: [number, number, number, number][]): F[] {
  // main face 40 x 20 (x -20..20, y 0..20); strips around each footprint, footprints do not overlap in x
  const pieces: F[] = []
  const sorted = [...footprints].sort((a, b) => a[0] - b[0])
  let x = -20
  let k = 0
  for (const [x0, y0, x1, y1] of sorted) {
    if (x0 > x) pieces.push(mk(`a${k++}`, rect(x, 0, x0, 20), 6, 180))
    if (y0 > 0) pieces.push(mk(`a${k++}`, rect(x0, 0, x1, y0), 6, 180))
    if (y1 < 20) pieces.push(mk(`a${k++}`, rect(x0, y1, x1, 20), 6, 180))
    x = x1
  }
  if (x < 20) pieces.push(mk(`a${k++}`, rect(x, 0, 20, 20), 6, 180))
  return pieces
}

type Case = { name: string; dormers: F[]; footprints: [number, number, number, number][]; expect: { valley: number; step: number; wall: number } }
const CASES: Case[] = [
  { name: 'gable dormer', dormers: gableFaces('d1', -4, 4, 8, 14), footprints: [[-4, 8, 4, 14]], expect: { valley: 8, step: 12, wall: 8 } },
  { name: 'shed dormer', dormers: shedFace('d1', -5, 5, 8, 13), footprints: [[-5, 8, 5, 13]], expect: { valley: 0, step: 10, wall: 20 } },
  {
    name: 'two dormers on one face',
    dormers: [...gableFaces('d1', -14, -6, 8, 14), ...shedFace('d2', 6, 12, 7, 12)],
    footprints: [[-14, 8, -6, 14], [6, 7, 12, 12]],
    expect: { valley: 8, step: 12 + 10, wall: 8 + 12 },
  },
  { name: 'dormer touching the eave', dormers: gableFaces('d1', -4, 4, 0, 6), footprints: [[-4, 0, 4, 6]], expect: { valley: 8, step: 12, wall: 0 } },
]

describe('Add dormer: parity with cutting around it by hand', () => {
  for (const c of CASES) {
    it(`${c.name}: squares and line totals match`, () => {
      const facets = [MAIN(), ...c.dormers]
      const r = reconcileDormers(facets, [] as DormerLine[], OPTS)
      expect(r.changed).toBe(true)
      const main = r.facets.find((f) => f.id === 'main')!
      // the main face now measures net of the footprint(s)
      const awkward = awkwardPieces(c.footprints)
      const awkwardFlat = awkward.reduce((s, f) => s + f.flat_area_sqft, 0)
      expect(Math.abs(main.flat_area_sqft - awkwardFlat)).toBeLessThanOrEqual(awkward.length) // per-piece rounding only
      // total squares: main face + dormer faces vs pieces + dormer faces
      const viaDormer = squares(r.facets)
      const viaAwkward = squares([...awkward, ...c.dormers])
      expect(Math.abs(viaDormer - viaAwkward)).toBeLessThanOrEqual(0.05)
      // meeting lines = what a rep would draw by hand along the same cut
      expect(Math.abs(lf(r.lines, 'valley') - c.expect.valley)).toBeLessThanOrEqual(1)
      expect(Math.abs(lf(r.lines, 'step_flashing') - c.expect.step)).toBeLessThanOrEqual(1)
      expect(Math.abs(lf(r.lines, 'wall_flashing') - c.expect.wall)).toBeLessThanOrEqual(1)
      expect(r.lines.every((l) => !!l.dormer_id && l.origin === 'manual_draw')).toBe(true)
      expect(main.gross_flat_area_sqft).toBe(MAIN_FLAT)
      expect(main.cut_regions!.length).toBeGreaterThan(0)
    })

    it(`${c.name}: idempotent, and the classifier sees no dormer boundary`, () => {
      const r1 = reconcileDormers([MAIN(), ...c.dormers], [] as DormerLine[], OPTS)
      const r2 = reconcileDormers(r1.facets, r1.lines, OPTS)
      expect(r2.changed).toBe(false)
      expect(r2.facets).toBe(r1.facets)
      expect(r2.lines).toBe(r1.lines)
      const input = r1.facets.map((f) => ({ id: f.id, points: f.points, facing_azimuth_degrees: f.facing_azimuth_degrees }))
      const raw = classifyRoofEdges(input)
      const cleaned = dropDormerBoundaryEdges(raw, r1.facets)
      const mainAlone = classifyRoofEdges([input[0]])
      // eaves / rakes: exactly the main face's own (a dormer face's outer edge is a meeting line, not an eave)
      expect(cleaned.eaves_lf).toBe(mainAlone.eaves_lf)
      expect(cleaned.rakes_lf).toBe(mainAlone.rakes_lf)
      expect(cleaned.valleys_lf).toBe(0)
      expect(cleaned.unclassified_shared_lf).toBe(0)
      expect(cleaned.hips_lf).toBe(0)
    })
  }

  it('gable dormer: the ridge between its two faces stays counted (6 ft)', () => {
    const r = reconcileDormers([MAIN(), ...gableFaces('d1', -4, 4, 8, 14)], [] as DormerLine[], OPTS)
    const cleaned = dropDormerBoundaryEdges(
      classifyRoofEdges(r.facets.map((f) => ({ id: f.id, points: f.points, facing_azimuth_degrees: f.facing_azimuth_degrees }))),
      r.facets
    )
    expect(cleaned.ridges_lf).toBe(6)
  })
})

describe('Add dormer: strictly additive', () => {
  it('no dormer anywhere: the very same objects come back', () => {
    const facets = [MAIN(), mk('b', rect(0, 20, 10, 30), 6, 180)]
    const lines: DormerLine[] = [{ id: 'l1', type: 'ridge', points: [ft(0, 0), ft(0, 5)], length_ft: 5 }]
    const r = reconcileDormers(facets, lines, OPTS)
    expect(r.changed).toBe(false)
    expect(r.facets).toBe(facets)
    expect(r.lines).toBe(lines)
    expect(hasDormers(facets)).toBe(false)
    const raw = classifyRoofEdges(facets.map((f) => ({ id: f.id, points: f.points })))
    expect(dropDormerBoundaryEdges(raw, facets)).toBe(raw)
  })

  it('an old save (no dormer keys) loads identically', () => {
    const old = JSON.parse(JSON.stringify(MAIN())) as F
    expect(reconcileDormers([old], [], OPTS).changed).toBe(false)
  })

  it('deleting the dormer faces restores the drawn outline and drops the generated lines', () => {
    const withD = reconcileDormers([MAIN(), ...gableFaces('d1', -4, 4, 8, 14)], [] as DormerLine[], OPTS)
    const after = reconcileDormers(withD.facets.filter((f) => !f.dormer_id), withD.lines, OPTS)
    const main = after.facets.find((f) => f.id === 'main')!
    expect(main.flat_area_sqft).toBe(MAIN_FLAT)
    expect(main.cut_regions).toBeUndefined()
    expect(after.lines.length).toBe(0)
  })

  it('dragging a dormer face moves the cut and the lines', () => {
    const a = reconcileDormers([MAIN(), ...shedFace('d1', -5, 5, 8, 13)], [] as DormerLine[], OPTS)
    const moved = a.facets.map((f) => (f.dormer_id ? { ...f, points: rect(-5, 8, 8, 13) } : f))
    const b = reconcileDormers(moved, a.lines, OPTS)
    expect(b.changed).toBe(true)
    expect(b.facets.find((f) => f.id === 'main')!.flat_area_sqft).toBe(Math.round(polygonAreaSqft(rect(-20, 0, 20, 20)) - polygonAreaSqft(rect(-5, 8, 8, 13))))
    expect(lf(b.lines, 'wall_flashing')).toBeGreaterThan(lf(a.lines, 'wall_flashing') - 1)
  })

  it('user-drawn lines are kept untouched', () => {
    const own: DormerLine = { id: 'mine', type: 'step_flashing', points: [ft(0, 0), ft(0, 5)], length_ft: 5, origin: 'manual_draw' }
    const r = reconcileDormers([MAIN(), ...shedFace('d1', -5, 5, 8, 13)], [own], OPTS)
    expect(r.lines.find((l) => l.id === 'mine')).toBe(own)
  })

  it('a dormer entirely off the main face cuts nothing and makes no meeting line', () => {
    const off = shedFace('d1', 30, 36, 8, 13)
    expect(dormerMeetingLines(MAIN().points, off.map((f) => f.points), 'shed', 180)).toEqual([])
    const r = reconcileDormers([MAIN(), ...off], [] as DormerLine[], OPTS)
    expect(r.facets.find((f) => f.id === 'main')!.flat_area_sqft).toBe(MAIN_FLAT)
  })
})
