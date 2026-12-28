/** @jest-environment node */
/**
 * Old app address → the company's address (lib/old-address.ts, sent by middleware.ts): which requests move, whose address
 * they go to, and everything that must keep working where it is.
 */
import fs from 'fs'
import path from 'path'
import { NextRequest } from 'next/server'

import { middleware } from '@/middleware'
import { __resetCompanyHostCacheForTests } from '@/lib/company-host'
import { isMovingPage, isPageOpen, KEPT_ON_OLD_ADDRESS, movingPath } from '@/lib/old-address'
import { isPublicPath } from '@/lib/public-paths'
import { signSupportToken, SUPPORT_COOKIE } from '@/lib/support/token'

const OLD = 'old-hosting.example.test'
const BASE = 'crm-product.test'
const APP = `https://first.${BASE}`
const ENV = ['APP_BASE_DOMAIN', 'DEPLOYMENT_ORG_ID', 'NEXT_PUBLIC_APP_URL', 'VERCEL_ENV', 'NEXT_PUBLIC_VERCEL_ENV', 'OLD_ADDRESS_REDIRECT', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'] as const
const saved: Record<string, string | undefined> = {}

/** access token → user; user → company; company → web name */
const TOKENS: Record<string, string> = { 'tok-first': 'u1', 'tok-second': 'u2', 'tok-noname': 'u3', 'tok-fresh': 'u2' }
const USERS: Record<string, string> = { u1: 'org-first', u2: 'org-second', u3: 'org-noname' }
const NAMES: Record<string, string | null> = { 'org-first': 'first', 'org-second': 'second', 'org-noname': null }
let fetchMock: jest.Mock
let down: string | null = null

const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body })

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k]
  for (const k of ENV) delete process.env[k]
  process.env.APP_BASE_DOMAIN = BASE
  process.env.NEXT_PUBLIC_APP_URL = APP
  process.env.VERCEL_ENV = 'production'
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service'
  __resetCompanyHostCacheForTests()
  down = null
  fetchMock = jest.fn(async (u: string, init: { headers: Record<string, string>; body?: string }) => {
    if (down && u.includes(down)) return answer({}, 500)
    if (u.endsWith('/rpc/org_id_for_subdomain')) return answer('org-' + JSON.parse(init.body as string).p_subdomain)
    if (u.includes('/auth/v1/token')) return answer({ access_token: 'tok-fresh', refresh_token: 'r2', expires_at: Math.floor(Date.now() / 1000) + 3600 })
    if (u.endsWith('/auth/v1/user')) {
      const id = TOKENS[init.headers.Authorization.replace('Bearer ', '')]
      return id ? answer({ id }) : answer({}, 401)
    }
    const id = decodeURIComponent(u.split('id=eq.')[1] ?? '')
    if (u.includes('/rest/v1/users?')) return answer(USERS[id] ? [{ org_id: USERS[id] }] : [])
    if (u.includes('/rest/v1/orgs?')) return answer(id in NAMES ? [{ subdomain: NAMES[id] }] : [])
    throw new Error(`unexpected fetch ${u}`)
  })
  ;(global as unknown as { fetch: unknown }).fetch = fetchMock
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  jest.restoreAllMocks()
})

const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', accept: 'text/html' }
function session(token: string, secondsLeft = 3600): string {
  const v = JSON.stringify({ access_token: token, refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + secondsLeft })
  return `sb-proj-auth-token=${encodeURIComponent(v)}`
}
async function open(p: string, o: { host?: string; cookie?: string; method?: string; headers?: Record<string, string> } = {}) {
  const host = o.host ?? OLD
  const res = await middleware(new NextRequest(`https://${host}${p}`, { method: o.method ?? 'GET', headers: { host, ...(o.headers ?? NAV), ...(o.cookie ? { cookie: o.cookie } : {}) } }))
  return { status: res.status, to: res.headers.get('location'), cache: res.headers.get('cache-control'), cookies: res.headers.get('set-cookie') }
}
/** Not sent to another host: served, or this host's own sign-in. */
function stayed(r: { status: number; to: string | null }, host = OLD) {
  if (r.to) expect(new URL(r.to).host).toBe(host)
  else expect(r.status).toBe(200)
}

