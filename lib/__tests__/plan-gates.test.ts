/** @jest-environment node */
/**
 * Plan x feature x page / API: what a company on each plan can open. Every route and page of a part of the plan is really CALLED, once
 * with the part off (refused, nothing read or written) and once with it on (not refused for that reason). A new file under one of the
 * gated folders fails the last test until it is in a table here.
 */
import { existsSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

import type { OrgFeature } from '@/lib/org-features'

let plan: Record<string, boolean> | null = null
let switches: Record<string, boolean> = {}
const writes: string[] = []

/** A database with one company row and nothing else: every other read is empty. */
function fakeClient() {
  const chain = (table: string) => {
    let one = false
    const p: unknown = new Proxy(() => undefined, {
      get(_t, k) {
        if (k === 'then') {
          const row = table === 'orgs' ? { id: 'org-1', features: switches, profile: null, entitlements: plan, settings: {} } : table === 'users' ? { id: 'u1', org_id: 'org-1', role: 'admin', is_super_admin: true, active: true } : null
          return (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: one ? row : [], error: null, count: 0 }).then(ok, bad)
        }
        if (k === 'insert' || k === 'update' || k === 'upsert' || k === 'delete') writes.push(`${table}.${String(k)}`)
        if (k === 'single' || k === 'maybeSingle') one = true
        return () => p
      },
    })
    return p
  }
  return { from: (t: string) => chain(t), rpc: async () => ({ data: null, error: null }), storage: { from: () => chain('storage') }, auth: { getUser: async () => ({ data: { user: null }, error: null }) } }
}
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => fakeClient() }))
jest.mock('@/lib/supabase/server', () => ({ createClient: () => fakeClient() }))
const me = { id: 'u1', org_id: 'org-1', role: 'admin', is_super_admin: true, active: true, full_name: 'Pat Owner', email: 'p@x.co', custom_role_id: null }
jest.mock('@/lib/auth', () => ({ requireAuth: async () => ({ authUser: { id: 'u1' }, profile: me }), requireAuthApi: async () => ({ authUser: { id: 'u1' }, profile: me }), getAuthContext: async () => ({ authUser: { id: 'u1' }, profile: me }) }))
jest.mock('@/lib/payroll-flag', () => ({ ...jest.requireActual('@/lib/payroll-flag'), isPayWeekEnabled: () => true }))
jest.mock('@/lib/payroll-approve-link', () => ({ findApprovalLink: async () => ({ id: 'l1', user_id: 'u1', org_id: 'org-1', payroll_period_id: 'p1', notified_total: 1 }) }))
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), jobHiddenFrom: async () => false }))
jest.mock('next/navigation', () => ({
  redirect: (to: string) => { throw new Error(`REDIRECT ${to}`) },
  notFound: () => { throw new Error('NOT_FOUND') },
  useRouter: () => ({}), useSearchParams: () => new URLSearchParams(), usePathname: () => '/', useParams: () => ({}),
}))
jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))

