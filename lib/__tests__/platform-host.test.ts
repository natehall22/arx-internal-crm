/** @jest-environment node */
/**
 * The platform address (hq.<APP_BASE_DOMAIN>, env PLATFORM_ORG_ID): only the platform pages are served there, the platform org
 * is fenced to it, support sessions started there land on the company's own address through a POST hand-off, and with
 * SUPPORT_HQ_ONLY=1 company / legacy hosts lose /support. Flags unset = today's behaviour (middleware-platform-matrix.test.ts).
 */
import fs from 'node:fs'
import { join } from 'node:path'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
let db: ReturnType<typeof createFakeDb>
let requestHeaders = new Map<string, string>()
let cookieList: Array<{ name: string; value: string }> = []
const TOKENS: Record<string, { id: string; email: string }> = {
  'hq-token': { id: 'hq-staff', email: 'hq@platform.test' },
  'staff-token': { id: 'staff-1', email: 'staff@arx.test' },
  'acme-owner-token': { id: 'owner-acme', email: 'o@acme.test' },
}

jest.mock('next/headers', () => ({
  headers: () => {
    const cache = (globalThis as unknown as { __hdrs?: WeakMap<object, object> }).__hdrs ??= new WeakMap()
    if (!cache.has(requestHeaders)) cache.set(requestHeaders, { get: (k: string) => requestHeaders.get(k.toLowerCase()) ?? null })
    return cache.get(requestHeaders)
  },
  cookies: () => ({ getAll: () => cookieList, get: (n: string) => cookieList.find((c) => c.name === n) }),
}))
jest.mock('next/navigation', () => ({
  redirect: jest.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`)
  }),
  notFound: jest.fn(() => {
    throw new Error('NOT_FOUND')
  }),
}))
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { getUser: async (t: string) => (TOKENS[t] ? { data: { user: TOKENS[t] }, error: null } : { data: { user: null }, error: { message: 'bad' } }) },
    from: (t: string) => (db.client as { from: (t: string) => unknown }).from(t),
  }),
}))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ from: (t: string) => (db.client as { from: (t: string) => unknown }).from(t) }) }))

import { NextRequest } from 'next/server'

import { getRealAuthContext, requireAuthApi } from '@/lib/auth'
import {
  __resetCompanyHostCacheForTests,
  classifyHost,
  fenceAllowsOrg,
  isPlatformFence,
  isPlatformOrgId,
  isPlatformPagePath,
  normalizeSubdomain,
  platformAppUrl,
  resolveCompanyFence,
  supportHqOnly,
} from '@/lib/company-host'
import { loadCronOrgs } from '@/lib/cron-orgs'
import { checkSupportSession, enterSupportSession, listSupportCompanies } from '@/lib/support/access'
import { getPlatformStaffContext, platformOrgProblems } from '@/lib/support/staff'
import { listPlanCompanies, setPlanEntitlement } from '@/lib/support/plans'
import { previewCompanyProfile } from '@/lib/support/profile'
import { SUPPORT_COOKIE, signSupportToken, verifySupportToken, type SupportSessionPayload } from '@/lib/support/token'
import { POST as enterPost } from '@/app/api/support/enter/route'
import { POST as exitPost } from '@/app/api/support/exit/route'
import { GET as handoffGet, POST as handoffPost } from '@/app/api/support/handoff/route'
import { PATCH as plansPatch } from '@/app/api/support/plans/route'
import { POST as profilePost } from '@/app/api/support/profile/route'
import { middleware } from '@/middleware'
import SupportPage from '@/app/support/page'
import { renderToStaticMarkup } from 'react-dom/server'

const ARX = 'org-arx'
const ACME = 'org-acme'
const PLATFORM = '11111111-2222-4333-8444-555555555555'
const BASE = 'crm.test'
const HQ = `hq.${BASE}`
const HOUR = 3600_000
const ROOT = join(__dirname, '..', '..')

function seed() {
  db = createFakeDb({
    orgs: [
      { id: ARX, name: 'ARX', support_access_always: true, subdomain: 'arxhome' },
      { id: ACME, name: 'Acme Roofing', support_access_always: null, subdomain: 'acme' },
      { id: PLATFORM, name: 'Platform', support_access_always: null, subdomain: null, plan_entitlements: {} },
    ],
    users: [
      { id: 'hq-staff', org_id: PLATFORM, role: 'admin', active: true, full_name: 'HQ Staff', email: 'hq@platform.test', is_super_admin: false },
      { id: 'staff-1', org_id: ARX, role: 'admin', active: true, full_name: 'Sam Support', email: 'staff@arx.test', is_super_admin: true, created_at: '2026-01-01' },
      { id: 'owner-acme', org_id: ACME, role: 'admin', active: true, full_name: 'Olive Owner', email: 'o@acme.test', is_super_admin: true, created_at: '2026-01-01' },
    ],
    platform_support_staff: [{ user_id: 'hq-staff' }, { user_id: 'staff-1' }],
    support_access_grants: [{ id: 'g1', org_id: ACME, granted_by: 'owner-acme', granted_at: new Date(Date.now() - HOUR).toISOString(), expires_at: new Date(Date.now() + 24 * HOUR).toISOString(), ended_at: null }],
    support_access_log: [],
  } as Record<string, Row[]>, { unique: { support_access_log: [{ name: 'support_access_log_handoff_once', cols: ['handoff_id'] }] } })
}
const logRows = () => (db.tables.support_access_log ??= [])

function req(host: string, headers: Record<string, string> = {}) {
  requestHeaders = new Map(Object.entries({ host, ...headers }))
}
async function sessionCookie(over: Partial<SupportSessionPayload> = {}) {
  const p: SupportSessionPayload = { k: 'session', s: 'hq-staff', o: ACME, a: 'owner-acme', l: 'view', exp: Date.now() + HOUR, ...over }
  return (await signSupportToken(p))!
}
const mw = (host: string, path: string, method = 'GET', headers: Record<string, string> = {}) =>
  middleware(new NextRequest(`https://${host}${path}`, { method, headers: { host, ...headers } }))
const SESSION = `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 'tok', refresh_token: 'r', expires_at: 4102444800 }))}`

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service'
})
const ENV = ['APP_BASE_DOMAIN', 'DEPLOYMENT_ORG_ID', 'PLATFORM_ORG_ID', 'SUPPORT_HQ_ONLY'] as const
const saved: Record<string, string | undefined> = {}
beforeEach(() => {
  for (const k of ENV) {
    saved[k] = process.env[k]
    delete process.env[k]
  }
  process.env.APP_BASE_DOMAIN = BASE
  process.env.PLATFORM_ORG_ID = PLATFORM
  __resetCompanyHostCacheForTests()
  cookieList = []
  seed()
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string, init: { body: string }) => {
    if (String(url).endsWith('/company_subdomain_for_alias')) return { ok: true, status: 200, json: async () => null }
    const sub = JSON.parse(init.body).p_subdomain as string
    return { ok: true, status: 200, json: async () => ({ acme: ACME, arxhome: ARX } as Record<string, string>)[sub] ?? null }
  })
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  jest.restoreAllMocks()
})

