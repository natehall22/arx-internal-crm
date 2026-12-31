/** @jest-environment node */
/** Who gets into HQ: every single condition is needed, on every page and every route, and anything unclear is a no. */
import fs from 'fs'
import path from 'path'

import { NextRequest } from 'next/server'

const requestHeaders = new Map<string, string>()
let sessionToken: string | null
jest.mock('next/headers', () => ({
  headers: () => ({ get: (k: string) => requestHeaders.get(k.toLowerCase()) ?? null }),
  cookies: () => ({ getAll: () => (sessionToken ? [{ name: 'sb-proj-auth-token', value: JSON.stringify({ access_token: sessionToken }) }] : []), get: () => undefined }),
}))
jest.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NOT_FOUND') },
  redirect: (to: string) => { throw new Error(`REDIRECT ${to}`) },
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}))

type Answer = { data: { user: unknown }; error: { status?: number } | null }
let confirmed: Answer
let companyRows: { data: unknown; error: unknown }
const touched: string[] = []
const signOut = jest.fn(async () => ({ error: null }))
let signIn: { data: { session: unknown }; error: { status?: number } | null }
jest.mock('@supabase/supabase-js', () => ({
  ...jest.requireActual('@supabase/supabase-js'),
  createClient: () => ({ auth: { getUser: async () => confirmed, signInWithPassword: async () => signIn, signOut } }),
}))
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (t: string) => { touched.push(t); return { select: () => ({ eq: () => ({ limit: async () => companyRows }) }) } },
    rpc: async () => ({ data: null, error: null }),
  }),
}))
const usedKeys: Array<{ knownDevice: boolean }> = []
jest.mock('@/lib/login-throttle', () => ({ ...jest.requireActual('@/lib/login-throttle'), loginThrottleKeys: (...a: [string, string, string | null]) => { const k = jest.requireActual('@/lib/login-throttle').loginThrottleKeys(...a); usedKeys.push(k); return k }, loginLockedFor: async () => 0, recordLoginFailure: jest.fn(async () => 0), clearLoginFailures: jest.fn(async () => undefined) }))
jest.mock('@/lib/login-refusal-timing', () => ({ waitForFailureTarget: async () => undefined }))

import { POST as login } from '@/app/api/hq/login/route'
import { requireHqApi, requireHqPage, resolveHq } from '@/lib/hq/access'

const BASE = 'crm-product.test'
const PERSON = '11111111-1111-4111-8111-111111111111'
const token = (aal: string) => `h.${Buffer.from(JSON.stringify({ sub: PERSON, aal })).toString('base64url')}.s`
const user = (over: object = {}) => ({ id: PERSON, email: 'nathan@product.test', factors: [{ id: 'f', status: 'verified' }], ...over })
const env = process.env

