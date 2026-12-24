/** @jest-environment node */
// Role dashboards on the server: who gets which preset, the saved layout filtered by what the person may see, the one writer of
// the layout and of the company settings, and the goal card's numbers. Every read is mocked; the gating code is real.
const perms = { fullAccess: false, permissionNames: new Set<string>(), denied: new Set<string>() }
jest.mock('@/lib/effective-permissions', () => ({ resolveIsFieldRole: jest.fn(async () => false), resolveEffectivePermissionNames: jest.fn(async () => perms) }))
const ops = { canJobBoard: false }
jest.mock('@/lib/ops-access', () => ({ resolveOpsAccess: jest.fn(async () => ops) }))
const mergeOrgSettings = jest.fn(async (..._a: unknown[]) => ({ error: null }))
jest.mock('@/lib/org-settings', () => ({ mergeOrgSettings: (...a: unknown[]) => mergeOrgSettings(...a) }))
jest.mock('@/lib/finance-access', () => ({ callerCanAccessJobBilling: jest.fn(async () => false) }))
jest.mock('@/lib/time-tracking-db', () => ({ loadClockState: jest.fn(), loadCrewSubIds: jest.fn(async () => ({ all: [], led: [] })), loadWorkSecondsByStop: jest.fn(async () => new Map()), loadWorkSecondsByJob: jest.fn(async () => new Map()) }))
const setUserPref = jest.fn(async (..._a: unknown[]) => ({ ok: true, found: true }))
jest.mock('@/lib/user-prefs', () => ({ setUserPref: (...a: unknown[]) => setUserPref(...a) }))
const getOrgMonthlyGoal = jest.fn(async (..._a: unknown[]): Promise<unknown> => ({ revenue_target: 190000, sales_target: 12 }))
jest.mock('@/lib/goals-scorecard', () => ({ getOrgMonthlyGoal: (...a: unknown[]) => getOrgMonthlyGoal(...a) }))
// A chainable stand-in for orgDb: every table answers from `tables` (rows) and records the filters it was given.
const tables: Record<string, unknown[]> = {}
const calls: Array<{ table: string; ops: string[] }> = []
const tableErrors: Record<string, { code: string; message: string } | undefined> = {}
const tableCounts: Record<string, number | undefined> = {}
jest.mock('@/lib/supabase/org-db', () => ({
  orgDb: () => ({
    from: (table: string) => {
      const rec = { table, ops: [] as string[] }
      calls.push(rec)
      const result = () => ({ data: tables[table] ?? [], error: tableErrors[table] ?? null, count: tableCounts[table] ?? (tables[table] ?? []).length })
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'in', 'lte', 'gte', 'or', 'order', 'limit', 'range', 'neq', 'is', 'not', 'lt']) q[m] = (...a: unknown[]) => { rec.ops.push(`${m}:${JSON.stringify(a[0])}`); return q }
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok)
      q.maybeSingle = async () => ({ data: (tables[table] ?? [])[0] ?? null, error: null })
      return q
    },
  }),
}))
const fetchPeriodMetricRows = jest.fn(async (..._a: unknown[]): Promise<unknown> => ({ doors: [], sets: [], sits: [], sales: [], calendar: [] }))
jest.mock('@/lib/reporting/period-metrics', () => ({ ...jest.requireActual('@/lib/reporting/period-metrics'), fetchPeriodMetricRows: (...a: unknown[]) => fetchPeriodMetricRows(...a) }))
const runReport = jest.fn()
jest.mock('@/lib/reporting/run', () => {
  const actual = jest.requireActual('@/lib/reporting/run')
  return { ...actual, runReport: (...a: unknown[]) => runReport(...a), buildReportContext: jest.fn(async () => ({ orgId: 'o1', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null })) }
})
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/today', () => ({ ...jest.requireActual('@/lib/today'), loadOwnerExceptions: jest.fn(async () => []), loadOpsQueues: jest.fn(async () => []), loadCloserQueues: jest.fn(async () => []), listUnsignedProposals: jest.fn(async () => []) }))
const loadOrgProfile = jest.fn()
jest.mock('@/lib/org-profile', () => {
  const actual = jest.requireActual('@/lib/org-profile')
  return { ...actual, loadOrgProfile: (...a: unknown[]) => loadOrgProfile(...a) }
})
jest.mock('@/lib/pipeline-stage-db', () => ({ loadViewerStageDeals: jest.fn(async () => []) }))
const loadVisitsPage = jest.fn(async (..._a: unknown[]): Promise<unknown> => ({ visits: [], hasMore: false }))
jest.mock('@/lib/service-plans-db', () => ({ ...jest.requireActual('@/lib/service-plans-db'), loadVisitsPage: (...a: unknown[]) => loadVisitsPage(...a) }))

import { ReportAccessError } from '@/lib/reporting/run'
import { cardBounds, dashboardWindow, loadRoleDashboard, opsHasRoleDashboard, roleCardsAllowed, saveDashboardRoleSettings, saveUserDashboardLayout } from '@/lib/dashboard-cards-server'
import { SCOREBOARD_CARD_KEY } from '@/lib/dashboard-roles'
import { dashboardCardByKey } from '@/lib/dashboard-cards'
import { resolveOrgProfile } from '@/lib/org-profile'

