/**
 * Whole-rise pitch table the roof measure tool offers, and the nearest-option rule.
 * Moved out of app/tools/roof-measure/page.tsx unchanged (2026-12-01) so the lidar eval and the
 * page share one copy. Locked by lib/__tests__/roof-pitch-options.test.ts.
 */
import { pitchMultiplierFromRise } from '@/lib/roof-measure-geometry'

// Industry-standard pitch multipliers (slope factors)
// Formula: √((rise/run)² + 1) = √(rise² + run²) / run
// These values match EagleView, Roofr, GAF QuickMeasure, and NACHI standards
export const PITCH_OPTIONS = [
  { label: 'Flat (0/12)', value: '0/12', degrees: 0, rise: 0, multiplier: pitchMultiplierFromRise(0) },
  { label: '1/12', value: '1/12', degrees: 4.76, rise: 1, multiplier: pitchMultiplierFromRise(1) },
  { label: '2/12', value: '2/12', degrees: 9.46, rise: 2, multiplier: pitchMultiplierFromRise(2) },
  { label: '3/12', value: '3/12', degrees: 14.04, rise: 3, multiplier: pitchMultiplierFromRise(3) },
  { label: '4/12', value: '4/12', degrees: 18.43, rise: 4, multiplier: pitchMultiplierFromRise(4) },
  { label: '5/12', value: '5/12', degrees: 22.62, rise: 5, multiplier: pitchMultiplierFromRise(5) },
  { label: '6/12', value: '6/12', degrees: 26.57, rise: 6, multiplier: pitchMultiplierFromRise(6) },
  { label: '7/12', value: '7/12', degrees: 30.26, rise: 7, multiplier: pitchMultiplierFromRise(7) },
  { label: '8/12', value: '8/12', degrees: 33.69, rise: 8, multiplier: pitchMultiplierFromRise(8) },
  { label: '9/12', value: '9/12', degrees: 36.87, rise: 9, multiplier: pitchMultiplierFromRise(9) },
  { label: '10/12', value: '10/12', degrees: 39.81, rise: 10, multiplier: pitchMultiplierFromRise(10) },
  { label: '11/12', value: '11/12', degrees: 42.51, rise: 11, multiplier: pitchMultiplierFromRise(11) },
  { label: '12/12', value: '12/12', degrees: 45, rise: 12, multiplier: pitchMultiplierFromRise(12) },
  { label: '14/12', value: '14/12', degrees: 49.4, rise: 14, multiplier: pitchMultiplierFromRise(14) },
  { label: '16/12', value: '16/12', degrees: 53.13, rise: 16, multiplier: pitchMultiplierFromRise(16) },
  { label: '18/12', value: '18/12', degrees: 56.31, rise: 18, multiplier: pitchMultiplierFromRise(18) },
]

export const getClosestPitchOption = (degrees: number | null | undefined) => {
  if (typeof degrees !== 'number' || Number.isNaN(degrees)) return null

  return PITCH_OPTIONS.reduce((closest, option) => {
    if (!closest) return option
    return Math.abs(option.degrees - degrees) < Math.abs(closest.degrees - degrees) ? option : closest
  }, null as (typeof PITCH_OPTIONS)[number] | null)
}
