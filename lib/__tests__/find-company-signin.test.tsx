/** @jest-environment node */
/**
 * Sign in at the bare product address: "Your company's web address" → that company's own sign-in page. The answer to a form
 * anyone can post may only ever be our own /login or `https://<a real company>.<APP_BASE_DOMAIN>/login`.
 */
import { NextRequest } from 'next/server'
import { renderToStaticMarkup } from 'react-dom/server'

const requestHeaders = new Map<string, string>()
const requestCookies = new Map<string, string>()
jest.mock('next/headers', () => ({
  headers: () => ({ get: (k: string) => requestHeaders.get(k) ?? null }),
  cookies: () => ({ get: (k: string) => (requestCookies.has(k) ? { name: k, value: requestCookies.get(k) } : undefined) }),
}))
jest.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NOT_FOUND') },
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'org-acme', name: 'Acme Lawn', email: null, logo_url: null, settings: {} }, error: null }) }) }) }),
  }),
}))

import { GET, POST } from '@/app/api/auth/find-company/route'
import LoginPage from '@/app/login/page'
import ResetPasswordPage from '@/app/reset-password/page'
import { __resetCompanyHostCacheForTests, subdomainsFromTyped } from '@/lib/company-host'
import { resetPublicEstimateRateLimitForTests } from '@/lib/public-estimate-rate-limit'

const BASE = 'crm-product.test'
const env = process.env
let failing: 'none' | 'company' | 'alias'
let fetchMock: jest.Mock
let extra: Record<string, string>