const admin = {} as never
const features = resolveOrgProfile({ profile: { id: 'roofing', version: 6 } }).features
const ON = { dashboardCards: { roleDashboards: true, ownerGoalType: 'both', salesGoalType: 'sales' } }
const NOW = new Date('2026-12-16T15:00:00Z')
const person = (role: string, extra: Record<string, unknown> = {}) => ({ id: 'u1', org_id: 'o1', role, custom_role_id: null, team_id: null, ...extra })

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  perms.fullAccess = false
  ops.canJobBoard = false
  for (const k of Object.keys(tables)) delete tables[k]
  for (const k of Object.keys(tableErrors)) delete tableErrors[k]
  for (const k of Object.keys(tableCounts)) delete tableCounts[k]
  calls.length = 0
  runReport.mockResolvedValue({ summary: { value: 3 }, rows: [], scanned: 3 })
  loadOrgProfile.mockResolvedValue(resolveOrgProfile({}))
})

describe('who gets which preset', () => {
  it('off = null for everyone (the company keeps its dashboard)', async () => {
    expect(await loadRoleDashboard(admin, person('admin'), {}, features, NOW)).toBeNull()
  })
  it('owner / admin → owner preset; operations with the job board → ops; a rep → sales', async () => {
    perms.fullAccess = true
    expect((await loadRoleDashboard(admin, person('admin'), ON, features, NOW))?.role).toBe('owner')
    perms.fullAccess = false
    ops.canJobBoard = true
    expect((await loadRoleDashboard(admin, person('operations'), ON, features, NOW))?.role).toBe('ops')
    ops.canJobBoard = false
    expect((await loadRoleDashboard(admin, person('sales_rep'), ON, features, NOW))?.role).toBe('sales')
  })
})

describe('allowed cards: a rep never sees money cards beyond their own, ops never sees money, the scoreboard follows its own rule', () => {
  it('a rep (no financials) cannot have profit, collected or unpaid cards; the scoreboard needs a team', async () => {
    const v = { userId: 'u1', audiences: new Set(['sales'] as const), financials: false, books: false }
    const allowed = roleCardsAllowed(v as never, features, { role: 'sales_rep', team_id: null })
    for (const k of ['profit-month', 'collected-month', 'ar-aging', 'needs-you', 'jobs-by-stage']) expect(allowed.has(k)).toBe(false)
    expect(allowed.has('monthly-goal')).toBe(true)
    expect(allowed.has(SCOREBOARD_CARD_KEY)).toBe(false)
    expect(roleCardsAllowed(v as never, features, { role: 'sales_rep', team_id: 't1' }).has(SCOREBOARD_CARD_KEY)).toBe(true)
  })
  it('ops (office) gets no card that needs money', () => {
    const allowed = roleCardsAllowed({ userId: 'u1', audiences: new Set(['office']), financials: false, books: false } as never, features, { role: 'operations' })
    for (const k of Array.from(allowed)) if (k !== SCOREBOARD_CARD_KEY) expect(dashboardCardByKey(k)?.money ?? null).toBeNull()
    expect(allowed.has('jobs-by-stage')).toBe(true)
  })
  it('an owner without reports:financials gets no profit or collected card', () => {
    const allowed = roleCardsAllowed({ userId: 'u1', audiences: new Set(['owner']), financials: false, books: false } as never, features, { role: 'admin' })
    expect(allowed.has('profit-month')).toBe(false)
    expect(allowed.has('collected-month')).toBe(false)
    expect(allowed.has(SCOREBOARD_CARD_KEY)).toBe(true)
  })
  it('a saved layout naming a forbidden card is filtered out and never loaded', async () => {
    const p = person('sales_rep', { ui_prefs: { dashboardLayout: { role: 'sales', cards: ['profit-month', 'monthly-goal', 'collected-month'], movedIn: true } } })
    const out = await loadRoleDashboard(admin, p, ON, features, NOW)
    expect(out?.layout).toEqual(['monthly-goal'])
    expect(out?.custom).toBe(true)
    // no Jobs (profit) or Revenue (collected) report ran
    for (const c of runReport.mock.calls) expect(['jobs', 'revenue']).not.toContain((c[2] as { dataset: string }).dataset)
  })
})