beforeEach(() => {
  process.env = { ...env, APP_BASE_DOMAIN: BASE, DEPLOYMENT_ORG_ID: '', HQ_PEOPLE: PERSON, NEXT_PUBLIC_SUPABASE_URL: 'https://proj.supabase.co', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' }
  requestHeaders.clear()
  requestHeaders.set('host', `hq.${BASE}`)
  sessionToken = token('aal2')
  confirmed = { data: { user: user() }, error: null }
  companyRows = { data: [], error: null }
  signIn = { data: { session: { access_token: token('aal1'), refresh_token: 'r', user: user() } }, error: null }
  touched.length = 0
  signOut.mockClear()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { process.env = env; jest.restoreAllMocks() })

const apiStatus = async () => (await requireHqApi()).error?.status ?? 200
const page = () => requireHqPage().then(() => 'in', (e: Error) => e.message)

it('a named person with two-step passed gets in', async () => {
  expect(await resolveHq()).toMatchObject({ status: 'ok', person: { id: PERSON, name: 'nathan' } })
  expect([await apiStatus(), await page()]).toEqual([200, 'in'])
})

describe('each missing condition is a no', () => {
  const cases: Array<[string, () => void, number, string]> = [
    ['a company address', () => requestHeaders.set('host', `arxhome.${BASE}`), 404, 'NOT_FOUND'],
    ['the bare address', () => requestHeaders.set('host', BASE), 404, 'NOT_FOUND'],
    ['HQ switched off', () => { process.env.HQ_PEOPLE = '' }, 404, 'NOT_FOUND'],
    ['no session', () => { sessionToken = null }, 401, 'REDIRECT /hq/login'],
    ['a token Supabase does not confirm', () => { confirmed = { data: { user: null }, error: { status: 403 } } }, 401, 'REDIRECT /hq/login'],
    ['somebody not on the list', () => { confirmed.data.user = user({ id: '22222222-2222-4222-8222-222222222222' }) }, 404, 'REDIRECT /hq/login?problem=refused'],
    ['an account that belongs to a company, owner or not', () => { companyRows = { data: [{ id: PERSON }], error: null } }, 404, 'REDIRECT /hq/login?problem=refused'],
    ['the company check cannot be read', () => { companyRows = { data: null, error: { message: 'down' } } }, 503, 'REDIRECT /hq/login?problem=unavailable'],
    ['Supabase is down', () => { confirmed = { data: { user: null }, error: { status: 503 } } }, 503, 'REDIRECT /hq/login?problem=unavailable'],
    ['two-step not passed in this session', () => { sessionToken = token('aal1') }, 401, 'REDIRECT /hq/two-step'],
    ['two-step never set up', () => { sessionToken = token('aal1'); confirmed.data.user = user({ factors: [] }) }, 401, 'REDIRECT /hq/two-step'],
  ]
  it.each(cases)('%s', async (_name, arrange, status, where) => {
    arrange()
    expect([await apiStatus(), await page()]).toEqual([status, where])
  })
  it('a Bearer token is not a way in', async () => {
    sessionToken = null
    requestHeaders.set('authorization', `Bearer ${token('aal2')}`)
    expect(await apiStatus()).toBe(401)
  })
})

const files = (dir: string, name: string): string[] =>
  fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`, name) : e.name === name ? [`${dir}/${e.name}`] : []))

describe('every page and every route asks', () => {
  it.each(files('app/hq', 'page.tsx'))('%s: not found on a company address, and no data for someone signed out', async (file) => {
    const Page = (await import(`@/${file.replace(/\.tsx$/, '')}`)).default as (p: object) => unknown
    const open = async () => { try { await Page({ params: { id: PERSON }, searchParams: {} }); return 'shown' } catch (e) { return (e as Error).message } }
    requestHeaders.set('host', `arxhome.${BASE}`)
    expect(await open()).toBe('NOT_FOUND')
    requestHeaders.set('host', `hq.${BASE}`)
    sessionToken = null
    expect(await open()).toBe(file.includes('/login/') ? 'shown' : 'REDIRECT /hq/login')
    expect(touched).toEqual([])
  })
  it.each(files('app/api/hq', 'route.ts'))('%s: every method is refused off the HQ address and signed out', async (file) => {
    const route = (await import(`@/${file.replace(/\.ts$/, '')}`)) as Record<string, unknown>
    const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].filter((m) => typeof route[m] === 'function')
    expect(methods.length).toBeGreaterThan(0)
    for (const m of methods) {
      const call = (host: string) => (route[m] as (r: NextRequest, c: object) => Promise<Response>)(new NextRequest(`https://${host}/x`, { method: m, headers: { host }, body: m === 'GET' ? undefined : '{}' }), { params: { id: PERSON } })
      requestHeaders.set('host', `precision.${BASE}`)
      expect([file, m, (await call(`precision.${BASE}`)).status]).toEqual([file, m, 404])
      if (/\/(login|logout)\//.test(file)) continue
      requestHeaders.set('host', `hq.${BASE}`)
      sessionToken = null
      expect([file, m, (await call(`hq.${BASE}`)).status]).toEqual([file, m, 401])
    }
    expect(touched).toEqual([])
  })
})

describe('signing in', () => {
  const send = (cookie = '') => {
    const body = new FormData()
    body.set('email', 'nathan@product.test')
    body.set('password', 'right')
    return login(new NextRequest(`https://hq.${BASE}/api/hq/login`, { method: 'POST', body, headers: { host: `hq.${BASE}`, ...(cookie ? { cookie } : {}) } }))
  }
  it('a browser that signed in before answers only for its own tries, so a stranger cannot lock an owner out', async () => {
    usedKeys.length = 0
    const device = (await send()).headers.getSetCookie().find((c) => c.includes('Path=/api/hq/login'))!
    expect(device).toMatch(/HttpOnly/i)
    await send(device.split(';')[0])
    await send('forged=1')
    expect(usedKeys.map((k) => k.knownDevice)).toEqual([false, true, false])
  })
  it('goes to the code step with a cookie for this address alone', async () => {
    const res = await send()
    expect(res.headers.get('location')).toBe('/hq/two-step')
    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie).toContain('sb-proj-auth-token')
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).not.toMatch(/domain=/i)
  })
  it('the right password of a company account, or of somebody not named, looks like a wrong one and leaves no session', async () => {
    const wrong = async () => { const r = await send(); return [r.headers.get('location'), r.headers.get('set-cookie')] }
    companyRows = { data: [{ id: PERSON }], error: null }
    expect(await wrong()).toEqual(['/hq/login?problem=wrong', null])
    companyRows = { data: [], error: null }
    process.env.HQ_PEOPLE = '22222222-2222-4222-8222-222222222222'
    expect(await wrong()).toEqual(['/hq/login?problem=wrong', null])
    expect(signOut).toHaveBeenCalledTimes(2)
    signIn = { data: { session: null }, error: { status: 400 } }
    expect(await wrong()).toEqual(['/hq/login?problem=wrong', null])
  })
})

it('the HQ list lives in one setting that only lib/hq/host.ts reads', () => {
  const walk = (dir: string): string[] => fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === '__tests__' ? [] : walk(`${dir}/${e.name}`)) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
  expect(['app', 'components', 'lib'].flatMap(walk).filter((f) => fs.readFileSync(path.join(process.cwd(), f), 'utf8').includes('process.env.HQ_PEOPLE'))).toEqual(['lib/hq/host.ts'])
})
