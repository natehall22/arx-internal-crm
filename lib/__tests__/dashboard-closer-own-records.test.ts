/** @jest-environment node */
/**
 * The Dashboard and Today cards follow the closers' own-records rule (owner, 2026-12-22): a job-board, billing or financials grant, or
 * an operations custom role on a sales_rep, never adds a company card. The permission, billing and scope code is real, over a fake
 * database; only the report runner and the list loaders are stood in for.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const runReport = jest.fn()
jest.mock('@/lib/reporting/run', () => ({
  ...jest.requireActual('@/lib/reporting/run'),
  runReport: (...a: unknown[]) => runReport(...a),
  buildReportContext: jest.fn(async (_a: unknown, p: { id: string }) => ({ orgId: 'o1', userId: p.id, scope: 'all', finance: true, canExport: true, scopedUserIds: null })),
}))
const loadUnpaidInvoices = jest.fn(async () => ({ rows: [{ balanceCents: 5000, dueAt: null }], capped: false }))
jest.mock('@/lib/service-billing-db', () => ({ loadUnpaidInvoices: () => loadUnpaidInvoices(), loadReadyToBill: jest.fn(async () => ({ rows: [], capped: false })) }))
const setUserPref = jest.fn(async (..._a: unknown[]) => ({ ok: true, found: true }))
jest.mock('@/lib/user-prefs', () => ({ setUserPref: (...a: unknown[]) => setUserPref(...a) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
// Today's visits with the REAL scope filter (lib/category-scope.ts), like loadVisits itself.
const visit = (id: string, customerId: string, planId: string | null) => ({ id, customer_id: customerId, service_plan_id: planId, assigned_user_id: null, status: 'scheduled', scheduledDate: '2026-12-16', subId: 's1', subName: 'Crew 1', planName: 'Mow' })
const VISITS = [visit('v1', 'c1', null), visit('v2', 'c2', null), visit('v3', 'c1', 'plan-b')]
jest.mock('@/lib/service-plans-db', () => ({
  ...jest.requireActual('@/lib/service-plans-db'),
  loadVisits: async (admin: never, orgId: string, o: { from: string; to: string; scope?: never }) => {
    const rows = o.from <= '2026-12-16' && o.to >= '2026-12-16' ? VISITS : []
    const { filterVisitsToScope } = jest.requireActual('@/lib/category-scope') as typeof import('@/lib/category-scope')
    return o.scope ? filterVisitsToScope(admin, orgId, o.scope, rows) : rows
  },
  loadVisitsPage: async () => ({ visits: VISITS, hasMore: false }),
}))

import { cardsForViewer, DASHBOARD_CARDS, dashboardCardByKey, type TileData } from '@/lib/dashboard-cards'
import { loadDashboardCardData, loadRoleDashboard, onOpsView, resolveDashboardViewer, saveUserDashboardLayout } from '@/lib/dashboard-cards-server'
import { loadTodayKpis } from '@/lib/today-cards-server'
import { loadPerformancePick, mayViewPulse } from '@/lib/today-pulse-server'
import { navContextFor } from '@/lib/nav-context'
import { resolveOrgProfile } from '@/lib/org-profile'
import { todayKindFor } from '@/lib/today'

const NOW = new Date('2026-12-16T15:00:00Z')
const A = 'closer-a'
const B = 'closer-b'
const lawn = resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 6 } })
const features = { ...lawn.features, servicePlans: true }
const ON = { profile: { id: 'lawn_landscape', version: 6 }, dashboardCards: { roleDashboards: true, ownerGoalType: 'both', salesGoalType: 'sales' } }
const COMPANY = ['ops-overview', 'jobs-today', 'projects-active', 'production-progress', 'work-distribution', 'unpaid-overdue', 'unpaid-count', 'ar-aging', 'collected-week', 'collected-month', 'billed-week', 'billed-7d', 'revenue-month', 'profit-month', 'projects-backlog', 'unbilled-visits', 'financial-performance', 'office-crews-today']

const GRANTS: Array<[string, string[], string | null]> = [
  ['job board', ['jobs:view'], null],
  ['billing', ['money:record'], null],
  ['financials', ['reports:financials'], null],
  ['all of them', ['jobs:view', 'jobs:edit', 'ops:dashboard:view', 'jobs:financials:view', 'money:record', 'reports:financials'], null],
  ['an operations custom role', [], 'cr-ops'],
]
const person = (role: string, extra: Record<string, unknown> = {}) => ({ id: A, org_id: 'o1', role, custom_role_id: null as string | null, team_id: null, category_limit: null, ...extra })
const named = (name: string) => ({ permission: { name } })

function db(grants: string[] = [], over: Record<string, Array<Record<string, unknown>>> = {}) {
  return createFakeDb({
    orgs: [{ id: 'o1', timezone: 'America/New_York', settings: ON }],
    custom_roles: [{ id: 'cr-ops', org_id: 'o1', name: 'Office', display_name: 'Office' }],
    role_permissions: ['jobs:view', 'ops:dashboard:view', 'money:record', 'reports:financials'].map((n) => ({ role_id: 'cr-ops', ...named(n) })),
    user_permissions: grants.map((n) => ({ user_id: A, ...named(n) })),
    customers: [{ id: 'c1', org_id: 'o1', name: 'Mine' }, { id: 'c2', org_id: 'o1', name: 'Other' }],
    opportunities: [
      { id: 'd1', org_id: 'o1', customer_id: 'c1', owner_user_id: A, setter_user_id: null, status: 'won' },
      { id: 'd2', org_id: 'o1', customer_id: 'c2', owner_user_id: B, setter_user_id: null, status: 'won' },
    ],
    service_plans: [{ id: 'plan-b', org_id: 'o1', sold_by_user_id: B, quote_approval_id: null }],
    ...over,
  }).client as never
}
const visitsLeft = async (admin: never, p: ReturnType<typeof person>) => {
  const viewer = await resolveDashboardViewer(admin, p)
  const [c] = await loadDashboardCardData(admin, { profile: p, viewer, cards: [{ card: dashboardCardByKey('visits-left-today')!, goal: null }], features, now: NOW })
  return (c as TileData).value
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  runReport.mockResolvedValue({ summary: { value: 3 }, rows: [], scanned: 3 })
})

describe.each(GRANTS)('a closer granted %s', (_label, grants, customRole) => {
  const closer = person('sales_rep', { custom_role_id: customRole })
  it('is the sales viewer and nothing more: no company card can be offered', async () => {
    const v = await resolveDashboardViewer(db(grants), closer)
    expect(Array.from(v.audiences)).toEqual(['sales'])
    expect([v.financials, v.books]).toEqual([false, false])
    const plain = await resolveDashboardViewer(db(), person('sales_rep'))
    const offered = (x: typeof v) => cardsForViewer(DASHBOARD_CARDS.map((c) => ({ key: c.key, goal: null })), x, features).map((c) => c.card.key)
    expect(offered(v)).toEqual(offered(plain))
    for (const k of COMPANY) expect(offered(v)).not.toContain(k)
  })
  it('saved layout: company cards saved before are dropped and never loaded; "Add a card" does not list them', async () => {
    const p = { ...closer, ui_prefs: { dashboardLayout: { role: 'sales', cards: [...COMPANY, 'visits-left-today'], movedIn: true } } }
    const out = await loadRoleDashboard(db(grants), p, ON, features, NOW)
    expect(out?.layout).toEqual(['visits-left-today'])
    expect(out?.cards.map((c) => c.key)).toEqual(['visits-left-today'])
    for (const k of COMPANY) expect(out?.offered.map((o) => o.key)).not.toContain(k)
    expect(loadUnpaidInvoices).not.toHaveBeenCalled()
    expect(runReport).not.toHaveBeenCalled()
  })
  it('"Add a card" on the server refuses each company card; their own cards still save', async () => {
    for (const k of COMPANY) expect(await saveUserDashboardLayout(db(grants), closer, ON, features, { cards: [k] })).toMatchObject({ ok: false, status: 400 })
    expect(setUserPref).not.toHaveBeenCalled()
    expect(await saveUserDashboardLayout(db(grants), closer, ON, features, { cards: ['win-rate'] })).toEqual({ ok: true })
  })
  it('visits left today counts their own: not another rep’s customer, nor a plan another rep sold', async () => {
    expect(await visitsLeft(db(grants), closer)).toBe(1)
  })
  it('Today: no billed or company number, own visits only; the panels’ later picks are refused', async () => {
    const admin = db(grants)
    const kpis = await loadTodayKpis(admin, closer, ON, features, { now: NOW, ownerTiles: lawn.today.ownerTiles })
    expect(kpis).toMatchObject({ role: 'sales', financials: false, performance: null, pulse: null })
    expect(kpis!.tiles.map((t) => t.key)).not.toEqual(expect.arrayContaining(['billed-7d']))
    expect(kpis!.tiles.find((t) => t.key === 'visits-left-today')?.value).toBe(1)
    expect(await mayViewPulse(admin, closer)).toBe(false)
    expect(await loadPerformancePick(admin, closer, { period: 'month', metric: 'revenue' } as never, NOW)).toBeNull()
  })
})

describe('the Ops view and the Operations page', () => {
  it('a closer set to the Ops view keeps the sales dashboard, not an empty page', async () => {
    const p = person('closer', { dashboard_view: 'ops' })
    expect(onOpsView(p)).toBe(false)
    const out = await loadRoleDashboard(db(['jobs:view']), p, { profile: { id: 'roofing', version: 6 } }, resolveOrgProfile({}).features, NOW, { standing: true })
    expect(out?.standing).toEqual({ opsView: false })
    expect(out?.classicSections.length).toBeGreaterThan(0)
    expect(out?.layout).not.toContain('ops-overview')
    expect(onOpsView(person('operations', { dashboard_view: 'ops' }))).toBe(true)
    expect(onOpsView(person('sales_manager', { dashboard_view: 'ops' }))).toBe(true)
  })
  it('the menu does not offer a closer the Operations page; operations and managers keep it', () => {
    const flag = (role: string, superAdmin = false) => navContextFor({ role, superAdmin, fullAccess: false, permissionNames: new Set(['jobs:view', 'ops:dashboard:view']), permsReady: true }).flags.canSeeOpsDashboard
    expect(['rep', 'sales_rep', 'closer'].map((r) => flag(r))).toEqual([false, false, false])
    expect(['operations', 'sales_manager', 'admin'].map((r) => flag(r))).toEqual([true, true, true])
    expect(flag('sales_rep', true)).toBe(true)
  })
  it('every closer role is a closer on Today, with the job board or not', () => {
    for (const role of ['rep', 'sales_rep', 'closer']) expect(todayKindFor({ role, isSuperuser: false, canJobBoard: true })).toBe('closer')
  })
})

describe('nobody else loses anything', () => {
  it.each([['owner', ['owner']], ['admin', ['owner']]] as const)('%s: the owner cards, money included, every visit', async (role, audiences) => {
    const v = await resolveDashboardViewer(db(), person(role))
    expect([Array.from(v.audiences), v.financials, v.books]).toEqual([[...audiences], true, true])
    expect(await visitsLeft(db(), person(role))).toBe(3)
  })
  it('a super admin whose role says sales_rep is the owner', async () => {
    const v = await resolveDashboardViewer(db(), person('sales_rep', { is_super_admin: true, active: true }))
    expect(Array.from(v.audiences)).toEqual(['owner'])
    expect(await visitsLeft(db(), person('sales_rep', { is_super_admin: true, active: true }))).toBe(3)
  })
  it('operations: the office and billing cards, the operations overview and every visit; financials when granted', async () => {
    const p = person('operations')
    const v = await resolveDashboardViewer(db(), p)
    expect(Array.from(v.audiences).sort()).toEqual(['billing', 'office'])
    expect([v.financials, v.books]).toEqual([false, true])
    expect((await resolveDashboardViewer(db(['reports:financials']), p)).financials).toBe(true)
    expect(await visitsLeft(db(), p)).toBe(3)
    const [w] = await loadDashboardCardData(db(), { profile: p, viewer: v, cards: [{ card: dashboardCardByKey('ops-overview')!, goal: null }], features, now: NOW })
    expect(w).toMatchObject({ kind: 'widget' })
  })
  it('an office custom role on a base role that is not a closer keeps the office cards', async () => {
    const v = await resolveDashboardViewer(db(), person('custom', { custom_role_id: 'cr-ops' }))
    expect(Array.from(v.audiences).sort()).toEqual(['billing', 'office'])
    expect([v.financials, v.books]).toEqual([true, true])
  })
  it('a sales manager keeps a billing and financials grant, and the whole company’s visits', async () => {
    const p = person('sales_manager')
    const v = await resolveDashboardViewer(db(['money:record', 'reports:financials']), p)
    expect(Array.from(v.audiences).sort()).toEqual(['billing', 'sales'])
    expect([v.financials, v.books]).toEqual([true, true])
    expect(await visitsLeft(db(), p)).toBe(3)
  })
  it('a closer on a crew keeps the crew’s day', async () => {
    const admin = db(['money:record'], { crew_members: [{ org_id: 'o1', user_id: A, sub_id: 's1', is_lead: true }], sub_contractors: [{ id: 's1', org_id: 'o1', active: true }] })
    const v = await resolveDashboardViewer(admin, person('sales_rep'))
    expect([Array.from(v.audiences), v.ledSubIds, v.books]).toEqual([['sales', 'crew'], ['s1'], false])
  })
})
