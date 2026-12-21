import { calculateElevationMeasure, calculateExteriorMeasureTotals } from '@/lib/exterior-measure'
import {
  DEFAULT_STORY_HEIGHT_FT,
  heightForStories,
  openingsFromTotals,
  openingsQuickEditable,
  openingsSummary,
  splitWallWidths,
  storiesForHeight,
  wallSource,
  wallSquares,
} from '@/lib/siding-walls'

const wall = { elevation_name: 'Front', wall_width_ft: 40, wall_height_ft: 19, gable_width_ft: 20, gable_height_ft: 6, waste_percent: 10, openings: [{ width_ft: 3, height_ft: 5, quantity: 2 }] }

describe('wall builder helpers', () => {
  it('row squares equal the existing formula, and the total is the formula over all rows', () => {
    expect(wallSquares(wall, 10)).toBe(calculateElevationMeasure(wall).siding_squares)
    const other = { ...wall, elevation_name: 'Rear', wall_width_ft: 30, gable_width_ft: 0, gable_height_ft: 0 }
    const total = calculateExteriorMeasureTotals([wall, other]).siding_squares
    expect(total).toBeCloseTo(wallSquares(wall, 10) + wallSquares(other, 10), 1)
  })

  it('stories fill the height from the company number and read back', () => {
    expect(heightForStories(1)).toBe(DEFAULT_STORY_HEIGHT_FT)
    expect(heightForStories(2)).toBe(19)
    expect(heightForStories(1.5, 10)).toBe(15)
    expect(storiesForHeight(19)).toBe(2)
    expect(storiesForHeight(12.34)).toBeNull()
    expect(storiesForHeight(0)).toBeNull()
  })

  it('typed opening totals deduct exactly the typed area through the formula', () => {
    const ops = openingsFromTotals(3, 45)
    expect(openingsSummary(ops).count).toBe(3)
    expect(openingsSummary(ops).areaSqft).toBeCloseTo(45, 1)
    expect(openingsFromTotals(2, 0)).toEqual([])
    expect(openingsQuickEditable([])).toBe(true)
    expect(openingsQuickEditable(ops)).toBe(true)
    expect(openingsQuickEditable([{ width_ft: 3, height_ft: 4, quantity: 1 }])).toBe(false)
    const net = calculateElevationMeasure({ wall_width_ft: 40, wall_height_ft: 10, openings: ops }).net_siding_sqft
    expect(net).toBeCloseTo(355, 1)
  })

  it('splitting a wall keeps the gross area', () => {
    const [, , a, b] = splitWallWidths({ elevation_name: 'Front', wall_width_ft: 41 })
    expect(a + b).toBe(41)
    expect(a * 10 + b * 10).toBe(410)
  })

  it('source badge: a later hand edit is typed; otherwise what the scan said; never-scanned is typed', () => {
    expect(wallSource({ lidar_ingested_at: '2026-12-01T10:00:00Z', hand_edited_at: '2026-12-02T10:00:00Z' })).toBe('typed')
    expect(wallSource({ lidar_ingested_at: '2026-12-03T10:00:00Z', hand_edited_at: '2026-12-02T10:00:00Z', scan_source: 'scan' })).toBe('scan')
    expect(wallSource({ lidar_ingested_at: '2026-12-03T10:00:00Z' })).toBe('lidar')
    expect(wallSource({})).toBe('typed')
    expect(wallSource({}, true)).toBe('scan')
  })
})
