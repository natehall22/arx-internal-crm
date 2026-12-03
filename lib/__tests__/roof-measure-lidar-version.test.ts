/** @jest-environment node */
/**
 * Lidar Load roof v1 / v2 (owner decision 2026-12-02): v2 for every company's measure tool, an owner can put the company
 * back on v1, any rep can use the old one for one load, env ROOF_MEASURE_LIDAR_V2=false sends everyone back. The Instant
 * Estimate never changes (always v1, never straightened).
 */
import fs from 'fs'
import path from 'path'

import { readRoofMeasureSettings, resolveLidarVersion } from '@/lib/roof-measure-lidar-version'
import { mergeOrgSettings } from '@/lib/org-settings'
import { lidarLoadInfoFrom, pendingLowSlopeSqft, replaceWithOldLoad } from '@/components/roof-measure/LidarVersionControls'
import { LIDAR_ADDITION_NOTE, SOLAR_COVERAGE_UNDER_THRESHOLD, solarCoverageNote, solarCoverageShortfall } from '@/lib/roof-measure-solar-overlap'

const ROOT = path.resolve(__dirname, '../..')
const src = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')

describe('resolveLidarVersion — the one rule', () => {
  it('v2 when the env and the company allow it and the rep did not ask for the old one', () => {
    expect(resolveLidarVersion({ envV2: true, companyV2: true })).toBe('v2')
    expect(resolveLidarVersion({ envV2: true, companyV2: true, requested: 'v2' })).toBe('v2')
    expect(resolveLidarVersion({ envV2: true, companyV2: true, requested: 'garbage' })).toBe('v2')
  })
  it('env kill switch wins over everything', () => {
    expect(resolveLidarVersion({ envV2: false, companyV2: true })).toBe('v1')
    expect(resolveLidarVersion({ envV2: false, companyV2: true, requested: 'v2' })).toBe('v1')
  })
  it('company off, or the company setting could not be read → v1 (never a guess)', () => {
    expect(resolveLidarVersion({ envV2: true, companyV2: false })).toBe('v1')
    expect(resolveLidarVersion({ envV2: true, companyV2: null })).toBe('v1')
  })
  it('the rep’s one-tap "Use old Load roof" → v1', () => {
    expect(resolveLidarVersion({ envV2: true, companyV2: true, requested: 'v1' })).toBe('v1')
  })
})

