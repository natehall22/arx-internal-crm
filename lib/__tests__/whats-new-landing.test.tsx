/**
 * Sign-in with no page asked for: Today sends a person with an unseen FEATURE they can use to What's new, once. Everyone else,
 * a page that was asked for, and a slow or failed check stay where they were going.
 *
 * @jest-environment node
 */
import { NextRequest } from 'next/server'

import { listMarker, PRODUCT_UPDATES, seenCookieName, type ProductUpdate } from '@/lib/product-updates'
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { shouldLandOnWhatsNew, SIGN_IN_PATH } from '@/lib/whats-new-landing'

const ORG = 'org-1'
let db: ReturnType<typeof createFakeDb>['client']
let profile: Record<string, unknown>
let agent = 'Mozilla/5.0 (Macintosh)'
let jar: Record<string, string> = {}
let factors: unknown[] = []

jest.mock('next/headers', () => ({
  headers: () => new Headers({ 'user-agent': agent }),
  cookies: () => ({ get: (n: string) => (n in jar ? { name: n, value: jar[n] } : undefined), getAll: () => [] }),
}))
jest.mock('next/navigation', () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`) } }))
const requireAuth = jest.fn()
jest.mock('@/lib/auth', () => ({
  TWO_STEP_PATH: '/two-step',
  requireAuth: (...a: unknown[]) => requireAuth(...a),
  requireAuthApi: async () => ({ authUser: { id: 'u1' }, profile }),
}))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db }))
// Today's own lists: reaching them means the page stayed.
jest.mock('@/lib/today-needs-server', () => ({
  loadTodayViewer: async (admin: never, userId: string, p: never) => ({ viewer: await jest.requireActual('@/lib/needs-doing').resolveTodayViewer(admin, userId, p), failed: false }),
  loadTodayNeeds: async () => { throw new Error('STAYED') },
}))
jest.mock('@/lib/company-host-server', () => ({ getRequestHostFence: async () => ({ kind: 'open' }), getRequestCompanyFence: async () => ({ kind: 'open' }) }))
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { signInWithPassword: async () => ({ data: { session: { access_token: 'a', refresh_token: 'r', expires_in: 3600, expires_at: 9999999999, token_type: 'bearer', user: { id: 'u1' } }, user: { id: 'u1', factors } }, error: null }), signOut: async () => ({ error: null }) } }),
}))

const ON = { quoteApproval: true, servicePlans: true, canvassing: true }
function setup(role: string, seen?: string, extra: Record<string, unknown[]> = {}, features: Record<string, boolean> = ON) {
  db = createFakeDb({ orgs: [{ id: ORG, settings: { features }, plan_entitlements: null }], ...extra } as never).client
  profile = { id: 'u1', org_id: ORG, role, active: true }
  requireAuth.mockResolvedValue({ authUser: { id: 'u1' }, profile })
  jar = seen ? { [seenCookieName('u1')]: seen } : {}
}
async function openToday(from: string | undefined = 'signin') {
  const { default: TodayPage } = await import('@/app/today/page')
  try {
    await TodayPage({ searchParams: from ? { from } : {} })
    return 'STAYED'
  } catch (e) {
    return (e as Error).message
  }
}
const LAND = 'REDIRECT /whats-new?from=signin'
const crew = { crew_members: [{ org_id: ORG, user_id: 'u1', sub_id: 's1', is_lead: true }], sub_contractors: [{ id: 's1', org_id: ORG, active: true }] }

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  process.env.LOGIN_DEVICE_SECRET = 'test-device-secret'
})
beforeEach(() => {
  agent = 'Mozilla/5.0 (Macintosh)'
  factors = []
  requireAuth.mockReset()
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
jest.setTimeout(30000)

describe('Today after sign-in', () => {
  it('an owner with an unseen feature lands on What\u2019s new, and two-step keeps the way there', async () => {
    setup('admin')
    expect(await openToday()).toBe(LAND)
    expect(requireAuth).toHaveBeenCalledWith({ next: SIGN_IN_PATH })
  })

  it('already seen: Today', async () => {
    setup('admin', listMarker())
    expect(await openToday()).toBe('STAYED')
  })

  it('Today opened any other way never redirects', async () => {
    setup('admin')
    expect(await openToday('menu')).toBe('STAYED')
  })

  it('only improvements unseen: Today', async () => {
    const newest = PRODUCT_UPDATES.filter((u) => u.date === listMarker().split('|')[0])
    // Seen every feature of the newest day; only its improvement is new.
    setup('admin', `${newest[0].date}|${newest.filter((u) => u.kind === 'feature').map((u) => u.id).join(',')}`)
    expect(newest.some((u) => u.kind === 'improvement')).toBe(true)
    expect(await openToday()).toBe('STAYED')
  })

  it('a setter on a phone goes to Canvass; on a computer stays on Today', async () => {
    setup('setter')
    agent = 'Mozilla/5.0 (iPhone) Mobile'
    expect(await openToday()).toBe('REDIRECT /canvass')
    agent = 'Mozilla/5.0 (Macintosh)'
    expect(await openToday()).toBe('STAYED')
  })

  it('a crew lead goes to My day, and one with a job board still never lands', async () => {
    setup('field_tech', undefined, crew)
    expect(await openToday()).toBe('REDIRECT /my-day')
    setup('admin', undefined, crew)
    expect(await openToday()).toBe('STAYED')
  })

  it.each(['inside_sales', 'canvasser'])('%s never lands', async (role) => {
    setup(role, undefined, {}, { ...ON, canvassing: false })
    expect(await openToday()).toBe('STAYED')
  })
})

describe('the check itself', () => {
  it('says no at once when it fails, and after the limit when it is slow', async () => {
    expect(await shouldLandOnWhatsNew(async () => { throw new Error('down') })).toBe(false)
    const started = Date.now()
    expect(await shouldLandOnWhatsNew(() => new Promise<boolean>(() => {}), 50)).toBe(false)
    expect(Date.now() - started).toBeLessThan(1000)
    expect(await shouldLandOnWhatsNew(async () => true)).toBe(true)
  })

  it('nothing new reads nothing', async () => {
    const { hasUnseenUpdate } = await import('@/lib/product-updates-server')
    const broken = { from: () => { throw new Error('read') } }
    expect(await hasUnseenUpdate(broken as never, 'u1', { id: 'u1', org_id: ORG, role: 'admin' } as never, listMarker())).toBe(false)
  })

  it('stops at the first card the person can open: the report list is read only when a report card is reached', async () => {
    const { hasUnseenUpdate } = await import('@/lib/product-updates-server')
    setup('admin')
    const read: string[] = []
    const real = db as unknown as { from: (t: string) => unknown; rpc?: (...a: unknown[]) => unknown }
    const spy = { from: (t: string) => { read.push(t); return real.from(t) }, rpc: real.rpc?.bind(real) }
    const plain: ProductUpdate = { ...PRODUCT_UPDATES[0], id: 'x', date: '2099-01-02', needs: undefined, for: () => true }
    const report: ProductUpdate = { ...plain, id: 'y', date: '2099-01-01', needs: 'builders', for: () => false }
    expect(await hasUnseenUpdate(spy as never, 'u1', profile as never, undefined, { list: [report, plain] })).toBe(true)
    expect(read).not.toContain('customers')
  })
})

describe('the sign-in form', () => {
  async function signIn(next?: string) {
    setup('admin')
    const { POST } = await import('@/app/api/auth/login/route')
    const form = new FormData()
    form.set('email', 'a@example.test')
    form.set('password', 'pw')
    if (next !== undefined) form.set('next', next)
    const res = await POST(new NextRequest('https://old-app.vercel.app/api/auth/login', { method: 'POST', body: form, headers: { host: 'old-app.vercel.app' } }))
    const to = new URL(res.headers.get('location')!)
    return `${to.pathname}${to.search}`
  }

  it('no page asked for goes to the landing check; a ?next= link always wins', async () => {
    expect(await signIn('')).toBe(SIGN_IN_PATH)
    expect(await signIn()).toBe(SIGN_IN_PATH)
    expect(await signIn('/customers?q=a')).toBe('/customers?q=a')
    expect(await signIn('/today')).toBe('/today')
  })

  it('two-step carries the page through the code step', async () => {
    factors = [{ id: 'f1', status: 'verified' }]
    expect(await signIn('')).toBe(`/two-step?next=${encodeURIComponent(SIGN_IN_PATH)}`)
    expect(await signIn('/customers')).toBe('/two-step?next=%2Fcustomers')
  })
})

describe('a signed-out visit', () => {
  it('to Today (the home page) asks for no page; any other page is still asked for', async () => {
    const { middleware } = await import('@/middleware')
    const next = async (path: string) => {
      const res = await middleware(new NextRequest(`https://old-app.vercel.app${path}`, { headers: { host: 'old-app.vercel.app' } }))
      const to = new URL(res.headers.get('location')!)
      expect(to.pathname).toBe('/login')
      return to.searchParams.get('next')
    }
    expect(await next('/today')).toBeNull()
    expect(await next('/today?next=/customers')).toBeNull()
    expect(await next('/customers')).toBe('/customers')
  })
})

