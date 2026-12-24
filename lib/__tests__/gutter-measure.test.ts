/** @jest-environment node */
/** Measure gutters: the pure rules (rounding, corners, loops, downspouts, typed runs, the server's own measuring) and the sold-feet rule. */
import { autoDownspouts, closeLoop, gutterSummary, gutterTotals, isLoop, parseGutterInput, resolveGutterSettings, runCorners, runFeet, straightSides,
} from '@/lib/gutter-measure'
import { soldGutterFeet } from '@/lib/gutter-crew'
import { pathLengthFeet } from '@/lib/area-measure'

const FT_LAT = 0.3048 / 111_320
const LAT = 35.4
const at = (xFt: number, yFt: number) => ({ lat: Math.round((LAT + yFt * FT_LAT) * 1e7) / 1e7, lng: Math.round((-80.6 + (xFt * FT_LAT) / Math.cos((LAT * Math.PI) / 180)) * 1e7) / 1e7 })
const parse = (runs: unknown, corners: unknown = null, spacing = 35) => {
  const r = parseGutterInput(runs, corners, spacing)
  if ('error' in r) throw new Error(r.error)
  return r
}

describe('feet', () => {
  it('each run rounds to a whole foot and the total is the sum of the rounded runs', () => {
    const run = [at(0, 0), at(40.4, 0)]
    const { runs, totals } = parse([{ points: run }, { points: run }, { points: run }])
    expect(runs.map((r) => r.feet)).toEqual([40, 40, 40])
    expect(totals.feet).toBe(120)
    expect(Math.round(3 * pathLengthFeet(run))).toBe(121)
  })
  it("the server measures from the points: the browser's feet are ignored", () => {
    expect(parse([{ points: [at(0, 0), at(60, 0)], feet: 9999 }]).runs[0].feet).toBe(60)
  })
  it('a typed run keeps its length, is marked typed and has no points or corners', () => {
    const { runs, totals } = parse([{ typed: true, feet: 24, points: [at(0, 0), at(900, 0)] }])
    expect(runs[0]).toMatchObject({ typed: true, feet: 24, points: [], downspouts: 1 })
    expect(totals).toMatchObject({ feet: 24, corners: 0, typedRuns: 1 })
  })
  it('refuses junk in plain words', () => {
    for (const bad of [[], 'x', [{ points: [at(0, 0)] }], [{ typed: true, feet: 0 }], [{ typed: true, feet: 12.5 }], [{ typed: true, feet: 99999 }], [{ points: [{ lat: 99, lng: 0 }, at(0, 0)] }], [{ points: [at(0, 0), at(0, 0)] }]]) {
      expect(parseGutterInput(bad, null, 35)).toHaveProperty('error')
    }
    expect(parseGutterInput([{ typed: true, feet: 10, downspoutsSet: true, downspouts: -1 }], null, 35)).toHaveProperty('error')
    expect(parseGutterInput([{ typed: true, feet: 10 }], -1, 35)).toHaveProperty('error')
  })
})

describe('corners', () => {
  it('a bend of 45 degrees or more counts, a gentler one does not', () => {
    expect(runCorners([at(0, 0), at(30, 0), at(30, 20)])).toBe(1)
    expect(runCorners([at(0, 0), at(30, 0), at(50, 20)])).toBe(1)
    expect(runCorners([at(0, 0), at(30, 0), at(60, 15)])).toBe(0)
    expect(runCorners([at(0, 0), at(30, 0), at(60, 0)])).toBe(0)
  })
  it('a loop ends on its first point and counts the join', () => {
    const open = [at(0, 0), at(40, 0), at(40, 30), at(0, 30), at(1, 1)]
    const loop = closeLoop(open)
    expect(isLoop(loop)).toBe(true)
    expect(runCorners(loop)).toBe(4)
    expect(runFeet(loop)).toBe(140)
    expect(isLoop(closeLoop([at(0, 0), at(40, 0), at(40, 30), at(0, 30), at(0, 20)]))).toBe(false)
  })
  it('a double tap on one spot adds no corner', () => {
    expect(runCorners([at(0, 0), at(30, 0), at(30, 0), at(60, 0)])).toBe(0)
  })
  it("a person's correction is kept beside the counted number", () => {
    const { totals } = parse([{ points: [at(0, 0), at(30, 0), at(30, 20)] }, { typed: true, feet: 20 }], 3)
    expect(totals).toMatchObject({ corners: 3, cornersSet: 3, cornersCounted: 1 })
    expect(gutterTotals([], null).corners).toBe(0)
  })
})

describe('downspouts', () => {
  it('start at one per company spacing, rounded up, at least one', () => {
    expect([1, 35, 36, 70, 71].map((f) => autoDownspouts(f, 35))).toEqual([1, 1, 2, 2, 3])
    expect(parse([{ typed: true, feet: 80 }], null, 40).runs[0].downspouts).toBe(2)
  })
  it('a changed number stays, including zero', () => {
    expect(parse([{ typed: true, feet: 80, downspouts: 0, downspoutsSet: true }]).runs[0]).toMatchObject({ downspouts: 0, downspoutsSet: true })
    expect(parse([{ typed: true, feet: 80, downspouts: 9 }]).runs[0].downspouts).toBe(3)
  })
  it('the company setting defaults to 35 and ignores junk', () => {
    expect(resolveGutterSettings(undefined)).toEqual({ priceItemId: null, downspoutSpacingFt: 35 })
    expect(resolveGutterSettings({ priceItemId: 'i1', downspoutSpacingFt: 40 })).toEqual({ priceItemId: 'i1', downspoutSpacingFt: 40 })
    expect(resolveGutterSettings({ priceItemId: 7, downspoutSpacingFt: 0 })).toEqual({ priceItemId: null, downspoutSpacingFt: 35 })
  })
})

describe('words and sold feet', () => {
  it('the one summary line', () => {
    expect(gutterSummary({ feet: 159, corners: 1, downspouts: 4 })).toBe('159 ft, 1 corner, 4 downspouts')
  })
  it("sold feet are the company's gutter item, or the same name on another price list; never a guard line", () => {
    const lines = [
      { pricebook_item_id: 'g', name: 'Seamless Gutters', quantity: 100 },
      { pricebook_item_id: 'g2', name: 'seamless gutters ', quantity: 20 },
      { pricebook_item_id: 'guard', name: 'Gutter guard', quantity: 500 },
    ]
    expect(soldGutterFeet(lines, 'g', 'Seamless Gutters')).toBe(120)
    expect(soldGutterFeet(lines, null, null)).toBeNull()
  })
})

describe('straight sides (the crew drawing)', () => {
  const ft = 0.3048 / 111_320
  const at = (n: number, e: number) => ({ lat: 35 + n * ft, lng: -80 + (e * ft) / Math.cos((35 * Math.PI) / 180) })
  it('splits a run at its corners and keeps a slight bend in one side', () => {
    expect(straightSides([at(0, 0), at(0, 20), at(1, 40), at(31, 40)]).map((s) => s.feet)).toEqual([40, 30])
  })
  it('the sides add up to the run, to the foot', () => {
    const run = [at(0, 0), at(0, 40.4), at(30.4, 40.4)]
    expect(straightSides(run).reduce((a, s) => a + s.feet, 0)).toBe(runFeet(run))
  })
  it('a closed loop started mid-side still has four sides', () => {
    const loop = [at(0, 20), at(0, 40), at(30, 40), at(30, 0), at(0, 0), at(0, 20)]
    expect(straightSides(loop).map((s) => s.feet).sort((a, b) => a - b)).toEqual([30, 30, 40, 40])
  })
})
