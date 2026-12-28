/**
 * @jest-environment node
 *
 * PostgREST answers with at most 1,000 rows, whatever `.limit()` asked. Every screen here is fed 1,001 and more.
 */
import { NextRequest } from 'next/server'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
let tables: Record<string, any[]> = {}
let client: any
let inFlight = 0
let peak = 0
const open: Record<string, number> = {}
/** Most requests in flight at once, per table. */
let tablePeak: Record<string, number> = {}
/** Every insert sent: its rows and options. An entry in `refuse` answers the next one as the database would. */
let inserted: Array<{ table: string; rows: any[]; options: any }> = []
let refuse: Array<{ code: string; message: string }> = []
/** Table reads in the order they were sent, with the ids each asked for. */
let sent: Array<{ table: string; ids?: string[] }> = []

/** The fake behind PostgREST's cap, counting requests in flight (each answers a tick after it is sent). */
function load(seed: Record<string, any[]>) {
  tables = seed
  const db = createFakeDb(seed, { maxRows: 1000 })
  const inner = db.client as any
  const watch = (query: any, seen: { table: string; ids?: string[] }): any =>
    new Proxy(query, {
      get(target, prop: string) {
        if (prop === 'then') {
          return (ok: any, no: any) => {
            sent.push(seen)
            inFlight++
            peak = Math.max(peak, inFlight)
            open[seen.table] = (open[seen.table] ?? 0) + 1
            tablePeak[seen.table] = Math.max(tablePeak[seen.table] ?? 0, open[seen.table])
            return new Promise((go) => setTimeout(go, 1)).then(() => target).finally(() => { inFlight--; open[seen.table]-- }).then(ok, no)
          }
        }
        return (...args: any[]) => {
          if (prop === 'insert') {
            inserted.push({ table: seen.table, rows: [args[0]].flat(), options: args[1] })
            const error = refuse.shift()
            if (error) return Promise.resolve({ data: null, error })
          }
          if (prop === 'in' && Array.isArray(args[1]) && args[1].length > 6) seen.ids = args[1]
          const out = target[prop](...args)
          return out === target ? watch(target, seen) : out
        }
      },
    })
  client = { from: (t: string) => watch(inner.from(t), { table: t }), rpc: inner.rpc }
}

const n = <T,>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i))
const id = (prefix: string, i: number) => `${prefix}${String(i).padStart(5, '0')}`
const at = (minutesAgo: number) => new Date(Date.parse('2026-12-01T12:00:00Z') - minutesAgo * 60_000).toISOString()
const admin = { id: 'u1', org_id: ORG, role: 'admin', is_super_admin: false, custom_role_id: null, full_name: 'Owner', active: true }
let profile: any = admin

jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => client }))
jest.mock('@/lib/supabase/server', () => ({ createClient: () => client }))
jest.mock('@supabase/supabase-js', () => ({ createClient: () => client }))
jest.mock('@/lib/supabase/active-session', () => ({ getActiveSessionUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) }))
jest.mock('@/lib/auth', () => ({
  ...jest.requireActual('@/lib/auth'),
  requireAuth: async () => ({ profile, authUser: { id: 'u1' } }),
  requireAuthApi: async () => ({ profile, authUser: { id: 'u1' } }),
}))
jest.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined, getAll: () => [] }), headers: () => new Map() }))
jest.mock('next/navigation', () => ({ redirect: (u: string) => { throw new Error(`redirect ${u}`) }, notFound: () => { throw new Error('notFound') } }))
jest.mock('@/lib/effective-permissions', () => ({
  resolveEffectivePermissionNames: async () => ({ permissionNames: new Set() }),
  effectiveHasPermission: () => true,
  resolveIsFieldRole: async () => false,
}))
jest.mock('@/lib/inside-sales-follow-up', () => ({ ...jest.requireActual('@/lib/inside-sales-follow-up'), canViewInsideSalesFollowUp: () => true, getInsideSalesQueueState: () => ({ active: true, kind: 'storm', status: 'ready' }) }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: async () => ({ canJobBoard: true }) }))
jest.mock('@/lib/org-features-server', () => ({ ...jest.requireActual('@/lib/org-features-server'), getOrgFeatures: async () => ({}), isOrgFeatureOn: async () => false, orgFeatureOffResponse: async () => null }))
jest.mock('@/lib/permissions', () => ({ ...jest.requireActual('@/lib/permissions'), canAccessCustomerRecordsFromPermissionNames: () => true, canAccessReportsFromPermissionNames: () => true }))
jest.mock('@/lib/financials-access', () => ({ ...jest.requireActual('@/lib/financials-access'), hasFinancials: () => true }))