describe('the seen cookie', () => {
  it('opening sets it from the server, per person, and then the dot is off', async () => {
    setup('admin')
    const { GET, POST } = await import('@/app/api/whats-new/latest/route')
    expect(await (await GET()).json()).toEqual({ unseen: true })
    const res = await POST(new NextRequest('https://x.test/api/whats-new/latest', { method: 'POST' }))
    const cookie = res.cookies.get(seenCookieName('u1'))!
    expect(cookie).toMatchObject({ value: listMarker(), path: '/', httpOnly: true, sameSite: 'lax' })
    expect(cookie.maxAge).toBeGreaterThan(300 * 86400)
    jar = { [seenCookieName('u1')]: cookie.value }
    expect(await (await GET()).json()).toEqual({ unseen: false })
  })
})

describe('the announcement', () => {
  it('stays readable on What\u2019s new after its banner window', async () => {
    setup('admin', undefined, { announcements: [{ org_id: ORG, active: true, title: 'Hours', body: { owner: ['Early close'] }, starts_at: '2020-01-01T00:00:00Z', ends_at: '2020-01-15T00:00:00Z' }] })
    const { default: Page } = await import('@/app/whats-new/page')
    const el = (await Page({ searchParams: {} })) as unknown as { props: { children: Array<{ props: { announcement?: unknown } }> } }
    expect(el.props.children[0].props.announcement).toEqual({ title: 'Hours', lines: ['Early close'] })
  })
})