const MOVES = ['/today', '/dashboard', '/leads', '/leads/abc', '/ops', '/ops/schedule', '/admin/payroll', '/admin/users', '/proposals', '/proposals/builder', '/opportunities/o1', '/c/lead/l1', '/settings', '/crew-bonuses', '/commissions/statement/p1']
const STAYS_SIGNED_IN_PAGES = ['/canvass', '/canvass/stats', '/canvass/settings', '/canvass/territories', '/sisu', '/sisu/contests/1', '/my-day', '/ops/jobs/j1', '/ops/jobs/j1/materials', '/c/c1', '/c/c1/d/d1/files', '/opportunities/o1/report', '/foundercalendar', '/proposals/0F9A', '/two-step', '/oauth/resume/ticket', '/ai-changes', '/ai-changes/x', '/payroll/approve/secret', '/signing', '/signing/new', '/support']
const PUBLIC = [
  '/', '/trial', '/reset-password', '/privacy', '/terms', '/login/x', '/contracts/sign/t', '/contracts/t', '/change-orders/sign/t', '/pdfjs/worker.js', '/sign/t', '/r/t', '/crew/t', '/crew/day/t', '/po/t', '/s/t', '/q/t', '/pay/t', '/m/t', '/book/t',
  '/portal', '/portal/enter', '/portal/invoices/1', '/comp-agreements/sign/t', '/comp-agreements/receipt/t', '/.well-known/oauth-authorization-server', '/oauth/authorize', '/oauth/token', '/oauth/register', '/oauth/revoke', '/mcp', '/_next/x', '/favicon.ico',
  '/manifest.webmanifest', '/manifest.json', '/canvass-manifest.json', '/crew-sw.js', '/canvass-sw.js', '/icon.png', '/icon-192.png', '/icon-512.png', '/apple-icon.png', '/brand/a.png', '/canvass-icons/icon-192.png', '/whats-new/a.png',
]
const API = ['/api/leads', '/api/auth/login', '/api/auth/google/callback', '/api/canvass/lead', '/api/files/signed/x']