describe('the platform address and fence (lib/company-host.ts)', () => {
  test("'hq' is reserved: no company can take it, and 'arx' stays reserved", () => {
    expect(normalizeSubdomain('hq')).toBeNull()
    expect(normalizeSubdomain('HQ')).toBeNull()
    expect(normalizeSubdomain('arx')).toBeNull()
  })

  test('hq is the platform address only while PLATFORM_ORG_ID is set (and routing is on)', () => {
    expect(classifyHost(HQ)).toEqual({ kind: 'platform' })
    expect(classifyHost('HQ.crm.test:443')).toEqual({ kind: 'platform' })
    expect(classifyHost(`x.hq.${BASE}`)).toEqual({ kind: 'invalid' })
    delete process.env.PLATFORM_ORG_ID
    expect(classifyHost(HQ)).toEqual({ kind: 'invalid' })
    expect(platformAppUrl()).toBeNull()
    process.env.PLATFORM_ORG_ID = PLATFORM
    delete process.env.APP_BASE_DOMAIN
    expect(classifyHost(HQ)).toEqual({ kind: 'off' })
    expect(platformAppUrl()).toBeNull()
  })

  test('fence: hq → the platform org; the platform org passes no other fence; hq admits no company', async () => {
    const hq = await resolveCompanyFence({ host: HQ })
    expect(hq).toEqual({ kind: 'org', orgId: PLATFORM, source: 'platform' })
    expect(fenceAllowsOrg(hq, PLATFORM)).toBe(true)
    expect(fenceAllowsOrg(hq, ACME)).toBe(false)
    expect(fenceAllowsOrg(hq, ARX)).toBe(false)
    expect(fenceAllowsOrg({ kind: 'open' }, PLATFORM)).toBe(false)
    expect(fenceAllowsOrg(await resolveCompanyFence({ host: `acme.${BASE}` }), PLATFORM)).toBe(false)
    expect(fenceAllowsOrg({ kind: 'org', orgId: PLATFORM, source: 'deployment' }, PLATFORM)).toBe(false)
    expect(fenceAllowsOrg({ kind: 'org', orgId: PLATFORM, source: 'header' }, PLATFORM)).toBe(false)
    // the iPhone code 'hq' is no company
    expect(await resolveCompanyFence({ host: 'old-app.vercel.app', companyCode: 'hq' })).toEqual({ kind: 'closed', reason: 'unknown_company' })
    // a per-company copy never serves the platform address
    process.env.DEPLOYMENT_ORG_ID = ACME
    expect(await resolveCompanyFence({ host: HQ })).toEqual({ kind: 'closed', reason: 'conflict' })
    // a company code on hq disagrees with the platform org
    delete process.env.DEPLOYMENT_ORG_ID
    expect((await resolveCompanyFence({ host: HQ, companyCode: 'acme' })).kind).toBe('closed')
  })

  test('isPlatformFence is the one test for "this request is on hq"', async () => {
    expect(isPlatformFence(await resolveCompanyFence({ host: HQ }))).toBe(true)
    expect(isPlatformFence(await resolveCompanyFence({ host: `acme.${BASE}` }))).toBe(false)
    expect(isPlatformFence({ kind: 'open' })).toBe(false)
    expect(isPlatformFence(null)).toBe(false)
  })

  test('SUPPORT_HQ_ONLY counts only while the platform address is on', () => {
    process.env.SUPPORT_HQ_ONLY = '1'
    expect(supportHqOnly()).toBe(true)
    delete process.env.PLATFORM_ORG_ID
    expect(supportHqOnly()).toBe(false)
    expect(isPlatformOrgId(PLATFORM)).toBe(false)
  })

  test('a sign-in on hq lands only on the staff screen', () => {
    for (const ok of ['/support', '/support/x']) expect(isPlatformPagePath(ok)).toBe(true)
    for (const bad of ['/today', '//evil.test', '/support//evil.test', '/api/support/enter', '/supportx', 'https://evil.test']) expect(isPlatformPagePath(bad)).toBe(false)
  })
})

