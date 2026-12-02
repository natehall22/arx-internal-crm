import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { visibleNav, type NavContext } from '@/lib/nav-config'
import { matchesInOtherTabs, stageForListLink } from '@/lib/pipeline-stage'
import { pipelineTabs } from '@/lib/pipeline-tabs'
import { dealStageTiles, leadStatusTiles, DEAL_TILE_STATUSES } from '@/lib/pipeline-tiles'
import { applyTableFilters } from '@/components/ui/data-table'

// The Pipeline page is a UI merge ONLY (Nathan, 2026-12-01: "we don't want to lose data"): Leads and Opportunities keep their own
// data, filters and saved views. These tests prove every lead / deal that was reachable before is reachable after.

const flags = { isOpsOnly: false, canSeeOpsDashboard: false, canSeeJobBoard: false, canSeeInsideSales: false, projectsBarred: false, salesDocBarred: false, customerRecords: false, reports: false, isPayrollAdmin: false, earnsPay: false, payWeek: true }
const navCtx = (role: string, names: string[], fullAccess = false): NavContext => ({ permsReady: true, role, fullAccess, permissionNames: new Set(names), flags })
const menuHas = (c: NavContext, href: string) => visibleNav(c).sections.flatMap((s) => s.children.map((l) => l.href)).includes(href)

const ROLES: Array<[string, string, string[], boolean]> = [
  ['owner (full access)', 'owner', [], true],
  ['sales manager', 'sales_manager', ['leads:view', 'opportunities:view'], false],
  ['closer', 'closer', ['leads:view', 'opportunities:view'], false],
  ['setter', 'setter', ['leads:view', 'leads:create', 'opportunities:view'], false],
  ['canvasser', 'canvasser', ['leads:view', 'opportunities:edit'], false],
  ['ops only', 'operations', ['jobs:view'], false],
  ['claim-inbound only', 'sales_rep', ['leads:claim_inbound'], false],
  ['opportunities only', 'sales_rep', ['opportunities:edit'], false],
]

describe('Pipeline tabs follow the menu rules exactly (nobody gains or loses a page)', () => {
  it.each(ROLES)('%s', (_n, role, names, full) => {
    const tabs = pipelineTabs({ fullAccess: full, permissionNames: new Set(names) }, role)
    const c = navCtx(role, names, full)
    expect(tabs.leads).toBe(menuHas(c, '/leads'))
    expect(tabs.deals).toBe(menuHas(c, '/opportunities'))
  })
})

const STATUSES = ['open', 'in_progress', 'negotiation', 'won', 'lost']
const deals = Array.from({ length: 23 }, (_, i) => ({ id: `d${i}`, status: i % 7 === 0 ? 'OPEN' : STATUSES[i % 5] }))

describe('deal tiles', () => {
  it('each tile count equals what the list shows on that same status filter; with Lost every deal is covered', () => {
    const filters = [{ key: 'status', label: 'Status', options: [], accessor: (o: { status: string }) => String(o.status || '').toLowerCase() }]
    const tiles = dealStageTiles(deals)
    for (const t of DEAL_TILE_STATUSES) {
      const tile = tiles.find((x) => x.key === t.status)!
      expect(tile.value).toBe(applyTableFilters(deals, filters, { status: t.status }).length)
      expect(tile.href).toBe(`/opportunities?status=${t.status}`)
    }
    const lost = applyTableFilters(deals, filters, { status: 'lost' }).length
    expect(tiles.reduce((n, t) => n + (t.value as number), 0) + lost).toBe(deals.length)
  })
  it('a list that has not loaded shows dashes, never zero', () => {
    expect(dealStageTiles(null).every((t) => t.value === null)).toBe(true)
  })
})

describe('lead tiles', () => {
  it('link to the list on the same status and show a dash for a count that could not load', () => {
    const tiles = leadStatusTiles({ new: 12, contacted: null })
    expect(tiles[0]).toMatchObject({ label: 'New leads', value: 12, href: '/leads?status=new' })
    expect(tiles[1].value).toBeNull()
    expect(tiles.map((t) => t.href)).toEqual(['new', 'contacted', 'appointment', 'estimate_sent'].map((s) => `/leads?status=${s}`))
  })
})