describe('the ONE writer of a person’s layout', () => {
  it('saves only allowed cards, tagged with the role; refuses a forbidden one; reset stores null', async () => {
    const p = person('sales_rep', { team_id: 't1' })
    expect(await saveUserDashboardLayout(admin, p, ON, features, { cards: ['win-rate', SCOREBOARD_CARD_KEY] })).toEqual({ ok: true })
    expect(setUserPref).toHaveBeenLastCalledWith(admin, { userId: 'u1', orgId: 'o1' }, 'dashboardLayout', { role: 'sales', cards: ['win-rate', SCOREBOARD_CARD_KEY], movedIn: true })
    expect(await saveUserDashboardLayout(admin, p, ON, features, { cards: ['profit-month'] })).toMatchObject({ ok: false, status: 400 })
    expect(setUserPref).toHaveBeenCalledTimes(1)
    expect(await saveUserDashboardLayout(admin, p, ON, features, null, { reset: true })).toEqual({ ok: true })
    expect(setUserPref).toHaveBeenLastCalledWith(admin, { userId: 'u1', orgId: 'o1' }, 'dashboardLayout', null)
  })
  it('refuses when role dashboards are off, or the person has no role preset', async () => {
    expect(await saveUserDashboardLayout(admin, person('sales_rep'), {}, features, { cards: [] })).toMatchObject({ ok: false, status: 403 })
    const { resolveIsFieldRole } = jest.requireMock('@/lib/effective-permissions') as { resolveIsFieldRole: jest.Mock }
    resolveIsFieldRole.mockResolvedValueOnce(true) // a setter
    expect(await saveUserDashboardLayout(admin, person('setter'), ON, features, { cards: [] })).toMatchObject({ ok: false, status: 403 })
    expect(setUserPref).not.toHaveBeenCalled()
  })
})

describe('company settings writer', () => {
  it('admins set goal types; only the owner flips the switch; flat keys at dashboardCards', async () => {
    expect(await saveDashboardRoleSettings(admin, 'o1', { salesGoalType: 'dollars' }, { owner: false, admin: true })).toMatchObject({ ok: true })
    expect(mergeOrgSettings).toHaveBeenLastCalledWith(admin, 'o1', { salesGoalType: 'dollars' }, { path: ['dashboardCards'] })
    expect(await saveDashboardRoleSettings(admin, 'o1', { roleDashboards: true }, { owner: false, admin: true })).toMatchObject({ ok: false, status: 403 })
    expect(await saveDashboardRoleSettings(admin, 'o1', { ownerGoalType: 'both' }, { owner: false, admin: false })).toMatchObject({ ok: false, status: 403 })
    expect(await saveDashboardRoleSettings(admin, 'o1', { roleDashboards: true }, { owner: true, admin: true })).toMatchObject({ ok: true })
    expect(mergeOrgSettings).toHaveBeenCalledTimes(2)
  })
})

describe('the goal card', () => {
  it('owner: company goal from Goals, reps’ ACTIVE goals added up, goal type from settings', async () => {
    perms.fullAccess = true
    tables.user_incentive_goals = [
      { user_id: 'r1', weekly_sales_target: 7, weekly_revenue_target: 7000, effective_from: '2026-01-01', effective_to: null },
      { user_id: 'gone', weekly_sales_target: 70, weekly_revenue_target: 70000, effective_from: '2026-01-01', effective_to: null },
      { user_id: 'mgr', weekly_sales_target: 70, weekly_revenue_target: 70000, effective_from: '2026-01-01', effective_to: null },
      { user_id: 'set', weekly_sales_target: 70, weekly_revenue_target: 70000, effective_from: '2026-01-01', effective_to: null },
    ]
    // The mock answers every row (it does not apply .eq/.in): the code's own rep check is what is tested. 'gone' is inactive (not returned).
    tables.users = [{ id: 'r1', role: 'sales_rep' }, { id: 'mgr', role: 'sales_manager' }, { id: 'set', role: 'setter' }]
    const p = person('admin', { ui_prefs: { dashboardLayout: { role: 'owner', cards: ['monthly-goal'], movedIn: true } } })
    const out = await loadRoleDashboard(admin, p, ON, features, NOW)
    const g = out!.cards[0]
    expect(g).toMatchObject({ kind: 'goal', whose: 'company', goalType: 'both', sales: { value: 3, goal: 12 }, dollars: { value: 3, goal: 190000 }, reps: { dollars: 31000, sales: 31, people: 1 }, setHref: '/admin/goals' })
    expect(getOrgMonthlyGoal).toHaveBeenCalledWith(admin, 'o1', '2026-12')
    // the month window is December in the company zone, as exact instants
    const bounds = runReport.mock.calls.map((c) => c[3]).find(Boolean)
    expect(bounds).toEqual({ bounds: { start: '2026-12-01T05:00:00.000Z', end: '2027-01-01T04:59:59.999Z' } })
  })
  it('a manager’s or setter’s own goal never inflates the reps’ coverage; the read asks for rep roles only', async () => {
    perms.fullAccess = true
    tables.user_incentive_goals = [
      { user_id: 'mgr', weekly_sales_target: 70, weekly_revenue_target: null, effective_from: '2026-01-01', effective_to: null },
      { user_id: 'set', weekly_sales_target: 70, weekly_revenue_target: null, effective_from: '2026-01-01', effective_to: null },
    ]
    tables.users = [{ id: 'mgr', role: 'sales_manager' }, { id: 'set', role: 'setter' }]
    const p = person('admin', { ui_prefs: { dashboardLayout: { role: 'owner', cards: ['monthly-goal'], movedIn: true } } })
    const g = (await loadRoleDashboard(admin, p, ON, features, NOW))!.cards[0]
    expect(g).toMatchObject({ reps: { sales: null, people: 0 } })
    expect(calls.find((c) => c.table === 'users')?.ops).toContain('in:"role"')
  })
  it('rep: their own goal only (no company goal, no reps check); dollars hidden when the runner fences amounts', async () => {
    tables.user_incentive_goals = [{ user_id: 'u1', weekly_sales_target: 7, weekly_revenue_target: null, effective_from: '2026-01-01', effective_to: null }]
    runReport.mockImplementation(async (_a: unknown, _c: unknown, spec: { metric: { kind: string } }) => {
      if (spec.metric.kind === 'sum') throw new ReportAccessError('no')
      return { summary: { value: 2 }, rows: [], scanned: 2 }
    })
    const p = person('sales_rep', { ui_prefs: { dashboardLayout: { role: 'sales', cards: ['monthly-goal'], movedIn: true } } })
    const g = (await loadRoleDashboard(admin, p, ON, features, NOW))!.cards[0]
    expect(g).toMatchObject({ kind: 'goal', whose: 'mine', goalType: 'sales', sales: { value: 2, goal: 31 }, dollars: null })
    expect(g).not.toHaveProperty('reps')
    expect(g).not.toHaveProperty('setHref')
    expect(getOrgMonthlyGoal).not.toHaveBeenCalled()
    // the rep's goal read is narrowed to the rep
    expect(calls.find((c) => c.table === 'user_incentive_goals')?.ops).toContain('in:"user_id"')
  })
})

