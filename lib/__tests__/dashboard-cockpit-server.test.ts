/** @jest-environment node */
// The dashboard cockpit on the server (2026-12-23): the Division filter changes counts through the SAME loaders (job board rows,
// the Revenue report), money cards stay behind their gate, the charts' drill-down lists come from the same scoped rows, and the
// whole set of job-board cards reads the job board once. Every read is mocked; the gating and counting code is real.
const perms = { fullAccess: false, permissionNames: new Set<string>(), denied: new Set<string>() }
jest.mock('@/lib/effective-permissions', () => ({ resolveIsFieldRole: jest.fn(async () => false), resolveEffectivePermissionNames: jest.fn(async () => perms) }))
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: jest.fn(async () => ({ canJobBoard: true })) }))
jest.mock('@/lib/finance-access', () => ({ callerCanAccessJobBilling: jest.fn(async () => false) }))
jest.mock('@/lib/time-tracking-db', () => ({ loadClockState: jest.fn(), loadCrewSubIds: jest.fn(async () => ({ all: [], led: [] })), loadWorkSecondsByStop: jest.fn(async () => new Map()), loadWorkSecondsByJob: jest.fn(async () => new Map()) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
const trades = [
  { slug: 'roofing', label: 'Roofing', sort: 10, active: true, matchKeywords: null },
  { slug: 'gutters', label: 'Gutters', sort: 20, active: true, matchKeywords: null },
  { slug: 'siding', label: 'Siding', sort: 30, active: false, matchKeywords: null },
]
jest.mock('@/lib/org-trades', () => ({ ...jest.requireActual('@/lib/org-trades'), loadOrgTrades: jest.fn(async () => trades) }))
const visitRows: unknown[] = []
const loadVisitStatusRows = jest.fn(async (..._a: unknown[]) => visitRows)
const loadServicePlans = jest.fn(async () => ({ ready: true, plans: [] }))
const loadVisits = jest.fn(async () => [])
jest.mock('@/lib/service-plans-db', () => ({ ...jest.requireActual('@/lib/service-plans-db'), loadServicePlans: () => loadServicePlans(), loadVisits: () => loadVisits(), loadVisitStatusRows: (...a: unknown[]) => loadVisitStatusRows(...a) }))

const loadUnpaidInvoices = jest.fn(async () => ({ rows: [{ balanceCents: 5000, dueAt: null }], capped: false }))
jest.mock('@/lib/service-billing-db', () => ({ loadUnpaidInvoices: () => loadUnpaidInvoices(), loadReadyToBill: jest.fn(async () => { throw new Error('not read here') }) }))

// orgDb stand-in that APPLIES eq / in / gte / lte to the rows, so a filter that is not sent changes the count (a real test).
type Row = Record<string, unknown>
const tables: Record<string, Row[]> = {}
const reads: Array<{ table: string; ops: string[] }> = []
jest.mock('@/lib/supabase/org-db', () => ({
  orgDb: () => ({
    from: (table: string) => {
      const rec = { table, ops: [] as string[] }
      reads.push(rec)
      let rows = [...(tables[table] ?? [])]
      let head = false
      const q: Record<string, unknown> = {}
      q.select = (_c: string, o?: { head?: boolean }) => { head = !!o?.head; return q }
      q.eq = (c: string, v: unknown) => { rec.ops.push(`eq:${c}=${v}`); rows = rows.filter((r) => r[c] === v); return q }
      q.in = (c: string, v: unknown[]) => { rec.ops.push(`in:${c}`); rows = rows.filter((r) => v.includes(r[c])); return q }
      q.gte = (c: string, v: string) => { rows = rows.filter((r) => typeof r[c] === 'string' && (r[c] as string) >= v); return q }
      q.lte = (c: string, v: string) => { rows = rows.filter((r) => typeof r[c] === 'string' && (r[c] as string) <= v); return q }
      for (const m of ['order', 'limit', 'neq', 'is', 'lt', 'or']) q[m] = () => q
      q.not = (c: string, op: string, v: string) => { if (op === 'in') { const out = v.slice(1, -1).split(','); rows = rows.filter((r) => !out.includes(r[c] as string)) } return q }
      q.range = (a: number, b: number) => { rows = rows.slice(a, b + 1); return q }
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: head ? null : rows, error: null, count: rows.length }).then(ok)
      return q
    },
  }),
}))
const runReport = jest.fn()
jest.mock('@/lib/reporting/run', () => {
  const actual = jest.requireActual('@/lib/reporting/run')
  return { ...actual, runReport: (...a: unknown[]) => runReport(...a), buildReportContext: jest.fn(async () => ({ orgId: 'o1', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null })) }
})

import { resolveOpsAccess } from '@/lib/ops-access'
import { loadDashboardCardData, loadRoleDashboard, resolvePageFilters, type ActiveDashboardFilters } from '@/lib/dashboard-cards-server'
import { DRILL_CAP } from '@/lib/dashboard-role-loaders'
import { DASHBOARD_CARDS, cardsForViewer, dashboardCardByKey, type ChartData, type DashboardAudience, type LeaderboardData, type TileData } from '@/lib/dashboard-cards'
import { resolveOrgProfile } from '@/lib/org-profile'
import { zonedDayBounds } from '@/lib/reporting/report-spec'

// The trade facts (crew rows, signed scope) the board filters by; a job not named here is just its own type.
const tradeFacts = new Map<string, unknown>()
jest.mock('@/lib/job-trades-db', () => ({ loadJobTradeFacts: jest.fn(async () => tradeFacts) }))

const admin = {} as never
const features = { ...resolveOrgProfile({ profile: { id: 'roofing', version: 6 } }).features, servicePlans: false }
const NOW = new Date('2026-12-23T15:00:00Z')
const owner = { id: 'u1', org_id: 'o1', role: 'admin', team_id: null }
const ownerViewer = { userId: 'u1', audiences: new Set(['owner'] as const), financials: true, books: true, ledSubIds: null }
const load = (keys: string[], filters: ActiveDashboardFilters | null, opts: { profile?: Record<string, unknown>; viewer?: typeof ownerViewer; feats?: typeof features } = {}) =>
  loadDashboardCardData(admin, { profile: (opts.profile ?? owner) as never, viewer: (opts.viewer ?? ownerViewer) as never, features: opts.feats ?? features, now: NOW, timeZone: 'America/New_York', filters, cards: keys.map((k) => ({ card: dashboardCardByKey(k)!, goal: null })) })
const ROOFING: ActiveDashboardFilters = { division: { slug: 'roofing', label: 'Roofing' }, span: null }
const job = (id: string, status: string, job_type: string | null, extra: Row = {}): Row => ({ id, job_number: `26-${id}`, status, job_type, address_text: `${id} Main St`, scheduled_date: '2026-12-28', completed_at: null, sale_amount: 1000, ...extra })

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  for (const k of Object.keys(tables)) delete tables[k]
  reads.length = 0
  visitRows.length = 0
  tradeFacts.clear()
  runReport.mockResolvedValue({ summary: { value: 3 }, rows: [], scanned: 3 })
  tables.production_jobs = [
    job('1', 'scheduled', 'roofing'), job('2', 'scheduled', 'gutters'), job('3', 'in_progress', 'roofing'), job('4', 'sold', 'mixed'),
    job('5', 'complete', 'roofing', { completed_at: '2026-12-10T15:00:00.000Z' }), job('6', 'collected', 'gutters', { completed_at: '2026-11-02T15:00:00.000Z' }),
    job('7', 'cancelled', 'roofing'),
  ]
})

