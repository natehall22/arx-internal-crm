import { lidarDraftLog, lidarPitchHint, lidarRoofToFacets, LIDAR_CONFIDENCE_WEAK, LIDAR_CONFIDENCE_STRONG } from '@/lib/lidar/roof-facets'
import { FLAT_MAX_RISE, CONFIRM_MAX_RISE, pitchBand } from '@/lib/lidar/pitch-bands'
import { shouldAutoApplySolarPitch } from '@/lib/roof-measure-solar-pitch'
import { getClosestPitchOption } from '@/lib/roof-pitch-options'
import type { LidarPlane, LidarRoofResult } from '@/lib/lidar/roof-planes'

const deg = (rise: number) => (Math.atan(rise / 12) * 180) / Math.PI
const SQ = 10.7639

function plane(id: number, pitchDeg: number, flatSqft: number, fit = { rms: 0.03, inliers: 200, pointCount: 220, pitchSeDegrees: 0.2, refit: true }): LidarPlane {
  const half = Math.sqrt(flatSqft / SQ) / 2
  const g = Math.tan((pitchDeg * Math.PI) / 180)
  return {
    id, a: 0, b: g, c: 5, pitchDegrees: pitchDeg, drainAzimuthDegrees: 0, flatAreaM2: flatSqft / SQ, slopedAreaM2: flatSqft / SQ, eaveM: 0, rakeM: 0,
    outline: [{ x: id * 20 - half, y: -half }, { x: id * 20 + half, y: -half }, { x: id * 20 + half, y: half }, { x: id * 20 - half, y: half }],
    fit,
  }
}
function roof(planes: LidarPlane[], version?: 'v2'): LidarRoofResult {
  return { planes, edges: [], totals: { squares: 0, flatSqft: 0, ridgeLf: 0, hipLf: 0, valleyLf: 0, eaveLf: 0, rakeLf: 0, stepLf: 0, unknownLf: 0 }, buildingPoints: 1, pointsPerM2: 1, ...(version ? { version } : {}) }
}
const facets = (planes: LidarPlane[]) => lidarRoofToFacets(roof(planes, 'v2'), 35.4, -80.6)

describe('pitch bands (one place for the edges)', () => {
  it('edges are 1.5/12 and 2.5/12', () => {
    expect(FLAT_MAX_RISE).toBe(1.5)
    expect(CONFIRM_MAX_RISE).toBe(2.5)
  })
  it('flat under 1.5/12', () => { expect(pitchBand(deg(0))).toBe('flat'); expect(pitchBand(deg(1.4))).toBe('flat') })
  it('confirm band 1.5/12 up to 2.5/12', () => {
    expect(pitchBand(deg(1.5))).toBe('confirm'); expect(pitchBand(deg(1.8))).toBe('confirm'); expect(pitchBand(deg(2.4))).toBe('confirm')
  })
  it('normal from 2.5/12', () => { expect(pitchBand(deg(2.5))).toBe('normal'); expect(pitchBand(deg(6))).toBe('normal') })
})

describe('lidar v2 section payload', () => {
  it('flat plane: own low-slope section (not shingle), pitch not applied', () => {
    const [f] = facets([plane(0, deg(0.5), 300)])
    expect(f.low_slope).toBe(true)
    expect(f.confidence).toBe(LIDAR_CONFIDENCE_WEAK)
  })
  it('a true 2/12 porch read as 1.8/12 stays in squares, pitch UNSET with a hint', () => {
    const [f] = facets([plane(0, deg(1.8), 120)])
    expect(f.low_slope).toBe(false)
    expect(f.pitch_hint).toBe('Lidar 1.8/12 — 2/12?')
    expect(f.confidence).toBe(LIDAR_CONFIDENCE_WEAK)
    expect(shouldAutoApplySolarPitch({ suggested_pitch: getClosestPitchOption(f.suggested_pitch_degrees)?.value, suggested_pitch_degrees: f.suggested_pitch_degrees, confidence: f.confidence, facet_source: f.facet_source, solar_segment_index: f.solar_segment_index })).toBe(false)
  })
  it('2.5/12 and up with a good fit is a normal auto-applied section', () => {
    const [f] = facets([plane(1, deg(6), 400)])
    expect(f.low_slope).toBe(false)
    expect(f.pitch_hint).toBeNull()
    expect(f.confidence).toBe(LIDAR_CONFIDENCE_STRONG)
    expect(shouldAutoApplySolarPitch({ suggested_pitch: '6/12', suggested_pitch_degrees: f.suggested_pitch_degrees, confidence: f.confidence, facet_source: f.facet_source, solar_segment_index: null })).toBe(true)
    const edge = facets([plane(0, deg(2.5), 200)])[0]
    expect(edge.low_slope).toBe(false)
  })
  it('weak reading between whole steps comes in unset with "6 or 7?"', () => {
    const [f] = facets([plane(0, deg(6.6), 300)])
    expect(f.pitch_hint).toBe('Lidar 6.6/12 — 6 or 7?')
    expect(f.confidence).toBe(LIDAR_CONFIDENCE_WEAK)
  })
  it('noisy small face (high pitch SE) is weak even on a whole step', () => {
    const [f] = facets([plane(0, deg(6), 60, { rms: 0.03, inliers: 20, pointCount: 25, pitchSeDegrees: 2.5, refit: true })])
    expect(f.confidence).toBe(LIDAR_CONFIDENCE_WEAK)
    expect(f.pitch_hint).toBe('Lidar 6.0/12 — 6/12?')
  })
  it('small faces under 40 sq ft come in flagged (v2) but not on v1', () => {
    const small = plane(0, deg(6), 25)
    expect(facets([small])[0].small_section).toBe(true)
    expect(lidarRoofToFacets(roof([small]), 35.4, -80.6)).toHaveLength(0)
  })
  it('v1 payload is unchanged: fixed 0.95 confidence and no v2 keys', () => {
    const [f] = lidarRoofToFacets(roof([plane(0, deg(6.6), 300)]), 35.4, -80.6)
    expect(f.confidence).toBe(0.95)
    expect('low_slope' in f).toBe(false)
    expect('pitch_hint' in f).toBe(false)
  })
  it('hint text', () => {
    expect(lidarPitchHint(deg(6.6))).toBe('Lidar 6.6/12 — 6 or 7?')
    expect(lidarPitchHint(deg(1.9))).toBe('Lidar 1.9/12 — 2/12?')
  })
})

describe('lidar_draft log', () => {
  it('records planes, cells vs outline area, register and totals', () => {
    const log = lidarDraftLog(roof([plane(0, 26.6, 300)], 'v2'), { gain: 1.4, eastM: 1.234, northM: -0.5, confident: true })
    expect(log.version).toBe('v2')
    expect(log.register).toEqual({ gain: 1.4, eastM: 1.23, northM: -0.5, confident: true })
    expect(log.planes[0]).toMatchObject({ id: 0, pitch_deg: 26.6, cells_sqft: 300, inliers: 200 })
    expect(Math.abs(log.planes[0].outline_sqft - 300)).toBeLessThan(3)
    expect(lidarDraftLog(roof([plane(0, 26.6, 300)]), null).register).toBeNull()
  })
})