const API: Record<'payroll' | 'jobCosts' | 'fullReports', string[]> = {
  payroll: [
    'admin/payroll/[periodId]/hours', 'admin/payroll/bonus-lines', 'admin/payroll/bonus-lines/[bonusLineId]/status', 'admin/payroll/consultants', 'admin/payroll/deal-commission-roles', 'admin/payroll/export',
    'admin/payroll/inspection-rate', 'admin/payroll/paid-as', 'admin/payroll/pay-year', 'admin/payroll/periods', 'admin/payroll/periods/[periodId]', 'admin/payroll/self-generated', 'admin/payroll/statements/email', 'admin/payroll/weekly/worksheet',
    ...['', '/accounting', '/accounting/recipients', '/adjustment', '/advance', '/approve', '/bonus', '/csv', '/dispute', '/email', '/export', '/hours', '/job-split', '/minimum', '/pay-sheet', '/pay-sheet-settings', '/people', '/previews', '/schedule'].map((x) => `admin/payroll/pay-week${x}`),
    'admin/comp-plan-overlays', 'admin/comp-plans/defaults', 'admin/comp-plans/preview', 'admin/comp-rates', 'admin/setter-ramp',
    'commissions/periods', 'commissions/statement', 'commissions/team-members', 'commissions/weekly', 'me/pay', 'me/pay/dispute', 'me/pay/sheet', 'payroll/approve-link', 'ops/jobs/[id]/commission-payroll',
    'ops/jobs/[id]/external-payments', 'ops/jobs/[id]/external-payments/no-commission', 'ops/jobs/[id]/external-payments/[recordId]/void', 'ops/jobs/[id]/settled-externally',
  ],
  jobCosts: [
    'admin/suppliers', 'admin/suppliers/[id]/api', 'ops/jobs/[id]/labor', 'ops/jobs/[id]/cost-lines', 'ops/jobs/[id]/cost-lines/[costLineId]', 'ops/jobs/[id]/cost-attachments', 'ops/jobs/[id]/cost-attachments/register', 'ops/jobs/[id]/cost-attachments/finalize',
    'ops/jobs/[id]/supplier-orders', 'ops/jobs/[id]/supplier-orders/preview', 'ops/jobs/[id]/supplier-orders/received', 'ops/jobs/[id]/supplier-orders/send',
    'ops/purchase-orders', 'ops/purchase-orders/items', 'ops/purchase-orders/[id]', 'ops/purchase-orders/[id]/acknowledge', 'ops/purchase-orders/[id]/bills', 'ops/purchase-orders/[id]/bills/[billId]', 'ops/purchase-orders/[id]/preview', 'ops/purchase-orders/[id]/receive', 'ops/purchase-orders/[id]/send',
  ],
  fullReports: ['admin/goals', 'admin/goals/forecast', 'admin/goals/scorecard', 'coaching/crews', 'coaching/forecast', 'coaching/goals', 'coaching/trend', 'reports/forecast', 'reports/forecast/ids', 'reports/labor', 'reports/saved'],
}
/** Growth and Door-to-door parts that already had a switch: one door each, so the presets are proven to close them too. */
const OLDER: Array<[OrgFeature, string]> = [
  ['timeTracking', 'time/clock'], ['timeTracking', 'admin/time'], ['equipment', 'equipment'], ['inventory', 'inventory'],
  ['canvassing', 'mobile/leads'], ['canvassing', 'mobile/territories'], ['canvassRoofAge', 'canvass/roof-age'], ['canvassSolar', 'canvass/solar'], ['canvassWeather', 'canvass/weather'],
  ['tradeBills', 'ops/bills'], ['tradeBills', 'ops/bills/form'], ['tradeBills', 'ops/bills/[id]'],
  ['incentives', 'sisu/leaderboard'], ['incentives', 'sisu/contests'], ['incentives', 'sisu/store'],
]
/** Under a gated folder, open on purpose. */
const OPEN: Record<string, string> = { 'reports/run': 'basic reports: gated per report (below)' }

const UUID = '00000000-0000-4000-8000-000000000001'
const params = { id: UUID, periodId: UUID, bonusLineId: UUID, costLineId: UUID, billId: UUID }
const VERBS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const
async function call(route: string): Promise<Array<{ verb: string; status: number; code?: string; error?: string }>> {
  const { NextRequest } = await import('next/server')
  const mod = (await import(`@/app/api/${route}/route`)) as Record<string, ((r: unknown, c: unknown) => Promise<Response>) | undefined>
  const out = []
  for (const verb of VERBS) {
    const handler = mod[verb]
    if (!handler) continue
    const url = `https://crm.example/api/${route}?token=t&period=${UUID}&period_id=${UUID}&minLat=1&maxLat=2&minLng=1&maxLng=2`
    const init = verb === 'GET' || verb === 'DELETE' ? { method: verb } : { method: verb, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 't', expectedTotal: 1 }) }
    const res = await handler(new NextRequest(url, init as never), { params }).catch((e: Error) => ({ status: 599, json: async () => ({ error: e.message }) }) as never as Response)
    const j = (await res.json().catch(() => ({}))) as { code?: string; error?: string }
    out.push({ verb, status: res.status, code: j.code, error: j.error })
  }
  return out
}

let quiet: jest.SpyInstance[] = []
beforeEach(() => {
  plan = null
  switches = {}
  writes.length = 0
  quiet = (['error', 'warn'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => undefined))
})
afterEach(() => quiet.forEach((q) => q.mockRestore()))

