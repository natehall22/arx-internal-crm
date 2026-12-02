import { PITCH_OPTIONS, getClosestPitchOption } from '@/lib/roof-pitch-options'
import { pitchMultiplierFromRise } from '@/lib/roof-measure-geometry'

// Lock: the table and nearest-option rule were moved out of the measure page unchanged.
describe('roof pitch options', () => {
  it('keeps the exact table (label, value, degrees, rise)', () => {
    expect(PITCH_OPTIONS.map((o) => [o.label, o.value, o.degrees, o.rise])).toEqual([
      ['Flat (0/12)', '0/12', 0, 0],
      ['1/12', '1/12', 4.76, 1],
      ['2/12', '2/12', 9.46, 2],
      ['3/12', '3/12', 14.04, 3],
      ['4/12', '4/12', 18.43, 4],
      ['5/12', '5/12', 22.62, 5],
      ['6/12', '6/12', 26.57, 6],
      ['7/12', '7/12', 30.26, 7],
      ['8/12', '8/12', 33.69, 8],
      ['9/12', '9/12', 36.87, 9],
      ['10/12', '10/12', 39.81, 10],
      ['11/12', '11/12', 42.51, 11],
      ['12/12', '12/12', 45, 12],
      ['14/12', '14/12', 49.4, 14],
      ['16/12', '16/12', 53.13, 16],
      ['18/12', '18/12', 56.31, 18],
    ])
  })
  it('multiplier comes from the shared geometry rule', () => {
    for (const o of PITCH_OPTIONS) expect(o.multiplier).toBe(pitchMultiplierFromRise(o.rise))
  })
  it('picks the nearest option by degrees; null for missing or NaN', () => {
    expect(getClosestPitchOption(16.8)?.value).toBe('4/12')
    expect(getClosestPitchOption(26.6)?.value).toBe('6/12')
    expect(getClosestPitchOption(0)?.value).toBe('0/12')
    expect(getClosestPitchOption(60)?.value).toBe('18/12')
    expect(getClosestPitchOption(null)).toBeNull()
    expect(getClosestPitchOption(undefined)).toBeNull()
    expect(getClosestPitchOption(Number.NaN)).toBeNull()
  })
})
