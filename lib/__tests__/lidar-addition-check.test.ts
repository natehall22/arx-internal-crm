import fs from 'fs'
import path from 'path'

import { ADDITION_MIN_RATIO, ADDITION_MIN_SQFT, ADDITION_NOTE, ADDITION_SAME_BUILDING_M, additionNotInLidar } from '@/lib/lidar/addition-check'

describe('addition not in lidar (advisory only)', () => {
  const check = (lidar: number, google: number | null, d: number | null = 3) => additionNotInLidar({ lidarFootprintSqft: lidar, googleFootprintSqft: google, anchorDistanceM: d })

  it('flags when Google’s footprint for the same building is > 8% AND ≥ 40 sq ft bigger', () => {
    expect(ADDITION_MIN_RATIO).toBe(1.08)
    expect(ADDITION_MIN_SQFT).toBe(40)
    expect(check(2000, 2300)).toMatchObject({ flagged: true, reason: 'larger_than_lidar', lidar_footprint_sqft: 2000, google_footprint_sqft: 2300 })
    expect(check(2000, 2160).flagged).toBe(false) // exactly 8%: not more
    expect(check(2000, 2161).flagged).toBe(true)
    expect(check(300, 340).flagged).toBe(true)
    expect(check(300, 330).flagged).toBe(false) // 10% but only 30 sq ft
  })
  it('a complete roof (Google at or below lidar, the normal case) is not flagged', () => {
    expect(check(2000, 1850)).toMatchObject({ flagged: false, reason: 'ok' })
    expect(check(2000, 2050).flagged).toBe(false)
  })
  it('no Google footprint, or Google is looking at another building → never flagged', () => {
    expect(check(2000, null).reason).toBe('no_google')
    expect(check(2000, 0).reason).toBe('no_google')
    expect(check(2000, 3000, null).reason).toBe('different_building')
    expect(check(2000, 3000, ADDITION_SAME_BUILDING_M + 0.5)).toMatchObject({ flagged: false, reason: 'different_building' })
  })
  it('the note says what to do and never adds area', () => {
    expect(ADDITION_NOTE).toMatch(/newer than our 2016–17 survey — check and draw it/)
    const route = fs.readFileSync(path.resolve(__dirname, '../../app/api/ai/detect-roof/route.ts'), 'utf8')
    // recorded in lidar_draft, shown as a note, and the lidar facets are returned untouched
    expect(route).toContain('lidar_draft: { ...lidarDraftLog(roof, register), addition_check: addition }')
    expect(route).toContain("lidar_addition_note: addition.flagged ? ADDITION_NOTE : null")
    expect(route).toContain('facets: lidarFacets,')
  })
})