const request = (path: string) => {
  const r = new NextRequest(`https://crm.example${path}`, { headers: { cookie: 'sb-x-auth-token=%7B%22access_token%22%3A%22t%22%7D' } })
  return r
}

beforeAll(() => { process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co'; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'k' })
beforeEach(() => { inFlight = 0; peak = 0; sent = []; tablePeak = {}; inserted = []; refuse = []; profile = admin })

const longest = (table: string) => Math.max(0, ...sent.filter((s) => s.table === table).map((s) => s.ids?.length ?? 0))

const deals = (count: number) => n(count, (i) => ({ id: id('d', i), org_id: ORG, lead_id: id('l', i), customer_id: id('c', i), owner_user_id: 'u1', setter_user_id: null, status: i % 2 ? 'won' : 'open', created_at: at(i), address_text: `${i} Elm` }))

test('Inside Sales keeps the oldest deals and every note', async () => {
  const open = deals(1200).map((d) => ({ ...d, status: 'open' }))
  load({
    users: [admin],
    opportunities: open,
    leads: open.map((d, i) => ({ id: d.lead_id, org_id: ORG, homeowner_name: `Home ${i}` })),
    activities: n(1500, (i) => ({ id: id('a', i), opportunity_id: id('d', 1199), type: 'call', created_at: at(i), deleted_at: null, audience: null })),
  })
  const { GET } = await import('@/app/api/opportunities/inside-sales/route')
  const body = await (await GET(request('/api/opportunities/inside-sales'))).json()
  expect(body.counts.total).toBe(1200)
  const oldest = body.items.find((x: any) => x.id === id('d', 1199))
  expect(oldest.customerName).toBe('Home 1199')
  expect(oldest.attemptCount).toBe(1500)
  expect(longest('leads')).toBe(200)
  // One shared cap of twelve for everything the queue reads; the meeting sync's six chunks go side by side.
  expect(peak).toBe(12)
  expect(tablePeak.scheduled_appointments).toBeGreaterThanOrEqual(3)
})

test('Pipeline: all deals, at most twelve reads at a time, open deals read first, list order unchanged', async () => {
  const all = deals(2400)
  load({ users: [admin], opportunities: all, customers: all.map((d, i) => ({ id: d.customer_id, org_id: ORG, name: `Cust ${i}` })) })
  const { GET } = await import('@/app/api/opportunities/route')
  const body = await (await GET(request('/api/opportunities?full=true'))).json()
  expect(body.opportunities.map((o: any) => o.id)).toEqual(all.map((d) => d.id))
  expect(body.opportunities[2399].customers.name).toBe('Cust 2399')
  // Twelve related reads, plus the company profile read that runs beside the list.
  expect(peak).toBeLessThanOrEqual(13)
  expect(longest('customers')).toBe(200)
  const first = sent.find((s) => s.table === 'customers' && s.ids)!
  expect(first.ids!.every((c) => Number(c.slice(1)) % 2 === 0)).toBe(true)
})

test('Pipeline at a small company: every related read goes out in one wave', async () => {
  const all = deals(256)
  load({ users: [admin], opportunities: all })
  const { GET } = await import('@/app/api/opportunities/route')
  await GET(request('/api/opportunities?full=true'))
  // Four reads of two chunks of 200.
  expect(peak).toBeGreaterThanOrEqual(8)
})

const soldJobs = (count: number) => ({
  production_jobs: n(count, (i) => ({ id: id('j', i), org_id: ORG, job_number: `26-${i}`, status: 'sold', job_type: 'roofing', cancelled_at: null, created_at: at(i), created_by: 'u1', project_id: id('p', i) })),
  // Two accepted quotes a project: the newer one added siding, the older one gutters.
  proposals: n(count, (i) => [
    { id: id('old', i), org_id: ORG, project_id: id('p', i), accepted_at: at(10_000) },
    { id: id('new', i), org_id: ORG, project_id: id('p', i), accepted_at: at(1) },
  ]).flat(),
  proposal_line_items: n(count, (i) => [
    { id: id('g', i), proposal_id: id('old', i), name: '6" Seamless Gutters', category: 'addons' },
    { id: id('s', i), proposal_id: id('new', i), name: 'Vinyl Siding', category: 'addons' },
  ]).flat(),
  work_orders: [] as any[],
})

test('job trades: one quote read for all the jobs, the newest accepted quote, one batch of inserts', async () => {
  load(soldJobs(60))
  const { ensureJobTrades } = await import('@/lib/job-trades-db')
  await ensureJobTrades(client, ORG, n(60, (i) => id('j', i)))
  expect(sent.filter((s) => s.table === 'proposals')).toHaveLength(1)
  expect(inserted).toHaveLength(1)
  // A column a row leaves out keeps its default.
  expect(inserted[0].options).toEqual({ defaultToNull: false })
  expect(inserted[0].rows.map((r) => r.trade).filter((t) => t === 'siding')).toHaveLength(60)
  expect(inserted[0].rows.some((r) => r.trade === 'gutters')).toBe(false)
  expect(inserted[0].rows).toHaveLength(120)
})

test('job trades: a batch a concurrent load beat is sent again row by row', async () => {
  load(soldJobs(3))
  refuse = [{ code: '23505', message: 'duplicate key' }]
  const { ensureJobTrades } = await import('@/lib/job-trades-db')
  await ensureJobTrades(client, ORG, n(3, (i) => id('j', i)))
  expect(inserted.map((w) => w.rows.length)).toEqual([6, 1, 1, 1, 1, 1, 1])
})

test('Schedule reads the sold squares for all its jobs together, not forty at a time', async () => {
  const jobs = n(100, (i) => ({ id: id('j', i), org_id: ORG, job_number: `26-${i}`, status: 'sold', job_type: 'roofing', cancelled_at: null, created_at: at(i), created_by: 'u1', project_id: id('p', i) }))
  load({ users: [admin], production_jobs: jobs, work_orders: jobs.map((j, i) => ({ id: id('w', i), org_id: ORG, job_id: j.id, trade: 'roofing', trade_source: 'auto', status: 'pending', scheduled_date: null, created_at: at(i) })) })
  const { GET } = await import('@/app/api/ops/install-schedule/route')
  await GET(new Request('https://crm.example/api/ops/install-schedule?start=2026-12-07&end=2026-12-13&readOnly=1'))
  // ensureJobTrades' quote read and the squares reader's, one each.
  expect(sent.filter((s) => s.table === 'proposals' && s.ids?.length === 100).length).toBeGreaterThanOrEqual(1)
  expect(sent.filter((s) => s.table === 'proposals' && s.ids?.length === 40)).toHaveLength(0)
})

test('the id-list reads go 200 to a request', async () => {
  load({ opportunities: n(1100, (i) => ({ id: id('d', i), org_id: ORG, referral_partner_id: 'partner' })), orgs: [{ id: ORG, settings: {} }], production_jobs: n(500, (i) => ({ id: id('j', i), org_id: ORG, status: 'sold' })) })
  const { loadReferredJobs } = await import('@/lib/referral-partner-stats')
  await loadReferredJobs(client, ORG, ['partner'])
  expect(longest('projects')).toBe(200)
  const { loadQuotedDealIds } = await import('@/lib/pipeline-stage-db')
  await loadQuotedDealIds(client, ORG, n(500, (i) => ({ id: id('d', i), status: 'open' })))
  expect(longest('proposals')).toBe(200)
  const { buildScorecardPayload } = await import('@/lib/goals-scorecard')
  await buildScorecardPayload(client, ORG, '2026-11')
  expect(longest('job_payments')).toBe(200)
})

test('Customers: a buyer past the 1,000th project is not a prospect', async () => {
  const customers = n(400, (i) => ({ id: id('c', i), org_id: ORG, name: `P ${i}`, created_at: at(i) }))
  load({ users: [admin], customers, projects: n(1200, (i) => ({ id: id('p', i), org_id: ORG, customer_id: id('c', i % 400 === 399 ? 399 : Math.floor(i / 3)) })) })
  const Page = (await import('@/app/customers/page')).default as any
  const props = (await Page({ searchParams: {} })).props.children.props
  expect(props.listFailed).toBe(false)
  expect(props.customers.filter((c: any) => c.bought)).toHaveLength(400)
})

test('Dashboard counts projects in the database', async () => {
  load({ users: [admin], orgs: [{ id: ORG, settings: {} }], projects: n(1800, (i) => ({ id: id('p', i), org_id: ORG, owner_user_id: 'u1', status: i < 1500 ? 'open' : 'closed' })) })
  const Page = (await import('@/app/dashboard/page')).default as any
  const tree = await Page({ searchParams: {} })
  const find = (node: any): any => {
    if (!node || typeof node !== 'object') return null
    if (node.props?.stats) return node.props.stats
    for (const child of Object.values(node.props ?? node)) { const hit = find(child); if (hit) return hit }
    return null
  }
  expect(find(tree)).toMatchObject({ totalProjects: 1800, activeProjects: 1500 })
})

test('Schedule shows every job waiting for a date', async () => {
  const jobs = n(1300, (i) => ({ id: id('j', i), org_id: ORG, job_number: `26-${i}`, status: 'sold', job_type: 'roofing', cancelled_at: null, created_at: at(i), created_by: 'u1' }))
  load({
    users: [admin],
    production_jobs: jobs,
    work_orders: jobs.map((j, i) => ({ id: id('w', i), org_id: ORG, job_id: j.id, trade: 'roofing', trade_source: 'auto', status: 'pending', scheduled_date: null, created_at: at(i) })),
  })
  const { GET } = await import('@/app/api/ops/install-schedule/route')
  const body = await (await GET(new Request('https://crm.example/api/ops/install-schedule?start=2026-12-07&end=2026-12-13'))).json()
  expect(body.unscheduled).toHaveLength(1300)
  // Nothing is inserted twice: every job already had its trade, the 1,001st included.
  expect(tables.work_orders).toHaveLength(1300)
})

test('All work says when a source is cut', async () => {
  load({ work_orders: n(2100, (i) => ({ id: id('w', i), org_id: ORG, job_id: 'j1', work_order_type: 'install', trade: 'roofing', status: 'scheduled', scheduled_date: '2026-12-08' })), production_jobs: [{ id: 'j1', org_id: ORG, status: 'scheduled', cancelled_at: null }] })
  const { loadAllWork } = await import('@/lib/all-work-db')
  const out = await loadAllWork(client, ORG, '2026-12-07', '2026-12-13', { visits: false, appointments: false, timeZone: 'America/New_York' })
  expect(out.items).toHaveLength(2000)
  expect(out.capped).toContain('crews')
})

test('a referral partner is credited with every referral', async () => {
  load({ opportunities: n(1100, (i) => ({ id: id('d', i), org_id: ORG, referral_partner_id: 'partner' })) })
  const { loadReferredJobs } = await import('@/lib/referral-partner-stats')
  expect((await loadReferredJobs(client, ORG, ['partner'])).referredCount.get('partner')).toBe(1100)
})

test("a closer's own customers go past 1,000", async () => {
  const own = n(1100, (i) => ({ id: id('d', i), org_id: ORG, customer_id: id('c', i), owner_user_id: '00000000-0000-4000-8000-000000000009' }))
  load({ opportunities: own })
  const { closerCustomerIds } = await import('@/lib/closer-scope')
  const got = await closerCustomerIds(client, { scoped: true, userId: '00000000-0000-4000-8000-000000000009', orgId: ORG })
  expect(got!.size).toBe(1100)
})

test('low stock, lot jobs and your own pins are counted past 1,000', async () => {
  load({
    inventory_items: n(1100, (i) => ({ id: id('i', i), org_id: ORG, active: true, on_hand: 0, low_at: 5 })),
    production_jobs: n(1100, (i) => ({ id: id('j', i), org_id: ORG, status: 'sold', scheduled_date: null, cancelled_at: null, property_id: id('h', i) })),
    properties: n(1100, (i) => ({ id: id('h', i), org_id: ORG, community: 'Oak Ridge', lot: String(i), customer_id: 'b1' })),
    leads: n(1100, (i) => ({ id: id('l', i), org_id: ORG, owner_user_id: 'u1', created_at: new Date().toISOString(), lat: 35, canvass_disposition: 'no' })),
  })
  const { countLowStock } = await import('@/lib/inventory-db')
  expect(await countLowStock(client, ORG)).toBe(1100)
  const { loadLotJobsToSchedule } = await import('@/lib/lot-jobs-queue')
  expect((await loadLotJobsToSchedule(client, ORG)).byDevelopment).toEqual([{ name: 'Oak Ridge', count: 1100 }])
  const { GET } = await import('@/app/api/canvass/my-pins/route')
  const since = new Date(Date.now() - 86_400_000).toISOString()
  expect((await (await GET(new Request(`https://crm.example/api/canvass/my-pins?since=${since}`))).json()).pins).toHaveLength(1100)
})

test('Forecast averages every sale of the last 90 days', async () => {
  load({ users: [admin], orgs: [{ id: ORG, settings: {} }], production_jobs: n(1200, (i) => ({ id: id('j', i), org_id: ORG, status: 'sold', sale_amount: i < 1000 ? 100 : 700, sale_date: new Date().toISOString().slice(0, 10) })) })
  const { GET } = await import('@/app/api/reports/forecast/route')
  const body = await (await GET(request('/api/reports/forecast?period=quarter'))).json()
  expect(JSON.stringify(body)).toContain('1200 sales (last 90 days)')
})

test('Goals: collected money counts payments on jobs past the 1,000th', async () => {
  load({
    orgs: [{ id: ORG, settings: {} }],
    production_jobs: n(1100, (i) => ({ id: id('j', i), org_id: ORG, status: 'sold' })),
    job_payments: n(1100, (i) => ({ id: id('p', i), org_id: ORG, job_id: id('j', i), amount_cents: 100, funding_status: 'funded', paid_at: '2026-11-15' })),
  })
  const { buildScorecardPayload } = await import('@/lib/goals-scorecard')
  const out = await buildScorecardPayload(client, ORG, '2026-11')
  expect(out.kpis.find((k) => /collect/i.test(k.key))!.value).toBe(1100)
})

test("a week's time entries are all there past 1,000", async () => {
  load({ users: [admin], orgs: [{ id: ORG, settings: {} }], time_entries: n(1300, (i) => ({ id: id('t', i), org_id: ORG, user_id: 'u1', kind: 'work', started_at: new Date(Date.parse('2026-11-30T13:00:00Z') + i * 60_000).toISOString(), ended_at: new Date(Date.parse('2026-11-30T13:00:30Z') + i * 60_000).toISOString(), removed_at: null })) })
  const { loadTimeWeek } = await import('@/lib/time-tracking-db')
  const week = await loadTimeWeek(client, ORG, '2026-11-30', new Date('2026-12-10T12:00:00Z'))
  expect(week.people.flatMap((p) => p.entries ?? [])).toHaveLength(1300)
})

test('the audience rule finds the deals behind a feed longer than one request', async () => {
  load({ opportunities: n(1100, (i) => ({ id: id('d', i), org_id: ORG, owner_user_id: 'u1' })) })
  const { dealRefsFor } = await import('@/lib/threads/get-thread')
  expect((await dealRefsFor(client, ORG, n(1100, (i) => id('d', i)))).size).toBe(1100)
  expect(sent.every((s) => (s.ids?.length ?? 0) <= 100)).toBe(true)
  // Three chunks of two reads at once, not one chunk after another.
  expect(peak).toBe(6)
})