describe('decision table on the old address', () => {
  test.each(MOVES)('%s moves: signed out → the app address, signed in → own company', async (p) => {
    const out = await open(`${p}?day=2026-12-28`)
    expect(out).toMatchObject({ status: 307, to: `${APP}${p}?day=2026-12-28`, cache: 'no-store' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect((await open(p, { cookie: session('tok-first') })).to).toBe(`${APP}${p}`)
    expect((await open(p, { cookie: session('tok-second') })).to).toBe(`https://second.${BASE}${p}`)
  })
  test('/login moves the same way', async () => {
    expect(await open('/login')).toMatchObject({ status: 307, to: `${APP}/login`, cache: 'no-store' })
    expect((await open('/login?inactive=1&next=%2Fleads%3Ftab%3Da')).to).toBe(`${APP}/login?inactive=1&next=%2Fleads%3Ftab%3Da`)
    expect((await open('/login', { cookie: session('tok-second') })).to).toBe(`https://second.${BASE}/login`)
  })
  test.each([...STAYS_SIGNED_IN_PAGES, ...PUBLIC, ...API])('%s stays, signed in or out, with no company lookup', async (p) => {
    stayed(await open(p))
    stayed(await open(p, { cookie: session('tok-second') }))
    expect(fetchMock).not.toHaveBeenCalled()
  })
  test.each([...STAYS_SIGNED_IN_PAGES, '/sign/t', '/reset-password'])('sign-in on the way back to %s stays', async (p) => {
    stayed(await open(`/login?next=${encodeURIComponent(p)}`))
    stayed(await open(`/login?error=Wrong&next=${encodeURIComponent(`${p}?lead=1`)}`))
  })
  test('signed out on /canvass → this address, back to the same pin', async () => {
    expect((await open('/canvass?lead=1')).to).toBe(`https://${OLD}/login?next=%2Fcanvass%3Flead%3D1`)
    // A query too long to carry through sign-in is dropped; the page is not.
    expect((await open(`/canvass?x=${'a'.repeat(3000)}`)).to).toBe(`https://${OLD}/login?next=%2Fcanvass`)
  })
})

describe('hosts and settings where nothing moves', () => {
  test.each([
    ['the configured address', `first.${BASE}`, {}],
    ['another company address', `second.${BASE}`, {}],
    ['localhost', 'localhost:3000', {}],
    ['a preview', OLD, { VERCEL_ENV: 'preview' }],
    ['a development deployment', OLD, { VERCEL_ENV: 'development' }],
    ['no app address', OLD, { NEXT_PUBLIC_APP_URL: '' }],
    ['a malformed app address', OLD, { NEXT_PUBLIC_APP_URL: 'first.example' }],
    ['an app address with a path', OLD, { NEXT_PUBLIC_APP_URL: `${APP}/x` }],
    ['the app address IS this one', OLD, { NEXT_PUBLIC_APP_URL: `https://${OLD}` }],
    ['the app address is the hosting one', 'other.example.test', { NEXT_PUBLIC_APP_URL: `https://x.${['vercel', 'app'].join('.')}` }],
    ['the app address is the bare product domain', OLD, { NEXT_PUBLIC_APP_URL: `https://${BASE}` }],
    ['the off switch', OLD, { OLD_ADDRESS_REDIRECT: 'off' }],
  ])('%s', async (_n, host, env) => {
    Object.assign(process.env, env)
    for (const p of ['/leads', '/login', '/canvass', '/r/t']) {
      stayed(await open(p, { host }), host)
      stayed(await open(p, { host, cookie: session('tok-first') }), host)
    }
  })
  test('the address people land on never sends them on (no loop)', async () => {
    const first = await open('/leads?tab=a')
    const u = new URL(first.to as string)
    const second = await open(u.pathname + u.search, { host: u.host })
    expect(second.to).toBe(`${APP}/login?next=%2Fleads%3Ftab%3Da`)
    const l = new URL(second.to as string)
    expect((await open(l.pathname + l.search, { host: l.host })).status).toBe(200)
  })
})

describe('only a person opening a page', () => {
  test.each([
    ['data fetch', 'GET', { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', accept: '*/*' }],
    ['frame', 'GET', { ...NAV, 'sec-fetch-dest': 'iframe' }],
    ['prefetch', 'GET', { ...NAV, 'sec-purpose': 'prefetch' }],
    ['old browser fetch', 'GET', { accept: '*/*' }],
    ['page data', 'GET', { rsc: '1', accept: 'text/html' }],
    ['server action', 'POST', { ...NAV, 'next-action': 'x' }],
    ['form post', 'POST', NAV],
  ])('%s does not move', async (_n, method, headers) => {
    expect(isPageOpen(method, new Headers(headers as Record<string, string>))).toBe(false)
    stayed(await open('/leads', { method, headers: headers as Record<string, string>, cookie: session('tok-first') }))
  })
  test('HEAD and a browser without fetch headers do', async () => {
    expect((await open('/leads', { method: 'HEAD' })).status).toBe(307)
    expect((await open('/leads', { headers: { accept: 'text/html,*/*' } })).status).toBe(307)
  })
})

describe('whose address', () => {
  test('a company with no web name, or a lookup that fails: served here', async () => {
    stayed(await open('/leads', { cookie: session('tok-noname') }))
    for (const d of ['/auth/v1/user', '/rest/v1/users', '/rest/v1/orgs']) {
      down = d
      stayed(await open('/leads', { cookie: session('tok-second') }))
      stayed(await open('/login', { cookie: session('tok-second') }))
    }
  })
  test('a made-up or ended session learns nothing: the app address, no company read', async () => {
    expect((await open('/leads', { cookie: session('forged') })).to).toBe(`${APP}/leads`)
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/rest/v1/'))).toBe(false)
  })
  test('company addresses off: one address serves everyone', async () => {
    delete process.env.APP_BASE_DOMAIN
    expect((await open('/leads', { cookie: session('tok-second') })).to).toBe(`${APP}/leads`)
  })
  test('an expired session is refreshed first, and the new cookies are kept on this address', async () => {
    const r = await open('/leads', { cookie: session('tok-second', -60) })
    expect(r.to).toBe(`https://second.${BASE}/leads`)
    expect(r.cookies).toContain('sb-proj-auth-token')
    down = '/auth/v1/token'
    expect((await open('/leads', { cookie: session('tok-second', -60) })).to).toBe(`${APP}/leads`)
  })
  test('a support session is left alone', async () => {
    const t = await signSupportToken({ k: 'session', s: 's', o: 'o', a: 'a', l: 'view', exp: Date.now() + 60_000 } as Parameters<typeof signSupportToken>[0])
    stayed(await open('/leads', { cookie: `${SUPPORT_COOKIE}=${t}` }))
  })
})

describe('what is carried over', () => {
  test('a secret in the query, or inside next, is never sent to another host', async () => {
    for (const q of ['token=x', 'access_token=x', 'code=x', 't=x', 'state=x', 'resetToken=x', 'password=x', 'api_key=x']) {
      stayed(await open(`/leads?${q}`))
      stayed(await open(`/login?${q}`))
      stayed(await open(`/login?next=${encodeURIComponent(`/leads?${q}`)}`))
    }
  })
  test('next can not leave the site: an outside address is dropped', () => {
    for (const bad of ['https://evil.test', '//evil.test', '/\\evil.test', '/a/../..//evil.test', 'javascript:alert(1)']) {
      expect(movingPath('/login', `?next=${encodeURIComponent(bad)}`)).toBe('/login')
    }
  })
  test('a path that looks like an address stays on the target host', async () => {
    const r = await open('//evil.test/leads')
    expect([OLD, `first.${BASE}`]).toContain(new URL(r.to as string).host)
  })
  test('an encoded /canvass still stays', () => {
    expect(movingPath('/%63anvass', '')).toBeNull()
    expect(movingPath('/%zz', '')).toBeNull()
  })
})

describe('every page in the app is decided on purpose', () => {
  const files: Array<{ url: string; file: string }> = []
  const walk = (dir: string, url: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (url === '' && (e.name === 'api' || e.name === 'dev-harness')) continue
        walk(path.join(dir, e.name), e.name.startsWith('(') ? url : `${url}/${e.name.replace(/^\[.*\]$/, 'x1')}`)
      } else if (e.name === 'page.tsx' || e.name === 'route.ts') files.push({ url: url || '/', file: path.join(dir, e.name) })
    }
  }
  walk(path.join(process.cwd(), 'app'), '')
  const pages = files.map((f) => f.url)

  test('public pages never move; each kept rule still matches a real path', () => {
    expect(pages.length).toBeGreaterThan(100)
    for (const p of pages.filter((x) => isPublicPath(x))) expect(isMovingPage(p)).toBe(false)
    const unused = KEPT_ON_OLD_ADDRESS.filter((k) => !pages.some((p) => k.path.test(p))).map((k) => String(k.path))
    expect(unused).toEqual([])
  })

  test('a kept page sends a signed-out person back to itself (sign-in and two-step carry next)', () => {
    const own = files.filter((f) => !isPublicPath(f.url) && !isMovingPage(f.url)).map((f) => f.file)
    const helpers = ['app/(canvass-app)/layout.tsx', 'app/c/[customerId]/d/[dealId]/layout.tsx', 'app/ops/jobs/[id]/JobView.tsx'].map((f) => path.join(process.cwd(), f))
    const bare = [...own, ...helpers].filter((f) => /requireAuth\(\)/.test(fs.readFileSync(f, 'utf8')))
    expect(bare).toEqual([])
    // The helpers those pages call first, before their own check.
    const body = (file: string, start: string) => { const s = fs.readFileSync(path.join(process.cwd(), file), 'utf8'); return s.slice(s.indexOf(start)).slice(0, 400) }
    for (const [file, start] of [['lib/customer-file/load.ts', 'export const loadFile = '], ['lib/customer-file/load.ts', 'export async function pickDefaultDeal('], ['lib/customer-file/redirects.ts', 'export async function redirectJobToFile(']]) {
      expect(body(file, start)).toMatch(/requireAuth\(\{ next: /)
    }
  })

  test('a page that keeps unsent work on the device is kept (or listed here with the reason)', () => {
    // The device queues, and the only page files allowed to reach them and still move.
    const QUEUE = /useJobPhotoQueue|time-clock-queue|crew-photo-queue|job-photo-queue|inspection-report\/pending-store|useClock'/
    const TOLD_OWNER = ['/dashboard', '/today'] // Clock taps made with no signal: see docs/domain-cutover.md "Left behind".
    const resolve = (from: string, spec: string): string | null => {
      const base = spec.startsWith('@/') ? path.join(process.cwd(), spec.slice(2)) : spec.startsWith('.') ? path.resolve(path.dirname(from), spec) : null
      return base ? [`${base}.tsx`, `${base}.ts`, path.join(base, 'index.tsx'), path.join(base, 'index.ts')].find((f) => fs.existsSync(f)) ?? null : null
    }
    const SKIP = /lib\/(sign-out|crew-sign-out|canvass-device|host-handoff)\.ts$|components\/Nav\.tsx$/ // sign-out only counts them
    const imports = new Map<string, string[]>()
    const importsOf = (file: string): string[] => {
      const known = imports.get(file)
      if (known) return known
      const src = fs.readFileSync(file, 'utf8').replace(/import type [^;]*? from '[^']+'/g, '')
      const specs = Array.from(src.matchAll(/(?:from|import\()\s*'([^']+)'/g)).map((m) => m[1])
      imports.set(file, specs)
      return specs
    }
    const touches = (start: string): boolean => {
      const seen = new Set([start])
      const queue = [start]
      while (queue.length) {
        const file = queue.pop() as string
        for (const s of importsOf(file)) {
          if (QUEUE.test(`${s}'`)) return true
          const f = resolve(file, s)
          if (f && !seen.has(f) && !SKIP.test(f)) {
            seen.add(f)
            queue.push(f)
          }
        }
      }
      return false
    }
    const found = files.filter((f) => touches(f.file) && isMovingPage(f.url)).map((f) => f.url)
    expect(found.sort()).toEqual(TOLD_OWNER)
  })
})