describe('Division filter changes counts through the same loaders', () => {
  it('Jobs by stage: all divisions vs Roofing (cancelled never counted; a mixed job is in no single division)', async () => {
    const [all] = (await load(['jobs-by-stage'], null)) as LeaderboardData[]
    const [roof] = (await load(['jobs-by-stage'], ROOFING)) as LeaderboardData[]
    const n = (lb: LeaderboardData, id: string) => lb.rows.find((r) => r.id === id)?.values[0]
    expect([n(all, 'sold'), n(all, 'scheduled'), n(all, 'in_progress')]).toEqual([1, 2, 1])
    expect([n(roof, 'sold'), n(roof, 'scheduled'), n(roof, 'in_progress')]).toEqual([0, 1, 1])
  })
  it('Jobs finished: this week by default, the filter dates and division when set', async () => {
    const span = { from: '2026-12-01', to: '2026-12-31', label: 'Dec 1 – 31' }
    const [week] = (await load(['jobs-done-week'], null)) as TileData[]
    const [month] = (await load(['jobs-done-week'], { division: null, span })) as TileData[]
    const [roofMonth] = (await load(['jobs-done-week'], { division: ROOFING.division, span })) as TileData[]
    expect(week.value).toBe(0)
    expect(month.value).toBe(1)
    expect(month.label).toBe('Jobs finished')
    expect(roofMonth.value).toBe(1)
    const [gutterMonth] = (await load(['jobs-done-week'], { division: { slug: 'gutters', label: 'Gutters' }, span })) as TileData[]
    expect(gutterMonth.value).toBe(0)
  })
  it('Jobs in progress honors division (the same count query, one more eq)', async () => {
    const [all] = (await load(['projects-active'], null)) as TileData[]
    tables.production_jobs.push(job('8', 'in_progress', 'gutters'))
    const [roof] = (await load(['projects-active'], ROOFING)) as TileData[]
    expect(all.value).toBe(1)
    expect(roof.value).toBe(1)
    expect(reads.some((r) => r.ops.includes('eq:job_type=roofing'))).toBe(true)
  })
  it('Billed sends the trade filter to the Revenue report; Collected runs unfiltered and says "All divisions"', async () => {
    const out = await load(['billed-week', 'collected-week'], ROOFING)
    const specs = runReport.mock.calls.map((c) => c[2] as { metric: { column?: string }; filters: unknown[]; alsoSum?: string[] })
    const billed = specs.find((s) => s.metric.column === 'billed')!
    const collected = specs.find((s) => s.metric.column === 'collected')!
    expect(billed.filters).toEqual([{ column: 'trade', op: 'eq', value: 'Roofing' }])
    expect(collected.filters).toEqual([])
    // never folded into one run once their filters differ
    expect(billed.alsoSum ?? []).not.toContain('collected')
    expect((out.find((c) => c.key === 'collected-week') as TileData | undefined)?.filterNote).toBe('All divisions')
    expect((out.find((c) => c.key === 'billed-week') as TileData | undefined)?.filterNote).toBeUndefined()
  })
  it('a date filter replaces the card window with the filter days (company zone) and drops the trend line', async () => {
    const span = { from: '2026-11-24', to: '2026-12-23', label: 'Nov 24 – Dec 23' }
    const out = await loadDashboardCardData(admin, { profile: owner as never, viewer: ownerViewer as never, features, now: NOW, timeZone: 'America/New_York', compare: true, filters: { division: null, span }, cards: [{ card: dashboardCardByKey('dollars-sold-month')!, goal: null }] })
    expect(runReport).toHaveBeenCalledTimes(1)
    expect(runReport.mock.calls[0][3]).toEqual({ bounds: zonedDayBounds('sales', span.from, span.to, 'America/New_York') })
    expect((out[0] as TileData).label).toBe('Sold')
    expect((out[0] as TileData).previous).toBeUndefined()
  })
})

