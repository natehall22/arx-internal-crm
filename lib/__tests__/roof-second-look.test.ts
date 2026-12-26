import fs from 'node:fs'
import path from 'node:path'
import { SOLD_OVER_MEASURED_PCT, measureNoteWords, soldOverMeasured, splitMeasureNotes } from '@/lib/roof-second-look'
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
  it('stays quiet on a junk line (square feet typed as squares)', () => {
    expect(ask(12, [line(3275.01)], 11.75)).toBeNull()
    expect(ask(25, [line(40.67)], 4.98)).not.toBeNull() // eight times over is a real part-roof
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

describe('measuring notes', () => {
  const similar = 'Sections 1 and 2 look very similar (same pitch/size/level). Verify these are distinct planes before removing either.'
  const mixed = 'Sections 3 and 4 look similar (one auto-loaded, one hand-drawn). If they are separate roof planes, keep both — remove one only if they cover the same face.'
  const lf = 'Linear footage may need verification'
  const ridge = 'Complex roof detected: ridge lines are estimated. Draw ridge lines for production accuracy.'
  const slope = '3 sections may need manual downslope for accurate ridge/hip/valley LF. Point the arrow toward the eave — not the Solar facing label.'
  const short = solarCoverageNote(1000, 2000)!
  const overlap = overlapValidationNote({ detected: true, blocksSave: false, ratio: 1.2, drawnFlatSqft: 1200, solarGroundSqft: 1000, fromVision: false, manualDrawFacetCount: 1 })!
  const plane = 'Multiple sections use the same Google Solar plane (#2) — remove duplicates or assign unique outlines.'

  const words = (got: ReturnType<typeof splitMeasureNotes>) => ({ open: got.open.map((n) => n.words), rest: got.rest.map((n) => n.words) })
  const same = (count: string) => `${count} the same. Two matching sides are normal. Remove one only if they cover the same spot.`

  it('opens one note, the strongest, and keeps the rest', () => {
    expect(words(splitMeasureNotes([lf, slope, short, plane, overlap]))).toEqual({ open: [overlap], rest: [plane, short, lf, measureNoteWords(slope)] })
    expect(splitMeasureNotes([])).toEqual({ open: [], rest: [] })
  })
  it('never opens "look the same", and says all pairs once', () => {
    expect(splitMeasureNotes([similar])).toEqual({ open: [], rest: [{ words: same('1 pair of sections looks'), pairs: ['Sections 1 and 2'] }] })
    const got = splitMeasureNotes([similar, lf, mixed])
    expect(words(got)).toEqual({ open: [lf], rest: [same('2 pairs of sections look')] })
    expect(got.rest[0].pairs).toEqual(['Sections 1 and 2', 'Sections 3 and 4'])
  })
  it('keeps the ridge warning open beside one other, and drops the linear-footage line it already covers', () => {
    const guess = 'Ridge lines are a guess on this roof. Draw them in.'
    expect(words(splitMeasureNotes([lf, ridge, overlap]))).toEqual({ open: [guess, overlap], rest: [] })
    expect(words(splitMeasureNotes([lf, ridge]))).toEqual({ open: [guess], rest: [] })
  })
  it('does not repeat the note already in the banner above', () => {
    expect(words(splitMeasureNotes([short, lf], short))).toEqual({ open: [lf], rest: [] })
  })
  it('says the guessed lines and the downslope check in plain words', () => {
    expect(measureNoteWords('Complex roof detected: hip lines are estimated. Draw hip lines for production accuracy.')).toBe('Hip lines are a guess on this roof. Draw them in.')
    expect(measureNoteWords('Complex roof detected: valley lines are estimated. Draw valley lines to improve accuracy.')).toBe('Valley lines are a guess on this roof. Draw them in.')
    expect(measureNoteWords(slope)).toBe('Check the downslope arrow on 3 sections. It should point to the gutter edge.')
    expect(measureNoteWords(slope.replace('3 sections', '1 section'))).toBe('Check the downslope arrow on 1 section. It should point to the gutter edge.')
    expect(measureNoteWords(lf)).toBe(lf)
  })
  it('still recognises the notes as the tool writes them', () => {
    const page = fs.readFileSync(path.join(process.cwd(), 'app/tools/roof-measure/page.tsx'), 'utf8')
    for (const words of [
      ridge,
      lf,
      'hip lines are estimated',
      'valley lines are estimated',
      'look very similar (same pitch/size/level)',
      'look similar (one auto-loaded, one hand-drawn)',
      'may need manual downslope',
      'use the same Google Solar plane',
      '20%+ above estimated roof footprint',
      'dormer sits less than 90%',
      'Solar bounding-box / whole-mask geometry',
    ]) expect(page).toContain(words)
  })
})

it('says the drawn-ridge note in plain words', () => {
  expect(measureNoteWords('Manual ridge lines replaced the auto-estimated ridge length — verify total ridge LF before quoting.')).toBe(
    "We're using the ridge lines you drew. Check the ridge total before you quote."
  )
})
