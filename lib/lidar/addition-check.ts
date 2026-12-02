/**
 * "Addition not in lidar" check (measure tool only, advisory). The lidar survey is from 2016–17; an addition built
 * since is simply missing from Load roof. Google Solar's building footprint is newer imagery, so when Google's
 * ground area for the SAME building is materially larger than the lidar footprint, part of the house is likely
 * newer than the survey. Never adds area — it only says "check and draw it" and is logged in raw_data.lidar_draft.
 *
 * Threshold from data (docs/measure-tool/lessons-learned.md, deep review 2026-09-26): correctly measured roofs sat
 * at drawn / Google 0.97–1.17 (drawn and lidar both include the eave overhang; Google's ground area reads at or a little
 * below a complete roof), i.e. Google ≤ ~1.03 × a complete roof. Google more than 8% above lidar AND at least 40 sq ft more is outside that band.
 * Re-check against the saved lidar_draft logs once there are enough flagged loads.
 */
export const ADDITION_MIN_RATIO = 1.08
export const ADDITION_MIN_SQFT = 40
/** Google's building centre must be this close to where lidar measured, or the two may be different buildings. */
export const ADDITION_SAME_BUILDING_M = 20

export const ADDITION_NOTE = 'Part of this house may be newer than our 2016–17 survey — check and draw it.'

export type AdditionCheck = {
  flagged: boolean
  lidar_footprint_sqft: number
  google_footprint_sqft: number | null
  /** Distance between Google's building centre and the lidar pin (m); null when Google gave no centre. */
  anchor_distance_m: number | null
  reason: 'larger_than_lidar' | 'ok' | 'no_google' | 'different_building'
}

export function additionNotInLidar(input: { lidarFootprintSqft: number; googleFootprintSqft: number | null; anchorDistanceM: number | null }): AdditionCheck {
  const lidar = Math.round(input.lidarFootprintSqft)
  const google = input.googleFootprintSqft != null && Number.isFinite(input.googleFootprintSqft) && input.googleFootprintSqft > 0 ? Math.round(input.googleFootprintSqft) : null
  const anchor = input.anchorDistanceM != null && Number.isFinite(input.anchorDistanceM) ? Math.round(input.anchorDistanceM * 10) / 10 : null
  const base = { lidar_footprint_sqft: lidar, google_footprint_sqft: google, anchor_distance_m: anchor }
  if (google == null || !(lidar > 0)) return { ...base, flagged: false, reason: 'no_google' }
  if (anchor == null || anchor > ADDITION_SAME_BUILDING_M) return { ...base, flagged: false, reason: 'different_building' }
  const flagged = google > lidar * ADDITION_MIN_RATIO && google - lidar >= ADDITION_MIN_SQFT
  return { ...base, flagged, reason: flagged ? 'larger_than_lidar' : 'ok' }
}
