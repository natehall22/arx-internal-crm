/** @jest-environment node */
/**
 * The industry profile is chosen by the platform (owner decision, 2026-11-30), never by the company.
 * Company side: no route, a read-only card (industry-profile-client.test.tsx). Platform side: /api/support/profile, staff only,
 * through the ONE existing writer (applyIndustryProfile), logged before it runs and again with the outcome.
 */
import { readFileSync } from 'fs'
import path from 'path'

import { DEFAULT_ORG_TRADES } from '@/lib/org-trades'

const read = (f: string) => readFileSync(path.join(process.cwd(), f), 'utf8')

let isStaff = true
let orgExists = true
let logFails = false
let logFailsAfter = -1
let profileWriteFails = false
let storedProfile: unknown = undefined
let storedFeatures: Record<string, boolean> = {}
const events: string[] = []
const logRows: Array<Record<string, unknown>> = []

jest.mock('@/lib/support/staff', () => ({
  requirePlatformStaffApi: async () => {
    const { NextResponse } = await import('next/server')
    return isStaff ? { ctx: { authUser: { id: 'staff-1' } } } : { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  },
  getPlatformStaffContext: async () => null,
}))
jest.mock('@/lib/org-features', () => {
  const actual = jest.requireActual('@/lib/org-features')
  return { ...actual, readOrgFeatureSettings: async () => ({ features: storedFeatures, ...(storedProfile === undefined ? {} : { profile: storedProfile }), entitlements: null }) }
})
jest.mock('@/lib/org-trades-admin', () => {
  const actual = jest.requireActual('@/lib/org-trades-admin')
  return {
    ...actual,
    readOrgTradesForSeed: async () => [...DEFAULT_ORG_TRADES],
    applyOrgTradesSeed: async () => {
      events.push('trades')
    },
  }
})
jest.mock('@/lib/org-settings', () => ({
  mergeOrgSettings: async (_c: unknown, _o: string, set: Record<string, unknown>, opts: { path?: string[] }) => {
    events.push(`merge ${JSON.stringify(opts.path)} ${JSON.stringify(set)}`)
    if (profileWriteFails && opts.path?.[0] === 'profile') return { error: 'boom' }
    return { error: null }
  },
}))
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === 'industry_profile_log') {
        return {
          insert: async (row: Record<string, unknown>) => {
            if (logFails || (logFailsAfter >= 0 && logRows.length >= logFailsAfter)) return { error: { message: 'no table' } }
            events.push(`log ${row.outcome}`)
            logRows.push(row)
            return { error: null }
          },
        }
      }
      if (table === 'orgs') {
        const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: orgExists ? { id: 'org-9', original_brand: original } : null, error: null }) }
        return q
      }
      throw new Error(`unexpected table ${table}`)
    },
  }),
}))

import { GET, POST } from '@/app/api/support/profile/route'
jest.spyOn(console, 'error').mockImplementation(() => {})
// the best-effort appointment type step reads orgs/appointment_types: not part of what is checked here
jest.mock('@/lib/org-profile-server', () => {
  const actual = jest.requireActual('@/lib/org-profile-server')
  return { ...actual, ensureProfileAppointmentType: jest.fn(async () => false) }
})

