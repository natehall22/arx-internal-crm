/**
 * "Second look" at a roof's squares (2026-12-24): advisory words only. Nothing here changes a measurement, a quote or
 * what is saved, and nothing blocks. The thresholds were replayed on the first company's saved roofs and quotes before building
 * (few cases: treat them as a starting point, not a measured accuracy).
 */
import { solarCoverageShortfall } from '@/lib/roof-measure-solar-overlap'
import { isCapLine, isPerSquareUnit, type SquareLineLike } from '@/lib/proposal-line-squares'

/**
 * Quote: ask when more than this % over the measured squares is being sold. 30, not 25: at 25 the saved quotes gave two
 * known false alarms (28%, 29%, both measured right) and no extra real case.
 */
export const SOLD_OVER_MEASURED_PCT = 30

type QuoteLine = SquareLineLike & { is_adder?: boolean | null }

/**
 * How much more is sold than was measured, when that is worth asking about; null otherwise. "Sold" is the larger of the
 * waste % picked and the biggest by-the-square line (a quantity typed over counts). Cap lines and add-ons do not.
 */
export function soldOverMeasured(input: { measuredSquares: number | null | undefined; wastePercent: number; lines: QuoteLine[] }): { measured: number; sold: number; percent: number } | null {
  const measured = Number(input.measuredSquares)
  if (!Number.isFinite(measured) || measured <= 0) return null
  const biggestLine = input.lines
    .filter((l) => !l.is_adder && isPerSquareUnit(l.unit) && !isCapLine(l))
    .reduce((max, l) => Math.max(max, Number(l.quantity) || 0), 0)
  const waste = Number.isFinite(input.wastePercent) ? input.wastePercent : 0
  const sold = Math.max(measured * (1 + waste / 100), biggestLine)
  const percent = (sold / measured - 1) * 100
  // Rounded to 0.1 so 26 sq on 20 sq is exactly 30, not 30.000000000000004.
  if (Math.round(percent * 10) / 10 <= SOLD_OVER_MEASURED_PCT) return null
  return { measured, sold, percent: Math.round(percent) }
}

type LidarDraftLike = {
  totals?: { squares?: unknown } | null
  planes?: Array<{ low_slope?: unknown; outline_sqft?: unknown }> | null
}

/**
 * The laser scan's shingle squares out of the lidar answer the tool already has (`lidar_draft`): no new lookup. Flat /
 * low-slope planes come out, because they are not in the drawn squares until the rep adds them. Null when there is none.
 */
export function scanSquaresFrom(lidarDraft: unknown): number | null {
  const d = (lidarDraft ?? null) as LidarDraftLike | null
  const total = Number(d?.totals?.squares)
  if (!Number.isFinite(total) || total <= 0) return null
  const flat = (Array.isArray(d?.planes) ? d.planes : [])
    .filter((p) => p?.low_slope === true)
    .reduce((sum, p) => sum + (Number(p.outline_sqft) || 0) / 100, 0)
  const squares = total - flat
  return squares > 0 ? squares : null
}

type LatLng = { lat: number; lng: number }
export type ScanAnswer = { squares: number; at: LatLng | null }

/** The middle of a set of outlines' corners; null when there are none. */
export function outlineCentre(points: LatLng[]): LatLng | null {
  const ok = points.filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lng))
  if (ok.length === 0) return null
  return { lat: ok.reduce((s, p) => s + p.lat, 0) / ok.length, lng: ok.reduce((s, p) => s + p.lng, 0) / ok.length }
}

/** Roughly 40 m: the scan is for one house; a drawing somewhere else is not compared with it. */
const SAME_HOUSE_METERS = 40

/**
 * The scan's squares, only when the drawn total is well under them (same 0.88 line as the footprint check) — never when
 * the drawing is bigger: the scan can miss additions built since it was flown and other buildings. Both are squares of
 * roof surface. `solarCoverageShortfall` takes sq ft, hence x100.
 */
export function scanShortfall(drawnSquares: number, scan: ScanAnswer | null, drawnCentre: LatLng | null): { drawn: number; scan: number } | null {
  if (!scan || !Number.isFinite(drawnSquares) || drawnSquares <= 0) return null
  if (scan.at && drawnCentre) {
    const north = (drawnCentre.lat - scan.at.lat) * 111_320
    const east = (drawnCentre.lng - scan.at.lng) * 111_320 * Math.cos((scan.at.lat * Math.PI) / 180)
    if (Math.hypot(north, east) > SAME_HOUSE_METERS) return null
  }
  if (!solarCoverageShortfall(drawnSquares * 100, scan.squares * 100)) return null
  return { drawn: drawnSquares, scan: scan.squares }
}

/** Notes that put the SQUARES in doubt. Everything else (line lengths, "look similar", downslope) folds away. */
const SQUARES_DOUBT: RegExp[] = [
  /smaller than Google's footprint/,
  /newer than our 2016/,
  /above Google Solar's reference/,
  /^Polygon overlap detected/,
  /use the same Google Solar plane/,
  /20%\+ above estimated roof footprint/,
  /dormer sits less than 90%/,
  /^Solar bounding-box \/ whole-mask geometry/,
]

/**
 * At most ONE note in the open; the rest stay one tap away (none is deleted, and the saved list is untouched).
 * `quiet` = a squares line is already on screen (the scan, or the "newer than the survey" banner): open none.
 */
export function splitMeasureNotes(notes: string[], quiet = false): { headline: string | null; rest: string[] } {
  let headline: string | null = null
  if (!quiet) {
    for (const rule of SQUARES_DOUBT) {
      headline = notes.find((n) => rule.test(n)) ?? null
      if (headline) break
    }
  }
  const at = headline == null ? -1 : notes.indexOf(headline)
  return { headline, rest: notes.filter((_, i) => i !== at) }
}
