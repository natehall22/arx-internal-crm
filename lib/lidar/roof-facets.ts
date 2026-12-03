/**
 * Turn lidar roof planes into the section payload the roof-measure tool already loads
 * from /api/ai/detect-roof (same shape as SolarMaskFacetPayload), so lidar needs no new
 * UI: sections appear as editable drafts, and `facet_source: 'lidar_plane'` tells the
 * page their linear footage came from lidar.
 */
import type { LidarRoofResult } from './roof-planes'
import { ncFtToWgs84, US_SURVEY_FOOT_M, wgs84ToNcFt } from './nc-state-plane'
import { getClosestPitchOption } from '../roof-pitch-options'
import { pitchBand, riseFromDegrees } from './pitch-bands'

export const LIDAR_FACET_SOURCE = 'lidar_plane'
const M2_TO_SQFT = 10.7639
/** Sections smaller than this are dormer cheeks / noise the rep doesn't need to click through. */
const MIN_SECTION_SQFT = 40
/** v2 (F2): small faces come in too, flagged `small_section`, instead of vanishing. */
const MIN_SECTION_SQFT_V2 = 15
/** v2 (P3): a face is auto-applied only when the lidar fit is good AND within this many degrees of a whole x/12. */
const AUTO_PITCH_MAX_OFF_DEG = 1
const AUTO_PITCH_MAX_SE_DEG = 0.8
const AUTO_PITCH_MAX_RMS_M = 0.08
const AUTO_PITCH_MIN_INLIERS = 30
export const LIDAR_CONFIDENCE_STRONG = 0.9
/** Below the page's 0.65 auto-apply gate: pitch comes in Unset with a hint. */
export const LIDAR_CONFIDENCE_WEAK = 0.5

export type LidarFacetPayload = {
  id: string
  vertices: [number, number][]
  lat_lng_vertices: { lat: number; lng: number }[]
  confidence: number
  estimated_sq_ft: number
  solar_segment_index: null
  suggested_pitch_degrees: number
  /** Downslope (lidar plane gradient) — the same convention as Solar's azimuthDegrees. */
  suggested_azimuth_degrees: number
  suggested_ground_area_sqft: number
  suggested_sloped_area_sqft: number
  plane_height_at_center_meters: number
  facet_source: typeof LIDAR_FACET_SOURCE
  /** Links the section back to its plane so the page can total lines for the sections kept. */
  lidar_plane_id: number
  lidar_eave_lf: number
  lidar_rake_lf: number
  /** v2 only (absent on v1 payloads). */
  low_slope?: boolean
  small_section?: boolean
  /** "Lidar 6.6/12 — 6 or 7?" — shown when the pitch comes in unset. */
  pitch_hint?: string | null
  lidar_fit?: { rms_m: number; inliers: number; pitch_se_deg: number } | null
}

/** "Lidar 6.6/12 — 6 or 7?" / "Lidar 1.9/12 — 2/12?" (pure; exported for tests). */
export function lidarPitchHint(pitchDegrees: number): string {
  const rise = riseFromDegrees(pitchDegrees)
  const near = Math.round(rise)
  const shown = `Lidar ${rise.toFixed(1)}/12`
  if (Math.abs(rise - near) <= 0.3) return `${shown} — ${near}/12?`
  return `${shown} — ${Math.floor(rise)} or ${Math.ceil(rise)}?`
}

/** v2 (P3): is this plane's pitch trustworthy enough to apply without the rep confirming it? */
export function lidarPitchIsStrong(plane: LidarRoofResult['planes'][number]): boolean {
  if (pitchBand(plane.pitchDegrees) !== 'normal') return false
  const f = plane.fit
  if (!f || !f.refit) return false
  const option = getClosestPitchOption(plane.pitchDegrees)
  if (!option || Math.abs(option.degrees - plane.pitchDegrees) > AUTO_PITCH_MAX_OFF_DEG) return false
  return f.pitchSeDegrees <= AUTO_PITCH_MAX_SE_DEG && f.rms <= AUTO_PITCH_MAX_RMS_M && f.inliers >= AUTO_PITCH_MIN_INLIERS
}

/** Plane-to-plane lines for the page: only lines between two sections still present count. */
export type LidarEdgePayload = { type: 'ridge' | 'hip' | 'valley'; lf: number; a: number; b: number }

export function lidarRoofToEdges(roof: LidarRoofResult): LidarEdgePayload[] {
  return roof.edges
    .filter((e): e is typeof e & { type: LidarEdgePayload['type'] } => e.type === 'ridge' || e.type === 'hip' || e.type === 'valley')
    .map((e) => ({ type: e.type, lf: Math.round(e.lengthM * 3.28084 * 10) / 10, a: e.planeA, b: e.planeB }))
}

/**
 * @param shiftM optional east/north offset (metres) that lines the outlines up with the
 *   satellite photo (lib/lidar/image-register.ts). Moves where sections are drawn only.
 */
