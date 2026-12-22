/**
 * Builders view, server side: who may open it, money decided on the server (the unpaid reader is never called without money access),
 * every id loaded company-scoped (another company's or a non-builder id = not found), and the contacts fallback before the migration.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import type { ThreadViewer } from '@/lib/threads/visibility'

const ORG = 'org-a'
const B1 = '11111111-1111-4111-8111-111111111111'
const B2 = '22222222-2222-4222-8222-222222222222'
const OTHER_ORG_BUILDER = '33333333-3333-4333-8333-333333333333'
const HOMEOWNER = '44444444-4444-4444-8444-444444444444'

const viewerMock = { current: null as ThreadViewer | null }
const perms = { current: { fullAccess: false, permissionNames: new Set<string>(['customers:view']) } }
const features = { projectTools: true }
const moneyGate = { invoice: true, bill: true }
const unpaid = jest.fn()
const board = jest.fn()

jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async () => viewerMock.current }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: async () => perms.current }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async (_o: string, f: string) => (features as Record<string, boolean>)[f] === true }))
jest.mock('@/lib/needs-doing', () => ({ canSeeInvoiceMoney: async () => moneyGate.invoice }))
jest.mock('@/lib/service-billing-access', () => ({ canBillService: async () => ({ feature: true, bill: moneyGate.bill }) }))
jest.mock('@/lib/service-billing-db', () => ({ loadUnpaidInvoices: (...a: unknown[]) => unpaid(...a) }))
jest.mock('@/lib/development-board-db', () => ({ loadDevelopmentBoard: (...a: unknown[]) => board(...a) }))
jest.mock('@/lib/lot-stage-db', () => ({ loadLotFacts: async () => new Map() }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/org-trades', () => ({ loadOrgTrades: async () => [], activeTrades: (t: unknown[]) => t }))
jest.mock('@/lib/properties-db', () => ({ loadCustomerProperties: async () => ({ ready: true, properties: [] }) }))
jest.mock('@/lib/customer-file/customer-access', () => ({ resolveCustomerAccess: async (_a: unknown, v: ThreadViewer) => ({ read: v.ownerLike || v.jobBoard || v.managerLike || (v.closerLike && v.userId === 'u1'), edit: true, accessNotes: true, documents: true, editDocuments: true }) }))
const refs = { current: new Map<string, { owner_user_id: string | null; setter_user_id: string | null; closer_user_ids: string[]; extra_user_ids: string[] }>() }
jest.mock('@/lib/threads/get-thread', () => ({ dealRefsFor: async (_a: unknown, _o: string, ids: string[]) => new Map(Array.from(refs.current).filter(([k]) => ids.includes(k))), loadDeal: async () => null, getTimeline: async () => ({ messages: [] }) }))
jest.mock('@/lib/threads/api', () => ({ canOpenDeal: (x: ThreadViewer, ref: { owner_user_id?: string | null } | null) => x.ownerLike || x.jobBoard || x.managerLike || ref?.owner_user_id === x.userId }))

import { loadBuilderPanel, loadBuildersList, resolveBuilderViewAccess } from '@/lib/builders-db'

const v = (o: Partial<ThreadViewer> = {}): ThreadViewer => ({ userId: 'u1', orgId: ORG, ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: false, setterLike: false, pricingBarred: false, ...o })
const owner = v({ ownerLike: true, jobBoard: true, jobEdit: true, jobFinancials: true })
const profile = { id: 'u1', org_id: ORG, role: 'owner' }

const seed = () => ({
  customers: [
    { id: B1, org_id: ORG, name: 'Pafford', phone: '7045550100', email: 'office@pafford.test', category: 'new_build' },
    { id: B2, org_id: ORG, name: 'Golden', phone: null, email: null, category: 'new_build' },
    { id: HOMEOWNER, org_id: ORG, name: 'Homeowner', phone: null, email: null, category: 'residential' },
    { id: OTHER_ORG_BUILDER, org_id: 'org-b', name: 'Other co builder', phone: null, email: null, category: 'new_build' },
  ],
  production_jobs: [
    { id: 'j1', org_id: ORG, customer_id: B1, project_id: 'pr1', job_number: '26-0001', property_id: null, status: 'sold', cancelled_at: null, scheduled_date: null, started_at: null, completed_at: null, created_at: '2026-12-01' },
    { id: 'j2', org_id: ORG, customer_id: B1, project_id: 'pr2', job_number: '26-0002', property_id: null, status: 'sold', cancelled_at: null, scheduled_date: '2026-12-29', started_at: null, completed_at: null, created_at: '2026-12-02' },
  ],
  opportunities: [
    { id: 'd1', org_id: ORG, customer_id: B1, owner_user_id: 'u1', setter_user_id: null, status: 'won', address_text: null, lead_id: null, created_at: '2026-11-01' },
    { id: 'd2', org_id: ORG, customer_id: B1, owner_user_id: 'u-other', setter_user_id: null, status: 'won', address_text: null, lead_id: null, created_at: '2026-11-02' },
  ],
  projects: [{ id: 'pr1', org_id: ORG, opportunity_id: 'd1' }, { id: 'pr2', org_id: ORG, opportunity_id: 'd2' }],
  job_change_orders: [
    { id: 'co1', org_id: ORG, job_id: 'j1', co_number: 'CO-001', description: 'Mine', status: 'pending_customer' },
    { id: 'co2', org_id: ORG, job_id: 'j2', co_number: 'CO-002', description: 'Not mine', status: 'pending_customer' },
  ],
})

/** The fake db, plus an optional "column does not exist" answer for customers.contacts (before migration 202612220050). */
function client(preMigration = false) {
  const db = createFakeDb(seed())
  const base = db.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }
  return {
    from(t: string) {
      const b = base.from(t)
      if (t !== 'customers' || !preMigration) return b
      const select = b.select
      return { ...b, select: (cols: string, o?: unknown) => {
        if (cols !== 'contacts') return select(cols, o)
        const err = { data: null, error: { code: '42703', message: 'column customers.contacts does not exist' } }
        const chain: Record<string, unknown> = { eq: () => chain, maybeSingle: async () => err }
        return chain
      } }
    },
  } as never
}

