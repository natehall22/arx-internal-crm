/** @jest-environment jsdom */
/**
 * The second-look changes (notes, controls) change nothing that is saved: a saved roof is re-opened in the real measure tool and saved
 * again, and the POST body must be byte for byte the one the tool sent before the change
 * (fixtures/roof-save-payload.json, written by this same test on origin/main: WRITE_ROOF_PAYLOAD=1).
 */
import * as React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

const mockParams = new URLSearchParams('measurement_id=m1')
const mockRouter = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter, useSearchParams: () => mockParams, usePathname: () => '/tools/roof-measure' }))
jest.mock('@/components/Nav', () => () => null)
jest.mock('geotiff', () => ({ fromArrayBuffer: jest.fn(), fromUrl: jest.fn() }))

const R = 6378137
const rad = (d: number) => (d * Math.PI) / 180
type P = { lat: number; lng: number }
const at = (p: any): P => ({ lat: typeof p.lat === 'function' ? p.lat() : p.lat, lng: typeof p.lng === 'function' ? p.lng() : p.lng })
function distance(a: any, b: any) {
  const p = at(a), q = at(b)
  return 2 * R * Math.asin(Math.sqrt(Math.sin(rad(q.lat - p.lat) / 2) ** 2 + Math.cos(rad(p.lat)) * Math.cos(rad(q.lat)) * Math.sin(rad(q.lng - p.lng) / 2) ** 2))
}
function area(path: any) {
  const pts: P[] = (path.getArray ? path.getArray() : path).map(at)
  const k = Math.cos(rad(pts[0].lat))
  let sum = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length]
    sum += rad(a.lng) * k * rad(b.lat) - rad(b.lng) * k * rad(a.lat)
  }
  return Math.abs(sum / 2) * R * R
}
/** Any Google Maps object: every method exists and does nothing; positions are real. */
function fake(seed: Record<string, any> = {}): any {
  const target: any = function () {}
  Object.assign(target, seed)
  return new Proxy(target, {
    get(t, key: string) {
      if (key in t && key !== 'prototype') return t[key]
      if (key === 'then' || typeof key === 'symbol') return undefined
      return (t[key] = fake())
    },
    apply: () => fake(),
    construct: () => fake(),
  })
}
class LatLng { constructor(private a: number, private b: number) {} lat() { return this.a } lng() { return this.b } }
const mvc = (pts: any[]) => { const arr = pts.map((p) => new LatLng(p.lat, p.lng)); return fake({ getArray: () => arr, getLength: () => arr.length, getAt: (i: number) => arr[i], forEach: (f: any) => arr.forEach(f) }) }
function installGoogle() {
  const shape = function (o: any) { const p = mvc(o?.paths || o?.path || []); return fake({ getPath: () => p, setMap: () => undefined }) }
  const maps = fake({
    LatLng,
    Polygon: shape,
    Polyline: shape,
    Map: function (_el: any, o: any) { let c = o?.center || { lat: 35.4, lng: -80.6 }; return fake({ getCenter: () => new LatLng(c.lat, c.lng), setCenter: (n: any) => { c = at(n) }, getZoom: () => 20 }) },
    geometry: { spherical: { computeDistanceBetween: distance, computeArea: area, computeHeading: () => 0, computeOffset: (p: any) => new LatLng(at(p).lat, at(p).lng), computeLength: (l: any) => (l.getArray ? l.getArray() : l).reduce((s: number, p: any, i: number, all: any[]) => (i ? s + distance(all[i - 1], p) : 0), 0) } },
  })
  ;(window as any).google = { maps }
  ;(global as any).google = (window as any).google
}

const ft = 0.3048
const origin = { lat: 35.41, lng: -80.62 }
const pt = (x: number, y: number) => ({ lat: origin.lat + (y * ft) / 111320, lng: origin.lng + (x * ft) / (111320 * Math.cos(rad(origin.lat))) })
const facet = (id: string, pts: P[]) => ({ id, points: pts, pitch: '6/12', pitch_rise: 6, pitch_degrees: 26.57, pitch_multiplier: 1.118, pitch_source: 'manual', geometry_source: 'manual_draw', geometry_reviewed: true, origin: 'manual_draw', color: '#ff0000', flat_area_sqft: 1, area_sqft: 1, orientation: 'N', section_type: 'main_roof' })
const saved = {
  address: '1 Test St', lat: origin.lat, lng: origin.lng,
  facets: [facet('a', [pt(0, 0), pt(40, 0), pt(40, 15), pt(0, 15)]), facet('b', [pt(0, 15), pt(40, 15), pt(40, 30), pt(0, 30)]), facet('c', [pt(60, 0), pt(80, 0), pt(80, 20), pt(60, 20)])],
  linear_features: [{ id: 'r', type: 'ridge', label: 'Ridge', points: [pt(0, 15), pt(40, 15)], length_ft: 40 }],
  lidar_draft: { version: 'v2', totals: { squares: 28.4 }, planes: [] },
}

let posted: string | null = null
beforeEach(() => {
  posted = null
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = 'test'
  installGoogle()
  Element.prototype.scrollIntoView = () => undefined
  global.fetch = jest.fn(async (url: any, init?: any) => {
    const u = String(url)
    const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as any
    if (u === '/api/measurements' && init?.method === 'POST') { posted = String(init.body); return reply({ measurement: { id: 'm2' } }) }
    if (u.startsWith('/api/measurements/m1')) return reply({ measurement: { id: 'm1', raw_data: saved, address_text: saved.address, lat: saved.lat, lng: saved.lng, opportunity_id: null } })
    if (u.startsWith('/api/measurements/solar-footprint')) return reply({ ground_sqft: null })
    return reply({})
  }) as any
})

it('saves the same bytes as before', async () => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  const Page = require('@/app/tools/roof-measure/page').default
  render(<Page />)
  await screen.findByText('Squares (actual)', {}, { timeout: 8000 })
  const buttons = await waitFor(() => { const live = screen.getAllByRole('button', { name: /^Save roof measurements$/ }).filter((x) => !(x as HTMLButtonElement).disabled); expect(live.length).toBeGreaterThan(0); return live }, { timeout: 8000 })
  await act(async () => { fireEvent.click(buttons[buttons.length - 1]) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save & Create Proposal/ })) })
  await waitFor(() => expect(posted).not.toBeNull())
  const file = path.join(__dirname, 'fixtures', 'roof-save-payload.json')
  if (process.env.WRITE_ROOF_PAYLOAD === '1') fs.writeFileSync(file, posted!)
  expect(posted).toBe(fs.readFileSync(file, 'utf8'))
}, 30000)

it('says the drawn-ridge note in plain words', () => {
  expect(measureNoteWords('Manual ridge lines replaced the auto-estimated ridge length — verify total ridge LF before quoting.')).toBe(
    "We're using the ridge lines you drew. Check the ridge total before you quote."
  )
})