describe('charts', () => {
  it('Production progress: open jobs in the board\'s own stages, finished this month apart; division narrows it', async () => {
    // A sold job with an install date is Scheduled (as on the board), a finished one still to collect stays open, a paused one sits where it resumes.
    tables.production_jobs.push(job('8', 'sold', 'roofing', { scheduled_date: null }), job('9', 'on_hold', 'gutters', { scheduled_date: null, started_at: '2026-12-01T15:00:00Z' }))
    const [all] = (await load(['production-progress'], null)) as ChartData[]
    expect(all.segments.map((s) => [s.id, s.count])).toEqual([['to_schedule', 1], ['scheduled', 3], ['in_progress', 2], ['to_collect', 1]])
    expect(all.total).toBe(7)
    expect(all.finished).toMatchObject({ label: 'Finished this month', count: 1 })
    const [roof] = (await load(['production-progress'], ROOFING)) as ChartData[]
    expect(roof.total).toBe(4)
    expect(roof.finished?.count).toBe(1)
  })
  it('a finished, paid job in To collect says what the board says; unpaid says To collect', async () => {
    tables.production_jobs = [job('20', 'complete', 'roofing', { sale_amount: 100 }), job('21', 'complete', 'roofing', { sale_amount: 100 })]
    // The board's payment reads go through the admin client: the same fake tables.
    const fake = (jest.requireMock('@/lib/supabase/org-db') as { orgDb: () => { from: unknown } }).orgDb()
    Object.assign(admin as object, { from: fake.from })
    tables.job_payments = [{ id: 'p1', org_id: tables.production_jobs[0].org_id, job_id: '20', amount_cents: 10000, payment_type: 'payment', status: 'cleared', paid_at: '2026-12-01' }]
    const [p] = (await load(['production-progress'], null)) as ChartData[]
    const rows = p.segments.find((s) => s.id === 'to_collect')!.rows
    expect(rows.find((r) => r.id === 'job:20')!.detail).toContain('Paid — close out')
    expect(rows.find((r) => r.id === 'job:21')!.detail).toContain('To collect')
    delete (admin as { from?: unknown }).from
  })
  it('Production progress with a division uses the board\'s trade rule: a roof-and-gutters job is under Gutters too', async () => {
    tradeFacts.set('4', { crews: [{ trade: 'roofing', status: 'scheduled' }, { trade: 'gutters', status: 'scheduled' }] })
    const gutters: ActiveDashboardFilters = { division: { slug: 'gutters', label: 'Gutters' }, span: null }
    const [p] = (await load(['production-progress'], gutters)) as ChartData[]
    expect(p.segments.flatMap((s) => s.rows.map((r) => r.id)).sort()).toEqual(['job:2', 'job:4'])
    expect((await load(['production-progress'], ROOFING) as ChartData[])[0].total).toBe(4)
  })
  it('a status the board does not know waits in To schedule', async () => {
    tables.production_jobs.push(job('10', 'new_status', 'roofing'))
    const [p] = (await load(['production-progress'], null)) as ChartData[]
    expect(p.segments[0].rows.map((r) => r.id)).toEqual(['job:10'])
  })
  it('Work distribution: every active trade (0 included), "Several trades" for a mixed job, the picked division marked not filtered', async () => {
    const [d] = (await load(['work-distribution'], ROOFING)) as ChartData[]
    expect(d.segments.map((s) => [s.label, s.count])).toEqual([['Roofing', 3], ['Gutters', 1], ['Several trades', 1]])
    expect(d.selected).toBe('roofing')
    expect(d.filterNote).toBeUndefined()
  })
  it('service visits in the dates count by their trade (service companies only)', async () => {
    visitRows.push({ id: 'v1', status: 'completed', scheduledDate: '2026-12-05', trade: 'gutters', customerId: 'c1' }, { id: 'v2', status: 'cancelled', scheduledDate: '2026-12-06', trade: 'gutters', customerId: 'c1' })
    const [none] = (await load(['work-distribution'], null)) as ChartData[]
    expect(loadVisitStatusRows).not.toHaveBeenCalled()
    const [svc] = (await load(['work-distribution'], null, { feats: { ...features, servicePlans: true } })) as ChartData[]
    expect(loadVisitStatusRows.mock.calls[0][2]).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(svc.segments.find((s) => s.id === 'gutters')?.count).toBe((none.segments.find((s) => s.id === 'gutters')?.count ?? 0) + 1)
    expect(svc.segments.find((s) => s.id === 'gutters')?.rows.some((r) => r.href === '/customers/c1')).toBe(true)
  })
  it('the drill-down rows are the counted rows, link to their record, carry no money and are capped', async () => {
    tables.production_jobs = Array.from({ length: DRILL_CAP + 7 }, (_, i) => job(String(100 + i), 'scheduled', 'roofing'))
    const [p] = (await load(['production-progress'], null)) as ChartData[]
    const sched = p.segments.find((s) => s.id === 'scheduled')!
    expect(sched.count).toBe(DRILL_CAP + 7)
    expect(sched.rows).toHaveLength(DRILL_CAP)
    expect(sched.more).toBe(7)
    for (const r of sched.rows) {
      expect(Object.keys(r).sort()).toEqual(['detail', 'href', 'id', 'title'])
      expect(r.href).toMatch(/^\/ops\/jobs\/\d+$/)
      expect(`${r.title} ${r.detail}`).not.toMatch(/\$/)
    }
  })
  it('the job-board cards read the job board ONCE per page (stages, progress, distribution share it)', async () => {
    await load(['jobs-by-stage', 'production-progress', 'work-distribution'], ROOFING)
    expect(reads.filter((r) => r.table === 'production_jobs' && !r.ops.includes('in:id'))).toHaveLength(2) // open + finished, once each
    expect(reads.filter((r) => r.table === 'production_jobs' && r.ops.includes('in:id'))).toHaveLength(1) // and, with a division picked, the sold scope for the trade rule
    reads.length = 0
    // Jobs by stage alone (Today, a dashboard without the charts) reads only the open jobs, as before.
    await load(['jobs-by-stage'], null)
    expect(reads.filter((r) => r.table === 'production_jobs')).toHaveLength(1)
  })
})