describe('middleware with the platform address on', () => {
  test('hq: only the platform pages; everything else 404; / → /support', async () => {
    const home = await mw(HQ, '/')
    expect(home.status).toBe(307)
    expect(home.headers.get('location')).toBe(`https://${HQ}/support`)
    for (const p of ['/today', '/ops', '/admin/settings', '/reset-password', '/r/tok', '/crew/t', '/portal', '/oauth/authorize', '/mcp', '/trial', '/terms', '/privacy']) {
      expect([p, (await mw(HQ, p, 'GET', { cookie: SESSION })).status]).toEqual([p, 404])
    }
    for (const p of ['/api/ops/jobs', '/api/support/handoff', '/api/support/exit', '/api/support/upgrade', '/api/auth/forgot-password', '/api/company-icon', '/api/me/effective-permissions', '/api/auth/google']) {
      for (const m of ['GET', 'POST']) expect([p, m, (await mw(HQ, p, m, { cookie: SESSION })).status]).toEqual([p, m, 404])
    }
    // the platform pages pass (signed-out /support → sign-in on hq)
    const support = await mw(HQ, '/support')
    expect(support.status).toBe(307)
    expect(support.headers.get('location')).toBe(`https://${HQ}/login?next=%2Fsupport`)
    expect((await mw(HQ, '/support', 'GET', { cookie: SESSION })).status).toBe(200)
    expect((await mw(HQ, '/login')).status).toBe(200)
    for (const p of ['/api/auth/login', '/api/auth/logout', '/api/auth/refresh', '/api/support/enter', '/api/support/plans', '/api/support/profile']) expect([p, (await mw(HQ, p, 'POST')).status]).toEqual([p, 200])
    expect((await mw(HQ, '/manifest.json')).status).toBe(200)
  })

  test('hq ignores a support cookie (no acting-as, no view-mode refusal, no method header)', async () => {
    const c = await sessionCookie()
    const res = await mw(HQ, '/api/support/plans', 'PATCH', { cookie: `${SUPPORT_COOKIE}=${c}` })
    expect(res.status).toBe(200)
    expect(res.headers.get('x-middleware-request-x-support-request')).toBeNull()
  })

  test('overlap (SUPPORT_HQ_ONLY unset): company and legacy hosts keep /support exactly as before', async () => {
    const r = await mw(`acme.${BASE}`, '/support')
    expect(r.status).toBe(307)
    expect(r.headers.get('location')).toBe(`https://acme.${BASE}/login?next=%2Fsupport`)
    expect((await mw('old-app.vercel.app', '/api/support/enter', 'POST')).status).toBe(200)
  })

  test('SUPPORT_HQ_ONLY=1: company, legacy and apex hosts 404 the staff screen and APIs, keep hand-off / exit / upgrade', async () => {
    process.env.SUPPORT_HQ_ONLY = '1'
    for (const host of [`acme.${BASE}`, `arxhome.${BASE}`, 'old-app.vercel.app', BASE]) {
      for (const p of ['/support', '/support/x', '/api/support/enter', '/api/support/plans', '/api/support/profile']) {
        expect([host, p, (await mw(host, p, p.startsWith('/api/') ? 'POST' : 'GET', { cookie: SESSION })).status]).toEqual([host, p, 404])
      }
    }
    for (const p of ['/api/support/handoff', '/api/support/exit', '/api/support/upgrade']) expect([p, (await mw(`acme.${BASE}`, p, 'POST')).status]).toEqual([p, 200])
    // hq itself is unchanged
    expect((await mw(HQ, '/support', 'GET', { cookie: SESSION })).status).toBe(200)
  })

  test('a view-only session on the company host can still be replaced by a hand-off (POST is not a company write)', async () => {
    const c = await sessionCookie()
    expect((await mw(`acme.${BASE}`, '/api/support/handoff', 'POST', { cookie: `${SUPPORT_COOKIE}=${c}` })).status).toBe(200)
    expect((await mw(`acme.${BASE}`, '/api/ops/jobs', 'POST', { cookie: `${SUPPORT_COOKIE}=${c}` })).status).toBe(403)
  })
})

