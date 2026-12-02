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
import { lidarLoadInfoFrom } from '@/components/roof-measure/LidarVersionControls'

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
  it('unset / true = on; false / off / 0 = everyone on v1', () => {
    expect(load(undefined).flag).toBe(true)
    expect(load('true').flag).toBe(true)
    expect(load('false').flag).toBe(false)
    expect(load('off').flag).toBe(false)
    expect(load(' OFF ').flag).toBe(false)
    expect(load('0').flag).toBe(false)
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
  const patch = (body: unknown) => new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) })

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
    expect(s).not.toMatch(/roof-measure-lidar-version|ROOF_MEASURE_LIDAR_V2|ROOF_MEASURE_STRAIGHTEN_OUTLINES/)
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
    expect(calls).toEqual([{ v2: false }, { v2: false }, { v2: true, straighten: false }, { v2: true, straighten: true }])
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
    expect(s).toContain("{ v2: lidarVersion === 'v2', straighten: straightenOutlines }")
    expect(s).toContain("const straightenOutlines = lidarVersion === 'v2' && ROOF_MEASURE_STRAIGHTEN_OUTLINES")
    expect(s).toContain('straightenOutlines ? regularizeSolarFacetOutlines(facetsOut) : facetsOut')
    expect(s).not.toMatch(/ROOF_MEASURE_LIDAR_V2 \? regularize/)
  })
  it('a failed company read leaves companyLidarV2 null (→ v1)', () => {
    expect(s).toContain('companyLidarV2 = orgError || !orgRow ? null :')
  })
})

describe('page banner info', () => {
  it('only a lidar load carries version / addition note', () => {
    expect(lidarLoadInfoFrom({ detection_mode: 'solar_mask', lidar_version: 'v2' })).toBeNull()
    expect(lidarLoadInfoFrom({ detection_mode: 'lidar', lidar_version: 'v2', lidar_addition_note: null })).toEqual({ version: 'v2', additionNote: null })
    expect(lidarLoadInfoFrom({ detection_mode: 'lidar', lidar_version: 'v1', lidar_addition_note: 'x' })).toEqual({ version: 'v1', additionNote: 'x' })
  })
})
