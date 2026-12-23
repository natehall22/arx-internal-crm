/** @jest-environment node */
/**
 * The screens that used to read / write the database from the browser (always anonymous: the session cookie is httpOnly) now
 * go through server routes. One block per moved call: who may (permission, field-role deny first) and which company (a URL /
 * body id from another company finds nothing). Guard against new browser calls: no-browser-db-calls.test.ts.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
const ORG = 'org-1'
const OTHER = 'org-2'

let db: ReturnType<typeof createFakeDb>
let current: Row & { id: string; org_id: string; role: string }

jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/supabase/server', () => ({ createClient: () => db.client }))
jest.mock('@/lib/supabase/request-client', () => ({ getRequestAccessToken: () => 'tok', createRequestScopedClient: () => db.client }))
jest.mock('@/lib/auth', () => {
  class CompanyLookupUnavailableError extends Error {}
  return {
    CompanyLookupUnavailableError,
    requireAuthApi: async () => {
      if (!current) throw new Error('Unauthorized')
      return { authUser: { id: current.id }, profile: current }
    },
  }
})
jest.mock('next/headers', () => ({ headers: () => new Headers(), cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false }) }))

function seed(role: string, extra: Record<string, Row[]> = {}) {
  current = { id: 'u-me', org_id: ORG, role, custom_role_id: null, full_name: 'Me', active: true }
  db = createFakeDb({
    orgs: [{ id: ORG, name: 'Co', settings: { commission: { commission_period: 'weekly', week_start_day: 1 }, referral_bonus: 250 } }, { id: OTHER, name: 'Other', settings: {} }],
    users: [
      { id: 'u-me', org_id: ORG, role, custom_role_id: null, full_name: 'Me', active: true },
      { id: 'u-crew', org_id: ORG, role: 'operations', full_name: 'Ops', active: true },
      { id: 'u-x', org_id: OTHER, role: 'admin', full_name: 'Stranger', active: true },
    ],
    customers: [{ id: 'c-1', org_id: ORG, name: 'Ann' }, { id: 'c-x', org_id: OTHER, name: 'Theirs' }],
    production_jobs: [{ id: 'job-1', org_id: ORG, project_id: 'p-1', status: 'scheduled' }, { id: 'job-x', org_id: OTHER, project_id: null, status: 'scheduled' }],
    projects: [{ id: 'p-1', org_id: ORG }],
    work_orders: [
      { id: 'wo-1', org_id: ORG, job_id: 'job-1', trade: null, status: 'pending', title: 'Leak', created_at: '2026-12-01' },
      { id: 'wo-trade', org_id: ORG, job_id: 'job-1', trade: 'roofing', status: 'scheduled', title: 'Roof install', created_at: '2026-12-01' },
      { id: 'wo-x', org_id: OTHER, job_id: 'job-x', trade: null, status: 'pending', title: 'Theirs', created_at: '2026-12-01' },
    ],
    ...extra,
  })
}

const req = (url: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  new Request(`http://x${url}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }) as never

const writes = (table: string) => db.writes.filter((w) => w.table === table)

describe('work orders (POST /api/work-orders, PATCH /api/work-orders/[id], POST .../comments)', () => {
  test.each(['setter', 'canvasser', 'field_tech', 'inside_sales'])('a field role (%s) is refused before anything is written', async (role) => {
    seed(role)
    const { POST } = await import('@/app/api/work-orders/route')
    const res = await POST(req('/api/work-orders', { title: 'Fix', work_order_type: 'repair' }))
    expect(res.status).toBe(403)
    const { PATCH } = await import('@/app/api/work-orders/[id]/route')
    expect((await PATCH(req('/api/work-orders/wo-1', { status: 'completed' }, 'PATCH'), { params: { id: 'wo-1' } })).status).toBe(403)
    const { POST: COMMENT } = await import('@/app/api/work-orders/[id]/comments/route')
    expect((await COMMENT(req('/api/work-orders/wo-1/comments', { comment: 'hi' }), { params: { id: 'wo-1' } })).status).toBe(403)
    expect(db.writes).toHaveLength(0)
  })

  test('a person limited to some work categories is refused (the work order pages refuse them too)', async () => {
    seed('operations')
    current.category_limit = ['residential']
    const { POST } = await import('@/app/api/work-orders/route')
    expect((await POST(req('/api/work-orders', { title: 'Fix' }))).status).toBe(403)
  })

  test('admin creates one in their own company, as the signed-in person, with a history line', async () => {
    seed('admin')
    const { POST } = await import('@/app/api/work-orders/route')
    const res = await POST(req('/api/work-orders', { title: 'Fix gutter', work_order_type: 'repair', customer_id: 'c-1', job_id: 'job-1', assignee_type: 'user', assigned_user_id: 'u-crew', org_id: OTHER, created_by: 'u-x' }))
    expect(res.status).toBe(200)
    const ins = writes('work_orders')[0].rows[0]
    expect(ins).toMatchObject({ org_id: ORG, created_by: 'u-me', status: 'assigned', assigned_user_id: 'u-crew', customer_id: 'c-1', title: 'Fix gutter' })
    expect(writes('work_order_status_history')[0].rows[0]).toMatchObject({ new_status: 'assigned', changed_by: 'u-me' })
  })

  test.each([
    ['customer_id', { customer_id: 'c-x' }],
    ['job_id', { job_id: 'job-x' }],
    ['assigned_user_id', { assignee_type: 'user', assigned_user_id: 'u-x' }],
  ])('another company\'s %s is refused', async (field, extra) => {
    seed('admin')
    const { POST } = await import('@/app/api/work-orders/route')
    const res = await POST(req('/api/work-orders', { title: 'Fix', ...extra }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain(field)
    expect(writes('work_orders')).toHaveLength(0)
  })

  test('install / service-visit types cannot be created here', async () => {
    seed('admin')
    const { POST } = await import('@/app/api/work-orders/route')
    expect((await POST(req('/api/work-orders', { title: 'x', work_order_type: 'install' }))).status).toBe(400)
  })

  test('status change: own company only, never a crew trade, conditional on what the person saw', async () => {
    seed('admin')
    const { PATCH } = await import('@/app/api/work-orders/[id]/route')
    expect((await PATCH(req('/api/work-orders/wo-x', { status: 'completed' }, 'PATCH'), { params: { id: 'wo-x' } })).status).toBe(404)
    expect((await PATCH(req('/api/work-orders/wo-trade', { status: 'completed' }, 'PATCH'), { params: { id: 'wo-trade' } })).status).toBe(404)
    // Someone else moved it to in_progress after the page loaded "pending".
    expect((await PATCH(req('/api/work-orders/wo-1', { status: 'completed', expected: 'assigned' }, 'PATCH'), { params: { id: 'wo-1' } })).status).toBe(409)
    expect(writes('work_order_status_history')).toHaveLength(0)
    const ok = await PATCH(req('/api/work-orders/wo-1', { status: 'completed', expected: 'pending' }, 'PATCH'), { params: { id: 'wo-1' } })
    expect(ok.status).toBe(200)
    expect(db.tables.work_orders.find((w) => w.id === 'wo-1')).toMatchObject({ status: 'completed', completed_by: 'u-me' })
    expect(db.tables.work_orders.find((w) => w.id === 'wo-x')).toMatchObject({ status: 'pending' })
    expect(writes('work_order_status_history')[0].rows[0]).toMatchObject({ work_order_id: 'wo-1', old_status: 'pending', new_status: 'completed', changed_by: 'u-me' })
    expect((await PATCH(req('/api/work-orders/wo-1', { status: 'skipped' }, 'PATCH'), { params: { id: 'wo-1' } })).status).toBe(400)
  })

  test('comment: own company only, written as the signed-in person', async () => {
    seed('admin')
    const { POST } = await import('@/app/api/work-orders/[id]/comments/route')
    expect((await POST(req('/api/work-orders/wo-x/comments', { comment: 'hi' }), { params: { id: 'wo-x' } })).status).toBe(404)
    expect((await POST(req('/api/work-orders/wo-1/comments', { comment: '  ' }), { params: { id: 'wo-1' } })).status).toBe(400)
    const res = await POST(req('/api/work-orders/wo-1/comments', { comment: 'On my way', is_internal: true, user_id: 'u-x' }), { params: { id: 'wo-1' } })
    expect(res.status).toBe(200)
    expect(writes('work_order_comments')[0].rows[0]).toMatchObject({ org_id: ORG, work_order_id: 'wo-1', user_id: 'u-me', comment: 'On my way', is_internal: true })
  })
})

describe('job page Work orders card (GET /api/ops/jobs/[id]/work-orders)', () => {
  test('field role refused; another company\'s job is not found; crews (trades) are not listed', async () => {
    seed('setter')
    const { GET } = await import('@/app/api/ops/jobs/[id]/work-orders/route')
    expect((await GET(req('/x'), { params: { id: 'job-1' } })).status).toBe(403)
    seed('admin')
    expect((await GET(req('/x'), { params: { id: 'job-x' } })).status).toBe(404)
    const res = await GET(req('/x'), { params: { id: 'job-1' } })
    expect(res.status).toBe(200)
    const ids = ((await res.json()).workOrders as Row[]).map((w) => w.id)
    expect(ids).toEqual(['wo-1'])
  })
})

describe('dashboard commission card (GET /api/commissions/mine)', () => {
  test('only the caller\'s own rows in their own company', async () => {
    seed('closer', {
      commissions: [
        { id: 'm1', org_id: ORG, user_id: 'u-me', total_amount: 100, status: 'pending', commission_period: '2026-12-01', created_at: '2026-12-01' },
        { id: 'm2', org_id: ORG, user_id: 'u-crew', total_amount: 777, status: 'pending', commission_period: '2026-12-01', created_at: '2026-12-01' },
        { id: 'm3', org_id: OTHER, user_id: 'u-me', total_amount: 999, status: 'pending', commission_period: '2026-12-01', created_at: '2026-12-01' },
      ],
    })
    const { GET } = await import('@/app/api/commissions/mine/route')
    const res = await GET(req('/api/commissions/mine?since=2026-01-01'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect((body.recent as Row[]).map((r) => r.id)).toEqual(['m1'])
    expect(JSON.stringify(body)).not.toMatch(/777|999/)
    expect(body.role).toBe('closer')
    expect((await GET(req('/api/commissions/mine?since=x'))).status).toBe(400)
  })
})

describe('canvass stats (GET /api/canvass/my-pins)', () => {
  test('own pins only, in own company, recent window only', async () => {
    const now = new Date().toISOString()
    seed('setter', {
      leads: [
        { id: 'l1', org_id: ORG, owner_user_id: 'u-me', lat: 1, canvass_disposition: 'hot_lead', created_at: now },
        { id: 'l2', org_id: ORG, owner_user_id: 'u-crew', lat: 1, canvass_disposition: 'go_back', created_at: now },
        { id: 'l3', org_id: OTHER, owner_user_id: 'u-me', lat: 1, canvass_disposition: 'not_home', created_at: now },
        { id: 'l4', org_id: ORG, owner_user_id: 'u-me', lat: null, canvass_disposition: 'not_home', created_at: now },
      ],
    })
    const { GET } = await import('@/app/api/canvass/my-pins/route')
    const since = new Date(Date.now() - 86400000).toISOString()
    const res = await GET(req(`/api/canvass/my-pins?since=${since}`))
    expect(res.status).toBe(200)
    expect(((await res.json()).pins as Row[]).map((p) => p.canvass_disposition)).toEqual(['hot_lead'])
    expect((await GET(req(`/api/canvass/my-pins?since=2020-01-01T00:00:00Z`))).status).toBe(400)
  })
})

describe('unpaid referrals alert (GET /api/referrals/unpaid)', () => {
  const referrals = [
    { id: 'r1', org_id: ORG, status: 'installed', paid_at: null, install_date: '2026-01-01', bonus_amount: 250, referred_name: 'A' },
    { id: 'r2', org_id: OTHER, status: 'installed', paid_at: null, install_date: '2026-01-01', bonus_amount: 999, referred_name: 'B' },
    { id: 'r3', org_id: ORG, status: 'installed', paid_at: '2026-02-01', install_date: '2026-01-01', bonus_amount: 50, referred_name: 'C' },
  ]
  test.each(['setter', 'closer', 'field_tech'])('%s gets an empty list', async (role) => {
    seed(role, { referrals })
    const { GET } = await import('@/app/api/referrals/unpaid/route')
    expect((await (await GET()).json()).referrals).toEqual([])
  })
  test('a manager sees only their company\'s unpaid ones', async () => {
    seed('sales_manager', { referrals })
    const { GET } = await import('@/app/api/referrals/unpaid/route')
    expect(((await (await GET()).json()).referrals as Row[]).map((r) => r.id)).toEqual(['r1'])
  })
})

describe('new-lead form default bonus (GET /api/referrals/for-new-lead)', () => {
  test('reads the caller\'s own company setting', async () => {
    seed('setter')
    const { GET } = await import('@/app/api/referrals/for-new-lead/route')
    expect(await (await GET()).json()).toEqual({ defaultBonus: 250 })
    current.org_id = OTHER
    expect(await (await GET()).json()).toEqual({ defaultBonus: null })
  })
})

describe('closer queue order (PUT /api/admin/team-closer-queue priority)', () => {
  test('only a whole number is saved, only in the caller\'s company', async () => {
    seed('admin', { team_closer_queue: [{ id: 'q1', org_id: ORG, priority: 3 }, { id: 'qx', org_id: OTHER, priority: 3 }] })
    const { PUT } = await import('@/app/api/admin/team-closer-queue/route')
    expect((await PUT(req('/x', { id: 'q1', priority: 'drop' }, 'PUT'))).status).toBe(400)
    expect((await PUT(req('/x', { id: 'qx', priority: 0 }, 'PUT'))).status).toBe(200)
    expect(db.tables.team_closer_queue.find((r) => r.id === 'qx')?.priority).toBe(3)
    expect((await PUT(req('/x', { id: 'q1', priority: 0 }, 'PUT'))).status).toBe(200)
    expect(db.tables.team_closer_queue.find((r) => r.id === 'q1')?.priority).toBe(0)
  })
  test('a closer cannot reorder the queue', async () => {
    seed('closer', { team_closer_queue: [{ id: 'q1', org_id: ORG, priority: 3 }] })
    const { PUT } = await import('@/app/api/admin/team-closer-queue/route')
    expect((await PUT(req('/x', { id: 'q1', priority: 0 }, 'PUT'))).status).toBe(403)
  })
})

describe('job Photos & files receipts count (GET /api/ops/jobs/[id]/cost-lines attachmentCounts)', () => {
  test('counts only this company\'s live attachments', async () => {
    seed('admin', {
      job_cost_lines: [{ id: 'cl-1', org_id: ORG, job_id: 'job-1', description: 'Shingles', amount: 10, status: 'active', deleted_at: null, created_at: '2026-12-01' }],
      cost_attachments: [
        { id: 'a1', org_id: ORG, job_cost_line_id: 'cl-1', deleted_at: null },
        { id: 'a2', org_id: ORG, job_cost_line_id: 'cl-1', deleted_at: '2026-12-02' },
        { id: 'a3', org_id: OTHER, job_cost_line_id: 'cl-1', deleted_at: null },
      ],
    })
    const { GET } = await import('@/app/api/ops/jobs/[id]/cost-lines/route')
    const res = await GET(req('/x'), { params: { id: 'job-1' } })
    const body = await res.json()
    expect({ status: res.status, n: (body.costLines ?? []).length, counts: body.attachmentCounts }).toEqual({ status: 200, n: 1, counts: { 'cl-1': 1 } })
  })
})

describe('calendar Team view (GET /api/calendar/team-lanes)', () => {
  test('no team calendar access = 403, nothing read for them', async () => {
    seed('closer')
    const { GET } = await import('@/app/api/calendar/team-lanes/route')
    const res = await GET(Object.assign(req('/api/calendar/team-lanes?date=2026-12-23T12:00:00Z'), { nextUrl: new URL('http://x/api/calendar/team-lanes?date=2026-12-23T12:00:00Z') }))
    expect(res.status).toBe(403)
  })
  test('an admin gets lanes of their own company only', async () => {
    seed('admin', {
      users: [
        { id: 'u-me', org_id: ORG, role: 'admin', full_name: 'Me', active: true },
        { id: 'u-closer', org_id: ORG, role: 'closer', full_name: 'Cal', active: true },
        { id: 'u-x', org_id: OTHER, role: 'closer', full_name: 'Stranger', active: true },
      ],
    })
    const { GET } = await import('@/app/api/calendar/team-lanes/route')
    const res = await GET(Object.assign(req('/x'), { nextUrl: new URL('http://x/api/calendar/team-lanes?date=2026-12-23T12:00:00Z') }))
    expect(res.status).toBe(200)
    const names = ((await res.json()).closers as Row[]).map((c) => c.full_name)
    expect(names).toContain('Cal')
    expect(names).not.toContain('Stranger')
  })
})
