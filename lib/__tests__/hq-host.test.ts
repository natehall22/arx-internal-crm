/** @jest-environment node */
/**
 * HQ is its own fenced address, off by default, and switching it on changes nothing on any company's address: every answer
 * middleware gives ARX's and Precision's addresses (and the bare and old ones) is compared with HQ off and on.
 */
import { NextRequest } from 'next/server'

import { __resetCompanyHostCacheForTests, normalizeSubdomain, resolveCompanyFence } from '@/lib/company-host'
import { hqOn, hqPeople, isHqHost } from '@/lib/hq/host'
import { getSessionCookieName } from '@/lib/supabase/session-refresh'
import { middleware } from '@/middleware'

const BASE = 'crm-product.test'
const PERSON = '11111111-1111-4111-8111-111111111111'
const COMPANIES: Record<string, string> = { arxhome: 'org-arx', precision: 'org-precision' }
const env = process.env
let refreshed: number

beforeEach(() => {
  process.env = { ...env, APP_BASE_DOMAIN: BASE, DEPLOYMENT_ORG_ID: '', HQ_PEOPLE: '', NEXT_PUBLIC_SUPABASE_URL: 'https://proj.supabase.co', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' }
  __resetCompanyHostCacheForTests()
  refreshed = 0
  global.fetch = jest.fn(async (url: string, init: { body: string }) => {
    if (String(url).includes('/auth/v1/token')) {
      refreshed += 1
      return { ok: true, status: 200, json: async () => ({ access_token: 'new-access', refresh_token: 'new-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600 }) }
    }
    const alias = String(url).endsWith('company_subdomain_for_alias')
    return { ok: true, status: 200, json: async () => (alias ? null : COMPANIES[JSON.parse(init.body).p_subdomain] ?? null) }
  }) as unknown as typeof fetch
})
afterEach(() => { process.env = env })

const cookieFor = (expiresIn: number) => `${getSessionCookieName()}=${encodeURIComponent(JSON.stringify({ access_token: 'old-access', refresh_token: 'old-refresh', expires_at: Math.floor(Date.now() / 1000) + expiresIn }))}`

async function ask(host: string, path: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  const res = await middleware(new NextRequest(`https://${host}${path}`, { method: init.method ?? 'GET', headers: { host, ...init.headers } }))
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: await res.text() }
}

const PATHS = ['/', '/login', '/trial', '/today', '/today?a=1', '/ops/jobs/1', '/support', '/hq', '/hq/login', '/hq/people', '/api/hq/login', '/api/today', '/api/support/enter', '/q/abc', '/portal', '/manifest.webmanifest', '/brand/capitol/arx-capitol-favicon.svg', '/nothing-here']

describe('every other address is untouched', () => {
  const hosts = [`arxhome.${BASE}`, `precision.${BASE}`, BASE, `www.${BASE}`, 'old-app.example', `unknown.${BASE}`, `a.hq.${BASE}`, `hq.${BASE}.evil.test`]
  it.each(hosts)('%s answers the same with HQ off and on', async (host) => {
    for (const path of PATHS) {
      const asks: Array<{ method?: string; headers?: Record<string, string> }> = [{}, { headers: { cookie: cookieFor(3000) } }, { headers: { cookie: cookieFor(60) } }, { method: 'POST', headers: { cookie: cookieFor(3000), 'sec-fetch-site': 'same-site' } }]
      for (const init of asks) {
        process.env.HQ_PEOPLE = ''
        const off = await ask(host, path, init)
        process.env.HQ_PEOPLE = PERSON
        const on = await ask(host, path, init)
        const steady = (r: typeof off) => JSON.stringify(r).replace(/expires_at(%22|")(%3A|:)\d+/g, 'expires_at')
        expect([host, path, steady(on)]).toEqual([host, path, steady(off)])
      }
    }
  })
  it('an HQ path there is a page that does not exist, HQ on or off', async () => {
    for (const people of ['', PERSON]) {
      process.env.HQ_PEOPLE = people
      for (const host of [`arxhome.${BASE}`, `precision.${BASE}`, 'old-app.example']) {
        for (const path of ['/hq', '/hq/login', '/hq/customers/1']) {
          expect((await ask(host, path, { headers: { cookie: cookieFor(3000) } })).headers['x-middleware-rewrite']).toBe(`https://${host}/not-a-page`)
          expect((await ask(host, path)).headers.location).toContain(`https://${host}/login`)
        }
        expect((await ask(host, '/api/hq/login', { method: 'POST' })).headers['x-middleware-rewrite']).toBe(`https://${host}/api/not-a-route`)
        expect((await ask(host, '/hqx', { headers: { cookie: cookieFor(3000) } })).headers['x-middleware-rewrite']).toBeUndefined()
      }
    }
  })
  it('the two companies still open: signed out goes to their own sign-in, signed in goes through', async () => {
    process.env.HQ_PEOPLE = PERSON
    for (const host of [`arxhome.${BASE}`, `precision.${BASE}`]) {
      expect((await ask(host, '/today')).headers.location).toBe(`https://${host}/login`)
      expect((await ask(host, '/today', { headers: { cookie: cookieFor(3000) } })).status).toBe(200)
    }
  })
})

describe('the HQ address', () => {
  it('off by default: like any address nobody uses', async () => {
    expect(hqOn()).toBe(false)
    for (const path of PATHS) expect((await ask(`hq.${BASE}`, path)).status).toBe(404)
    expect((await ask(`hq.${BASE}`, '/today')).body).toBe((await ask(`unknown.${BASE}`, '/today')).body)
    expect((await ask(`hq.${BASE}`, '/')).body).toContain('This address is not in use')
  })
  it('on: only HQ answers there; every company page, API, sign-in and customer link is not found', async () => {
    process.env.HQ_PEOPLE = PERSON
    const open = PATHS.filter((p) => p.startsWith('/hq') || p.startsWith('/api/hq/') || p.startsWith('/brand/'))
    for (const path of PATHS) {
      const status = (await ask(`HQ.${BASE}:443`, path, { headers: { cookie: cookieFor(3000) } })).status
      expect([path, status]).toEqual([path, path === '/' ? 307 : open.includes(path) ? 200 : 404])
    }
    for (const path of ['/hqx', '/api/hqx', '/api/auth/login', '/api/auth/mfa', '/dev-harness/hq', '/api/me/effective-permissions']) expect([path, (await ask(`hq.${BASE}`, path)).status]).toEqual([path, 404])
  })
  it('signed out: every HQ page goes to its own sign-in, never a company one', async () => {
    process.env.HQ_PEOPLE = PERSON
    for (const path of ['/hq', '/hq/people?x=1', '/hq/two-step', '/hq/customers/1']) expect((await ask(`hq.${BASE}`, path)).headers.location).toBe(`https://hq.${BASE}/hq/login`)
    expect((await ask(`hq.${BASE}`, '/hq/login')).status).toBe(200)
  })
  it('refuses a write sent from a company address, sign-in included', async () => {
    process.env.HQ_PEOPLE = PERSON
    for (const headers of [{ 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' }, { origin: `https://arxhome.${BASE}` }] as Array<Record<string, string>>) {
      expect((await ask(`hq.${BASE}`, '/api/hq/login', { method: 'POST', headers })).status).toBe(403)
    }
    expect((await ask(`hq.${BASE}`, '/api/hq/login', { method: 'POST', headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(200)
  })
  it('renews a session about to end, for this same request, on this address only', async () => {
    process.env.HQ_PEOPLE = PERSON
    const r = await ask(`hq.${BASE}`, '/hq', { headers: { cookie: cookieFor(60), 'x-company-resolved': 'forged' } })
    expect(refreshed).toBe(1)
    expect(r.headers['set-cookie']).toContain('new-access')
    expect(r.headers['set-cookie']).not.toMatch(/domain=/i)
    expect(r.headers['x-middleware-request-cookie']).toContain('new-access')
    expect(r.headers['x-middleware-request-x-company-resolved']).toBeUndefined()
  })
  it('a copy pinned to one company, or no product address, has no HQ', () => {
    process.env.HQ_PEOPLE = PERSON
    expect(isHqHost(`hq.${BASE}`)).toBe(true)
    process.env.DEPLOYMENT_ORG_ID = 'org-arx'
    expect(isHqHost(`hq.${BASE}`)).toBe(false)
    process.env.DEPLOYMENT_ORG_ID = ''
    process.env.APP_BASE_DOMAIN = ''
    expect(isHqHost(`hq.${BASE}`)).toBe(false)
  })
  it('only real sign-in ids count as people', () => {
    process.env.HQ_PEOPLE = ` ${PERSON.toUpperCase()} , nathan@example.com,*, `
    expect(hqPeople()).toEqual([PERSON])
  })
  it('is no company: the name is reserved, and company sign-in is closed there whether HQ is on or off', async () => {
    expect(normalizeSubdomain('hq')).toBeNull()
    // The name first set aside for this: still nobody's, HQ on or off.
    expect(normalizeSubdomain('arx')).toBeNull()
    process.env.HQ_PEOPLE = PERSON
    expect((await ask(`arx.${BASE}`, '/')).body).toContain('This address is not in use')
    for (const people of ['', PERSON]) {
      process.env.HQ_PEOPLE = people
      expect(await resolveCompanyFence({ host: `hq.${BASE}` })).toEqual({ kind: 'closed', reason: 'unknown_company' })
      expect(await resolveCompanyFence({ host: `arxhome.${BASE}`, companyCode: 'hq' })).toEqual({ kind: 'closed', reason: 'unknown_company' })
    }
  })
})