describe('the platform identity (resolveAuth on hq)', () => {
  test('the platform user is itself on hq, and nobody on any other address', async () => {
    req(HQ, { authorization: 'Bearer hq-token' })
    expect((await getRealAuthContext())?.profile.org_id).toBe(PLATFORM)
    expect((await getPlatformStaffContext())?.authUser.id).toBe('hq-staff')
    for (const host of [`acme.${BASE}`, `arxhome.${BASE}`, 'old-app.vercel.app']) {
      req(host, { authorization: 'Bearer hq-token' })
      expect(await getRealAuthContext()).toBeNull()
      await expect(requireAuthApi()).rejects.toThrow('Unauthorized')
    }
  })

  test("Nathan's company login is refused on hq and keeps working on its own address", async () => {
    req(HQ, { authorization: 'Bearer staff-token' })
    expect(await getRealAuthContext()).toBeNull()
    expect(await getPlatformStaffContext()).toBeNull()
    req(`arxhome.${BASE}`, { authorization: 'Bearer staff-token' })
    expect((await getRealAuthContext())?.profile.org_id).toBe(ARX)
  })

  test('a support cookie never makes anyone anything on hq', async () => {
    req(HQ, {})
    cookieList = [{ name: SUPPORT_COOKIE, value: await sessionCookie() }]
    await expect(requireAuthApi()).rejects.toThrow('Unauthorized')
  })
})

