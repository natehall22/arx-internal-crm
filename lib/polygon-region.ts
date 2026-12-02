/**
 * Neutral polygon geometry shared by the Measure yard tool (`lib/area-measure.ts`, cookie cutter) and the roof
 * measuring tool's "Add dormer" step (`lib/roof-dormer.ts`). Moved out of `lib/area-measure.ts` unchanged so both
 * tools use ONE implementation: the spherical area formula (a port of Google's `computeArea`) and union / difference /
 * intersection on a flat local plane around the shapes (`polygon-clipping`).
 *
 * Imports nothing from either tool (keeps the area tool free of roof-measure code, see
 * `lib/__tests__/area-measure-roof-isolation.test.ts`). Pure; lat/lng in, lat/lng out.
 */
import polygonClipping from 'polygon-clipping'

export type LatLngPoint = { lat: number; lng: number }

/** One piece of land: the outer ring first, then its holes (as `polygon-clipping` returns them: outer counter-clockwise, holes clockwise, which is what Google's Polygon `paths` wants). Rings are NOT closed (no repeated first point). */
export type Region = LatLngPoint[][]

export const SQFT_PER_SQM = 10.763910416709722
export const sqmToSqft = (sqm: number): number => sqm * SQFT_PER_SQM

/** Google's default radius: the WGS84 equatorial radius in metres, the sphere `computeArea` / `computeLength` use. */
export const EARTH_RADIUS_M = 6378137

export const toRad = (deg: number): number => (deg * Math.PI) / 180

/** Spherical area (square metres) of a closed polygon: Google's `computeArea` (signed polar-triangle sum, absolute value). */
export function polygonAreaSqm(points: readonly LatLngPoint[], radius: number = EARTH_RADIUS_M): number {
  const n = points.length
  if (n < 3) return 0
  const polarTriangleArea = (tan1: number, lng1: number, tan2: number, lng2: number): number => {
    const deltaLng = lng1 - lng2
    const t = tan1 * tan2
    return 2 * Math.atan2(t * Math.sin(deltaLng), 1 + t * Math.cos(deltaLng))
  }
  const last = points[n - 1]
  let prevTanLat = Math.tan((Math.PI / 2 - toRad(last.lat)) / 2)
  let prevLng = toRad(last.lng)
  let total = 0
  for (const p of points) {
    const tanLat = Math.tan((Math.PI / 2 - toRad(p.lat)) / 2)
    const lng = toRad(p.lng)
    total += polarTriangleArea(tanLat, lng, prevTanLat, prevLng)
    prevTanLat = tanLat
    prevLng = lng
  }
  return Math.abs(total * radius * radius)
}

/** Great-circle distance in metres between two points: Google's `computeDistanceBetween`. */
export function distanceMeters(a: LatLngPoint, b: LatLngPoint, radius: number = EARTH_RADIUS_M): number {
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * Math.asin(Math.min(1, Math.sqrt(h))) * radius
}

export const polygonAreaSqft = (points: readonly LatLngPoint[]): number => sqmToSqft(polygonAreaSqm(points))

/** Square feet of a set of regions: each outer ring minus its holes, every ring measured with the one spherical formula. */
export function regionsAreaSqft(regions: readonly Region[]): number {
  let total = 0
  for (const [outer, ...holes] of regions) {
    total += polygonAreaSqft(outer)
    for (const h of holes) total -= polygonAreaSqft(h)
  }
  return Math.max(0, total)
}

export type Pair = [number, number]
/** `polygon-clipping` geometry: polygons -> rings -> [x, y] (rings closed). */
export type Multi = Pair[][][]

/** A flat plane (metres) around the centroid of `points`; the clipping runs on it. */
export type LocalPlane = {
  toXY: (p: LatLngPoint) => Pair
  toLatLng: (xy: Pair) => LatLngPoint
  /** A filled polygon (one ring) in plane coordinates. */
  poly: (ring: readonly LatLngPoint[]) => Pair[][]
  union: (list: Pair[][][]) => Multi
  difference: (a: Multi, b: Multi) => Multi
  intersection: (a: Multi, b: Multi) => Multi
  /** Back to lat/lng regions (closing point dropped). */
  back: (m: Multi) => Region[]
}

export function localPlane(points: readonly LatLngPoint[]): LocalPlane {
  const lat0 = points.length ? points.reduce((a, p) => a + p.lat, 0) / points.length : 0
  const lng0 = points.length ? points.reduce((a, p) => a + p.lng, 0) / points.length : 0
  const ky = EARTH_RADIUS_M * (Math.PI / 180)
  const kx = Math.cos(toRad(lat0)) * ky
  const toXY = (p: LatLngPoint): Pair => [(p.lng - lng0) * kx, (p.lat - lat0) * ky]
  const toLatLng = ([x, y]: Pair): LatLngPoint => ({ lat: lat0 + y / ky, lng: lng0 + x / kx })
  return {
    toXY,
    toLatLng,
    poly: (ring) => [ring.map(toXY)],
    union: (list) => {
      if (list.length === 0) return []
      const [first, ...rest] = list
      return polygonClipping.union(first, ...rest) as Multi
    },
    difference: (a, b) => (a.length === 0 || b.length === 0 ? a : (polygonClipping.difference(a, b) as Multi)),
    intersection: (a, b) => (a.length === 0 || b.length === 0 ? [] : (polygonClipping.intersection(a, b) as Multi)),
    back: (m) => m.map((poly) => poly.map((ring) => ring.slice(0, -1).map(toLatLng))),
  }
}
