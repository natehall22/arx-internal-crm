/** @jest-environment node */
// Today's role cards on the server (2026-12-22): no role = no cards; money cards never reach the loader for someone without
// reports:financials; the loader is asked for the earlier-span comparison; the owner alone saves Today's settings.
const viewer = { userId: 'u1', audiences: new Set<string>(['owner']), financials: false, books: false, ledSubIds: null as string[] | null }
const loadDashboardCardData = jest.fn(async (..._a: unknown[]): Promise<unknown[]> => [])
const roleDashboardKeys = jest.fn(async (..._a: unknown[]): Promise<string[]> => [])
jest.mock('@/lib/dashboard-cards-server', () => ({
  ...jest.requireActual('@/lib/dashboard-cards-server'),
  resolveDashboardViewer: jest.fn(async () => viewer),
  loadDashboardCardData: (...a: unknown[]) => loadDashboardCardData(...a),
  roleDashboardKeys: (...a: unknown[]) => roleDashboardKeys(...a),
}))
const mergeOrgSettings = jest.fn(async (..._a: unknown[]) => ({ error: null }))
jest.mock('@/lib/org-settings', () => ({ mergeOrgSettings: (...a: unknown[]) => mergeOrgSettings(...a) }))
const writeAudit = jest.fn(async (..._a: unknown[]) => undefined)
jest.mock('@/lib/ai-connector/audit', () => ({ writeAudit: (...a: unknown[]) => writeAudit(...a) }))

import { resolveOrgProfile } from '@/lib/org-profile'
import { loadTodayKpis, saveTodaySettings } from '@/lib/today-cards-server'

const features = resolveOrgProfile({ profile: { id: 'roofing', version: 6 } }).features
const profile = { id: 'u1', org_id: 'o1', role: 'admin' }
beforeEach(() => { loadDashboardCardData.mockClear(); mergeOrgSettings.mockClear(); roleDashboardKeys.mockReset(); roleDashboardKeys.mockResolvedValue([]) })
const askedFor = () => (loadDashboardCardData.mock.calls[0][1] as { cards: Array<{ card: { key: string } }> }).cards.map((c) => c.card.key)

describe('loadTodayKpis', () => {
  it('a person with no role preset (field roles, crew) gets no Today cards and nothing loads', async () => {
    viewer.audiences = new Set(['crew'])
    expect(await loadTodayKpis({} as never, profile, null, features)).toBeNull()
    viewer.audiences = new Set()
    expect(await loadTodayKpis({} as never, profile, null, features)).toBeNull()
    expect(loadDashboardCardData).not.toHaveBeenCalled()
  })
  it('an owner without reports:financials: the money cards are never handed to the loader', async () => {
    viewer.audiences = new Set(['owner'])
    viewer.financials = false
    await loadTodayKpis({} as never, profile, null, features)
    const args = loadDashboardCardData.mock.calls[0][1] as { cards: Array<{ card: { key: string } }>; compare: boolean }
    expect(args.cards.map((c) => c.card.key)).toEqual(['open-pipeline', 'projects-active', 'dollars-sold-month', 'jobs-today', 'sits-week', 'sales-week', 'inspections-set-week', 'appointments-week', 'operations-pulse'])
    expect(args.compare).toBe(true)
  })
  it('role dashboards off: the earlier numbers that are not among the four stay on Today (real dashboard reader)', async () => {
    const real = jest.requireActual('@/lib/dashboard-cards-server') as typeof import('@/lib/dashboard-cards-server')
    roleDashboardKeys.mockImplementation((...a) => real.roleDashboardKeys(...(a as Parameters<typeof real.roleDashboardKeys>)))
    viewer.audiences = new Set(['owner'])
    viewer.financials = true
    await loadTodayKpis({} as never, profile, { dashboardCards: { roleDashboards: false } }, features)
    expect(askedFor()).toEqual(['revenue-month', 'profit-month', 'open-pipeline', 'projects-active', 'sits-week', 'sales-week', 'inspections-set-week', 'appointments-week', 'financial-performance', 'operations-pulse'])
  })
  it('a number already on their role Dashboard is not repeated; one it lacks is kept', async () => {
    viewer.audiences = new Set(['owner'])
    viewer.financials = true
    roleDashboardKeys.mockResolvedValue(['sits-week', 'sales-week', 'appointments-week'])
    await loadTodayKpis({} as never, profile, null, features)
    expect(askedFor()).toEqual(['revenue-month', 'profit-month', 'open-pipeline', 'projects-active', 'inspections-set-week', 'financial-performance', 'operations-pulse'])
  })
  it('only the four hero numbers read a trend line', async () => {
    viewer.audiences = new Set(['owner'])
    viewer.financials = true
    await loadTodayKpis({} as never, profile, null, features)
    expect(Array.from((loadDashboardCardData.mock.calls[0][1] as { sparks: Set<string> }).sparks)).toEqual(['revenue-month', 'profit-month', 'open-pipeline', 'projects-active'])
  })
  it('the owner’s saved list for the role wins over the preset (still cut to what the viewer may see)', async () => {
    viewer.audiences = new Set(['sales'])
    viewer.financials = false
    await loadTodayKpis({} as never, profile, { dashboardCards: { todayCardsSales: ['win-rate', 'quotes-sent-week'] } }, features)
    expect((loadDashboardCardData.mock.calls[0][1] as { cards: Array<{ card: { key: string } }> }).cards.map((c) => c.card.key)).toEqual(['win-rate', 'quotes-sent-week'])
  })
})

describe('saveTodaySettings', () => {
  it('owner only; writes its own flat keys and removes reset ones', async () => {
    expect(await saveTodaySettings({} as never, 'o1', { teamStatus: false }, features, { owner: false, actorId: 'u1' })).toMatchObject({ ok: false, status: 403 })
    expect(mergeOrgSettings).not.toHaveBeenCalled()
    expect(await saveTodaySettings({} as never, 'o1', { teamStatus: false, cards: { ops: null } }, features, { owner: true, actorId: 'u1' })).toEqual({ ok: true })
    expect(mergeOrgSettings.mock.calls[0].slice(1)).toEqual(['o1', { teamStatus: false }, { path: ['dashboardCards'], remove: ['todayCardsOps'] }])
    expect(writeAudit.mock.calls[0][1]).toMatchObject({ orgId: 'o1', userId: 'u1', tool: 'settings:today', result: 'ok' })
    // No audit row = no change.
    writeAudit.mockRejectedValueOnce(new Error('down'))
    mergeOrgSettings.mockClear()
    expect(await saveTodaySettings({} as never, 'o1', { teamStatus: true }, features, { owner: true, actorId: 'u1' })).toMatchObject({ ok: false, status: 500 })
    expect(mergeOrgSettings).not.toHaveBeenCalled()
    expect(await saveTodaySettings({} as never, 'o1', { cards: { sales: ['revenue-month'] } }, features, { owner: true, actorId: 'u1' })).toMatchObject({ ok: false, status: 400 })
  })
})
