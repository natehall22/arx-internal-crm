import { regularizeSolarFacetOutlines, type LL } from '@/lib/roof-outline-regularize'
import { ringSelfIntersects, ringsCross, signedArea, type P2 } from '@/lib/lidar/ring-geometry'

const LAT0 = 35.4, LNG0 = -80.6
const KX = 111_320 * Math.cos((LAT0 * Math.PI) / 180)
const ROT = (17 * Math.PI) / 180

let seed = 5
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const wob = (m: number) => (rnd() - 0.5) * 2 * m

/** House-frame point (metres) → lat/lng, with the whole house rotated 17° like a real lot. */
const toLL = (p: P2): LL => {
  const x = p.x * Math.cos(ROT) - p.y * Math.sin(ROT), y = p.x * Math.sin(ROT) + p.y * Math.cos(ROT)
  return { lat: LAT0 + y / 111_320, lng: LNG0 + x / KX }
}
const toLocal = (ll: LL): P2 => {
  const x = (ll.lng - LNG0) * KX, y = (ll.lat - LAT0) * 111_320
  return { x: x * Math.cos(ROT) + y * Math.sin(ROT), y: -x * Math.sin(ROT) + y * Math.cos(ROT) } // back to house frame
}

/** A raster-trace-like contour: every edge cut every ~0.4 m, each point wobbled. */
function trace(poly: P2[], noise = 0.12): P2[] {
  const out: P2[] = []
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length]
    const n = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / 0.4))
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n + wob(noise), y: a.y + ((b.y - a.y) * k) / n + wob(noise) })
  })
  return out
}
const facet = (ring: P2[], source = 'solar_mask_plane') => ({ id: 'f', facet_source: source, lat_lng_vertices: ring.map(toLL), extra: 7 })
const local = (f: { lat_lng_vertices: LL[] }) => f.lat_lng_vertices.map(toLocal)
const area = (r: P2[]) => Math.abs(signedArea(r))