beforeEach(() => {
  refs.current = new Map([['d1', { owner_user_id: 'u1', setter_user_id: null, closer_user_ids: [], extra_user_ids: [] }], ['d2', { owner_user_id: 'u-other', setter_user_id: null, closer_user_ids: [], extra_user_ids: [] }]])
  viewerMock.current = owner
  perms.current = { fullAccess: false, permissionNames: new Set(['customers:view']) }
  features.projectTools = true
  moneyGate.invoice = true
  moneyGate.bill = true
  unpaid.mockReset().mockResolvedValue({ capped: false, rows: [{ id: 'i1', invoiceNumber: 'INV-1', customerId: B1, balanceCents: 319000, dueAt: '2026-12-01', issuedAt: null, jobId: 'j1', jobNumber: '26-0001', jobCancelled: false, customerName: 'Pafford' }] })
  board.mockReset().mockResolvedValue({ lots: [{ customerId: B1, community: 'Summerfield', stage: 'done' }, { customerId: B1, community: 'Summerfield', stage: 'scheduled' }], truncated: false })
})

describe('resolveBuilderViewAccess', () => {
  it('refuses field roles first, even with every permission and money', async () => {
    perms.current = { fullAccess: true, permissionNames: new Set() }
    viewerMock.current = v({ setterLike: true, fieldRoleLike: true })
    expect(await resolveBuilderViewAccess(client(), profile, 'u1')).toBeNull()
    // A field tech (crew member): only the canonical field-role flag is set.
    viewerMock.current = v({ fieldRoleLike: true, jobBoard: true })
    expect(await resolveBuilderViewAccess(client(), profile, 'u1')).toBeNull()
    // Control: the same permissions without the field role do open it.
    viewerMock.current = v({ jobBoard: true })
    expect(await resolveBuilderViewAccess(client(), profile, 'u1')).not.toBeNull()
  })

  it('refuses without customer access or with property tools off', async () => {
    perms.current = { fullAccess: false, permissionNames: new Set(['leads:view']) }
    expect(await resolveBuilderViewAccess(client(), profile, 'u1')).toBeNull()
    perms.current = { fullAccess: false, permissionNames: new Set(['customers:view']) }
    features.projectTools = false
    expect(await resolveBuilderViewAccess(client(), profile, 'u1')).toBeNull()
  })

  it('money and statement follow the invoice-money and billing gates', async () => {
    moneyGate.invoice = false
    moneyGate.bill = false
    expect(await resolveBuilderViewAccess(client(), profile, 'u1')).toMatchObject({ money: false, canStatement: false })
    moneyGate.invoice = true
    moneyGate.bill = true
    expect(await resolveBuilderViewAccess(client(), profile, 'u1')).toMatchObject({ money: true, canStatement: true })
  })
})