// ---- the real views, rendered: same requests as before, every row reachable ----
const search = new URLSearchParams()
const mockReplace = jest.fn()
const mockSp: { k: string | null; v: URLSearchParams } = { k: null, v: new URLSearchParams() }
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
  usePathname: () => '/opportunities',
  // Like Next: a new object when the address changes, the same one while it doesn't.
  useSearchParams: () => { const k = search.toString(); if (mockSp.k !== k) { mockSp.k = k; mockSp.v = new URLSearchParams(k) } return mockSp.v },
  useParams: () => ({}),
}))
jest.mock('@/hooks/useOrgFeatures', () => ({
  useOrgFeatures: () => ({ canvassing: true, squaresPricing: true, stormAlerts: true }),
  useOrgProfile: () => ({ id: 'roofing', terms: { inspection: 'Inspection' }, dealTypes: undefined }),
}))
jest.mock('@/hooks/useOrgCategories', () => ({ useOrgCategories: () => [] }))
jest.mock('@/components/service-plans/NewCustomerPlan', () => ({ __esModule: true, default: () => null }))

const fetchLog: string[] = []
function mockFetch(opps: unknown[], leadTotals: Record<string, number>, pipeline?: unknown) {
  fetchLog.length = 0
  ;(global as any).fetch = jest.fn(async (url: string) => {
    fetchLog.push(String(url))
    const u = String(url)
    if (u.startsWith('/api/opportunities?full=true')) return { ok: true, status: 200, json: async () => ({ opportunities: opps, projectTypeFilter: true, ...(pipeline ? { pipeline } : {}) }) }
    if (u.startsWith('/api/opportunities/inside-sales')) return { ok: false, status: 403, json: async () => ({}) }
    if (u.startsWith('/api/inspections/outcomes')) return { ok: true, status: 200, json: async () => ({ outcomes: [] }) }
    if (u.startsWith('/api/table-views')) return { ok: true, status: 200, json: async () => ({ views: [] }) }
    if (u.startsWith('/api/leads')) {
      const p = new URL(u, 'http://x').searchParams
      if (p.get('statuses')) return { ok: true, status: 200, json: async () => ({ counts: Object.fromEntries((p.get('statuses') || '').split(',').map((k) => [k, leadTotals[k] ?? 0])) }) }
      const st = p.get('status') || ''
      const total = st ? leadTotals[st] ?? 0 : Object.values(leadTotals).reduce((a, b) => a + b, 0)
      const rows = Array.from({ length: Math.min(Number(p.get('limit') || 50), total) }, (_, i) => ({ id: `l${st}${i}`, homeowner_name: `Lead ${st}${i}`, status: st || 'new', channel: 'outbound', users: null, campaigns: null, lead_sources: null, opportunity_id: null, owner_user_id: null, created_at: '2026-01-01', email: null, phone: null, address_text: null, source: null, source_type: null, campaign_id: null, lead_source_id: null }))
      return { ok: true, status: 200, json: async () => ({ leads: rows, pagination: { page: 1, limit: 50, total, totalPages: 1, hasMore: false } }) }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  })
}

describe('Opportunities view (rendered)', () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ id: `o${i}`, lead_id: null, customer_id: null, owner_user_id: null, address_text: `${i} Main St`, project_type: 'roofing', status: STATUSES[i % 5], created_at: '2026-01-0' + ((i % 8) + 1), customers: { name: `Cust ${i}` }, leads: null, users: null, inspection_outcome: null, inspection_notes: null, inspection_date: null }))
  it('loads the same list as before, shows every opportunity, and its tiles add up', async () => {
    mockFetch(rows, {})
    const DealsView = (await import('@/components/pipeline/DealsView')).default
    render(<DealsView />)
    await waitFor(() => expect(screen.getByText('9 opportunities')).toBeTruthy())
    expect(fetchLog.filter((u) => u.startsWith('/api/opportunities?full=true'))).toHaveLength(1)
    for (let i = 0; i < 9; i++) expect(screen.getAllByText(`Cust ${i}`).length).toBeGreaterThan(0)
    const tile = (label: string) => within(screen.getAllByText(label).map((e) => e.closest('a')).find(Boolean)!).getAllByText(/^\d+$/)[0].textContent
    expect([tile('Open'), tile('In progress'), tile('Negotiation'), tile('Won')]).toEqual(['2', '2', '2', '2'])
  })
})

