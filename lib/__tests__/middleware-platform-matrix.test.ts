/** @jest-environment node */
/**
 * Middleware matrix: host × path × method × signed-in, with the platform flags (PLATFORM_ORG_ID, SUPPORT_HQ_ONLY) UNSET.
 * The snapshot was recorded on main BEFORE the platform-host change (hq.<base> on its own address): with both flags unset the
 * middleware must answer byte-for-byte as it did then. The flags-on cases live in platform-host.test.ts.
 */
import { NextRequest } from 'next/server'

import { __resetCompanyHostCacheForTests } from '@/lib/company-host'
import { SUPPORT_COOKIE, signSupportToken } from '@/lib/support/token'
import { middleware } from '@/middleware'

const ACME = 'org-acme'
const BASE = 'crm.test'
const HOSTS = [`hq.${BASE}`, `acme.${BASE}`, 'old-app.vercel.app', BASE, `nope.${BASE}`]
const PATHS = [
  '/',
  '/login',
  '/today',
  '/support',
  '/support/x',
  '/reset-password',
  '/api/support/enter',
  '/api/support/plans',
  '/api/support/profile',
  '/api/support/handoff',
  '/api/support/exit',
  '/api/support/upgrade',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/refresh',
  '/api/auth/forgot-password',
  '/api/ops/jobs',
  '/manifest.json',
]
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
  __resetCompanyHostCacheForTests()
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string, init: { body: string }) => {
    const sub = JSON.parse(init.body).p_subdomain as string
    if (String(url).endsWith('/company_subdomain_for_alias')) return { ok: true, status: 200, json: async () => null }
    return { ok: true, status: 200, json: async () => ({ acme: ACME } as Record<string, string>)[sub] ?? null }
  })
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  jest.restoreAllMocks()
})

async function matrix(extra: { cookie?: string; headers?: Record<string, string> } = {}): Promise<string[]> {
  const out: string[] = []
  for (const host of HOSTS) {
    for (const path of PATHS) {
      for (const method of path.startsWith('/api/') ? ['GET', 'POST'] : ['GET']) {
        for (const signedIn of [false, true]) {
          __resetCompanyHostCacheForTests()
          const cookie = [signedIn ? SESSION : null, extra.cookie ?? null].filter(Boolean).join('; ')
          const res = await middleware(new NextRequest(`https://${host}${path}`, { method, headers: { host, ...(extra.headers ?? {}), ...(cookie ? { cookie } : {}) } }))
          const loc = res.headers.get('location')
          out.push(`${host} ${method} ${path} ${signedIn ? 'in' : 'out'} → ${res.status}${loc ? ` ${loc}` : ''}`)
        }
      }
    }
  }
  return out
}

test('routing on (APP_BASE_DOMAIN set), platform flags unset: same answers as before the platform host existed', async () => {
  process.env.APP_BASE_DOMAIN = BASE
  expect(await matrix()).toMatchSnapshot()
})

test('routing off (APP_BASE_DOMAIN unset), platform flags unset: same answers as before', async () => {
  expect(await matrix()).toMatchSnapshot()
})

test('SUPPORT_HQ_ONLY alone (no PLATFORM_ORG_ID) changes nothing', async () => {
  process.env.APP_BASE_DOMAIN = BASE
  const before = await matrix()
  process.env.SUPPORT_HQ_ONLY = '1'
  expect(await matrix()).toEqual(before)
})

/** A support cookie with a FIXED payload (same signature on every run: the key derives from the test service key). */
async function supportCookie(l: 'view' | 'full'): Promise<string> {
  const v = await signSupportToken({ k: 'session', s: 'staff-1', o: ACME, a: 'owner-acme', l, exp: 4102444800000 })
  return `${SUPPORT_COOKIE}=${v}`
}

test('with a support cookie (view and full), routing on and off, platform flags unset: same answers as before', async () => {
  const out: string[] = []
  for (const base of [BASE, null]) {
    if (base) process.env.APP_BASE_DOMAIN = base
    else delete process.env.APP_BASE_DOMAIN
    for (const l of ['view', 'full'] as const) out.push(`# base=${base ?? 'off'} support=${l}`, ...(await matrix({ cookie: await supportCookie(l) })))
  }
  expect(out).toMatchSnapshot()
})

test('DEPLOYMENT_ORG_ID set (routing on and off), platform flags unset: same answers as before', async () => {
  process.env.DEPLOYMENT_ORG_ID = ACME
  const out: string[] = []
  for (const base of [BASE, null]) {
    if (base) process.env.APP_BASE_DOMAIN = base
    else delete process.env.APP_BASE_DOMAIN
    out.push(`# base=${base ?? 'off'}`, ...(await matrix()))
  }
  expect(out).toMatchSnapshot()
})

test('X-Company-Code (a company, hq, unknown, malformed), platform flags unset: same answers as before', async () => {
  process.env.APP_BASE_DOMAIN = BASE
  const out: string[] = []
  for (const code of ['acme', 'hq', 'nope', 'Not A Code']) out.push(`# code=${code}`, ...(await matrix({ headers: { 'x-company-code': code } })))
  expect(out).toMatchSnapshot()
})