describe('this month as exact instants, right on both clock-change months', () => {
  it('March (clocks go forward on the 8th): Mar 1 00:00 EST to Apr 1 00:00 EDT', () => {
    const win = dashboardWindow(new Date('2026-03-20T15:00:00Z'), 'America/New_York')
    expect(win.monthEnd).toBe('2026-03-31')
    expect(cardBounds(win, 'sales', 'month')).toEqual({ start: '2026-03-01T05:00:00.000Z', end: '2026-04-01T03:59:59.999Z' })
  })
  it('November (clocks go back on the 1st): Nov 1 00:00 EDT to Dec 1 00:00 EST; a day-dated view gets days', () => {
    const win = dashboardWindow(new Date('2026-11-20T15:00:00Z'), 'America/New_York')
    expect(cardBounds(win, 'sales', 'month')).toEqual({ start: '2026-11-01T04:00:00.000Z', end: '2026-12-01T04:59:59.999Z' })
    expect(cardBounds(win, 'revenue', 'month')).toEqual({ start: '2026-11-01', end: '2026-11-30' })
  })
})

describe('review round 1 fixes', () => {
  it('an operations-role person WITHOUT the job board gets no role preset (keeps the /ops/dashboard redirect)', async () => {
    ops.canJobBoard = false
    expect(await loadRoleDashboard(admin, person('operations'), ON, features, NOW)).toBeNull()
    expect(await saveUserDashboardLayout(admin, person('operations'), ON, features, { cards: [] })).toMatchObject({ ok: false, status: 403 })
  })
  it('a classic company keeps its classic sections as cards (not the scoreboard twice); a card company has none', () => {
    const v = { userId: 'u1', audiences: new Set(['sales']), financials: false, books: false } as never
    const classic = roleCardsAllowed(v, features, { role: 'sales_rep', team_id: 't1' }, { classicCompany: true })
    for (const k of ['classic-pay', 'classic-quick-stats', 'classic-my-goals', 'classic-progress', 'classic-account-overview']) expect(classic.has(k)).toBe(true)
    expect(classic.has(SCOREBOARD_CARD_KEY)).toBe(true)
    const cards = roleCardsAllowed(v, features, { role: 'sales_rep', team_id: 't1' })
    expect(cards.has('classic-pay')).toBe(false)
  })
  it('a rep at a classic company starts with their pay widget; it is drawn by the classic dashboard (classicSections)', async () => {
    const out = await loadRoleDashboard(admin, person('sales_rep'), ON, features, NOW)
    expect(out?.layout).toContain('classic-pay')
    expect(out?.classicSections).toEqual(['pay'])
    expect(out?.cards.find((c) => c.key === 'classic-pay')).toMatchObject({ kind: 'classic', section: 'pay' })
  })
  it('the owner’s hidden classic sections stay hidden on role dashboards too', async () => {
    const settings = { ...ON, dashboardCards: { ...ON.dashboardCards, cards: [{ key: 'classic-quick-stats' }] } }
    const out = await loadRoleDashboard(admin, person('sales_rep'), settings, features, NOW)
    expect(out?.layout).not.toContain('classic-pay')
    expect(out?.offered.map((o) => o.key)).not.toContain('classic-pay')
    expect(out?.offered.map((o) => o.key)).toContain('classic-quick-stats')
  })
  it('the Ops view chooser gets the operations dashboard card first', async () => {
    perms.fullAccess = true
    const out = await loadRoleDashboard(admin, person('admin', { dashboard_view: 'ops' }), ON, features, NOW)
    expect(out?.layout[0]).toBe('ops-overview')
    expect(out?.cards[0]).toMatchObject({ kind: 'widget', widget: 'ops-dashboard' })
  })
  it('deals by stage: a sales manager sees their OWN deals (asked as a rep), an owner the company', async () => {
    const { loadViewerStageDeals } = jest.requireMock('@/lib/pipeline-stage-db') as { loadViewerStageDeals: jest.Mock }
    await loadRoleDashboard(admin, person('sales_manager', { ui_prefs: { dashboardLayout: { role: 'sales', cards: ['deals-by-stage'], movedIn: true } } }), ON, features, NOW)
    expect(loadViewerStageDeals.mock.calls[0][1]).toMatchObject({ id: 'u1', role: 'sales_rep', is_super_admin: false })
    perms.fullAccess = true
    await loadRoleDashboard(admin, person('admin', { ui_prefs: { dashboardLayout: { role: 'owner', cards: ['deals-by-stage'], movedIn: true } } }), ON, features, NOW)
    expect(loadViewerStageDeals.mock.calls[1][1]).toMatchObject({ role: 'admin' })
  })
  it('deals by stage counts moving-to-close (in_progress) deals as open; won and lost are not', async () => {
    const { loadViewerStageDeals } = jest.requireMock('@/lib/pipeline-stage-db') as { loadViewerStageDeals: jest.Mock }
    loadViewerStageDeals.mockResolvedValueOnce([
      { id: 'd1', lead_id: null, status: 'open', quoteSent: false },
      { id: 'd2', lead_id: null, status: 'in_progress', quoteSent: true },
      { id: 'd3', lead_id: null, status: 'in_progress', quoteSent: false },
      { id: 'd4', lead_id: null, status: 'won', quoteSent: true },
      { id: 'd5', lead_id: null, status: 'lost', quoteSent: true },
    ])
    perms.fullAccess = true
    const out = await loadRoleDashboard(admin, person('admin', { ui_prefs: { dashboardLayout: { role: 'owner', cards: ['deals-by-stage'], movedIn: true } } }), ON, features, NOW)
    expect(out?.cards[0]).toMatchObject({ kind: 'leaderboard', rows: [{ id: 'lead', values: [2] }, { id: 'quote', values: [1] }] })
  })
  it('jobs on today’s schedule include the second day of a two-day crew', async () => {
    perms.fullAccess = true
    tables.production_jobs = [
      { id: 'a', scheduled_date: '2026-12-16', install_days: 1 },
      { id: 'b', scheduled_date: '2026-12-15', install_days: 2 }, // started yesterday, two days: on today
      { id: 'c', scheduled_date: '2026-12-15', install_days: 1 }, // finished yesterday
    ]
    const out = await loadRoleDashboard(admin, person('admin', { ui_prefs: { dashboardLayout: { role: 'owner', cards: ['jobs-today'], movedIn: true } } }), ON, features, NOW)
    expect(out?.cards[0]).toMatchObject({ kind: 'tile', value: 2 })
  })
  it('saving off-season keeps in-season cards from the previous layout', async () => {
    const lawn = resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 6 } }).features
    // off-season: plans sold, nothing on the calendar for 14 days → the visit cards are not on screen
    tables.service_plans = [{ id: 'p1' }]
    ops.canJobBoard = true
    const prev = { dashboardLayout: { role: 'ops', cards: ['visits-done-week', 'needs-you'], movedIn: true } }
    const r = await saveUserDashboardLayout(admin, person('operations', { ui_prefs: prev }), ON, { ...lawn, servicePlans: true }, { cards: ['needs-you'] })
    expect(r).toEqual({ ok: true })
    const saved = setUserPref.mock.calls[0][3] as { cards: string[] }
    expect(saved.cards).toContain('needs-you')
    expect(saved.cards).toEqual(['visits-done-week', 'needs-you'])
    // in season the same save is a choice: the visit card was on screen and left out, so it is hidden
    loadVisitsPage.mockResolvedValueOnce({ visits: [{ status: 'scheduled' }, { status: 'scheduled' }, { status: 'scheduled' }], hasMore: true })
    await saveUserDashboardLayout(admin, person('operations', { ui_prefs: prev }), ON, { ...lawn, servicePlans: true }, { cards: ['needs-you'] })
    expect((setUserPref.mock.calls[1][3] as { cards: string[] }).cards).toEqual(['needs-you'])
  })
})

