import fs from 'node:fs'
import path from 'node:path'
import { SOLD_OVER_MEASURED_PCT, outlineCentre, scanShortfall, scanSquaresFrom, soldOverMeasured, splitMeasureNotes } from '@/lib/roof-second-look'
import { overlapValidationNote, solarCoverageNote } from '@/lib/roof-measure-solar-overlap'

const line = (quantity: number, over: Record<string, unknown> = {}) => ({ id: 'roofing-1', name: 'Shingles', unit: 'square', quantity, ...over })

describe('selling well over what was measured', () => {
  const ask = (wastePercent: number, lines: Parameters<typeof soldOverMeasured>[0]['lines'] = [], measuredSquares: number | null = 20) => soldOverMeasured({ measuredSquares, wastePercent, lines })

  it('asks over the line, never at it', () => {
    expect(SOLD_OVER_MEASURED_PCT).toBe(30)
    expect(ask(25)).toBeNull()
    expect(ask(30)).toBeNull()
    expect(ask(0, [line(26)])).toBeNull() // 26 on 20 is exactly 30, not a floating-point 30.000000000000004
    expect(ask(31)?.percent).toBe(31)
    expect(ask(30.1)).not.toBeNull()
    expect(ask(0, [line(26.1)])).not.toBeNull()
  })
  it('counts a quantity typed over the waste step', () => {
    expect(ask(15, [line(40)])).toEqual({ measured: 20, sold: 40, percent: 100 })
  })
  it('leaves out cap lines, add-ons and other units', () => {
    expect(ask(10, [line(99, { id: 'x-cap-auto' }), line(99, { name: 'Ridge Cap Shingles' }), line(99, { is_adder: true }), line(2500, { unit: 'per_sqft' })])).toBeNull()
  })
  it('says nothing without a measurement', () => {
    expect(ask(100, [line(40)], null)).toBeNull()
    expect(ask(100, [line(40)], 0)).toBeNull()
    expect(ask(100, [line(40)], Number.NaN)).toBeNull()
  })
})

describe('the laser scan second number', () => {
  const scan = (squares: number) => ({ squares, at: null })

  it('reads the scan from the lidar answer already loaded, without its flat planes', () => {
    expect(scanSquaresFrom({ totals: { squares: 28.4 }, planes: [] })).toBeCloseTo(28.4)
    expect(scanSquaresFrom({ totals: { squares: 28.4 }, planes: [{ low_slope: true, outline_sqft: 200 }, { low_slope: false, outline_sqft: 900 }] })).toBeCloseTo(26.4)
    expect(scanSquaresFrom({ totals: { squares: 28.4 } })).toBeCloseTo(28.4)
  })
  it('has nothing to say when there is no scan', () => {
    for (const none of [null, undefined, {}, { totals: null }, { totals: { squares: 0 } }, { totals: { squares: 2 }, planes: [{ low_slope: true, outline_sqft: 400 }] }]) {
      expect(scanSquaresFrom(none)).toBeNull()
    }
    expect(scanShortfall(20, null, null)).toBeNull()
  })
  it('shows only when the drawing is under 0.88 of the scan, never when it is bigger', () => {
    expect(scanShortfall(22.4, scan(28.4), null)).toEqual({ drawn: 22.4, scan: 28.4 })
    expect(scanShortfall(88, scan(100), null)).toBeNull()
    expect(scanShortfall(87.9, scan(100), null)).not.toBeNull()
    expect(scanShortfall(40, scan(28.4), null)).toBeNull() // house + garage drawn, scan saw the house
  })
  it('stays quiet with zero squares or a drawing at another house', () => {
    expect(scanShortfall(0, scan(28), null)).toBeNull()
    const at = { lat: 35.41, lng: -80.62 }
    expect(scanShortfall(10, { squares: 28, at }, { lat: 35.4101, lng: -80.62 })).not.toBeNull()
    expect(scanShortfall(10, { squares: 28, at }, { lat: 35.412, lng: -80.62 })).toBeNull()
    expect(outlineCentre([])).toBeNull()
  })
})

describe('at most one note in the open', () => {
  const similar = 'Sections 1 and 2 look very similar (same pitch/size/level). Verify these are distinct planes before removing either.'
  const lf = 'Linear footage may need verification'
  const short = solarCoverageNote(1000, 2000)!

  it('opens only a note that puts the squares in doubt, and drops none', () => {
    expect(splitMeasureNotes([similar, lf])).toEqual({ headline: null, rest: [similar, lf] })
    expect(splitMeasureNotes([similar, short, lf])).toEqual({ headline: short, rest: [similar, lf] })
  })
  it('opens none while a squares line is already on screen', () => {
    expect(splitMeasureNotes([short, lf], true)).toEqual({ headline: null, rest: [short, lf] })
  })
  it('still recognises every squares warning as the tool words it', () => {
    const page = fs.readFileSync(path.join(process.cwd(), 'app/tools/roof-measure/page.tsx'), 'utf8')
    const fromPage = [
      'use the same Google Solar plane',
      '20%+ above estimated roof footprint',
      'dormer sits less than 90%',
      'Solar bounding-box / whole-mask geometry',
    ]
    for (const words of fromPage) {
      expect(page.replace('Multiple sections use the same Google Solar plane (#${idx})', 'use the same Google Solar plane')).toContain(words)
    }
    const real = [
      short,
      solarCoverageNote(1000, 2000, { lidarLoad: true })!,
      overlapValidationNote({ detected: true, blocksSave: false, ratio: 1.2, drawnFlatSqft: 1200, solarGroundSqft: 1000, fromVision: false, manualDrawFacetCount: 1 })!,
      overlapValidationNote({ detected: true, blocksSave: true, ratio: 1.2, drawnFlatSqft: 1200, solarGroundSqft: 1000, fromVision: false, manualDrawFacetCount: 0 })!,
      'Multiple sections use the same Google Solar plane (#2) — remove duplicates or assign unique outlines.',
      'Total measured footprint appears 20%+ above estimated roof footprint. Check for duplicate same-level sections.',
      'A dormer sits less than 90% on a roof section. Check it was drawn on the face it belongs to, and drag its corners if not.',
      'Solar bounding-box / whole-mask geometry is not quote-ready. Trace real roof faces or confirm every outline after correcting vertices.',
    ]
    for (const note of real) expect(splitMeasureNotes([lf, note]).headline).toBe(note)
  })
})