describe('who sees the charts and the drill-down', () => {
  it('a work-category-limited person gets no company-wide chart (and so no drill-down list)', async () => {
    const out = await load(['production-progress', 'work-distribution'], null, { profile: { ...owner, role: 'operations', category_limit: ['residential'] } })
    expect(out).toEqual([])
  })
  it('sales reps and field roles never get the production charts; money cards need the money permission', () => {
    const list = ['production-progress', 'work-distribution', 'billed-week', 'jobs-by-stage'].map((key) => ({ key, goal: null }))
    const keys = (v: Parameters<typeof cardsForViewer>[1]) => cardsForViewer(list, v, features).map((x) => x.card.key)
    expect(keys({ audiences: new Set<DashboardAudience>(['sales']), financials: false })).toEqual([])
    expect(keys({ audiences: new Set<DashboardAudience>(), financials: false })).toEqual([])
    expect(keys({ audiences: new Set<DashboardAudience>(['office']), financials: false })).toEqual(['production-progress', 'work-distribution', 'jobs-by-stage'])
    expect(keys({ audiences: new Set<DashboardAudience>(['owner']), financials: false })).toEqual(['production-progress', 'work-distribution', 'jobs-by-stage'])
    expect(keys({ audiences: new Set<DashboardAudience>(['owner']), financials: true })).toEqual(['production-progress', 'work-distribution', 'billed-week', 'jobs-by-stage'])
  })
  it('a filtered load never adds a card the viewer may not see', async () => {
    const out = await load(['billed-week', 'production-progress'], ROOFING, { viewer: { ...ownerViewer, audiences: new Set<DashboardAudience>(['sales']) as never, financials: false } })
    expect(out).toEqual([])
  })
})

