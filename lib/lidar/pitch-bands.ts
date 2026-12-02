/**
 * Lidar pitch bands (one place for the edges). Porches are often a real 2/12, and lidar noise on a
 * small face can read a true 2/12 as 1.8, so only a clearly flat reading leaves shingle squares.
 *   flat    rise < FLAT_MAX_RISE          → own "Flat / low slope (not shingle)" section, off in squares
 *   confirm FLAT_MAX_RISE ≤ rise < CONFIRM_MAX_RISE → normal section in squares, pitch UNSET + hint
 *   normal  rise ≥ CONFIRM_MAX_RISE
 */
export const FLAT_MAX_RISE = 1.5
export const CONFIRM_MAX_RISE = 2.5

export type PitchBand = 'flat' | 'confirm' | 'normal'

export const riseFromDegrees = (deg: number) => Math.tan((deg * Math.PI) / 180) * 12

export function pitchBand(pitchDegrees: number): PitchBand {
  const rise = riseFromDegrees(pitchDegrees)
  if (rise < FLAT_MAX_RISE) return 'flat'
  if (rise < CONFIRM_MAX_RISE) return 'confirm'
  return 'normal'
}