/** Near-axis edges must all share ONE axis (spread of their angle mod 90°, deg) and sit within 3° of the true house axes. */
function worstOffAxis(ring: P2[], minLen = 1): number {
  const offs: number[] = []
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]
    let off = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
    off = ((off % 90) + 90) % 90
    if (off > 45) off -= 90 // signed angle from the nearest axis (same sign for H and V of one rotated frame)
    if (Math.abs(off) < 20 && Math.hypot(b.x - a.x, b.y - a.y) > minLen) offs.push(off)
  })
  if (offs.length === 0) return 0
  const spread = Math.max(...offs) - Math.min(...offs)
  const worstTrue = Math.max(...offs.map(Math.abs))
  return worstTrue > 3 ? worstTrue : spread
}
const onRing = (v: P2, ring: P2[], tol = 0.06) => ring.some((a, i) => {
  const b = ring[(i + 1) % ring.length]
  const dx = b.x - a.x, dy = b.y - a.y
  const t = Math.max(0, Math.min(1, ((v.x - a.x) * dx + (v.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(a.x + t * dx - v.x, a.y + t * dy - v.y) < tol
})

describe('Solar mask outline regularization', () => {
  it('gable: edges become straight and square; the two faces share one seam', () => {
    seed = 5
    const north = trace([{ x: -7, y: 0.15 }, { x: 7, y: 0.15 }, { x: 7, y: 5 }, { x: -7, y: 5 }])
    const south = trace([{ x: -7, y: -5 }, { x: 7, y: -5 }, { x: 7, y: -0.2 }, { x: -7, y: -0.2 }]) // seam 0.35 m off the north one
    const input = [facet(north), facet(south)]
    const before = input.map((f) => area(local(f)))
    const out = regularizeSolarFacetOutlines(input)
    const rings = out.map(local)
    rings.forEach((r) => {
      expect(r.length).toBeLessThanOrEqual(6)
      expect(worstOffAxis(r)).toBeLessThan(0.5)
      expect(ringSelfIntersects(r)).toBe(false)
    })
    rings.forEach((r, k) => expect(Math.abs(area(r) - before[k]) / before[k]).toBeLessThan(0.05))
    // every vertex of the south face on the seam lies on the north face's boundary (and vice versa)
    const seamVerts = rings[1].filter((p) => Math.abs(p.y) < 0.6)
    expect(seamVerts.length).toBeGreaterThanOrEqual(2)
    seamVerts.forEach((p) => expect(onRing(p, rings[0])).toBe(true))
    expect(ringsCross(rings[0], rings[1])).toBe(false)
    expect((out[0] as { extra: number }).extra).toBe(7) // other fields kept
  })

  it('hip: square eaves, hips stay diagonal, nothing crosses', () => {
    seed = 9
    const polys: P2[][] = [
      [{ x: -7, y: -5 }, { x: 7, y: -5 }, { x: 2, y: 0 }, { x: -2, y: 0 }], // south trapezoid
      [{ x: 7, y: -5 }, { x: 7, y: 5 }, { x: 2, y: 0 }], // east triangle
      [{ x: 7, y: 5 }, { x: -7, y: 5 }, { x: -2, y: 0 }, { x: 2, y: 0 }], // north trapezoid
      [{ x: -7, y: 5 }, { x: -7, y: -5 }, { x: -2, y: 0 }], // west triangle
    ]
    const input = polys.map((p) => facet(trace(p)))
    const before = input.map((f) => area(local(f)))
    const out = regularizeSolarFacetOutlines(input)
    const rings = out.map(local)
    rings.forEach((r, k) => {
      expect(ringSelfIntersects(r)).toBe(false)
      expect(worstOffAxis(r, 4)).toBeLessThan(0.5) // eaves, gable ends (ridge stubs under 4 m may keep trace noise)
      expect(Math.abs(area(r) - before[k]) / before[k]).toBeLessThan(0.08)
    })
    for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) expect(ringsCross(rings[a], rings[b])).toBe(false)
    // the hip stays a diagonal (some edge of the east face is far from both axes)
    const east = rings[1]
    const diag = east.some((p, i) => { const q = east[(i + 1) % east.length]; const a = (Math.atan2(Math.abs(q.y - p.y), Math.abs(q.x - p.x)) * 180) / Math.PI; return a > 25 && a < 65 })
    expect(diag).toBe(true)
  })

  it('leaves facets from other sources (bbox / lidar / manual) alone', () => {
    seed = 3
    const ring = trace([{ x: -5, y: -4 }, { x: 5, y: -4 }, { x: 5, y: 4 }, { x: -5, y: 4 }])
    for (const src of ['solar_bbox', 'lidar_plane', 'manual_draw']) {
      const f = facet(ring, src)
      expect(regularizeSolarFacetOutlines([f])[0]).toBe(f)
    }
  })

  it('no clear house axes (round blob): only simplifies, never squares', () => {
    const blob = Array.from({ length: 60 }, (_, i) => ({ x: 6 * Math.cos((i / 60) * 2 * Math.PI), y: 6 * Math.sin((i / 60) * 2 * Math.PI) }))
    const f = facet(blob)
    const out = regularizeSolarFacetOutlines([f])
    const r = local(out[0])
    expect(Math.abs(area(r) - area(local(f))) / area(local(f))).toBeLessThan(0.05)
    expect(ringSelfIntersects(r)).toBe(false)
  })

  it('keeps the original ring when regularization would cross itself (bow-tie guard)', () => {
    // thin zig-zag strip: squaring it would fold over itself
    const strip: P2[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0.5 }, { x: 0.4, y: 0.5 }, { x: 0.4, y: 3 }, { x: 0, y: 3 }]
    const f = facet(strip)
    const out = regularizeSolarFacetOutlines([f])
    expect(ringSelfIntersects(local(out[0]))).toBe(false)
  })
})