describe('the menu flag for ops-only people (opsHasRoleDashboard)', () => {
  it('true for an operations person WITH the job board, switch on or off (their Today numbers live there, 2026-12-23)', async () => {
    ops.canJobBoard = true
    expect(await opsHasRoleDashboard(admin, person('operations'), ON)).toBe(true)
    expect(await opsHasRoleDashboard(admin, person('operations'), {})).toBe(true) // switch off
    ops.canJobBoard = false
    expect(await opsHasRoleDashboard(admin, person('operations'), ON)).toBe(false) // no job board = no preset
  })
  it('never for anyone else (their menu item does not depend on it)', async () => {
    ops.canJobBoard = true
    perms.fullAccess = true
    expect(await opsHasRoleDashboard(admin, person('admin'), ON)).toBe(false)
    expect(await opsHasRoleDashboard(admin, person('sales_rep'), ON)).toBe(false)
    expect(await opsHasRoleDashboard(admin, person('operations', { is_super_admin: true }), ON)).toBe(false)
  })
})

describe('Open pipeline = quotes out, not signed (owner decision 2026-12-17): the Quotes waiting source, one read', () => {
  const { listUnsignedProposals } = jest.requireMock('@/lib/today') as { listUnsignedProposals: jest.Mock }
  const q = (id: string, total: number | null) => ({ id, customer_name: `Customer ${id}`, customer_email: null, proposal_number: id, total, opportunity_id: null, sent_at: '2026-12-01T15:00:00Z' })
  const both = async (p: ReturnType<typeof person>) => (await loadRoleDashboard(admin, p, ON, features, NOW))!.cards
  it('owner (ARX-like: 42 quotes, one unpriced): the company total, the same rows as Quotes waiting, read once', async () => {
    perms.fullAccess = true
    const rows = [...Array.from({ length: 41 }, (_, i) => q(`p${i}`, 12000 + i * 100)), q('px', null)]
    listUnsignedProposals.mockResolvedValue(rows)
    const [pipe, waiting] = await both(person('admin', { ui_prefs: { dashboardLayout: { role: 'owner', cards: ['open-pipeline', 'my-quotes-out'], movedIn: true } } }))
    const total = rows.reduce((t, r) => t + (r.total ?? 0), 0)
    expect(pipe).toMatchObject({ kind: 'tile', label: 'Quotes out (not signed)', value: total, sub: '42 quotes out, not signed · 1 with no price' })
    expect(waiting).toMatchObject({ kind: 'list', count: 42 })
    expect((waiting as { sub?: string }).sub).toContain(`$${total.toLocaleString('en-US')}`)
    expect(listUnsignedProposals).toHaveBeenCalledTimes(1)
    expect(listUnsignedProposals.mock.calls[0][2]).toEqual({})
  })
  it('a rep (and a sales manager) reads only their own quotes', async () => {
    listUnsignedProposals.mockResolvedValue([q('a', 400)])
    for (const role of ['sales_rep', 'sales_manager']) {
      listUnsignedProposals.mockClear()
      const [pipe] = await both(person(role, { ui_prefs: { dashboardLayout: { role: 'sales', cards: ['open-pipeline'], movedIn: true } } }))
      expect(pipe).toMatchObject({ value: 400, sub: '1 quote out, not signed' })
      expect(listUnsignedProposals.mock.calls[0][2]).toEqual({ createdBy: 'u1' })
    }
  })
  it('nothing out is a real $0; only unpriced quotes is a dash that says so', async () => {
    perms.fullAccess = true
    const p = person('admin', { ui_prefs: { dashboardLayout: { role: 'owner', cards: ['open-pipeline'], movedIn: true } } })
    listUnsignedProposals.mockResolvedValue([])
    expect((await both(p))[0]).toMatchObject({ value: 0, sub: 'No quotes waiting on a customer.' })
    listUnsignedProposals.mockResolvedValue([q('a', null), q('b', null)])
    expect((await both(p))[0]).toMatchObject({ value: null, sub: '2 quotes out, not signed · none has a price' })
  })
})

