/** @jest-environment node */
import { readFileSync } from 'fs'
import { join } from 'path'

import { seedEntitlements } from '@/lib/company-seed'
import { featureRequires, ORG_FEATURE_KEYS, resolveOrgEntitlements, resolveOrgFeatures } from '@/lib/org-features'

const root = join(__dirname, '..', '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

describe('Canvass map layer switches', () => {
  it('both layers need door knocking and are their own keys (not stormAlerts)', () => {
    expect(featureRequires('canvassRoofAge')).toBe('canvassing')
    expect(featureRequires('canvassWeather')).toBe('canvassing')
    expect(featureRequires('canvassSolar')).toBe('canvassing')
    expect(featureRequires('canvassing')).toBeNull()
    expect(featureRequires('stormAlerts')).toBeNull()
  })

  it('ARX / no profile / roofing: both layers on, as before', () => {
    for (const s of [{}, { profile: { id: 'roofing' } }]) {
      const f = resolveOrgFeatures(s, null)
      expect(f.canvassing && f.canvassRoofAge && f.canvassWeather && f.canvassSolar).toBe(true)
    }
  })

  it('lawn company with door knocking switched on sees no layers; switching them on shows them', () => {
    const lawn = { profile: { id: 'lawn_landscape' } }
    const base = resolveOrgFeatures({ ...lawn, features: { canvassing: true } }, null)
    expect(base.canvassing).toBe(true)
    expect(base.canvassRoofAge).toBe(false)
    expect(base.canvassWeather).toBe(false)
    expect(base.canvassSolar).toBe(false)
    expect(resolveOrgFeatures({ ...lawn, features: { canvassing: true, canvassSolar: true } }, null).canvassSolar).toBe(true)
    const on = resolveOrgFeatures({ ...lawn, features: { canvassing: true, canvassRoofAge: true, canvassWeather: true } }, null)
    expect(on.canvassRoofAge && on.canvassWeather).toBe(true)
  })

  it('a layer is off whenever door knocking is off, whatever is saved', () => {
    const f = resolveOrgFeatures({ features: { canvassing: false, canvassRoofAge: true, canvassWeather: true } }, null)
    expect(f.canvassRoofAge).toBe(false)
    expect(f.canvassWeather).toBe(false)
  })

  it('each layer is its own plan item: door knocking in plan does not grant them', () => {
    const plan: Record<string, boolean> = Object.fromEntries(ORG_FEATURE_KEYS.map((k) => [k, true]))
    plan.canvassRoofAge = false
    const f = resolveOrgFeatures({ features: { canvassRoofAge: true, canvassWeather: true } }, plan)
    expect(f.canvassing).toBe(true)
    expect(f.canvassRoofAge).toBe(false)
    expect(f.canvassWeather).toBe(true)
    // A plan map written before these keys existed leaves them out = not in plan.
    const old = resolveOrgFeatures({}, { canvassing: true })
    expect(old.canvassRoofAge).toBe(false)
    expect(resolveOrgEntitlements(null).canvassWeather).toBe(true)
  })

  it('seeds: roofing plan includes the layers, other profiles leave them out', () => {
    const roof = seedEntitlements({ profile: 'roofing', demo: false, entitlements: null })
    expect(roof.canvassRoofAge && roof.canvassWeather && roof.canvassSolar).toBe(true)
    for (const p of ['lawn_landscape', 'exterior_cleaning', 'home_builder'] as const) {
      const s = seedEntitlements({ profile: p, demo: false, entitlements: null })
      expect(s.canvassRoofAge).toBe(false)
      expect(s.canvassWeather).toBe(false)
      expect(s.canvassSolar).toBe(false)
    }
  })

  it('routes, page and capabilities are gated on the layer keys', () => {
    expect(read('app/api/canvass/roof-age/route.ts')).toMatch(/orgFeatureOffResponse\(orgId, 'canvassRoofAge'\)/)
    expect(read('app/api/canvass/weather/route.ts')).toMatch(/orgFeatureOffResponse\(orgId, 'canvassWeather'\)/)
    expect(read('app/api/canvass/solar/route.ts')).toMatch(/orgFeatureOffResponse\(orgId, 'canvassSolar'\)/)
    expect(read('app/api/canvass/solar/verify/route.ts')).toMatch(/'canvassSolar'/)
    const caps = read('app/api/mobile/capabilities/route.ts')
    expect(caps).toMatch(/features\.canvassWeather/)
    expect(caps).toMatch(/roof_age_layer: process\.env\.NEXT_PUBLIC_CANVASS_ROOF_AGE === 'true' && features\.canvassRoofAge/)
    expect(caps).toMatch(/solar_layer: process\.env\.NEXT_PUBLIC_CANVASS_SOLAR === 'true' && features\.canvassSolar/)
    expect(read('ARX Sales/ARX Sales/CanvassLayers.swift')).toMatch(/if roofAgeAvailable/)
    const page = read('app/(canvass-app)/canvass/page.tsx')
    expect(page).toMatch(/NEXT_PUBLIC_CANVASS_WEATHER_OVERLAY === 'true' && orgFeatures\.canvassWeather/)
    expect(page).toMatch(/NEXT_PUBLIC_CANVASS_SOLAR === 'true' && orgFeatures\.canvassSolar/)
    expect(page).toMatch(/NEXT_PUBLIC_CANVASS_ROOF_AGE === 'true' && orgFeatures\.canvassRoofAge/)
  })
})