async function planFor(p: 'essentials' | 'growth', doorToDoor: boolean): Promise<Record<string, boolean>> {
  const { planFeatures } = await import('@/lib/plan-presets')
  const { resolveOrgEntitlements } = await import('@/lib/org-features')
  return { ...resolveOrgEntitlements(null), ...planFeatures({ plan: p, doorToDoor }, 'roofing') }
}

describe.each(Object.keys(API) as Array<keyof typeof API>)('%s', (feature) => {
  it.each(API[feature])('/api/%s: refused on Essentials with nothing written, open on Growth and for a company with no plan', async (route) => {
    // The labor report also needs the clock: on here, so what refuses it is the report's own part.
    switches = { timeTracking: true }
    plan = { ...(await planFor('essentials', false)), timeTracking: true }
    const off = await call(route)
    expect(off.length).toBeGreaterThan(0)
    for (const r of off) expect([r.verb, r.status, r.code]).toEqual([r.verb, 403, 'feature_off'])
    expect(off[0].error).toContain('not in your company’s plan')
    expect(off[0].error).not.toMatch(/ARX/)
    expect(writes).toEqual([])
    for (const p of [await planFor('growth', false), null]) {
      plan = p
      for (const r of await call(route)) expect([r.verb, r.code]).not.toEqual([r.verb, 'feature_off'])
    }
  })
})

describe('the parts that already had a switch', () => {
  it.each(OLDER)('%s: /api/%s is closed on Essentials', async (feature, route) => {
    switches = { timeTracking: true, equipment: true, inventory: true, servicePlans: true, softWash: true, [feature]: true }
    plan = await planFor('essentials', false)
    for (const r of await call(route)) expect([r.verb, [403, 404].includes(r.status)]).toEqual([r.verb, true])
  })
  it('the company’s own switch off says so, not "not in your plan"', async () => {
    switches = { payroll: false }
    const r = await call('commissions/periods')
    expect(r[0]).toMatchObject({ status: 403, code: 'feature_off' })
    expect(r[0].error).toContain('turned off')
  })
})

describe('routes shared with other parts: only the part that is off is refused', () => {
  const one = async (route: string, verb: string, init: { query?: string; body?: unknown }) => {
    const { NextRequest } = await import('next/server')
    const mod = (await import(`@/app/api/${route}/route`)) as Record<string, (r: unknown, c: unknown) => Promise<Response>>
    const res = await mod[verb](new NextRequest(`https://crm.example/api/${route}${init.query ?? ''}`, { method: verb, ...(init.body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) } : {}) } as never), { params })
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> }
  }
  const spec = (over: object) => ({ spec: { dataset: 'jobs', mode: 'summary', groupBy: null, metric: { kind: 'count' }, date: { preset: 'all' }, filters: [], ...over } })

  it('reports: basic ones run on Essentials (screen, CSV and Excel alike), the rest are refused', async () => {
    plan = await planFor('essentials', false)
    expect((await one('reports/run', 'POST', { body: spec({}) })).status).toBe(200)
    for (const format of ['json', 'csv', 'xlsx']) {
      expect((await one('reports/run', 'POST', { body: { ...spec({ dataset: 'referral_partners' }), format } })).status).toBe(403)
      expect((await one('reports/run', 'POST', { body: { ...spec({ metric: { kind: 'sum', column: 'cost_total' } }), format } })).status).toBe(403)
      expect((await one('reports/run', 'POST', { body: { template: 'payroll-by-person', format } })).status).toBe(403)
    }
    expect((await one('reports/run', 'GET', {})).body).toMatchObject({ full: false, forecast: false, labor: false })
    plan = null
    expect((await one('reports/run', 'POST', { body: spec({ dataset: 'referral_partners' }) })).status).not.toBe(403)
    expect((await one('reports/run', 'GET', {})).body).toMatchObject({ full: true, forecast: true })
  })
  it('the job’s commission figure is read while payroll OR job costs is on', async () => {
    const both = await planFor('growth', false)
    for (const [payroll, jobCosts, refused] of [[true, false, false], [false, true, false], [false, false, true]] as const) {
      plan = { ...both, payroll, jobCosts }
      expect((await one('ops/jobs/[id]/commission', 'GET', {})).body.code === 'feature_off').toBe(refused)
    }
  })
  it('the clock: turned off with people on it, they can still clock out; nobody can start', async () => {
    plan = await planFor('essentials', false)
    const tap = (action: string) => ({ tapId: 'tap-12345678', action, at: new Date().toISOString(), deviceNow: new Date().toISOString(), userIds: [UUID], jobId: UUID })
    expect((await one('time/clock', 'POST', { body: tap('clock_in') })).body.code).toBe('feature_off')
    expect((await one('time/clock', 'POST', { body: tap('clock_out') })).body.code).not.toBe('feature_off')
  })
})