describe('Today lists on the role dashboard speak the company’s words (Precision saw roofing titles, 2026-12-16)', () => {
  const lawnProfile = resolveOrgProfile({ profile: { id: 'lawn_landscape', version: 6 } })
  const ownerQueues = () => [
    { id: 'overdue-installs', title: 'Installs past their date and not started', count: 1, empty: '', items: [] },
    { id: 'unscheduled-jobs', title: 'Sold jobs with no install date', count: 5, empty: '', items: [] },
    { id: 'leads-waiting', title: 'Leads waiting', count: 8, empty: '', items: [] },
  ]
  it('needs you: a lawn company reads Today’s own titles and order; roofing is unchanged', async () => {
    const { loadOwnerExceptions } = jest.requireMock('@/lib/today') as { loadOwnerExceptions: jest.Mock }
    perms.fullAccess = true
    const p = person('admin', { ui_prefs: { dashboardLayout: { role: 'owner', cards: ['needs-you'], movedIn: true } } })
    loadOwnerExceptions.mockResolvedValueOnce(ownerQueues())
    loadOrgProfile.mockResolvedValueOnce(lawnProfile)
    const lawnCard = (await loadRoleDashboard(admin, p, ON, features, NOW))!.cards[0] as { rows: Array<{ title: string; value?: number }>; count: number }
    expect(lawnCard.rows.map((r) => [r.title, r.value])).toEqual([['Leads waiting', 8], ['Approved projects with no date', 5], ['Projects past their date, not started', 1]])
    expect(lawnCard.count).toBe(14)
    expect(lawnCard.rows.map((r) => r.title).join(" ")).not.toMatch(/install|sold job/i)
    loadOwnerExceptions.mockResolvedValueOnce(ownerQueues())
    const roofCard = (await loadRoleDashboard(admin, p, ON, features, NOW))!.cards[0] as { rows: Array<{ title: string }> }
    expect(roofCard.rows.map((r) => r.title)).toEqual(['Installs past their date and not started', 'Sold jobs with no install date', 'Leads waiting'])
  })
  it('today’s appointments: named and worded like Today’s list ("Today’s estimate visits")', async () => {
    const { loadCloserQueues } = jest.requireMock('@/lib/today') as { loadCloserQueues: jest.Mock }
    loadCloserQueues.mockResolvedValueOnce([{ id: 'today-appointments', title: "Today's appointments", count: 0, empty: 'No more appointments today.', items: [] }])
    loadOrgProfile.mockResolvedValueOnce(lawnProfile)
    const p = person('sales_rep', { ui_prefs: { dashboardLayout: { role: 'sales', cards: ['my-appointments-today'], movedIn: true } } })
    expect((await loadRoleDashboard(admin, p, ON, features, NOW))!.cards[0]).toMatchObject({ kind: 'list', label: "Today's estimate visits", empty: 'No more estimate visits today.' })
  })
})