describe('Leads view (rendered)', () => {
  it('asks the list API as before plus stage=lead (the server decides whether stage tabs apply to this person) and the four tiles come from ONE request', async () => {
    mockFetch([], { new: 30, contacted: 5, appointment: 4, estimate_sent: 2 })
    const LeadsClient = (await import('@/app/leads/LeadsClient')).default
    render(<LeadsClient profile={{ id: 'u1', org_id: 'o1', role: 'sales_manager' }} canViewInbound campaigns={[]} leadSources={[]} users={[]} />)
    await waitFor(() => expect(screen.getByText('41 leads')).toBeTruthy())
    expect(fetchLog).toContain('/api/leads?page=1&limit=50&stage=lead')
    expect(fetchLog.filter((u) => u.includes('statuses='))).toEqual(['/api/leads?stage=lead&statuses=new,contacted,appointment,estimate_sent'])
    await waitFor(() => expect(within(screen.getAllByText('New leads').map((e) => e.closest('a')).find(Boolean)!).getByText('30')).toBeTruthy())
  })
})

describe('Opportunities view with stage tabs on (view only: every deal in exactly one tab)', () => {
  const mk = (i: number, status: string, list_stage: string) => ({ id: `s${i}`, lead_id: null, customer_id: null, owner_user_id: null, address_text: `${i} Elm St`, project_type: 'roofing', status, created_at: '2026-01-0' + ((i % 8) + 1), customers: { name: `Stage ${i}` }, leads: null, users: null, inspection_outcome: null, inspection_notes: null, inspection_date: null, list_stage, quote_sent: list_stage !== 'lead' })
  const rows = [mk(0, 'open', 'opportunity'), mk(1, 'in_progress', 'opportunity'), mk(2, 'lost', 'opportunity'), mk(3, 'won', 'customer'), mk(4, 'won', 'customer'), mk(5, 'open', 'lead')]
  afterEach(() => { search.delete('stage'); search.delete('status'); mockReplace.mockClear() })
  it('an old ?status=won link goes to the Customers tab', async () => {
    mockFetch(rows, {}, { tabs: true, canViewLeads: true })
    search.set('status', 'won')
    const DealsView = (await import('@/components/pipeline/DealsView')).default
    render(<DealsView />)
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/opportunities?status=won&stage=customer', { scroll: false }))
    expect(stageForListLink({ status: 'won' })).toBe('customer')
    expect(stageForListLink({ status: 'open' })).toBeNull()
    expect(stageForListLink({ stage: 'opportunity', status: 'won' })).toBe('opportunity')
  })
  it('a filter that matches deals in another tab says so (no silent empty list), including lost deals with no quote (they live in Leads)', async () => {
    const lostNoQuote = mk(6, 'lost', 'lead')
    mockFetch([...rows, lostNoQuote], {}, { tabs: true, canViewLeads: true })
    search.set('status', 'lost')
    const DealsView = (await import('@/components/pipeline/DealsView')).default
    render(<DealsView />)
    await waitFor(() => expect(screen.getByTestId('other-tab-matches').textContent).toContain('1 deal in another tab: Leads'))
    expect(screen.getAllByText('Stage 2').length).toBeGreaterThan(0) // the quoted lost deal still shows here
    // Customers tab with a non-won filter: nothing here, but the opportunity-tab match is named
  })
  it('no filter on screen: no banner (every sibling deal would otherwise "match")', async () => {
    mockFetch(rows, {}, { tabs: true, canViewLeads: true })
    const DealsView = (await import('@/components/pipeline/DealsView')).default
    render(<DealsView />)
    await waitFor(() => expect(screen.getByText('3 opportunities')).toBeTruthy())
    expect(screen.queryByTestId('other-tab-matches')).toBeNull()
  })
  it('picking Won in the table (its own state, not the URL) moves to the Customers tab', async () => {
    mockFetch(rows, {}, { tabs: true, canViewLeads: true })
    const DealsView = (await import('@/components/pipeline/DealsView')).default
    render(<DealsView />)
    await waitFor(() => expect(screen.getByText('3 opportunities')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'won' } })
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/opportunities?stage=customer&status=won', { scroll: false }))
  })
  it('a search typed in the table that matches deals in another tab names them', async () => {
    mockFetch(rows, {}, { tabs: true, canViewLeads: true })
    const DealsView = (await import('@/components/pipeline/DealsView')).default
    render(<DealsView />)
    await waitFor(() => expect(screen.getByText('3 opportunities')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText('Search name or address'), { target: { value: 'Stage 3' } })
    await waitFor(() => expect(screen.getByTestId('other-tab-matches').textContent).toContain('1 deal in another tab: Customers'))
  })
  it('on the Customers tab only Won is offered and row links keep the tab', async () => {
    mockFetch(rows, {}, { tabs: true, canViewLeads: true })
    search.set('stage', 'customer')
    const DealsView = (await import('@/components/pipeline/DealsView')).default
    render(<DealsView />)
    await waitFor(() => expect(screen.getByText('2 customers')).toBeTruthy())
    const opts = Array.from((screen.getByLabelText('Status') as HTMLSelectElement).options).map((o) => o.value)
    expect(opts).toEqual(['', 'won'])
    const href = screen.getAllByText('Stage 3')[0].closest('a')!.getAttribute('href')!
    expect(href).toContain('stage=customer')
  })
  it('Customers + Won, then the Opportunities tab: ends on Opportunities (no bounce back)', async () => {
    mockFetch(rows, {}, { tabs: true, canViewLeads: true })
    search.set('stage', 'customer'); search.set('status', 'won')
    const DealsView = (await import('@/components/pipeline/DealsView')).default
    const r = render(<DealsView />)
    await waitFor(() => expect(screen.getByText('2 customers')).toBeTruthy())
    mockReplace.mockClear()
    search.delete('stage'); search.delete('status') // the Opportunities tab link: /opportunities
    r.rerender(<DealsView />)
    await waitFor(() => expect(screen.getByText('3 opportunities')).toBeTruthy())
    await new Promise((res) => setTimeout(res, 50))
    expect(mockReplace).not.toHaveBeenCalled()
  })
  it('counting helper: matches in sibling tabs only', () => {
    expect(matchesInOtherTabs([{ list_stage: 'customer' }, { list_stage: 'lead' }, { list_stage: 'opportunity' }], 'opportunity')).toEqual({ lead: 1, opportunity: 0, customer: 1 })
  })
  it('the Opportunities tab shows quoted deals, the Customers tab shows signed ones, and stage-lead deals stay in the Leads tab', async () => {
    mockFetch(rows, {}, { tabs: true, canViewLeads: true })
    const DealsView = (await import('@/components/pipeline/DealsView')).default
    const first = render(<DealsView />)
    await waitFor(() => expect(screen.getByText('3 opportunities')).toBeTruthy())
    for (const n of [0, 1, 2]) expect(screen.getAllByText(`Stage ${n}`).length).toBeGreaterThan(0)
    for (const n of [3, 4, 5]) expect(screen.queryByText(`Stage ${n}`)).toBeNull()
    first.unmount()
    search.set('stage', 'customer')
    render(<DealsView />)
    await waitFor(() => expect(screen.getByText('2 customers')).toBeTruthy())
    for (const n of [3, 4]) expect(screen.getAllByText(`Stage ${n}`).length).toBeGreaterThan(0)
  })
  it('tiles follow the stage so each opens a list that holds what it counted', () => {
    const t = dealStageTiles(rows.filter((r) => r.list_stage === 'opportunity'), '/opportunities', 'opportunity')
    expect(t.map((x) => [x.key, x.value])).toEqual([['open', 1], ['in_progress', 1], ['negotiation', 0], ['lost', 1]])
    const c = dealStageTiles(rows.filter((r) => r.list_stage === 'customer'), '/opportunities', 'customer')
    expect(c).toEqual([{ key: 'won', label: 'Won', value: 2, href: '/opportunities?stage=customer&status=won' }])
  })
})