describe('entering a company from hq', () => {
  const enterReq = (body: unknown, headers: Record<string, string> = {}) =>
    new Request(`https://${HQ}/api/support/enter`, { method: 'POST', headers: { 'content-type': 'application/json', host: HQ, ...headers }, body: JSON.stringify(body) })
  const handoffForm = (host: string, token: string, origin: string | null) => {
    const form = new FormData()
    form.set('t', token)
    return new Request(`https://${host}/api/support/handoff`, { method: 'POST', body: form, headers: { host, ...(origin ? { origin } : {}) } })
  }

  async function enterFromHq(): Promise<{ action: string; token: string }> {
    req(HQ, { authorization: 'Bearer hq-token' })
    const res = await enterPost(enterReq({ orgId: ACME }))
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toBeNull()
    const j = (await res.json()) as { handoff?: { action: string; token: string }; redirect?: string }
    expect(j.redirect).toBeUndefined()
    return j.handoff!
  }

  test('enter answers a POST hand-off for the company address: the token is in no URL and is no session', async () => {
    const h = await enterFromHq()
    expect(h.action).toBe(`https://acme.${BASE}/api/support/handoff`)
    expect(h.action).not.toContain('?')
    expect(await verifySupportToken(h.token, 'session')).toBeNull()
    expect(await verifySupportToken(h.token, 'handoff')).toMatchObject({ o: ACME, s: 'hq-staff', l: 'view' })
  })

  test('the hand-off POST: only from the platform address, only on that company, only once', async () => {
    const { token } = await enterFromHq()
    req(`acme.${BASE}`)
    for (const origin of [null, `https://acme.${BASE}`, `https://arxhome.${BASE}`, 'https://evil.test', `http://${HQ}`, 'null']) {
      const res = await handoffPost(handoffForm(`acme.${BASE}`, token, origin))
      expect([origin, res.status]).toEqual([origin, 404])
      expect(res.headers.get('set-cookie')).toBeNull()
    }
    // another company's address
    req(`arxhome.${BASE}`)
    expect((await handoffPost(handoffForm(`arxhome.${BASE}`, token, `https://${HQ}`))).status).toBe(404)
    // the right one
    req(`acme.${BASE}`)
    const landed = await handoffPost(handoffForm(`acme.${BASE}`, token, `https://${HQ}`))
    expect(landed.status).toBe(303)
    expect(landed.headers.get('location')).toBe(`https://acme.${BASE}/today`)
    const set = landed.headers.get('set-cookie') ?? ''
    expect(set).toMatch(/arx_support=/)
    expect(set).not.toMatch(/Domain=/i)
    expect(landed.headers.get('referrer-policy')).toBe('no-referrer')
    const value = decodeURIComponent(/arx_support=([^;]+)/.exec(set)![1])
    expect(await verifySupportToken(value, 'session')).toMatchObject({ o: ACME, a: 'owner-acme', l: 'view' })
    // replay
    const again = await handoffPost(handoffForm(`acme.${BASE}`, token, `https://${HQ}`))
    expect(again.status).toBe(404)
    expect(logRows().filter((r) => r.handoff_id)).toHaveLength(1)
  })

  test('the session that lands works as before: acting-as, view-only', async () => {
    const { token } = await enterFromHq()
    req(`acme.${BASE}`)
    const set = (await handoffPost(handoffForm(`acme.${BASE}`, token, `https://${HQ}`))).headers.get('set-cookie')!
    cookieList = [{ name: SUPPORT_COOKIE, value: decodeURIComponent(/arx_support=([^;]+)/.exec(set)![1]) }]
    req(`acme.${BASE}`, { 'x-support-request': 'GET /api/x' })
    const ctx = await requireAuthApi()
    expect(ctx.profile.id).toBe('owner-acme')
    expect(ctx.support).toMatchObject({ staffUserId: 'hq-staff', orgId: ACME, level: 'view' })
    req(`acme.${BASE}`, { 'x-support-request': 'POST /api/ops/jobs' })
    await expect(requireAuthApi()).rejects.toThrow('Support view mode')
  })

  test('the GET link still works during the overlap and is gone with SUPPORT_HQ_ONLY=1', async () => {
    const mk = async () => signSupportToken({ k: 'handoff', s: 'hq-staff', o: ACME, a: 'owner-acme', l: 'view', exp: Date.now() + 30_000, n: crypto.randomUUID() })
    req(`acme.${BASE}`)
    const t1 = (await mk())!
    expect((await handoffGet(new Request(`https://acme.${BASE}/api/support/handoff?t=${encodeURIComponent(t1)}`, { headers: { host: `acme.${BASE}` } }))).status).toBe(303)
    process.env.SUPPORT_HQ_ONLY = '1'
    const t2 = (await mk())!
    expect((await handoffGet(new Request(`https://acme.${BASE}/api/support/handoff?t=${encodeURIComponent(t2)}`, { headers: { host: `acme.${BASE}` } }))).status).toBe(404)
  })

  test('with the platform address off, the hand-off POST does not exist', async () => {
    const { token } = await enterFromHq()
    delete process.env.PLATFORM_ORG_ID
    req(`acme.${BASE}`)
    expect((await handoffPost(handoffForm(`acme.${BASE}`, token, `https://${HQ}`))).status).toBe(404)
  })

  test('the platform org itself can never be entered, even with a grant or always-on row naming it', async () => {
    const orgs = db.tables.orgs as Row[]
    orgs.find((o) => o.id === PLATFORM)!.support_access_always = true
    ;(db.tables.support_access_grants as Row[]).push({ id: 'g-p', org_id: PLATFORM, granted_by: 'hq-staff', granted_at: new Date(Date.now() - HOUR).toISOString(), expires_at: new Date(Date.now() + 24 * HOUR).toISOString(), ended_at: null })
    req(HQ, { authorization: 'Bearer hq-token' })
    const res = await enterPost(enterReq({ orgId: PLATFORM }))
    expect(res.status).toBe(404)
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(await enterSupportSession(db.client as never, { staffUserId: 'hq-staff', orgId: PLATFORM, actingAsUserId: 'hq-staff' })).toMatchObject({ ok: false, status: 404 })
    expect((await listSupportCompanies(db.client as never)).map((c) => c.orgId)).not.toContain(PLATFORM)
    expect(await checkSupportSession(db.client as never, { k: 'session', s: 'hq-staff', o: PLATFORM, a: 'hq-staff', l: 'full', exp: Date.now() + HOUR })).toEqual({ status: 'denied', reason: 'no_access' })
    expect(logRows()).toHaveLength(0)
  })

  test('exit: back to the platform screen (env-built) only once /support lives only on hq; overlap and off = home, as before', async () => {
    const post = () => new Request(`https://acme.${BASE}/api/support/exit`, { method: 'POST', headers: { host: `acme.${BASE}` } })
    cookieList = [{ name: SUPPORT_COOKIE, value: await sessionCookie() }]
    req(`acme.${BASE}`)
    // overlap: PLATFORM_ORG_ID set, SUPPORT_HQ_ONLY unset (staff may have entered from a company address)
    expect(await (await exitPost(post())).json()).toEqual({ ok: true, redirect: '/' })
    process.env.SUPPORT_HQ_ONLY = '1'
    expect(await (await exitPost(post())).json()).toEqual({ ok: true, redirect: `https://${HQ}/support` })
    delete process.env.PLATFORM_ORG_ID
    expect(await (await exitPost(post())).json()).toEqual({ ok: true, redirect: '/' })
  })
})