describe('Win rate = won ÷ (won + lost) for deals closed this month (owner decision 2026-12-17)', () => {
  const REP = '11111111-2222-4333-8444-555555555555'
  const sale = (opportunity_id: string, closer: string, setter: string | null = null) => ({ opportunity_id, closer_user_id: closer, setter_user_id: setter, at: '2026-12-08T19:58:50Z' })
  const owner = () => { perms.fullAccess = true; return person('admin', { ui_prefs: { dashboardLayout: { role: 'owner', cards: ['win-rate'], movedIn: true } } }) }
  const card = async (p: ReturnType<typeof person>) => (await loadRoleDashboard(admin, p, ON, features, NOW))!.cards[0]
  // The mocked opportunities table answers both reads: the lost count (its length) and the first dated close (its first row).
  const datedBefore = (n: number) => Array.from({ length: n }, (_, k) => ({ id: `l${k}`, closed_at: k === 0 ? '2026-09-20T15:00:00+00:00' : '2026-12-05T14:00:00+00:00' }))
  it('ARX-like December, dating covers the month: 3 won, 2 lost = 60%, "3 of 5 closed", December in the company zone', async () => {
    fetchPeriodMetricRows.mockResolvedValueOnce({ doors: [], sets: [], sits: [], sales: [sale('o1', 'nate'), sale('o2', 'caleb'), sale('o3', 'nate')], calendar: [] })
    tables.opportunities = datedBefore(2)
    expect(await card(owner())).toMatchObject({ kind: 'tile', label: 'Win rate', display: 'percent', value: 60, sub: '3 of 5 closed this month' })
    expect(fetchPeriodMetricRows.mock.calls[0][1]).toMatchObject({ startIso: '2026-12-01T05:00:00.000Z', endIso: '2027-01-01T05:00:00.000Z' })
    const lostRead = calls.find((c) => c.table === 'opportunities')!.ops
    expect(lostRead).toEqual(expect.arrayContaining(['eq:"status"', 'gte:"closed_at"', 'lt:"closed_at"']))
    expect(lostRead.some((o) => o.startsWith('or:'))).toBe(false)
  })
  it('dating started mid-month (migration applied Dec 10, Precision\'s first win) → a dash with the note, never 100%', async () => {
    fetchPeriodMetricRows.mockResolvedValueOnce({ doors: [], sets: [], sits: [], sales: [sale('o1', 'evan')], calendar: [] })
    tables.opportunities = [{ id: 'w1', closed_at: '2026-12-10T15:00:00+00:00' }]
    const c = await card(owner())
    expect(c).toMatchObject({ value: null })
    expect((c as { sub: string }).sub).toMatch(/^1 won this month · lost deals dated from .*Dec 10.*, so a rate starts next month$/)
  })
  it('dating starts exactly at the month start (company midnight) counts as covered', async () => {
    tables.opportunities = [{ id: 'l1', closed_at: '2026-12-01T05:00:00+00:00' }]
    expect(await card(owner())).toMatchObject({ value: 0, sub: '0 of 1 closed this month' })
  })
  it('no dated deal at all (migration applied, nothing closed since) → a dash, not a number', async () => {
    fetchPeriodMetricRows.mockResolvedValueOnce({ doors: [], sets: [], sits: [], sales: [sale('o1', 'nate')], calendar: [] })
    tables.opportunities = []
    expect(await card(owner())).toMatchObject({ value: null, sub: '1 won this month · lost deals are not dated yet, so no rate' })
  })
  it('covered month with nothing closed → a dash, never 0%', async () => {
    fetchPeriodMetricRows.mockResolvedValueOnce({ doors: [], sets: [], sits: [], sales: [], calendar: [] })
    tables.opportunities = [{ id: 'x', closed_at: '2026-10-01T15:00:00+00:00' }]
    tableCounts.opportunities = 0
    expect(await card(owner())).toMatchObject({ value: null, sub: 'No deals closed this month yet' })
  })
  it('before the closed_at migration is applied: won is shown, no rate is guessed, nothing throws', async () => {
    fetchPeriodMetricRows.mockResolvedValueOnce({ doors: [], sets: [], sits: [], sales: [sale('o1', 'nate')], calendar: [] })
    tableErrors.opportunities = { code: '42703', message: 'column opportunities.closed_at does not exist' }
    expect(await card(owner())).toMatchObject({ value: null, sub: '1 won this month · lost deals are not dated yet, so no rate' })
  })
  it('only lost deals in a covered month → 0% is real ("0 of 2 closed")', async () => {
    tables.opportunities = datedBefore(2)
    expect(await card(owner())).toMatchObject({ value: 0, sub: '0 of 2 closed this month' })
  })
  it('a rep: ONE rule on both sides — deals they closed OR set (won from sales, lost from owner_user_id / setter_user_id)', async () => {
    fetchPeriodMetricRows.mockResolvedValueOnce({ doors: [], sets: [], sits: [], sales: [sale('o1', REP), sale('o2', 'someone-else'), sale('o3', 'x', REP)], calendar: [] })
    tables.opportunities = datedBefore(1)
    const p = person('sales_rep', { id: REP, ui_prefs: { dashboardLayout: { role: 'sales', cards: ['win-rate'], movedIn: true } } })
    expect(await card(p)).toMatchObject({ value: (2 / 3) * 100, sub: '2 of 3 closed this month' })
    expect(calls.find((c) => c.table === 'opportunities')!.ops).toContain(`or:"owner_user_id.eq.${REP},setter_user_id.eq.${REP}"`)
  })
})

