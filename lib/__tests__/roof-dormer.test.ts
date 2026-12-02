import { classifyRoofEdges } from '@/lib/roof-measure-edge-classification'
import { slopedAreaSqft } from '@/lib/roof-measure-geometry'
import { slopedLengthForLinearFeature } from '@/lib/roof-edge-slope-correction'
import { polygonAreaSqft, type LatLngPoint } from '@/lib/polygon-region'
import {
  dormerCoverage,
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
/**
 * A REAL gable dormer in plan (main face drains south, so "down" is -y): front wall x0..x1 at y0, cheek walls up to yc,
 * ridge along x = middle from the front wall back to the ridge point (yc + half the width), so the two roof planes meet
 * the main roof along diagonal valleys from the cheek corners to the ridge point.
 */
const gableFaces = (id: string, x0: number, x1: number, y0: number, yc: number, parent = 'main'): F[] => {
  const xm = (x0 + x1) / 2
  const yr = yc + (x1 - x0) / 2
  const g = { dormer_id: id, dormer_kind: 'gable' as DormerKind, parent_facet_id: parent }
  return [
    mk(`${id}-l`, [ft(y0, x0), ft(y0, xm), ft(yr, xm), ft(yc, x0)], 8, 270, g),
    mk(`${id}-r`, [ft(y0, xm), ft(y0, x1), ft(yc, x1), ft(yr, xm)], 8, 90, g),
  ]
}
const shedFace = (id: string, x0: number, x1: number, y0: number, y1: number, parent = 'main'): F[] => [
  mk(`${id}-s`, rect(x0, y0, x1, y1), 3, 180, { dormer_id: id, dormer_kind: 'shed', parent_facet_id: parent }),
]

const squares = (fs: F[]) => fs.reduce((s, f) => s + f.area_sqft, 0) / 100
const lf = (lines: DormerLine[], t: string) => lines.filter((l) => l.type === t).reduce((s, l) => s + l.length_ft, 0)

/** What cutting the footprint out by hand gives: the main face minus the footprint polygon(s), sloped like the main face. */
const handCutFlat = (footprints: LatLngPoint[][]) => Math.round(MAIN_FLAT - footprints.reduce((s, r) => s + polygonAreaSqft(r), 0))
const pent = (x0: number, x1: number, y0: number, yc: number): LatLngPoint[] => [ft(y0, x0), ft(y0, x1), ft(yc, x1), ft(yc + (x1 - x0) / 2, (x0 + x1) / 2), ft(yc, x0)]

type Case = { name: string; dormers: F[]; footprints: LatLngPoint[][]; expect: { valley: number; step: number; wall: number } }
const V8 = 2 * Math.hypot(4, 4) // 11.3 ft: two valleys from the cheek corners to the ridge point of an 8 ft dormer
const CASES: Case[] = [
  { name: 'gable dormer (8 ft wide, cheeks 6 ft, ridge point 4 ft behind)', dormers: gableFaces('d1', -4, 4, 8, 14), footprints: [pent(-4, 4, 8, 14)], expect: { valley: V8, step: 12, wall: 8 } },
  { name: 'shed dormer', dormers: shedFace('d1', -5, 5, 8, 13), footprints: [rect(-5, 8, 5, 13)], expect: { valley: 0, step: 10, wall: 20 } },
  {
    name: 'two dormers on one face',
    dormers: [...gableFaces('d1', -14, -6, 8, 14), ...shedFace('d2', 6, 12, 7, 12)],
    footprints: [pent(-14, -6, 8, 14), rect(6, 7, 12, 12)],
    expect: { valley: V8, step: 12 + 10, wall: 8 + 12 },
  },
  { name: 'dormer touching the eave', dormers: gableFaces('d1', -4, 4, 0, 6), footprints: [pent(-4, 4, 0, 6)], expect: { valley: V8, step: 12, wall: 0 } },
]

describe('Add dormer: parity with cutting around it by hand', () => {
  for (const c of CASES) {
    it(`${c.name}: squares and line totals match`, () => {
      const facets = [MAIN(), ...c.dormers]
      const r = reconcileDormers(facets, [] as DormerLine[], OPTS)
      expect(r.changed).toBe(true)
      const main = r.facets.find((f) => f.id === 'main')!
      // the main face now measures net of the footprint(s)
      const handFlat = handCutFlat(c.footprints)
      expect(Math.abs(main.flat_area_sqft - handFlat)).toBeLessThanOrEqual(1)
      // total squares: main face + dormer faces vs the hand-cut main face + dormer faces
      const handMain = mk('hand', rect(-20, 0, 20, 20), 6, 180, { flat_area_sqft: handFlat, area_sqft: OPTS.sloped(handFlat, MAIN()) })
      expect(Math.abs(squares(r.facets) - squares([handMain, ...c.dormers]))).toBeLessThanOrEqual(0.05)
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
      const cleaned = dropDormerBoundaryEdges(raw, r1.facets.map((f) => ({ ...f })))
      const mainAlone = classifyRoofEdges([input[0]])
      // no valley / hip / unclassified from the dormer boundary: the meeting lines own those
      expect(cleaned.valleys_lf).toBe(0)
      expect(cleaned.unclassified_shared_lf).toBe(0)
      expect(cleaned.hips_lf).toBe(0)
      // the main face's own eaves / rakes are all still there, and the dormer adds its own (never fewer, never the up-slope end)
      expect(cleaned.eaves_lf).toBeGreaterThanOrEqual(mainAlone.eaves_lf)
      expect(cleaned.rakes_lf).toBeGreaterThanOrEqual(mainAlone.rakes_lf)
    })
  }

  it('gable dormer: valleys are valleys, cheeks are step flashing, front is wall flashing (not all step)', () => {
    const r = reconcileDormers([MAIN(), ...gableFaces('d1', -4, 4, 8, 14)], [] as DormerLine[], OPTS)
    expect(r.lines.filter((l) => l.type === 'valley')).toHaveLength(2)
    expect(Math.abs(lf(r.lines, 'valley') - V8)).toBeLessThanOrEqual(1) // ~11.3 ft
    expect(lf(r.lines, 'step_flashing')).toBe(12)
    expect(lf(r.lines, 'wall_flashing')).toBe(8)
  })

  it('dormer eave and rake are counted once: front eave + two cheek rakes, nothing at the up-slope end', () => {
    const r = reconcileDormers([MAIN(), ...gableFaces('d1', -4, 4, 8, 14)], [] as DormerLine[], OPTS)
    const input = r.facets.map((f) => ({ id: f.id, points: f.points, facing_azimuth_degrees: f.facing_azimuth_degrees }))
    const mainAlone = classifyRoofEdges([input[0]])
    const cleaned = dropDormerBoundaryEdges(classifyRoofEdges(input), r.facets.map((f) => ({ ...f })))
    const extra = cleaned.eaves_lf + cleaned.rakes_lf - mainAlone.eaves_lf - mainAlone.rakes_lf
    expect(extra).toBe(8 + 12) // front 8 ft + two 6 ft cheeks; the two 5.7 ft back edges are valleys
  })

  it('a dormer sitting on the eave adds no second front edge over the main face\'s own', () => {
    const r = reconcileDormers([MAIN(), ...gableFaces('d1', -4, 4, 0, 6)], [] as DormerLine[], OPTS)
    const input = r.facets.map((f) => ({ id: f.id, points: f.points, facing_azimuth_degrees: f.facing_azimuth_degrees }))
    const mainAlone = classifyRoofEdges([input[0]])
    const cleaned = dropDormerBoundaryEdges(classifyRoofEdges(input), r.facets.map((f) => ({ ...f })))
    // the main face's eave is not doubled by the dormer front; the dormer's two cheek eaves (they drain sideways) are its own
    expect(cleaned.eaves_lf).toBe(mainAlone.eaves_lf + 12)
    expect(cleaned.rakes_lf).toBe(mainAlone.rakes_lf)
  })

  it('gable dormer: the ridge between its two faces stays counted (6 ft)', () => {
    const r = reconcileDormers([MAIN(), ...gableFaces('d1', -4, 4, 8, 14)], [] as DormerLine[], OPTS)
    const cleaned = dropDormerBoundaryEdges(
      classifyRoofEdges(r.facets.map((f) => ({ id: f.id, points: f.points, facing_azimuth_degrees: f.facing_azimuth_degrees }))),
      r.facets
    )
    expect(cleaned.ridges_lf).toBe(10) // ridge from the front wall to the ridge point: 6 ft cheeks + 4 ft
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
    expect(dormerMeetingLines(MAIN().points, [{ rings: off.map((f) => f.points), kind: 'shed' }], 180)).toEqual([])
    const r = reconcileDormers([MAIN(), ...off], [] as DormerLine[], OPTS)
    expect(r.facets.find((f) => f.id === 'main')!.flat_area_sqft).toBe(MAIN_FLAT)
  })
})

describe('Add dormer: off its face, overlaps, orphans', () => {
  it('coverage: a dormer mostly off the face is flagged, one on the face is not', () => {
    const on = shedFace('d', -5, 5, 8, 13).map((f) => f.points)
    const half = shedFace('d', 14, 26, 8, 13).map((f) => f.points) // x 14..26, face ends at 20
    expect(dormerCoverage([MAIN().points], on)).toBeCloseTo(1, 3)
    expect(dormerCoverage([MAIN().points], half)).toBeLessThan(0.9)
    expect(dormerCoverage([], on)).toBe(0)
  })

  it('past the ridge: the dormer is cut from each face it overlaps, and lines are made on each', () => {
    const north = mk('north', rect(-20, 20, 20, 40), 6, 0)
    const d = shedFace('d1', -5, 5, 16, 26) // starts on main, crosses the ridge line (y=20) onto the north face
    const r = reconcileDormers([MAIN(), north, ...d], [] as DormerLine[], OPTS)
    const m = r.facets.find((f) => f.id === 'main')!
    const n = r.facets.find((f) => f.id === 'north')!
    expect(m.flat_area_sqft).toBe(Math.round(polygonAreaSqft(MAIN().points) - polygonAreaSqft(rect(-5, 16, 5, 20))))
    expect(n.flat_area_sqft).toBe(Math.round(polygonAreaSqft(north.points) - polygonAreaSqft(rect(-5, 20, 5, 26))))
    expect(r.lines.some((l) => l.id.includes('-north-'))).toBe(true)
    expect(r.lines.some((l) => l.id.includes('-main-'))).toBe(true)
  })

  it('overlapping dormers: edges hidden under the other dormer are not counted twice', () => {
    const a = shedFace('d1', -6, 2, 8, 14)
    const b = shedFace('d2', 0, 8, 8, 14)
    const r = reconcileDormers([MAIN(), ...a, ...b], [] as DormerLine[], OPTS)
    const union = reconcileDormers([MAIN(), ...shedFace('u', -6, 8, 8, 14)], [] as DormerLine[], OPTS)
    expect(lf(r.lines, 'wall_flashing')).toBe(lf(union.lines, 'wall_flashing'))
    expect(lf(r.lines, 'step_flashing')).toBe(lf(union.lines, 'step_flashing'))
    expect(r.facets.find((f) => f.id === 'main')!.flat_area_sqft).toBe(union.facets.find((f) => f.id === 'main')!.flat_area_sqft)
  })

  it('deleting the main face turns its dormer faces back into ordinary sections', () => {
    const withD = reconcileDormers([MAIN(), ...gableFaces('d1', -4, 4, 8, 14)], [] as DormerLine[], OPTS)
    const after = reconcileDormers(withD.facets.filter((f) => f.id !== 'main'), withD.lines, OPTS)
    expect(after.facets.every((f) => !f.dormer_id && !f.parent_facet_id && !f.dormer_kind)).toBe(true)
    expect(after.lines).toHaveLength(0)
    expect(hasDormers(after.facets)).toBe(false)
  })
})

describe('Add dormer: a line drawn inside a dormer face', () => {
  it('uses the dormer face\'s own pitch, not the main face\'s', () => {
    const main = MAIN()
    const d = shedFace('d1', -5, 5, 8, 24)[0]
    const inDormer = [ft(9, -3), ft(22, -3)] // inside the dormer face, 13 ft along the slope
    const mult = (rise: number) => Math.sqrt(1 + (rise / 12) ** 2)
    const facets = [
      { points: main.points, pitch_multiplier: mult(6) },
      { points: d.points, pitch_multiplier: mult(3) },
    ]
    const len = (pts: LatLngPoint[]) => Math.round(Math.hypot((pts[1].lat - pts[0].lat) * 364000, 0))
    const viaDormer = slopedLengthForLinearFeature({ type: 'step_flashing', points: inDormer, planLengthFt: len(inDormer), facets })
    const viaMainOnly = slopedLengthForLinearFeature({ type: 'step_flashing', points: inDormer, planLengthFt: len(inDormer), facets: [facets[0]] })
    expect(viaDormer).toBeLessThan(viaMainOnly) // 3/12 beats 6/12 inside the dormer
  })
})

/** A gable dormer whose ridge point sits where the dormer ridge (rise over half the width) meets the main roof (its own rise per ft). */
const steepGable = (id: string, x0: number, x1: number, y0: number, yc: number, mainRise: number, dormerRise: number): F[] => {
  const xm = (x0 + x1) / 2
  const yr = yc + ((x1 - x0) / 2) * (dormerRise / mainRise)
  const g = { dormer_id: id, dormer_kind: 'gable' as DormerKind, parent_facet_id: 'main' }
  return [
    mk(`${id}-l`, [ft(y0, x0), ft(y0, xm), ft(yr, xm), ft(yc, x0)], dormerRise, 270, g),
    mk(`${id}-r`, [ft(y0, xm), ft(y0, x1), ft(yc, x1), ft(yr, xm)], dormerRise, 90, g),
  ]
}

describe('Add dormer: steep dormer on a low main roof (classified by topology, not by plan angle)', () => {
  const STEEP: [string, number, number][] = [['6/12 main + 12/12 dormer', 6, 12], ['4/12 main + 8/12 dormer', 4, 8]]
  for (const [name, mainRise, dormerRise] of STEEP) {
    it(`${name}: 2 valleys (~17.9 ft), cheeks step flashing, front wall flashing, ridge is a ridge`, () => {
      const main = mk('main', rect(-20, 0, 20, 40), mainRise, 180) // deep enough that the ridge point (22 ft up) is on it
      const faces = steepGable('d1', -4, 4, 8, 14, mainRise, dormerRise) // ridge point 8 ft behind the cheeks: valleys run ~27 degrees off the slope
      const r = reconcileDormers([main, ...faces], [] as DormerLine[], { ...OPTS, sloped: (flat, f) => slopedAreaSqft({ flat_area_sqft: flat, pitch_rise: f.pitch_rise, suggested_sloped_area_sqft: null, geometry_source: null }) })
      expect(r.lines.filter((l) => l.type === 'valley')).toHaveLength(2)
      expect(Math.abs(lf(r.lines, 'valley') - 2 * Math.hypot(4, 8))).toBeLessThanOrEqual(1)
      expect(lf(r.lines, 'step_flashing')).toBe(12)
      expect(lf(r.lines, 'wall_flashing')).toBe(8)
      // the classifier is fed the page's usual guess (every dormer face drains the same way as the main face): the ridge is still a ridge,
      // the valleys do not appear as eave / rake, the cheeks are the dormer's eaves and its front is a rake
      const guessed = r.facets.map((f) => ({ id: f.id, points: f.points, facing_azimuth_degrees: 180 }))
      const cleaned = dropDormerBoundaryEdges(classifyRoofEdges(guessed), r.facets.map((f) => ({ ...f })))
      expect(cleaned.hips_lf).toBe(0)
      expect(cleaned.valleys_lf).toBe(0)
      expect(cleaned.ridges_lf).toBe(6 + 8) // front wall to ridge point: 6 ft cheeks + 8 ft
      const mainAlone = classifyRoofEdges([guessed[0]])
      expect(cleaned.eaves_lf - mainAlone.eaves_lf).toBe(12) // two 6 ft cheeks
      expect(cleaned.rakes_lf - mainAlone.rakes_lf).toBe(8) // the 8 ft front gable end
    })
  }
})

describe('Add dormer: edge cases at the main outline and across faces', () => {
  it('a back edge within 0.5 m of the ridge line makes no phantom headwall (1 ft short or 1 ft over)', () => {
    for (const yBack of [19, 19.5, 20, 21]) {
      const r = reconcileDormers([MAIN(), ...shedFace('d1', -5, 5, 10, yBack)], [] as DormerLine[], OPTS)
      expect(lf(r.lines, 'wall_flashing')).toBe(10) // the front only
    }
  })

  it('classifier edges are checked against every host face, not only the one the dormer started from', () => {
    const north = mk('north', rect(-20, 20, 20, 40), 6, 0)
    const dormer = shedFace('d1', -5, 5, 24, 30, 'main') // started from main, sits wholly on the north face
    const r = reconcileDormers([MAIN(), north, ...dormer], [] as DormerLine[], OPTS)
    const input = r.facets.map((f) => ({ id: f.id, points: f.points, facing_azimuth_degrees: f.facing_azimuth_degrees }))
    const cleaned = dropDormerBoundaryEdges(classifyRoofEdges(input), r.facets.map((f) => ({ ...f })))
    // the shed's up-slope (north) end is dropped (headwall owns it): the face drains south, so its north edge is the back
    const raw = classifyRoofEdges(input)
    expect(cleaned.eaves_lf + cleaned.rakes_lf).toBeLessThan(raw.eaves_lf + raw.rakes_lf)
  })
})
