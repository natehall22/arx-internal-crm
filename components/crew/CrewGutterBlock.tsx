'use client'

/**
 * Gutters on the crew's phone: a drawing of the runs (north up, numbered; works offline and prints), the list with feet,
 * downspouts and notes, and on request the same runs on the satellite photo. Never a price.
 */
import * as React from 'react'

import { gutterSummary, runSummary } from '@/lib/gutter-measure'
import { loadGoogleMaps } from '@/lib/google-maps-client'
import type { CrewGutters } from '@/lib/gutter-crew'
import { localPlane } from '@/lib/polygon-region'

function RunDrawing({ runs }: { runs: CrewGutters['runs'] }) {
  const drawn = runs.map((r, i) => ({ ...r, n: i + 1 })).filter((r) => !r.typed && r.points.length > 1)
  if (drawn.length === 0) return null
  const plane = localPlane(drawn.flatMap((r) => r.points))
  // North up: svg y grows downward.
  const lines = drawn.map((r) => ({ n: r.n, xy: r.points.map((p) => { const [x, y] = plane.toXY(p); return [x, -y] as const }) }))
  const all = lines.flatMap((l) => l.xy)
  const xs = all.map((p) => p[0])
  const ys = all.map((p) => p[1])
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1)
  const pad = size * 0.12
  const box = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + pad * 2, Math.max(...ys) - Math.min(...ys) + pad * 2]
  const u = size / 100
  return (
    // roofing-ok: gutter words only show with the gutterMeasure switch on
    <svg viewBox={box.join(' ')} className="max-h-72 w-full rounded-ui border border-surface-line bg-white text-ink" role="img" aria-label="Drawing of the gutter runs, north up" data-testid="crew-gutter-drawing">
      {lines.map((l) => {
        // The number sits halfway along the run's longest side.
        let best = 0
        let at = l.xy[0]
        for (let i = 1; i < l.xy.length; i++) {
          const d = Math.hypot(l.xy[i][0] - l.xy[i - 1][0], l.xy[i][1] - l.xy[i - 1][1])
          if (d > best) {
            best = d
            at = [(l.xy[i][0] + l.xy[i - 1][0]) / 2, (l.xy[i][1] + l.xy[i - 1][1]) / 2]
          }
        }
        return (
          <g key={l.n}>
            <polyline points={l.xy.map((p) => p.join(',')).join(' ')} fill="none" stroke="currentColor" strokeWidth={u * 1.8} strokeLinejoin="round" strokeLinecap="round" />
            <circle cx={at[0]} cy={at[1]} r={u * 6} fill="#ffffff" stroke="currentColor" strokeWidth={u} />
            <text x={at[0]} y={at[1]} textAnchor="middle" dominantBaseline="central" fontSize={u * 8} fontWeight="700" fill="#111827">
              {l.n}
            </text>
          </g>
        )
      })}
    </svg>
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
        for (const r of runs) {
          if (r.typed) continue
          new g.Polyline({ map, path: r.points, strokeColor: '#000000', strokeWeight: 7, zIndex: 1 })
          new g.Polyline({ map, path: r.points, strokeColor: '#ffcc00', strokeWeight: 4, zIndex: 2 })
        }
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
    <section aria-label="Gutters" className="crew-panel flex flex-col gap-2 rounded-ui border border-surface-line bg-white p-3 text-[#2c2c2a]" data-testid="crew-gutters">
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
            <span className="font-bold">Run {i + 1}:</span> {runSummary(r)}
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