describe('CSRF: every staff write route refuses a write from another address (same-site companies included)', () => {
  const STAFF_ROUTES = ['enter', 'plans', 'profile']
  const WRITE = /export async function (POST|PUT|PATCH|DELETE)\(request: Request\)/g

  test('source: every write handler in the staff routes passes the request to requirePlatformStaffApi', () => {
    for (const r of STAFF_ROUTES) {
      const src = fs.readFileSync(join(ROOT, `app/api/support/${r}/route.ts`), 'utf8')
      const writes = Array.from(src.matchAll(WRITE))
      expect([r, writes.length > 0]).toEqual([r, true])
      for (const w of writes) {
        const body = src.slice(w.index!, src.indexOf('\n}\n', w.index!))
        expect([r, w[1], /requirePlatformStaffApi\(request\)/.test(body)]).toEqual([r, w[1], true])
      }
    }
    // the staff route list is complete: nothing else under app/api/support uses the staff door
    const all = fs.readdirSync(join(ROOT, 'app/api/support')).filter((d) => /requirePlatformStaffApi/.test(fs.readFileSync(join(ROOT, `app/api/support/${d}/route.ts`), 'utf8')))
    expect(all.sort()).toEqual(STAFF_ROUTES)
  })

  test('runtime: a signed-in staff member on hq gets 403 for a write posted from a company address or another site', async () => {
    const bodies: Record<string, (h: Record<string, string>) => Promise<Response>> = {
      enter: (h) => enterPost(new Request(`https://${HQ}/api/support/enter`, { method: 'POST', headers: { host: HQ, 'content-type': 'application/json', ...h }, body: JSON.stringify({ orgId: ACME }) })),
      plans: (h) => plansPatch(new Request(`https://${HQ}/api/support/plans`, { method: 'PATCH', headers: { host: HQ, 'content-type': 'application/json', ...h }, body: JSON.stringify({ orgId: ACME, feature: 'texting', entitled: true }) })),
      profile: (h) => profilePost(new Request(`https://${HQ}/api/support/profile`, { method: 'POST', headers: { host: HQ, 'content-type': 'application/json', ...h }, body: JSON.stringify({ orgId: ACME, profile: 'roofing', fingerprint: 'x' }) })),
    }
    req(HQ, { authorization: 'Bearer hq-token' })
    for (const [name, call] of Object.entries(bodies)) {
      for (const h of <Array<Record<string, string>>>[
        { origin: `https://acme.${BASE}`, 'sec-fetch-site': 'same-site' },
        { origin: `https://acme.${BASE}` },
        { origin: 'https://evil.test', 'sec-fetch-site': 'cross-site' },
      ]) {
        expect([name, h.origin, (await call(h)).status]).toEqual([name, h.origin, 403])
      }
    }
    expect(logRows()).toHaveLength(0)
    // not vacuous: the same write from hq itself goes through
    expect((await bodies.enter({ origin: `https://${HQ}`, 'sec-fetch-site': 'same-origin' })).status).toBe(200)
  })
})

