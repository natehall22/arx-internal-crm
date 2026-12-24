'use client'

/**
 * Gutters on the crew's phone: a drawing of the runs (north up, numbered; works offline and prints), the list with feet,
 * downspouts and notes, and on request the same runs on the satellite photo. Never a price.
 */
import * as React from 'react'

import { addRunLabel, middleOf } from '@/components/area-measure/gutter-map-label'
import { gutterSummary, runSummary, straightSides } from '@/lib/gutter-measure'
import { loadGoogleMaps } from '@/lib/google-maps-client'
import type { CrewGutters } from '@/lib/gutter-crew'
import { localPlane, type LatLngPoint } from '@/lib/polygon-region'

function RunDrawing({ runs }: { runs: CrewGutters['runs'] }) {
  const drawn = runs.map((r, i) => ({ ...r, n: i + 1 })).filter((r) => !r.typed && r.points.length > 1)
  if (drawn.length === 0) return null
  const plane = localPlane(drawn.flatMap((r) => r.points))
  // North up: svg y grows downward.
  const xyOf = (p: LatLngPoint) => {
    const [x, y] = plane.toXY(p)
    return [x, -y] as const
  }
  const lines = drawn.map((r) => ({ n: r.n, xy: r.points.map(xyOf), sides: straightSides(r.points).map((s) => ({ feet: s.feet, a: xyOf(s.a), b: xyOf(s.b) })) }))
  const all = lines.flatMap((l) => l.xy)
  const xs = all.map((p) => p[0])
  const ys = all.map((p) => p[1])
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1)
  const u = size / 100
  // Room around the house for the side lengths.
  const pad = u * 34
  const box = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + pad * 2, Math.max(...ys) - Math.min(...ys) + pad * 2]
  // Side lengths sit outside the drawing's middle, so they read away from the house.
  const mid = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]
  return (
    <div className="relative">
    {/* roofing-ok: gutter words only show with the gutterMeasure switch on */}
    <svg viewBox={box.join(' ')} className="max-h-80 w-full rounded-ui border border-surface-line bg-white text-ink" role="img" aria-label="Drawing of the gutter runs, north up" data-testid="crew-gutter-drawing">
      {lines.map((l) => (
        <g key={l.n}>
          <polyline points={l.xy.map((p) => p.join(',')).join(' ')} fill="none" stroke="currentColor" strokeWidth={u * 1.8} strokeLinejoin="round" strokeLinecap="round" />
          {l.sides.map((s, i) => {
            const x = (s.a[0] + s.b[0]) / 2
            const y = (s.a[1] + s.b[1]) / 2
            const length = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) || 1
            let nx = -(s.b[1] - s.a[1]) / length
            let ny = (s.b[0] - s.a[0]) / length
            if (nx * (x - mid[0]) + ny * (y - mid[1]) < 0) [nx, ny] = [-nx, -ny]
            return (
              <text key={i} data-side x={x + nx * u * 8} y={y + ny * u * 11} textAnchor={nx > 0.5 ? 'start' : nx < -0.5 ? 'end' : 'middle'} dominantBaseline="central" fontSize={u * 8} fontWeight="700" fill="currentColor">
                {s.feet} ft
              </text>
            )
          })}
        </g>
      ))}
      {lines.map((l) => {
        // The run's number sits halfway along its longest side.
        const s = l.sides.reduce((best, x) => (x.feet > best.feet ? x : best), l.sides[0])
        if (!s) return null
        const x = (s.a[0] + s.b[0]) / 2
        const y = (s.a[1] + s.b[1]) / 2
        return (
          <g key={l.n}>
            <circle cx={x} cy={y} r={u * 5.5} fill="#ffffff" stroke="currentColor" strokeWidth={u} />
            <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize={u * 7} fontWeight="700" fill="#111827">
              {l.n}
            </text>
          </g>
        )
      })}
    </svg>
    {/* Pinned to the card's corner, whatever shape the drawing is. */}
    <span className="pointer-events-none absolute right-2 top-2 text-base font-bold text-ink">N ↑</span>
    </div>
  )
}

function SatelliteRuns({ runs, mapsApiKey }: { runs: CrewGutters['runs']; mapsApiKey?: string }) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => {
    let cancelled = false
    loadGoogleMaps({ apiKey: mapsApiKey })
      .then(() => {
        if (cancelled || !ref.current) return
        const g = (window as any).google.maps
        const points = runs.flatMap((r) => r.points)
        const map = new g.Map(ref.current, { center: points[0], zoom: 20, mapTypeId: 'satellite', tilt: 0, disableDefaultUI: true, zoomControl: true, clickableIcons: false })
        const b = new g.LatLngBounds()
        for (const p of points) b.extend(p)
        map.fitBounds(b, 32)
        runs.forEach((r, i) => {
          if (r.typed) return
          new g.Polyline({ map, path: r.points, strokeColor: '#000000', strokeWeight: 7, zIndex: 1 })
          new g.Polyline({ map, path: r.points, strokeColor: '#ffcc00', strokeWeight: 4, zIndex: 2 })
          addRunLabel(g, map, r, i + 1, middleOf(runs))
        })
      })
      .catch(() => setFailed(true))
    return () => {
      cancelled = true
    }
  }, [runs, mapsApiKey])
  if (failed) return <p className="text-base">The satellite photo could not load. Use the drawing above.</p>
  return <div ref={ref} className="h-72 w-full rounded-ui border border-surface-line print:hidden" data-testid="crew-gutter-map" />
}

export default function CrewGutterBlock({ gutters, mapsApiKey }: { gutters: CrewGutters; mapsApiKey?: string }) {
  const [photo, setPhoto] = React.useState(false)
  const { totals, soldFeet, runs } = gutters
  const differs = soldFeet !== null && Math.abs(soldFeet - totals.feet) >= 1
  const hasDrawn = runs.some((r) => !r.typed)
  return (
    // roofing-ok: gutter words only show with the gutterMeasure switch on
    <section aria-label="Gutters" className="keep-light crew-panel flex flex-col gap-2 rounded-ui border border-surface-line bg-white p-3 text-[#2c2c2a]" data-testid="crew-gutters">
      <h3 className="text-lg font-bold">Gutters: {gutterSummary(totals)}</h3>
      {differs ? (
        <p className="rounded-ui border border-amber-600 bg-[#fff4cc] p-2 text-base font-bold" data-testid="crew-gutter-warning">
          Check before you start: {soldFeet} ft was sold, {totals.feet} ft is measured. Call the office.
        </p>
      ) : null}
      <RunDrawing runs={runs} />
      <ol className="flex flex-col gap-1">
        {runs.map((r, i) => (
          <li key={i} className="break-words text-base">
            <span className="font-bold">Run {i + 1}:</span> {r.typed ? `${r.feet} ft, not on the drawing, ${r.downspouts} downspout${r.downspouts === 1 ? '' : 's'}` : runSummary(r)}
            {r.note ? ` · ${r.note}` : ''}
          </li>
        ))}
      </ol>
      {hasDrawn ? (
        <>
          <button type="button" aria-expanded={photo} className="look-btn-secondary min-h-[48px] w-full rounded-ui border border-surface-line px-3 text-base font-bold print:hidden" onClick={() => setPhoto((v) => !v)}>
            {photo ? 'Hide the satellite photo' : 'Show on the satellite photo'}
          </button>
          {photo ? <SatelliteRuns runs={runs} mapsApiKey={mapsApiKey} /> : null}
        </>
      ) : null}
    </section>
  )
}