const PAGES: Array<[OrgFeature, string]> = [
  ['payroll', 'admin/payroll/layout'], ['payroll', 'commissions/layout'], ['payroll', 'admin/bonuses/page'], ['payroll', 'admin/comp-plans/page'], ['payroll', 'admin/sisu/setter-ramp/page'], ['payroll', 'crew-bonuses/page'], ['payroll', 'my-pay/page'],
  ['jobCosts', 'admin/job-profit-tracker/page'], ['jobCosts', 'admin/suppliers/page'],
  ['fullReports', 'admin/goals/page'], ['fullReports', 'reports/coaching/page'],
  ['tradeBills', 'ops/bills/page'], ['timeTracking', 'admin/time/page'], ['equipment', 'equipment/page'], ['inventory', 'inventory/page'], ['canvassing', '(canvass-app)/layout'], ['incentives', 'sisu/page'], ['incentives', 'sisu/contests/page'],
]
describe('a direct link to a page', () => {
  it.each(PAGES)('%s: /%s goes to "Not in your plan" on Essentials, and is a plain 404 when the company turned it off itself', async (feature, page) => {
    const mod = (await import(`@/app/${page}`)) as { default: (p: unknown) => Promise<unknown> }
    const open = () => mod.default({ children: null, searchParams: {}, params }).then(() => 'opened', (e: Error) => e.message)
    // Setter ramp also belongs to door knocking: with neither it is a 404 before pay is asked about.
    plan = { ...(await planFor('essentials', page.includes('setter-ramp'))) }
    expect(await open()).toBe(`REDIRECT /not-in-plan?part=${feature}`)
    plan = null
    switches = { [feature]: false }
    expect(await open()).toBe('NOT_FOUND')
  })
  it('the page names the part and who to ask, with no upsell and no other company’s name', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const Page = (await import('@/app/not-in-plan/page')).default
    plan = await planFor('essentials', false)
    const html = renderToStaticMarkup(await Page({ searchParams: { part: 'payroll' } }))
    expect(html).toContain('Payroll &amp; commissions')
    expect(html).toContain('contact support')
    expect(html).not.toMatch(/ARX|\$|upgrade/i)
    await expect(Page({ searchParams: { part: 'nonsense' } })).rejects.toThrow('REDIRECT /today')
    plan = null
    await expect(Page({ searchParams: { part: 'payroll' } })).rejects.toThrow('REDIRECT /today')
  })
})

it('every route under a gated folder is in the table above (a new one must be gated)', () => {
  const root = join(process.cwd(), 'app/api')
  const routes: string[] = []
  const walk = (d: string) => {
    for (const f of readdirSync(join(root, d))) {
      if (statSync(join(root, d, f)).isDirectory()) walk(`${d}/${f}`)
      else if (f === 'route.ts') routes.push(d)
    }
  }
  for (const d of ['admin/payroll', 'admin/comp-plans', 'admin/comp-rates', 'admin/comp-plan-overlays', 'commissions', 'payroll', 'me/pay', 'admin/suppliers', 'ops/purchase-orders', 'ops/jobs/[id]/cost-lines', 'ops/jobs/[id]/cost-attachments', 'ops/jobs/[id]/supplier-orders', 'admin/goals', 'coaching', 'reports']) {
    expect([d, existsSync(join(root, d))]).toEqual([d, true])
    walk(d)
  }
  const known = new Set([...Object.values(API).flat(), ...Object.keys(OPEN)])
  expect(routes.filter((r) => !known.has(r))).toEqual([])
})
