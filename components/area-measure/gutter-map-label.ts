/** The white "1 · 95 ft" box beside a run on a satellite map (the measure screen and the crew's photo draw the same one). */
import { pathLengthFeet } from '@/lib/area-measure'
import { runLabel, type GutterRun } from '@/lib/gutter-measure'
import type { LatLngPoint } from '@/lib/polygon-region'

export function addRunLabel(g: any, map: any, run: Pick<GutterRun, 'points' | 'feet'>, n: number, onClick?: () => void): any {
  const p: readonly LatLngPoint[] = run.points
  let at = 1
  for (let i = 2; i < p.length; i++) if (pathLengthFeet([p[i - 1], p[i]]) > pathLengthFeet([p[at - 1], p[at]])) at = i
  const a = p[at - 1]
  const b = p[at]
  // Beside the line, never on it: right of a side that runs up and down, above one that runs across.
  const upright = Math.abs(b.lat - a.lat) > Math.abs(b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180)
  const text = runLabel(n, run)
  const w = Math.round(text.length * 7.8) + 12
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="22"><rect x=".5" y=".5" width="${w - 1}" height="21" rx="4" fill="#fff" stroke="#111827"/><text x="${w / 2}" y="16" font-family="Arial,sans-serif" font-size="14" font-weight="700" text-anchor="middle" fill="#111827">${text}</text></svg>`
  const marker = new g.Marker({
    map,
    position: { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 },
    icon: { url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`, anchor: new g.Point(upright ? -8 : w / 2, upright ? 11 : 30) },
    title: text,
    clickable: !!onClick,
    zIndex: 4,
  })
  if (onClick) marker.addListener('click', onClick)
  return marker
}