describe('what moved off Today reaches the Dashboard without touching what was saved (2026-12-23)', () => {
  const run = (p: ReturnType<typeof person>, settings: unknown, opts = {}) => loadRoleDashboard(admin, p, settings, features, NOW, opts)
  it('a layout saved before the move keeps its order and gets the missing cards after it; saved again = exactly as saved', async () => {
    perms.fullAccess = true
    const before = await run(person('admin', { ui_prefs: { dashboardLayout: { role: 'owner', cards: ['win-rate', 'monthly-goal'] } } }), ON)
    expect(before!.layout.slice(0, 2)).toEqual(['win-rate', 'monthly-goal'])
    expect(before!.layout).toEqual(expect.arrayContaining(['production-progress', 'work-distribution', 'financial-performance', 'revenue-month', 'profit-month', 'open-pipeline', 'projects-active']))
    expect(setUserPref).not.toHaveBeenCalled()
    const after = await run(person('admin', { ui_prefs: { dashboardLayout: { role: 'owner', cards: ['win-rate'], movedIn: true } } }), ON)
    expect(after!.layout).toEqual(['win-rate'])
  })
  it('switch off, classic company, owner: the moved cards above every classic section; the field week is not said twice', async () => {
    perms.fullAccess = true
    const out = (await run(person('admin'), {}, { standing: true }))!
    expect(out.layout).toEqual(expect.arrayContaining(['production-progress', 'work-distribution', 'financial-performance', 'revenue-month', 'profit-month', 'open-pipeline', 'projects-active', 'appointments-week']))
    for (const k of ['sits-week', 'sales-week', 'inspections-set-week']) expect(out.layout).not.toContain(k)
    expect(out.classicSections).toEqual(['quick-stats', 'pay', 'my-goals', 'team-scoreboard', 'progress', 'account-overview'])
    expect(out.cards.filter((c) => c.kind === 'classic')).toHaveLength(1)
  })
  it('switch off, no financial access: none of the money cards, for an admin or a rep', async () => {
    const MONEY = ['financial-performance', 'revenue-month', 'profit-month', 'billed-7d', 'unpaid-overdue', 'collected-month']
    for (const role of ['admin', 'sales_rep']) {
      const out = (await run(person(role), {}, { standing: true }))!
      for (const k of MONEY) { expect(out.layout).not.toContain(k); expect(out.cards.map((c) => c.key)).not.toContain(k) }
    }
  })
  it('a rep on a team: their own week, named as theirs (the classic numbers are the team’s)', async () => {
    const out = (await run(person('sales_rep', { team_id: 't1' }), {}, { standing: true }))!
    expect(out.cards.find((c) => c.key === 'sits-week')?.label).toBe('Your sits this week')
    expect((await run(person('sales_rep'), {}, { standing: true }))!.layout).not.toContain('sits-week')
  })
  it('the Ops view: the moved cards, then the operations screen, no classic sections', async () => {
    perms.fullAccess = true
    const out = (await run(person('admin', { dashboard_view: 'ops' }), {}, { standing: true }))!
    expect(out.standing).toEqual({ opsView: true })
    expect(out.layout[out.layout.length - 1]).toBe('ops-overview')
    expect(out.layout).toContain('sits-week')
    expect(out.classicSections).toEqual([])
  })
})