describe('money is gated on the server', () => {
  const access = (money: boolean) => ({ viewer: owner, orgId: ORG, money, canStatement: money })

  it('list: no money access = no owes on any card and the unpaid list is never read', async () => {
    const list = await loadBuildersList(client(), access(false))
    expect(unpaid).not.toHaveBeenCalled()
    expect(list.builders.map((b) => b.name)).toEqual(['Golden', 'Pafford'])
    for (const b of list.builders) expect('owes' in b).toBe(false)
  })

  it('list: money access = each builder owes from the one unpaid list (none = $0)', async () => {
    const list = await loadBuildersList(client(), access(true))
    expect(list.builders.find((b) => b.name === 'Pafford')).toMatchObject({ owes: { owedCents: 319000, count: 1 }, lotCount: 2, developmentCount: 1, percentDone: 50, status: 'active' })
    expect(list.builders.find((b) => b.name === 'Golden')).toMatchObject({ owes: { owedCents: 0, count: 0 }, status: 'prospect' })
  })

  it('panel: no money access = no money key and no unpaid read; money access = the builder-scoped read', async () => {
    const without = await loadBuilderPanel(client(), access(false), B1)
    expect(without).not.toBeNull()
    expect('money' in without!).toBe(false)
    expect(without!.actions.statement).toBe(false)
    expect(unpaid).not.toHaveBeenCalled()
    const withMoney = await loadBuilderPanel(client(), access(true), B1)
    expect(unpaid).toHaveBeenCalledWith(expect.anything(), ORG, { customerId: B1, jobIds: ['j1', 'j2'] })
    expect(withMoney!.money).toMatchObject({ owedCents: 319000, count: 1, invoices: [{ number: 'INV-1', overdue: true }] })
  })

  it('panel: a failed unpaid read shows "couldn’t load" (null), never $0', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    unpaid.mockRejectedValueOnce(new Error('down'))
    const p = await loadBuilderPanel(client(), access(true), B1)
    expect(p!.money).toBeNull()
  })
})

describe('ids are loaded company-scoped and checked', () => {
  const access = { viewer: owner, orgId: ORG, money: true, canStatement: true }
  it('another company’s builder, a non-builder customer and a malformed id are not found', async () => {
    expect(await loadBuilderPanel(client(), access, OTHER_ORG_BUILDER)).toBeNull()
    expect(await loadBuilderPanel(client(), access, HOMEOWNER)).toBeNull()
    expect(await loadBuilderPanel(client(), access, 'not-a-uuid')).toBeNull()
    expect(unpaid).not.toHaveBeenCalled()
  })

  it('a viewer who may not read the builder gets nothing (no deal of theirs on it)', async () => {
    refs.current = new Map()
    const closer = v({ closerLike: true, userId: 'u-nobody' })
    expect(await loadBuilderPanel(client(), { ...access, viewer: closer }, B1)).toBeNull()
    expect((await loadBuildersList(client(), { ...access, viewer: closer })).builders).toEqual([])
  })
})