describe('sign-out on hq', () => {
  test("hq's 404 page is readable and offers Back to Support and Sign out (44px); company 404s unchanged", async () => {
    const res = await mw(HQ, '/today', 'GET', { cookie: SESSION })
    expect(res.status).toBe(404)
    const html = await res.text()
    expect(html).toContain('href="/api/auth/logout"')
    expect(html).toContain('>Sign out<')
    expect(html).toContain('href="/support"')
    expect(html).toMatch(/background:#fff;color:#1a1917/)
    expect((html.match(/min-height:44px/g) ?? []).length).toBe(2)
    const company = await (await mw(`nope.${BASE}`, '/today')).text()
    expect(company).not.toContain('Sign out')
    expect(company).toContain('This address is not in use')
  })

  test('/support on hq shows a Sign out button; on a company address it does not', async () => {
    req(HQ, { authorization: 'Bearer hq-token' })
    const hq = renderToStaticMarkup(await SupportPage())
    expect(hq).toMatch(/href="\/api\/auth\/logout"[^>]*min-h-\[44px\][^>]*text-\[#2c2c2a\][^>]*>Sign out</)
    process.env.SUPPORT_HQ_ONLY = ''
    req('old-app.vercel.app', { authorization: 'Bearer staff-token' })
    const legacy = renderToStaticMarkup(await SupportPage())
    expect(legacy).toContain('Support')
    expect(legacy).not.toContain('Sign out')
  })
})

describe('the platform org check (PLATFORM_ORG_ID must name a clean platform org)', () => {
  test('clean → no problems, nothing logged; off → nothing checked', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(await platformOrgProblems(db.client as never)).toEqual([])
    expect(err).not.toHaveBeenCalled()
    delete process.env.PLATFORM_ORG_ID
    expect(await platformOrgProblems(db.client as never)).toEqual([])
  })

  test('a web address, the original company, a non-staff user or a missing org are each logged loudly', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    const p = (db.tables.orgs as Row[]).find((o) => o.id === PLATFORM)!
    p.subdomain = 'platform'
    p.original_brand = true
    ;(db.tables.users as Row[]).push({ id: 'intruder', org_id: PLATFORM, role: 'admin', active: true })
    expect(await platformOrgProblems(db.client as never)).toEqual(['has_subdomain', 'original_brand', 'non_staff_users'])
    expect(String(err.mock.calls.at(-1)?.[0])).toMatch(/PLATFORM_ORG_ID IS MISCONFIGURED/)
    process.env.PLATFORM_ORG_ID = ARX
    expect(await platformOrgProblems(db.client as never)).toEqual(expect.arrayContaining(['has_subdomain']))
    process.env.PLATFORM_ORG_ID = 'no-such-org'
    expect(await platformOrgProblems(db.client as never)).toEqual(['not_found'])
  })
})

describe('the platform org is no company', () => {
  test('crons never run for it', async () => {
    const orgs = await loadCronOrgs(db.client as never)
    expect(orgs.map((o) => o.id).sort()).toEqual([ACME, ARX].sort())
    delete process.env.PLATFORM_ORG_ID
    expect((await loadCronOrgs(db.client as never)).map((o) => o.id)).toContain(PLATFORM)
  })

  test('plans: not listed, cannot be changed; profile: no such company', async () => {
    expect((await listPlanCompanies(db.client as never)).map((c) => c.orgId)).not.toContain(PLATFORM)
    expect(await setPlanEntitlement(db.client as never, { orgId: PLATFORM, staffUserId: 'hq-staff', feature: 'texting', entitled: true })).toEqual({ ok: false, status: 404, error: 'No such company' })
    expect(await previewCompanyProfile(db.client as never, PLATFORM, 'roofing', false)).toMatchObject({ ok: false, status: 404 })
  })
})