export function lidarRoofToFacets(
  roof: LidarRoofResult,
  pinLat: number,
  pinLng: number,
  shiftM: { eastM: number; northM: number } = { eastM: 0, northM: 0 }
): LidarFacetPayload[] {
  const [px, py] = wgs84ToNcFt(pinLat, pinLng)
  const toLatLng = (x: number, y: number) =>
    ncFtToWgs84(px + (x + shiftM.eastM) / US_SURVEY_FOOT_M, py + (y + shiftM.northM) / US_SURVEY_FOOT_M)
  const v2 = roof.version === 'v2'
  return roof.planes
    .filter((p) => p.flatAreaM2 * M2_TO_SQFT >= (v2 ? MIN_SECTION_SQFT_V2 : MIN_SECTION_SQFT) && p.outline.length >= 3)
    .map((p) => {
      const cx = p.outline.reduce((s, q) => s + q.x, 0) / p.outline.length
      const cy = p.outline.reduce((s, q) => s + q.y, 0) / p.outline.length
      return {
        id: `lidar_${p.id}`,
        vertices: [],
        lat_lng_vertices: p.outline.map((q) => toLatLng(q.x, q.y)),
        confidence: v2 ? (lidarPitchIsStrong(p) ? LIDAR_CONFIDENCE_STRONG : LIDAR_CONFIDENCE_WEAK) : 0.95,
        estimated_sq_ft: Math.round(p.flatAreaM2 * M2_TO_SQFT),
        solar_segment_index: null,
        suggested_pitch_degrees: Math.round(p.pitchDegrees * 10) / 10,
        suggested_azimuth_degrees: Math.round(p.drainAzimuthDegrees),
        suggested_ground_area_sqft: Math.round(p.flatAreaM2 * M2_TO_SQFT),
        suggested_sloped_area_sqft: Math.round(p.slopedAreaM2 * M2_TO_SQFT),
        plane_height_at_center_meters: Math.round((p.a * cx + p.b * cy + p.c) * 100) / 100,
        facet_source: LIDAR_FACET_SOURCE,
        lidar_plane_id: p.id,
        lidar_eave_lf: Math.round(p.eaveM * 3.28084 * 10) / 10,
        lidar_rake_lf: Math.round(p.rakeM * 3.28084 * 10) / 10,
        ...(v2
          ? {
              low_slope: pitchBand(p.pitchDegrees) === 'flat',
              small_section: p.flatAreaM2 * M2_TO_SQFT < MIN_SECTION_SQFT,
              pitch_hint: lidarPitchIsStrong(p) ? null : lidarPitchHint(p.pitchDegrees),
              lidar_fit: p.fit ? { rms_m: Math.round(p.fit.rms * 1000) / 1000, inliers: p.fit.inliers, pitch_se_deg: Math.round(p.fit.pitchSeDegrees * 100) / 100 } : null,
            }
          : {}),
      }
    })
}

/**
 * What lidar did, saved with the measurement (`raw_data.lidar_draft`) so every save is eval data even
 * when the rep deletes the sections. Additive; the lidar branch only.
 */
export type LidarDraftLog = {
  version: 'v1' | 'v2'
  /** v2 loads with outline straightening on (ROOF_MEASURE_STRAIGHTEN_OUTLINES). */
  straightened?: boolean
  /** v2 loads with line typing on (ROOF_MEASURE_LIDAR_LINE_TYPING). */
  line_typed?: boolean
  /** Google footprint vs the lidar footprint at load time (the solarCoverageShortfall rule), added by the detect-roof route. Tuning data only. */
  addition_check?: { lidar_footprint_sqft: number; google_footprint_sqft: number | null; anchor_distance_m: number | null; coverage_ratio: number | null; short: boolean }
  register: { gain: number; eastM: number; northM: number; confident: boolean } | null
  planes: {
    id: number
    pitch_deg: number
    cells_sqft: number
    outline_sqft: number
    inliers: number | null
    /** Outline centroid, metres east / north of the pin (lets an eval match a plane to a drawn section). */
    centroid_m: { x: number; y: number }
    drain_az_deg: number
    rms_m: number | null
    pitch_se_deg: number | null
    low_slope?: boolean
  }[]
  totals: LidarRoofResult['totals']
}

export function lidarDraftLog(
  roof: LidarRoofResult,
  register: { gain: number; eastM: number; northM: number; confident: boolean } | null
): LidarDraftLog {
  const ring = (r: { x: number; y: number }[]) => {
    let a = 0
    for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p.x * q.y - q.x * p.y }
    return Math.abs(a / 2)
  }
  const v2 = roof.version === 'v2'
  return {
    version: v2 ? 'v2' : 'v1',
    ...(roof.straightened ? { straightened: true } : {}),
    ...(roof.lineTyped ? { line_typed: true } : {}),
    register: register ? { gain: Math.round(register.gain * 100) / 100, eastM: Math.round(register.eastM * 100) / 100, northM: Math.round(register.northM * 100) / 100, confident: register.confident } : null,
    planes: roof.planes.map((p) => ({
      id: p.id,
      pitch_deg: Math.round(p.pitchDegrees * 10) / 10,
      cells_sqft: Math.round(p.flatAreaM2 * M2_TO_SQFT),
      outline_sqft: Math.round(ring(p.outline) * M2_TO_SQFT),
      inliers: p.fit?.inliers ?? null,
      centroid_m: {
        x: Math.round((p.outline.reduce((a, q) => a + q.x, 0) / Math.max(1, p.outline.length)) * 100) / 100,
        y: Math.round((p.outline.reduce((a, q) => a + q.y, 0) / Math.max(1, p.outline.length)) * 100) / 100,
      },
      drain_az_deg: Math.round(p.drainAzimuthDegrees),
      rms_m: p.fit ? Math.round(p.fit.rms * 1000) / 1000 : null,
      pitch_se_deg: p.fit ? Math.round(p.fit.pitchSeDegrees * 100) / 100 : null,
      ...(v2 ? { low_slope: pitchBand(p.pitchDegrees) === 'flat' } : {}),
    })),
    totals: roof.totals,
  }
}