const ORG = '11111111-1111-4111-8111-111111111111'
let original = false
const fp = async (profile: string, reset = false) => (await (await get(`?orgId=${ORG}&to=${profile}${reset ? '&resetFeatures=1' : ''}`)).json()).fingerprint as string
const rawPost = (body: unknown) => POST(new Request('https://crm.example/api/support/profile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
/** Previews first (like the screen) and sends that fingerprint, unless the body names its own. */
const post = async (body: Record<string, unknown>) => {
  if ('fingerprint' in body || body.orgId !== ORG || typeof body.profile !== 'string' || !['roofing', 'lawn_landscape', 'exterior_cleaning', 'home_builder'].includes(body.profile) || typeof body.resetFeatures === 'string') return rawPost(body)
  const f = await fp(body.profile, body.resetFeatures === true)
  return rawPost({ ...body, fingerprint: f })
}
const get = (q: string) => GET(new Request(`https://crm.example/api/support/profile${q}`))

beforeEach(() => {
  isStaff = true
  orgExists = true
  original = false
  logFailsAfter = -1
  logFails = false
  profileWriteFails = false
  storedProfile = undefined
  storedFeatures = {}
  events.length = 0
  logRows.length = 0
})

describe('platform staff switch a company’s profile', () => {
  it('only platform staff: anyone else (incl. a company owner) gets 404 and nothing is written or logged', async () => {
    isStaff = false
    expect((await post({ orgId: ORG, profile: 'lawn_landscape' })).status).toBe(404)
    expect((await get(`?orgId=${ORG}&to=lawn_landscape`)).status).toBe(404)
    expect(events).toEqual([])
  })

  it('applies through the existing writer and logs who, which company, from → to — before and after', async () => {
    const res = await post({ orgId: ORG, profile: 'lawn_landscape' })
    expect(res.status).toBe(200)
    expect((await res.json()).plan.to.id).toBe('lawn_landscape')
    // log first, then trades (add-only), then the profile key, then the outcome row
    expect(events[0]).toBe('log applying')
    expect(events.at(-1)).toBe('log applied')
    expect(events.some((e) => e.startsWith('merge ["profile"]'))).toBe(true)
    expect(logRows).toHaveLength(2)
    expect(logRows[0]).toMatchObject({ org_id: ORG, staff_user_id: 'staff-1', from_profile: 'roofing', to_profile: 'lawn_landscape', reset_features: false, outcome: 'applying' })
    expect(logRows[1]).toMatchObject({ org_id: ORG, staff_user_id: 'staff-1', from_profile: 'roofing', to_profile: 'lawn_landscape', outcome: 'applied' })
  })

  it('"use this profile’s switches" is passed through and logged', async () => {
    storedFeatures = { canvassing: true }
    const res = await post({ orgId: ORG, profile: 'exterior_cleaning', resetFeatures: true })
    expect(res.status).toBe(200)
    expect(events.some((e) => e.startsWith('merge ["features"]'))).toBe(true)
    expect(logRows[0]).toMatchObject({ reset_features: true })
  })

  it('the from-profile is what was stored (an unknown stored id is kept as written)', async () => {
    storedProfile = { id: 'pool_service', version: 1 }
    await post({ orgId: ORG, profile: 'lawn_landscape' })
    expect(logRows[0].from_profile).toBe('pool_service')
    storedProfile = { id: 'home_builder', version: 1 }
    logRows.length = 0
    await post({ orgId: ORG, profile: 'lawn_landscape' })
    expect(logRows[0].from_profile).toBe('home_builder')
  })

  it('fails closed: if the log cannot be written nothing is changed', async () => {
    logFails = true
    const res = await post({ orgId: ORG, profile: 'lawn_landscape' })
    expect(res.status).toBe(500)
    expect(events).toEqual([])
  })

  it('a failed switch is logged as failed and answers 500 (nothing was deleted; re-run is safe)', async () => {
    profileWriteFails = true
    const res = await post({ orgId: ORG, profile: 'lawn_landscape' })
    expect(res.status).toBe(500)
    expect(logRows.map((r) => r.outcome)).toEqual(['applying', 'failed'])
  })

  it('bad input and a missing company are refused with nothing written', async () => {
    expect((await post({ profile: 'lawn_landscape' })).status).toBe(400)
    expect((await post({ orgId: ORG, profile: 'nope' })).status).toBe(400)
    expect((await post({ orgId: ORG, profile: 'lawn_landscape', resetFeatures: 'yes' })).status).toBe(400)
    orgExists = false
    expect((await rawPost({ orgId: '22222222-2222-4222-8222-222222222222', profile: 'lawn_landscape', fingerprint: 'x' })).status).toBe(404)
    expect(events).toEqual([])
  })

  it('the preview reads only: it shows what would change and writes nothing, not even a log row', async () => {
    const res = await get(`?orgId=${ORG}&to=lawn_landscape`)
    expect(res.status).toBe(200)
    expect((await res.json()).plan.to.id).toBe('lawn_landscape')
    expect((await get(`?orgId=${ORG}&to=nope`)).status).toBe(400)
    expect(events).toEqual([])
  })

  it('roofing company unchanged: a roofing-to-roofing "switch" is a no-op plan and a company with no stored profile reads as roofing', async () => {
    const res = await get(`?orgId=${ORG}&to=roofing`)
    expect((await res.json()).plan.from.id).toBe('roofing')
  })
})

describe('review fixes', () => {
  it('the applying row keeps the stored switches and profile so "use this profile’s switches" can be undone', async () => {
    storedFeatures = { canvassing: true, texting: false }
    storedProfile = { id: 'home_builder', version: 2 }
    await post({ orgId: ORG, profile: 'lawn_landscape', resetFeatures: true })
    expect(logRows[0].detail).toEqual({ stored_features: { canvassing: true, texting: false }, stored_profile: { id: 'home_builder', version: 2 } })
  })

  it('apply refuses when the company changed since the preview (even only its own switches), and writes nothing', async () => {
    const f = await fp('lawn_landscape')
    storedFeatures = { canvassing: true }
    const res = await rawPost({ orgId: ORG, profile: 'lawn_landscape', fingerprint: f })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('Changed since preview')
    expect(events).toEqual([])
    expect((await rawPost({ orgId: ORG, profile: 'lawn_landscape' })).status).toBe(400)
  })

  it('a non-UUID company id is 400', async () => {
    expect((await get('?orgId=org-9&to=lawn_landscape')).status).toBe(400)
    expect((await rawPost({ orgId: 'org-9', profile: 'lawn_landscape', fingerprint: 'x' })).status).toBe(400)
  })

  it('the original company cannot be switched off roofing (preview and apply)', async () => {
    original = true
    expect((await get(`?orgId=${ORG}&to=lawn_landscape`)).status).toBe(409)
    expect((await rawPost({ orgId: ORG, profile: 'lawn_landscape', fingerprint: 'x' })).status).toBe(409)
    expect(events).toEqual([])
    expect((await get(`?orgId=${ORG}&to=roofing`)).status).toBe(200)
  })

  it('a failed closing log row warns but the change stands', async () => {
    const f = await fp('lawn_landscape')
    logFailsAfter = 1
    const res = await rawPost({ orgId: ORG, profile: 'lawn_landscape', fingerprint: f })
    expect(res.status).toBe(200)
    expect((await res.json()).warning).toMatch(/log row/)
  })
})

describe('structure', () => {
  it('no second writer: the platform door calls applyIndustryProfile and the profile key is written nowhere new', () => {
    const src = read('lib/support/profile.ts')
    expect(src).toContain('applyIndustryProfile(')
    expect(src).not.toMatch(/mergeOrgSettings|\.from\('orgs'\)\s*\.update|\.upsert\(/)
    expect(read('app/api/support/profile/route.ts')).toContain('requirePlatformStaffApi')
    // no support grant is consulted, like /api/support/plans
    expect(src + read('app/api/support/profile/route.ts')).not.toMatch(/support_access_grants|liveSupportAccess|checkSupportSession/)
  })

  it('the company side cannot reach the platform routes or the old owner route', () => {
    expect(() => read('app/api/admin/industry-profile/route.ts')).toThrow()
    expect(read('components/admin/OrgProfileCard.tsx')).not.toMatch(/api\/support|api\/admin\/industry-profile/)
  })

  it('the migration is additive, append-only and service-role only', () => {
    const sql = read('supabase/migrations/202612010110_industry_profile_log.sql')
    expect(sql).not.toMatch(/\bdrop\b\s+(table|column|policy|constraint)/i)
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.industry_profile_log/)
    expect(sql).toMatch(/REVOKE ALL ON public\.industry_profile_log FROM PUBLIC, anon, authenticated, service_role/)
    expect(sql).toMatch(/BEFORE UPDATE OR DELETE/)
  })

  it('the support screen offers the switch and lists the current profile id', () => {
    expect(read('app/support/SupportPlans.tsx')).toContain('<ProfileSwitch')
    expect(read('lib/support/plans.ts')).toContain('profileId')
  })
})