describe('company setting orgs.settings.roofMeasure.lidarV2', () => {
  it('nothing saved = v2; only an explicit false turns it off', () => {
    expect(readRoofMeasureSettings(null).lidarV2).toBe(true)
    expect(readRoofMeasureSettings({}).lidarV2).toBe(true)
    expect(readRoofMeasureSettings({ roofMeasure: {} }).lidarV2).toBe(true)
    expect(readRoofMeasureSettings({ roofMeasure: { lidarV2: 'no' } }).lidarV2).toBe(true)
    expect(readRoofMeasureSettings({ roofMeasure: { lidarV2: false } }).lidarV2).toBe(false)
  })
  it('mergeOrgSettings refuses a top-level write of roofMeasure (one writer, path [roofMeasure])', async () => {
    const rpc = jest.fn()
    const res = await mergeOrgSettings({ rpc } as never, 'org', { roofMeasure: { lidarV2: false } })
    expect(res.error).toMatch(/roofMeasure/)
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('env kill switch parsing', () => {
  const load = (value: string | undefined) => {
    const prev = process.env.ROOF_MEASURE_LIDAR_V2
    if (value === undefined) delete process.env.ROOF_MEASURE_LIDAR_V2
    else process.env.ROOF_MEASURE_LIDAR_V2 = value
    let flag = false
    let straighten = true
    jest.isolateModules(() => {
      const m = require('@/lib/roof-measure-flags')
      flag = m.ROOF_MEASURE_LIDAR_V2
      straighten = m.ROOF_MEASURE_STRAIGHTEN_OUTLINES
    })
    if (prev === undefined) delete process.env.ROOF_MEASURE_LIDAR_V2
    else process.env.ROOF_MEASURE_LIDAR_V2 = prev
    return { flag, straighten }
  }
  it('unset / true = on; false / off / no / disabled / 0 = everyone on v1', () => {
    expect(load(undefined).flag).toBe(true)
    expect(load('true').flag).toBe(true)
    expect(load('false').flag).toBe(false)
    expect(load('off').flag).toBe(false)
    expect(load(' OFF ').flag).toBe(false)
    expect(load('0').flag).toBe(false)
    expect(load('no').flag).toBe(false)
    expect(load('Disabled').flag).toBe(false)
  })
  it('outline straightening is its own switch and is off unless set to true', () => {
    expect(load(undefined).straighten).toBe(process.env.ROOF_MEASURE_STRAIGHTEN_OUTLINES === 'true')
  })
})

describe('owner switch route /api/admin/roof-measure', () => {
  let profile: Record<string, unknown> = {}
  const merge = jest.fn(async () => ({ error: null }))
  beforeEach(() => {
    jest.resetModules()
    merge.mockClear()
    jest.doMock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile, authUser: { id: 'u' } }) }))
    jest.doMock('@/lib/org-features-server', () => ({ orgFeatureOffResponse: async () => null }))
    jest.doMock('@/lib/org-settings', () => ({ mergeOrgSettings: merge }))
    jest.doMock('@/lib/supabase/service', () => ({
      createServiceClient: () => ({
        from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { settings: { roofMeasure: { lidarV2: false } } }, error: null }) }) }) }),
      }),
    }))
  })
  const patch = (body: unknown, headers: Record<string, string> = {}) => new Request('http://x', { method: 'PATCH', body: JSON.stringify(body), headers })

  it('a cross-site PATCH is refused before anything else (CSRF)', async () => {
    profile = { id: 'u', org_id: 'org', role: 'admin', is_super_admin: true }
    const { PATCH } = await import('@/app/api/admin/roof-measure/route')
    expect((await PATCH(patch({ lidarV2: false }, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403)
    expect((await PATCH(patch({ lidarV2: false }, { origin: 'https://evil.example', host: 'x' }))).status).toBe(403)
    expect(merge).not.toHaveBeenCalled()
  })

  it('a non-owner (admin role, sales rep, owner flag off) cannot read or change it', async () => {
    for (const p of [{ id: 'u', org_id: 'org', role: 'admin', is_super_admin: false }, { id: 'u', org_id: 'org', role: 'sales_rep' }, { id: 'u', org_id: 'org', role: 'admin', is_super_admin: true, active: false }]) {
      profile = p
      const { GET, PATCH } = await import('@/app/api/admin/roof-measure/route')
      expect((await GET()).status).toBe(403)
      expect((await PATCH(patch({ lidarV2: false }))).status).toBe(403)
    }
    expect(merge).not.toHaveBeenCalled()
  })
  it('a super admin reads the saved value and saves at path [roofMeasure] only', async () => {
    profile = { id: 'u', org_id: 'org', role: 'admin', is_super_admin: true }
    const { GET, PATCH } = await import('@/app/api/admin/roof-measure/route')
    const got = await (await GET()).json()
    expect(got.lidarV2).toBe(false)
    expect((await PATCH(patch({ lidarV2: 'yes' }))).status).toBe(400)
    const res = await PATCH(patch({ lidarV2: true }))
    expect(res.status).toBe(200)
    expect(merge).toHaveBeenCalledWith(expect.anything(), 'org', { lidarV2: true }, { path: ['roofMeasure'] })
  })
})

describe('the Instant Estimate is never touched', () => {
  it('always measures with lidar v1 and never straightens', () => {
    const s = src('lib/public-roof-estimate.ts')
    expect(s).toMatch(/measureLidarRoofNear\([^;]*v2: false/)
    expect(s).not.toMatch(/straighten/)
    expect(s).not.toMatch(/roof-measure-lidar-version|ROOF_MEASURE_LIDAR_V2|ROOF_MEASURE_STRAIGHTEN_OUTLINES|ROOF_MEASURE_LIDAR_LINE_TYPING|lineTyping/)
  })
  it('measureLidarRoofNear runs v1 when v2 is not asked for, and straightening only inside v2', async () => {
    jest.resetModules()
    const calls: unknown[] = []
    jest.doMock('@/lib/lidar/building-points', () => ({ loadBuildingPointsNear: async () => ({ status: 'ok', points: [], tiles: [], collectedEnd: null }) }))
    jest.doMock('@/lib/lidar/roof-planes', () => ({
      measureRoofFromLidar: (_p: unknown, o: unknown) => { calls.push(o); return { planes: [], edges: [], totals: {} } },
      nearbyStructures: () => [],
    }))
    const { measureLidarRoofNear } = await import('@/lib/lidar/measure-near')
    await measureLidarRoofNear({} as never, { lat: 1, lng: 1 }, null)
    await measureLidarRoofNear({} as never, { lat: 1, lng: 1 }, null, { v2: false, straighten: true })
    await measureLidarRoofNear({} as never, { lat: 1, lng: 1 }, null, { v2: true })
    await measureLidarRoofNear({} as never, { lat: 1, lng: 1 }, null, { v2: true, straighten: true })
    expect(calls).toEqual([{ v2: false }, { v2: false }, { v2: true, straighten: false, lineTyping: false }, { v2: true, straighten: true, lineTyping: false }])
  })
  it('measureRoofFromLidar defaults to v1 whatever the env says (explicit opt-in only)', () => {
    const s = src('lib/lidar/roof-planes.ts')
    expect(s).toContain('const v2 = opts.v2 === true')
    expect(s).not.toContain('ROOF_MEASURE_LIDAR_V2 ?')
  })
})

describe('detect-roof route wiring', () => {
  const s = src('app/api/ai/detect-roof/route.ts')
  it('reads the company setting, resolves the version once, passes it to lidar and to Solar straightening', () => {
    expect(s).toContain('resolveLidarVersion({ envV2: ROOF_MEASURE_LIDAR_V2, companyV2: companyLidarV2, requested: requestedLidarVersion })')
    expect(s).toContain("{ v2: lidarVersion === 'v2', straighten: straightenOutlines, lineTyping: lidarLineTyping }")
    expect(s).toContain("const lidarLineTyping = lidarVersion === 'v2' && ROOF_MEASURE_LIDAR_LINE_TYPING")
    expect(s).toContain("const straightenOutlines = lidarVersion === 'v2' && ROOF_MEASURE_STRAIGHTEN_OUTLINES")
    expect(s).toContain('straightenOutlines ? regularizeSolarFacetOutlines(facetsOut) : facetsOut')
    expect(s).not.toMatch(/ROOF_MEASURE_LIDAR_V2 \? regularize/)
  })
  it('a failed company read leaves companyLidarV2 null (→ v1)', () => {
    expect(s).toContain('companyLidarV2 = orgError || !orgRow ? null :')
  })
})

describe('page: one-tap old Load roof REPLACES the map', () => {
  // the page's own state, reduced: accepting drafts APPENDS to the sections on the map (acceptDraftItem)
  const map = (v2Sections: number) => ({ sections: Array.from({ length: v2Sections }, (_, i) => `v2-${i}`), lines: ['ridge'] })
  const v1Load = (m: { sections: string[] }, n: number) => () => { m.sections = [...m.sections, ...Array.from({ length: n }, (_, i) => `v1-${i}`)] }

  it('after the old load the map holds exactly what v1 returned (no v2 sections left under it)', async () => {
    const m = map(12)
    const done = await replaceWithOldLoad({ hasWork: true, confirm: async () => true, clear: () => { m.sections = []; m.lines = [] }, load: v1Load(m, 9) })
    expect(done).toBe(true)
    expect(m.sections).toHaveLength(9)
    expect(m.sections.every((x) => x.startsWith('v1-'))).toBe(true)
    expect(m.lines).toEqual([])
  })
  it('asks first when there is work on the map; No changes nothing', async () => {
    const m = map(12)
    const confirm = jest.fn(async () => false)
    const load = jest.fn()
    expect(await replaceWithOldLoad({ hasWork: true, confirm, clear: () => { m.sections = [] }, load })).toBe(false)
    expect(confirm).toHaveBeenCalled()
    expect(load).not.toHaveBeenCalled()
    expect(m.sections).toHaveLength(12)
  })
  it('an empty map loads without asking', async () => {
    const confirm = jest.fn(async () => true)
    const load = jest.fn()
    await replaceWithOldLoad({ hasWork: false, confirm, clear: () => undefined, load })
    expect(confirm).not.toHaveBeenCalled()
    expect(load).toHaveBeenCalled()
  })
  it('the page wires the button through it, with clearMapSections (sections, lines, lidar edges) and a confirm', () => {
    const page = src('app/tools/roof-measure/page.tsx')
    expect(page).toMatch(/replaceWithOldLoad\(\{[\s\S]*?confirm: \(\) => confirmDialog\(\{ title: 'Replace the sections on the map\?', description: 'Your changes will be lost.' \}\)[\s\S]*?clear: clearMapSections,[\s\S]*?load: \(\) => detectRoofWithAI\(true, 'solar', 'v1'\)/)
    const at = page.indexOf('function clearMapSections()')
    expect(at).toBeGreaterThan(0)
    const clear = page.slice(at, page.indexOf('const unresolvedPitchCount', at))
    for (const step of ['commitFacets([])', 'commitLinearFeatures([])', 'lidarEdgesRef.current = null', 'setAiDraftSections([])']) expect(clear).toContain(step)
    expect(clear).not.toContain('confirmDialog')
  })
})

describe('addition not in lidar = the existing coverage rule, lidar wording', () => {
  it('one threshold (0.88 of Google), no second one', () => {
    expect(SOLAR_COVERAGE_UNDER_THRESHOLD).toBe(0.88)
    expect(solarCoverageShortfall(1700, 2000)).toEqual({ ratio: 0.85, missingSqft: 300 })
    expect(solarCoverageShortfall(1760, 2000)).toBeNull()
  })
  it('after a lidar load it reads "newer than our survey"; otherwise the old wording, unchanged', () => {
    expect(solarCoverageNote(1700, 2000, { lidarLoad: true })).toBe(`${LIDAR_ADDITION_NOTE} (Google's footprint is about 300 sq ft bigger.)`)
    expect(solarCoverageNote(1700, 2000)).toMatch(/^Drawn roof is 15% smaller than Google's footprint/)
  })
  it('straightening can’t flag a complete roof: complete roofs sat at 0.97–1.17 of Google, and straightening takes off at most the edge-cell over-read (~6%)', () => {
    for (const complete of [0.97, 1.0, 1.17]) expect(solarCoverageNote(2000 * complete * 0.94, 2000, { lidarLoad: true })).toBeNull()
  })
  it('flat planes still waiting as drafts count as lidar footprint', () => {
    expect(pendingLowSlopeSqft([
      { status: 'pending', low_slope: true, estimated_sq_ft: 120 },
      { status: 'accepted', low_slope: true, estimated_sq_ft: 99 },
      { status: 'pending', low_slope: false, estimated_sq_ft: 500 },
      { status: 'pending', low_slope: true },
    ])).toBe(120)
  })
  it('the page recomputes it as sections change (inside updateMeasurements) and the route only logs it', () => {
    const page = src('app/tools/roof-measure/page.tsx')
    expect(page).toContain('const coverageNote = solarCoverageNote(coverageFlat, coverage.sqft, { lidarLoad })')
    expect(page).toContain('setLidarAdditionNote(lidarLoad ? coverageNote : null)')
    const route = src('app/api/ai/detect-roof/route.ts')
    expect(route).toContain('solarCoverageShortfall(roof.totals.flatSqft, solarGroundFootprintSqFtEarly)')
    expect(route).toContain('lidar_draft: { ...lidarDraftLog(roof, register), addition_check: additionCheck }')
    expect(route).toContain('facets: lidarFacets,')
  })
})

describe('page banner info', () => {
  it('only a lidar load carries a version', () => {
    expect(lidarLoadInfoFrom({ detection_mode: 'solar_mask', lidar_version: 'v2' })).toBeNull()
    expect(lidarLoadInfoFrom({ detection_mode: 'lidar', lidar_version: 'v2' })).toEqual({ version: 'v2' })
    expect(lidarLoadInfoFrom({ detection_mode: 'lidar', lidar_version: 'v1' })).toEqual({ version: 'v1' })
  })
  it('the owner card is only rendered (and fetched) for a super admin, set by the server layout', () => {
    expect(src('app/tools/roof-measure/layout.tsx')).toContain('<RoofMeasureOwnerProvider isOwner={isSuperAdmin(profile)}>')
    expect(src('components/roof-measure/LidarVersionControls.tsx')).toContain('return isOwner ? <OwnerCard /> : null')
  })
})
