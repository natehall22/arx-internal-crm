/**
 * Pure helpers for the web siding "wall builder" (one editable row per wall). It edits the SAME wall rows the measure
 * screen already saves, and every area comes from `lib/exterior-measure.ts` (the ONE formula). Nothing here measures.
 */
import { AREA_MEASURE_DEFAULTS } from '@/lib/area-measure'
import { calculateElevationMeasure, type ExteriorMeasureOpening } from '@/lib/exterior-measure'

export const STORY_OPTIONS = [1, 1.5, 2, 3] as const
export const DEFAULT_STORY_HEIGHT_FT = AREA_MEASURE_DEFAULTS.storyHeightFt
export const TYPED_OPENINGS_LABEL = 'Typed total'

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Wall height for a story count: stories x the company's feet-per-story (same number the house outline uses). */
export function heightForStories(stories: number, storyHeightFt: number = DEFAULT_STORY_HEIGHT_FT): number {
  return round2(stories * (storyHeightFt > 0 ? storyHeightFt : DEFAULT_STORY_HEIGHT_FT))
}

/** The story option a height matches, or null when the height was typed (shown as "Custom"). */
export function storiesForHeight(heightFt: number, storyHeightFt: number = DEFAULT_STORY_HEIGHT_FT): number | null {
  const h = num(heightFt)
  if (h === 0) return null
  return STORY_OPTIONS.find((s) => Math.abs(heightForStories(s, storyHeightFt) - h) < 0.01) ?? null
}

export type WallOpening = ExteriorMeasureOpening & { opening_type?: string; label?: string; id?: string; notes?: string | null }

export function openingsSummary(openings: readonly WallOpening[]): { count: number; areaSqft: number } {
  let count = 0
  let area = 0
  for (const o of openings) {
    const q = Math.max(1, num(o.quantity))
    count += q
    area += num(o.width_ft) * num(o.height_ft) * q
  }
  return { count, areaSqft: round2(area) }
}

/** The quick count/area fields only edit a wall whose openings are empty or one "typed total" row; itemised openings stay itemised. */
export function openingsQuickEditable(openings: readonly WallOpening[]): boolean {
  return openings.length === 0 || (openings.length === 1 && openings[0].label === TYPED_OPENINGS_LABEL)
}

/** count x (area / count, 2 decimals) x 1 ft deducts `areaSqft` through the existing formula (within half a hundredth of a sq ft per opening). */
export function openingsFromTotals(count: number, areaSqft: number): WallOpening[] {
  const area = num(areaSqft)
  if (area === 0) return []
  const q = Math.max(1, Math.round(num(count)))
  return [{ opening_type: 'other', label: TYPED_OPENINGS_LABEL, quantity: q, width_ft: round2(area / q), height_ft: 1, notes: '' }]
}

export type WallSource = 'lidar' | 'scan' | 'typed'

/** Badge for a wall: what last set its numbers. A person's edit after the last scan always wins ("typed"). */
export function wallSource(row: { scan_source?: string | null; lidar_ingested_at?: string | null; hand_edited_at?: string | null }, scannedThisSession = false): WallSource {
  if (scannedThisSession) return 'scan'
  const ingested = row.lidar_ingested_at ? new Date(row.lidar_ingested_at).getTime() : null
  const edited = row.hand_edited_at ? new Date(row.hand_edited_at).getTime() : null
  if (edited !== null && (ingested === null || edited > ingested)) return 'typed'
  if (ingested === null) return 'typed'
  return row.scan_source === 'scan' ? 'scan' : 'lidar'
}

export type WallLike = {
  elevation_name: string
  wall_width_ft: number
  wall_height_ft: number
  gable_width_ft: number
  gable_height_ft: number
  waste_percent: number | null
  openings: WallOpening[]
}

/** Net squares for one wall (waste included) from the existing formula. */
export function wallSquares(wall: WallLike, reportWastePercent: number): number {
  return calculateElevationMeasure({ ...wall, waste_percent: wall.waste_percent ?? reportWastePercent }).siding_squares
}

/**
 * Splits a wall into two halves of the same height (e.g. one half is two stories). Width is shared out, so the gross area is
 * unchanged; the gable and the openings stay with the first half, where the rep can move them.
 */
export function splitWallWidths(wall: { elevation_name: string; wall_width_ft: number }): [string, string, number, number] {
  const half = round2(num(wall.wall_width_ft) / 2)
  return [`${wall.elevation_name} A`, `${wall.elevation_name} B`, half, round2(num(wall.wall_width_ft) - half)]
}