describe('contacts before the migration', () => {
  it('a missing contacts column shows the builder’s own phone / email as the one contact', async () => {
    const p = await loadBuilderPanel(client(true), { viewer: owner, orgId: ORG, money: false, canStatement: false }, B1)
    expect(p!.contacts).toEqual([{ name: 'Pafford', role: null, development: null, phone: '7045550100', email: 'office@pafford.test' }])
  })

  it('after it, saved contacts are shown', async () => {
    const db = createFakeDb({ ...seed(), customers: seed().customers.map((r) => (r.id === B1 ? { ...r, contacts: [{ name: 'Mark Ellis', role: 'Super', development: 'Summerfield', phone: '7045550101' }] } : r)) })
    const p = await loadBuilderPanel(db.client, { viewer: owner, orgId: ORG, money: false, canStatement: false }, B1)
    expect(p!.contacts.map((x) => x.name)).toEqual(['Mark Ellis'])
  })
})

describe('actions are hidden when no function backs them for this viewer', () => {
  it('ops flags decide job links; a manager sees every job', async () => {
    const p = await loadBuilderPanel(client(), { viewer: v({ managerLike: true }), orgId: ORG, money: false, canStatement: false }, B1)
    expect(p!.actions).toMatchObject({ statement: false, openJobs: false, addLotWork: false })
    expect(p!.drill.jobsWithoutLot.map((j) => j.id)).toEqual(['j1', 'j2'])
  })
})

describe('category-limited people are refused (the Developments board rule)', () => {
  it('a work-category limit closes the view, whatever else they hold', async () => {
    viewerMock.current = v({ jobBoard: true, categoryScope: { limited: true, allowed: new Set(['residential']) } as never })
    expect(await resolveBuilderViewAccess(client(), profile, 'u1')).toBeNull()
    viewerMock.current = v({ jobBoard: true })
    expect(await resolveBuilderViewAccess(client(), { ...profile, role: 'operations', category_limit: ['residential'] } as never, 'u1')).toBeNull()
    expect(await resolveBuilderViewAccess(client(), { ...profile, role: 'operations' } as never, 'u1')).not.toBeNull()
  })
})

describe('closers see production only on deals they own (canSeeProduction)', () => {
  const closer = v({ closerLike: true, userId: 'u1' })
  it('their job shows in full; another rep’s job shows as exists-only; change orders only on their job', async () => {
    const p = await loadBuilderPanel(client(), { viewer: closer, orgId: ORG, money: false, canStatement: false }, B1)
    const [a, b] = p!.drill.jobsWithoutLot
    expect(a).toMatchObject({ id: 'j1', name: 'Job 26-0001' })
    expect(b).toMatchObject({ name: 'Job', hidden: true, stageLabel: '' })
    expect(JSON.stringify(p!.drill)).not.toMatch(/j2|26-0002|Dec 29/)
    expect(p!.changeOrders!.map((c) => c.id)).toEqual(['co1'])
  })
  it('the list hides progress for a closer and shows it for the job board', async () => {
    const access = { orgId: ORG, money: false, canStatement: false }
    const asCloser = await loadBuildersList(client(), { ...access, viewer: closer })
    expect(asCloser.builders.find((x) => x.id === B1)).toMatchObject({ percentDone: null, progressHidden: true })
    const asOps = await loadBuildersList(client(), { ...access, viewer: v({ jobBoard: true }) })
    expect(asOps.builders.find((x) => x.id === B1)).toMatchObject({ percentDone: 50 })
    expect(board).toHaveBeenCalledWith(expect.anything(), ORG, { customerIds: expect.arrayContaining([B1, B2]) })
  })
})

describe('the unpaid list’s cap shows as a floor', () => {
  it('capped = "+" on the card and the panel', async () => {
    unpaid.mockResolvedValue({ capped: true, rows: [{ id: 'i1', invoiceNumber: 'INV-1', customerId: B1, balanceCents: 1000, dueAt: null, issuedAt: null, jobId: 'j1', jobNumber: null, jobCancelled: false, customerName: 'Pafford' }] })
    const access = { viewer: owner, orgId: ORG, money: true, canStatement: true }
    const list = await loadBuildersList(client(), access)
    expect(list.builders.find((x) => x.id === B1)!.owes).toMatchObject({ owedCents: 1000, capped: true })
    expect(list.builders.find((x) => x.id === B2)!.owes).toMatchObject({ owedCents: 0, capped: true })
    expect((await loadBuilderPanel(client(), access, B1))!.money).toMatchObject({ capped: true })
  })
})