describe('resolvePageFilters', () => {
  it('reads the URL against the company trades: active ones offered, label passed to the loaders', async () => {
    const r = await resolvePageFilters(admin, 'o1', { division: 'gutters', dates: 'month' }, NOW)
    expect(r.divisions).toEqual([{ slug: 'roofing', label: 'Roofing' }, { slug: 'gutters', label: 'Gutters' }])
    expect(r.active).toEqual({ division: { slug: 'gutters', label: 'Gutters' }, span: { from: '2026-12-01', to: '2026-12-31', label: 'Dec 1 – 31' } })
    expect((await resolvePageFilters(admin, 'o1', { division: 'plumbing' }, NOW)).active.division).toBeNull()
  })
})

describe('category limits, one card per number, links', () => {
  const span = { from: '2026-12-01', to: '2026-12-31', label: 'Dec 1 – 31' }
  const limited = { ...owner, role: 'operations', category_limit: ['residential'] }
  // ("Weather and work" is left out of this list: it carries no data; its own routes apply the person's category limit.)
  it('a limited person gets no card from ANY loader; an unlimited one does', async () => {
    const feats = { ...features, servicePlans: true }
    const keys = DASHBOARD_CARDS.filter((c) => (c.source.kind === 'loader' && c.source.loader !== 'crewDay' && c.source.loader !== 'weather') || c.source.kind === 'widget').map((c) => c.key)
    expect(await load(keys, null, { profile: limited, feats })).toEqual([])
    expect(loadUnpaidInvoices).not.toHaveBeenCalled()
    expect(loadServicePlans).not.toHaveBeenCalled()
    expect(loadVisits).not.toHaveBeenCalled()
    expect((await load(['unpaid-overdue', 'active-plans', 'visits-done-week'], null, { feats })).map((c) => c.key)).toEqual(['unpaid-overdue', 'active-plans', 'visits-done-week'])
  })
  it('"Weather and work" is left out for someone without the job board (never an empty cell)', async () => {
    expect((await load(['weather-work'], null, {})).map((c) => c.key)).toEqual(['weather-work'])
    ;(resolveOpsAccess as jest.Mock).mockResolvedValue({ canJobBoard: false })
    expect(await load(['weather-work'], null, {})).toEqual([])
    ;(resolveOpsAccess as jest.Mock).mockResolvedValue({ canJobBoard: true })
  })
  it('a limited crew member keeps their own crew visits', async () => {
    const viewer = { ...ownerViewer, audiences: new Set<DashboardAudience>(['crew']) as never, financials: false, books: false, ledSubIds: ['s1'] as never }
    expect((await load(['visits-done-week'], null, { profile: limited, viewer, feats: { ...features, servicePlans: true } })).map((c) => c.key)).toEqual(['visits-done-week'])
  })
  it('with role dashboards off, Operations overview is left out for a limited person', async () => {
    const run = (p: Record<string, unknown>) => loadRoleDashboard(admin, { ...p, dashboard_view: 'ops' } as never, { profile: { id: 'roofing' } }, features, NOW, { standing: true, timeZone: 'America/New_York', filters: { division: null, span } })
    const free = await run({ ...owner, role: 'operations' })
    expect(free?.cards.find((c) => c.kind === 'widget')?.filterNote).toBe('Its own dates')
    const cut = await run(limited)
    expect(cut).not.toBeNull()
    expect(cut?.cards.some((c) => c.kind === 'widget')).toBe(false)
    expect(cut?.layout).not.toContain('ops-overview')
  })
  it('classic sections carry the note', async () => {
    const r = await loadRoleDashboard(admin, owner as never, { profile: { id: 'roofing' } }, features, NOW, { standing: true, timeZone: 'America/New_York', filters: { division: ROOFING.division, span } })
    expect(r?.cards.find((c) => c.kind === 'classic')?.filterNote).toBe('All divisions · Its own dates')
  })
  it('dates picked: one Billed card, one Collected card; without dates all stay', async () => {
    const keys = ['billed-7d', 'billed-week', 'revenue-month', 'collected-week', 'collected-month']
    expect((await load(keys, { division: null, span })).map((c) => (c as TileData).label)).toEqual(['Billed', 'Collected'])
    expect(await load(keys, null)).toHaveLength(5)
    expect(await load(keys, ROOFING)).toHaveLength(5)
  })
  it('a filtered number is marked, Financial performance says it is not filtered, and "See them all" keeps the division', async () => {
    const out = await load(['billed-week', 'collected-week', 'production-progress'], ROOFING)
    expect((out[0] as TileData).filtered).toBe(true)
    expect((out[1] as TileData).filtered).toBeUndefined()
    expect((out[2] as ChartData).segments[0].allHref).toBe('/ops?trade=roofing')
    const [all] = (await load(['production-progress'], null)) as ChartData[]
    expect(all.segments[0].allHref).toBe('/ops')
  })
})