beforeEach(() => {
  process.env = { ...env, APP_BASE_DOMAIN: BASE, DEPLOYMENT_ORG_ID: '', NEXT_PUBLIC_SUPABASE_URL: 'https://proj.supabase.co', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' }
  requestHeaders.clear()
  requestCookies.clear()
  __resetCompanyHostCacheForTests()
  resetPublicEstimateRateLimitForTests()
  failing = 'none'
  extra = {}
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  fetchMock = jest.fn(async (url: string, init: { body: string }) => {
    const alias = url.endsWith('company_subdomain_for_alias')
    if (failing === (alias ? 'alias' : 'company')) return { ok: false, status: 500, json: async () => ({}) }
    const sub = JSON.parse(init.body).p_subdomain as string
    if (!alias && extra[sub]) return { ok: true, status: 200, json: async () => extra[sub] }
    // "oldname" is what acme was called before a rename.
    return { ok: true, status: 200, json: async () => (alias ? (sub === 'oldname' ? 'acme' : null) : sub === 'acme' ? 'org-acme' : null) }
  })
  global.fetch = fetchMock as unknown as typeof fetch
})
afterEach(() => {
  process.env = env
  jest.restoreAllMocks()
})

async function send(fields: Record<string, string>, { host = BASE, headers = {} }: { host?: string; headers?: Record<string, string> } = {}) {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  return POST(new NextRequest(`https://${host}/api/auth/find-company`, { method: 'POST', body, headers: { host, ...headers } }))
}
const goesTo = async (fields: Record<string, string>, opts?: Parameters<typeof send>[1]) => (await send(fields, opts)).headers.get('location')
/** The answer sent the person back to our own page: the problem and what they typed. */
const backWith = (location: string | null) => {
  expect(location).toMatch(/^\/login(\?|$)/)
  return Object.fromEntries(new URL(location!, 'https://x.test').searchParams)
}

describe('what a person types', () => {
  it.each([
    'acme', ' Acme ', 'ACME.', 'acme.crm-product.test', 'https://acme.crm-product.test/login', 'HTTPS://Acme.CRM-Product.test/login?next=/today#x',
    'http://acme.crm-product.test:443/', 'acme.crm-product.test.', 'www.acme.crm-product.test', 'acme /login', 'acme\u200b', 'a c m e', '//acme.crm-product.test',
  ])('%j is acme', (typed) => expect(subdomainsFromTyped(typed, BASE)[0]).toBe('acme'))

  it.each([
    '', '   ', '.', 'www', 'arx', 'api', 'www.crm-product.test', 'arx.crm-product.test', 'crm-product.test', 'https://crm-product.test/acme',
    'acme.evil.test', 'https://evil.test/acme.crm-product.test', 'https://acme@evil.test', 'sam@acme.test', 'acme.crm-product.test.evil.test', 'evilcrm-product.test',
    'a.b.crm-product.test', 'acme_1', '-acme', 'acmé', '../acme', 'a'.repeat(64), null, undefined, 7, ['acme'],
  ])('%j is no company name', (typed) => expect(subdomainsFromTyped(typed, BASE)).toEqual([]))

  it('a paste longer than any address is not read', () => expect(subdomainsFromTyped(`acme/${'a'.repeat(5000)}`, BASE)).toEqual([]))
  it('nothing while company addresses are off', () => expect(subdomainsFromTyped('acme', null)).toEqual([]))
})

describe('Continue', () => {
  it("goes to the company's own sign-in page", async () => {
    const res = await send({ company: ' https://Acme.crm-product.test/login ' })
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe(`https://acme.${BASE}/login`)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('www. works the same', async () => {
    expect(await goesTo({ company: 'acme' }, { host: `www.${BASE}` })).toBe(`https://acme.${BASE}/login`)
  })

  it('a renamed company: the old name still finds it', async () => {
    expect(await goesTo({ company: 'oldname' })).toBe(`https://acme.${BASE}/login`)
  })

  it('takes the page asked for along, encoded once', async () => {
    expect(await goesTo({ company: 'acme', next: '/admin/pricing?tab=price-book&x=1' })).toBe(`https://acme.${BASE}/login?next=%2Fadmin%2Fpricing%3Ftab%3Dprice-book%26x%3D1`)
  })

  it('unknown: back to the page with what was typed and the page asked for, naming nobody', async () => {
    const location = await goesTo({ company: ' Acmee ', next: '/customers' })
    expect(backWith(location)).toEqual({ problem: 'unknown', company: 'Acmee', next: '/customers' })
    expect(location).not.toContain('Lawn')
  })

  it.each(['www', 'arx', 'api', 'acme.evil.test'])('%s is unknown without asking the database', async (address) => {
    expect(backWith(await goesTo({ company: address })).problem).toBe('unknown')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('nothing typed', async () => {
    expect(backWith(await goesTo({ company: '  ' }))).toEqual({ problem: 'blank' })
    expect(backWith(await goesTo({}))).toEqual({ problem: 'blank' })
  })

  it.each(['company', 'alias'] as const)('a failed %s lookup is "try again", never "not found"', async (which) => {
    failing = which
    expect(backWith(await goesTo({ company: 'acmee' }))).toEqual({ problem: 'unavailable', company: 'acmee' })
  })

  it('a very long paste is cut before it goes back into the address', async () => {
    expect(backWith(await goesTo({ company: 'x'.repeat(9000) })).company).toHaveLength(200)
  })

  it('a body that is not a form is "nothing typed", not a crash', async () => {
    const res = await POST(new NextRequest(`https://${BASE}/api/auth/find-company`, { method: 'POST', body: '{', headers: { host: BASE, 'content-type': 'application/json' } }))
    expect(backWith(res.headers.get('location'))).toEqual({ problem: 'blank' })
  })

  it('opening the address itself goes to sign-in', () => {
    const res = GET()
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/login')
  })

  it('a space inside: joined or with a hyphen, whichever is a company, and nothing else', async () => {
    expect(subdomainsFromTyped(' Green  Lawn Co ', BASE)).toEqual(['greenlawnco', 'green-lawn-co'])
    for (const [name, want] of [['greenlawn', 'greenlawn'], ['green-lawn', 'green-lawn'], ['green', null]] as const) {
      __resetCompanyHostCacheForTests()
      extra = { [name]: 'org-2' }
      const location = await goesTo({ company: 'Green Lawn' })
      if (want) expect(location).toBe(`https://${want}.${BASE}/login`)
      else expect(backWith(location).problem).toBe('unknown')
    }
  })

  it('both are companies: never picks, and answers like a name nobody has', async () => {
    extra = { greenlawn: 'org-2', 'green-lawn': 'org-3' }
    const res = await send({ company: 'Green Lawn' })
    expect(backWith(res.headers.get('location'))).toEqual({ problem: 'unknown', company: 'Green Lawn' })
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(await goesTo({ company: 'green-lawn' })).toBe(`https://green-lawn.${BASE}/login`)
  })

  it('names that are found use up no tries', async () => {
    for (let i = 0; i < 35; i++) expect(await goesTo({ company: 'acme' })).toBe(`https://acme.${BASE}/login`)
  })

  it('too many tries from one connection: refused before any lookup, others unaffected', async () => {
    for (let i = 0; i < 30; i++) await send({ company: `name${i}` }, { headers: { 'x-forwarded-for': '9.9.9.9' } })
    fetchMock.mockClear()
    expect(backWith(await goesTo({ company: 'acme' }, { headers: { 'x-forwarded-for': '9.9.9.9' } })).problem).toBe('slow')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await goesTo({ company: 'acme' }, { headers: { 'x-forwarded-for': '8.8.8.8' } })).toBe(`https://acme.${BASE}/login`)
  })
})

describe('never anywhere else', () => {
  it.each(['https://evil.test', '//evil.test', '/\\evil.test', '/..//evil.test', 'javascript:alert(1)'])('next=%s is dropped', async (next) => {
    expect(await goesTo({ company: 'acme', next })).toBe(`https://acme.${BASE}/login`)
    expect(backWith(await goesTo({ company: 'nobody', next })).next).toBeUndefined()
  })

  it.each(['evil.test', `acme.${BASE}`, `${BASE}.evil.test`, `evil${BASE}`, 'localhost:3000'])('a request for host %s gets no redirect at all', async (host) => {
    const res = await send({ company: 'acme' }, { host })
    expect(res.status).toBe(404)
    expect(res.headers.get('location')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([['cross-site', 403], ['same-site', 403], ['same-origin', 303], ['none', 303]])('sent from a %s page: %i', async (site, status) => {
    const res = await send({ company: 'acme' }, { headers: { 'sec-fetch-site': site } })
    expect(res.status).toBe(status)
    if (status === 403) expect([res.headers.get('location'), fetchMock.mock.calls.length]).toEqual([null, 0])
  })

  it('a forwarded host is never read', async () => {
    const headers = { 'x-forwarded-host': 'evil.test', 'x-company-code': 'acme' }
    expect(await goesTo({ company: 'acme' }, { headers })).toBe(`https://acme.${BASE}/login`)
    expect(backWith(await goesTo({ company: 'nobody' }, { headers })).problem).toBe('unknown')
  })
})

describe('the company used last', () => {
  it('is kept for this host and page only, and only once it is a real company', async () => {
    const cookie = (await send({ company: 'oldname' })).headers.get('set-cookie')!
    expect(cookie).toMatch(/^capitol_company=acme;/)
    expect(cookie).toMatch(/Path=\/login;/)
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/Secure/i)
    expect(cookie).not.toMatch(/Domain/i)
    expect((await send({ company: 'nobody' })).headers.get('set-cookie')).toBeNull()
  })
})

const page = async (host: string, searchParams: Record<string, string | string[]> = {}) => {
  requestHeaders.set('host', host)
  return renderToStaticMarkup(await LoginPage({ searchParams: searchParams as never }))
}

describe('the sign-in page at the bare address', () => {
  it.each([BASE, `www.${BASE}`])('%s: one field, the fixed ending, Continue and a way home', async (host) => {
    const html = await page(host, { next: '/customers' })
    expect(html).toContain('action="/api/auth/find-company"')
    expect(html).toContain('method="POST"')
    expect(html).toContain('Your company&#x27;s web address')
    expect(html).toContain(`.${BASE}<`)
    expect(html).toContain('Continue')
    expect(html).toContain('name="next" value="/customers"')
    expect(html).toContain('href="/"')
    expect(html).not.toMatch(/role="alert"|autofocus|name="address"/i)
    expect(html).not.toMatch(/type="password"|Roofing/)
  })

  it.each([
    ['unknown', 'find that company web address. Check the spelling'],
    ['unavailable', 'Please try again in a minute.'],
    ['slow', 'Too many tries.'],
    ['blank', 'Enter your company&#x27;s web address'],
  ])('%s says so and keeps what was typed', async (problem, words) => {
    const html = await page(BASE, { problem, company: '"><b>Acmee' })
    expect(html).toContain('role="alert"')
    expect(html).toContain(words)
    expect(html).toMatch(/<input id="company"[^>]*autofocus/i)
    expect(html).toContain('value="&quot;&gt;&lt;b&gt;Acmee"')
  })

  it('a made-up address shows no made-up message and no unsafe next', async () => {
    const html = await page(BASE, { problem: 'constructor', error: 'Call 555-0100', next: '//evil.test', company: ['a', 'b'] })
    expect(html).not.toMatch(/role="alert"|555-0100|evil/)
  })

  it('fills in the company used last, unless something was typed or it is not a name', async () => {
    requestCookies.set('capitol_company', 'acme')
    expect(await page(BASE)).toContain('value="acme"')
    expect(await page(BASE, { problem: 'unknown', company: 'acmee' })).toContain('value="acmee"')
    expect(await page(BASE, { problem: 'blank' })).not.toContain('value="acme"')
    requestCookies.set('capitol_company', 'https://evil.test')
    expect(await page(BASE)).not.toContain('evil')
  })
})

describe('every other sign-in page is as it was', () => {
  it.each([`acme.${BASE}`, 'old-app.example'])('%s asks for email and password', async (host) => {
    requestCookies.set('capitol_company', 'acme')
    const html = await page(host, { problem: 'unknown', company: 'zzz' })
    expect(html).toContain('action="/api/auth/login"')
    expect(html).toContain('type="password"')
    expect(html).not.toMatch(/find-company|zzz|Your company&#x27;s web address/)
  })

  it('an unknown company is a 404 and a failed lookup says try again', async () => {
    await expect(page(`nobody.${BASE}`)).rejects.toThrow('NOT_FOUND')
    failing = 'company'
    const html = await page(`other.${BASE}`)
    expect(html).toContain('Sign-in is unavailable right now. Please try again in a minute.')
    expect(html).not.toContain('<form')
  })
})

describe('reset password', () => {
  const reset = async (host: string) => {
    requestHeaders.set('host', host)
    return renderToStaticMarkup(await ResetPasswordPage())
  }
  it('has a way to sign-in at the bare address only', async () => {
    expect(await reset(BASE)).toContain('href="/login"')
    expect(await reset(`acme.${BASE}`)).not.toContain('href="/login"')
    expect(await reset('old-app.example')).not.toContain('href="/login"')
  })
})
