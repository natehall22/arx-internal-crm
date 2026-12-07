/** @jest-environment node */
/**
 * Platform sign-in (hq.<APP_BASE_DOMAIN>, env PLATFORM_ORG_ID): only the platform account signs in there, it signs in nowhere
 * else, a sign-in there lands only on /support (no open redirect), and the sign-in page shows the product, not a company.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { NextRequest } from 'next/server'

const signOut = jest.fn(async () => ({ error: null }))
let profileOrg: string | null = null
let hostHeader = ''

jest.mock('next/headers', () => ({
  headers: () => ({ get: (k: string) => (k.toLowerCase() === 'host' ? hostHeader : null) }),
  cookies: () => ({ getAll: () => [], get: () => undefined }),
}))
jest.mock('next/navigation', () => ({ notFound: jest.fn(() => { throw new Error('NOT_FOUND') }), redirect: jest.fn() }))
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      signInWithPassword: async () => ({
        data: { session: { access_token: 'at', refresh_token: 'rt', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user: { id: 'u-1' } } },
        error: null,
      }),
      signOut,
    },
  }),
}))
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { org_id: profileOrg, active: true }, error: null }) }) }) }),
  }),
}))
jest.mock('@/lib/login-refusal-timing', () => ({ waitForFailureTarget: async () => undefined }))

import { POST as loginPost } from '@/app/api/auth/login/route'
import LoginPage from '@/app/login/page'
import { __resetCompanyHostCacheForTests } from '@/lib/company-host'
import { PRODUCT_NAME } from '@/lib/product'

const PLATFORM = '11111111-2222-4333-8444-555555555555'
const BASE = 'crm.test'
const HQ = `hq.${BASE}`
const ORGS: Record<string, string> = { acme: 'org-acme', arxhome: 'org-arx' }
const ENV = ['APP_BASE_DOMAIN', 'DEPLOYMENT_ORG_ID', 'PLATFORM_ORG_ID', 'SUPPORT_HQ_ONLY'] as const
const saved: Record<string, string | undefined> = {}

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service'
})
beforeEach(() => {
  for (const k of ENV) {
    saved[k] = process.env[k]
    delete process.env[k]
  }
  process.env.APP_BASE_DOMAIN = BASE
  process.env.PLATFORM_ORG_ID = PLATFORM
  __resetCompanyHostCacheForTests()
  signOut.mockClear()
  ;(global as unknown as { fetch: unknown }).fetch = jest.fn(async (_u: string, init: { body: string }) => ({ ok: true, status: 200, json: async () => ORGS[JSON.parse(init.body).p_subdomain] ?? null }))
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  jest.restoreAllMocks()
})

function login(host: string, next?: string) {
  const form = new FormData()
  form.set('email', 'x@example.test')
  form.set('password', 'pw')
  if (next !== undefined) form.set('next', next)
  return loginPost(new NextRequest(`https://${host}/api/auth/login`, { method: 'POST', body: form, headers: { host } }))
}
const loc = (r: Response) => new URL(r.headers.get('location')!)

describe('sign-in route', () => {
  test('hq: the platform account signs in and lands on /support', async () => {
    profileOrg = PLATFORM
    const r = await login(HQ, '/support')
    expect(r.status).toBe(303)
    expect(loc(r).href).toBe(`https://${HQ}/support`)
    expect(r.headers.get('set-cookie')).toMatch(/sb-proj-auth-token/)
    expect(r.headers.get('set-cookie')).not.toMatch(/Domain=/i)
    expect(signOut).not.toHaveBeenCalled()
  })

  test('hq: a company account (Nathan’s ARX login included) is refused with the generic error and signed out again', async () => {
    for (const org of ['org-arx', 'org-acme', null]) {
      profileOrg = org
      const r = await login(HQ, '/support')
      expect(loc(r).pathname).toBe('/login')
      expect(loc(r).searchParams.get('error')).toBe('Invalid login credentials')
      expect(r.headers.get('set-cookie') ?? '').not.toMatch(/sb-proj-auth-token=[^;]/)
    }
    expect(signOut).toHaveBeenCalledTimes(3)
  })

  test('the platform account signs in nowhere else (company, legacy and bare addresses)', async () => {
    profileOrg = PLATFORM
    for (const host of [`acme.${BASE}`, `arxhome.${BASE}`, 'old-app.vercel.app', BASE]) {
      const r = await login(host, '/today')
      expect([host, loc(r).pathname, loc(r).searchParams.get('error')]).toEqual([host, '/login', 'Invalid login credentials'])
    }
  })

  test('hq: no open redirect and no landing outside /support', async () => {
    profileOrg = PLATFORM
    for (const next of ['//evil.test', '/\\evil.test', 'https://evil.test', '/today', '/api/support/enter', '/support//evil.test', '', undefined]) {
      const r = await login(HQ, next)
      expect([next, loc(r).host, loc(r).pathname]).toEqual([next, HQ, '/support'])
    }
  })

  test('company addresses are unchanged: own account signs in to the page it asked for', async () => {
    profileOrg = 'org-acme'
    const r = await login(`acme.${BASE}`, '/today')
    expect(loc(r).href).toBe(`https://acme.${BASE}/today`)
  })
})

describe('sign-in page on hq', () => {
  const render = async (host: string, searchParams: Record<string, string> = {}) => {
    hostHeader = host
    return renderToStaticMarkup(await LoginPage({ searchParams }))
  }

  test('shows the product and "Platform staff only", no company, no password-reset form (not served on hq), lands on /support', async () => {
    const html = await render(HQ)
    expect(html).toContain(PRODUCT_NAME)
    expect(html).toContain('Platform staff only.')
    expect(html).not.toMatch(/ARX Roofing/)
    expect(html).not.toMatch(/forgot/i)
    expect(html).toContain('name="next" value="/support"')
    expect(html).toContain('action="/api/auth/login"')
  })

  test('readable: the platform name and subtitle use the shell’s light-on-dark text, never a faint grey', async () => {
    const html = await render(HQ)
    expect(html).toMatch(new RegExp(`text-\\[#E2BF73\\][^>]*>${PRODUCT_NAME}<`))
    expect(html).toMatch(/text-\[#A49C8C\][^>]*>Platform staff only\.</)
    expect(html).toMatch(/text-\[#F6F1E7\][^>]*>Sign in</)
  })

  test('a company address keeps its own page (password reset included)', async () => {
    const html = await render(`acme.${BASE}`)
    expect(html).not.toContain('Platform staff only.')
    expect(html).toContain('name="next" value="/today"')
  })
})
