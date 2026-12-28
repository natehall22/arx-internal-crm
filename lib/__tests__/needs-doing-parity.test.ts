/** @jest-environment node */
/**
 * lib/needs-doing.ts holds the queue assembly that used to sit inline in app/today/page.tsx (moved unchanged). This pins what
 * each kind of person gets, in the order the page rendered before the move: ARX / roofing (no service switches), per kind.
 */
const q = (id: string, count = 1) => ({ id, title: id, count, items: [], empty: 'none' })

jest.mock('@/lib/today', () => ({
  scopeQueues: async (_a: unknown, _o: unknown, _s: unknown, qs: unknown) => qs,
  insuranceClaimsFailedQueue: () => q('claims-failed'),
  loadInsuranceClaimsQueue: async () => q('claims'),
  loadRemindersQueue: async () => q('my-reminders'),
  loadAiChangesQueue: async () => q('ai'),
  loadCloserQueues: async () => [q('closer-a'), q('closer-b')],
  loadCrewNotDoneQueue: async () => q('crew-not-done'),
  loadContractsToFinishQueue: async () => q('contracts-to-finish'),
  loadDoorCollectionsQueue: async () => q('door'),
  loadOpsQueues: async () => [q('ops-a')],
  loadOwnerExceptions: async () => [q('owner-a'), q('owner-b')],
  loadServiceVisitQueues: async () => {
    const g = global as { __emptyVisits?: boolean; __visitsFail?: boolean }
    if (g.__visitsFail) throw new Error('visits down')
    return [q('todays-visits', g.__emptyVisits ? 0 : 1)]
  },
  visibleVisitQueues: (qs: { count: number; items: unknown[] }[]) => qs.filter((x) => x.count > 0 || x.items.length > 0),
  loadFailedQueue: (id: string) => ({ id, title: id, count: 0, items: [], empty: 'x couldn’t load. Try again.' }),
  loadCarriedOverVisitsQueue: async () => { if ((global as { __fail?: boolean }).__fail) throw new Error('boom'); return q('carried-over-visits') },
  loadUnassignedVisitsQueue: async () => q('unassigned-visits', 0),
  loadSmsInboxQueue: async () => ({ ...q('texts-waiting', (global as { __texts?: number }).__texts ?? 0), items: [{ id: 't', title: 't', detail: '', href: '/admin/texting', ref: '', note: '' }] }),
  loadUnpaidInvoicesQueue: async () => q('unpaid-invoices'),
  unpaidInvoicesFailedQueue: () => q('unpaid-failed'),
  listUnsignedProposals: async () => [],
}))
jest.mock('@/lib/leads-waiting', () => ({ loadLeadsWaitingQueue: async () => q('leads-waiting'), leadsWaitingFailedQueue: () => q('leads-failed') }))
jest.mock('@/lib/data-health', () => ({ loadNeedsYouForViewer: async () => ({ report: { count: 2 }, audience: 'owner' }) }))
jest.mock('@/lib/org-profile', () => ({ applyTodayProfile: (qs: unknown) => qs }))
jest.mock('@/lib/category-scope', () => ({ categoryScopeOf: () => null, recordScopeOf: () => null }))
jest.mock('@/lib/service-billing-access', () => ({ canBillService: async () => ({ bill: false }) }))
jest.mock('@/lib/service-plans-access', () => ({ resolveServicePlanAccess: async () => null }))
jest.mock('@/lib/payroll-admin-access', () => ({ isPayrollAdminRole: () => true }))
jest.mock('@/lib/time-tracking-db', () => ({ loadOpenShiftsQueue: async () => q('shifts') }))
jest.mock('@/lib/payroll-commission-change', () => ({ loadCommissionChangesWaitingQueue: async () => q('commission') }))
jest.mock('@/lib/customer-messages-db', () => ({ loadCustomerMessagesBlockedQueue: async () => q('blocked') }))
jest.mock('@/lib/quickbooks/activity', () => ({ loadQuickBooksStuckQueue: async () => q('qb-stuck') }))
jest.mock('@/lib/quickbooks/connection', () => ({ loadQuickBooksNeedsYouQueue: async () => q('qb') }))
jest.mock('@/lib/online-payments/summary', () => ({ loadPaymentReversalsQueue: async () => q('reversals') }))
jest.mock('@/lib/reminders', () => ({ canSeeAllReminders: () => false, listReminders: async () => [] }))
jest.mock('@/lib/service-billing-db', () => ({ loadUnpaidInvoices: async () => ({ rows: [] }) }))
jest.mock('@/lib/project-tools/org-today', () => ({ orgTodayYmd: async () => '2026-12-01' }))

import { loadTodayQueues } from '@/lib/needs-doing'

const features = { payroll: true, servicePlans: false, projectTools: false, timeTracking: false, customerMessages: false, quickbooks: false, onlinePayments: false, insurance: false, aiConnectorWrites: false, reminders: false }
const orgProfile = { features, today: {}, terms: {} } as never
const profile = { id: 'u1', org_id: 'o1', role: 'admin' } as never
const run = (kind: 'owner' | 'ops' | 'closer' | 'setter' | 'crew', fin = false) => loadTodayQueues({} as never, profile, { kind, perms: { fullAccess: fin, permissionNames: new Set<string>() } as never, orgProfile })

describe('Today queues per kind (roofing / ARX)', () => {
  it('owner: commission changes, unpaid invoices, then the owner exceptions, plus the Needs-you report', async () => {
    const r = await run('owner', true)
    expect(r.queues.map((x) => x.id)).toEqual(['commission', 'contracts-to-finish', 'unpaid-invoices', 'owner-a', 'owner-b'])
    expect(r.needsYouAudience).toBe('owner')
    expect(r.needsYou).toEqual({ count: 2 })
  })
  it('ops: unpaid invoices, leads waiting, then the ops queues', async () => {
    const r = await run('ops')
    expect(r.queues.map((x) => x.id)).toEqual(['unpaid-invoices', 'leads-waiting', 'ops-a'])
  })
  it('service-plan company: ops and owner get the visit lists (empty ones dropped); nobody but the owner’s super admin is handed the texts (their page is owner-only)', async () => {
    const withPlans = { features: { ...features, servicePlans: true }, today: {}, terms: {} } as never
    const go = (kind: 'owner' | 'ops' | 'closer') => loadTodayQueues({} as never, profile, { kind, perms: { fullAccess: false, permissionNames: new Set<string>() } as never, orgProfile: withPlans })
    ;(global as { __texts?: number }).__texts = 1
    const ops = await go('ops')
    expect(ops.queues.map((x) => x.id)).toEqual(expect.arrayContaining(['todays-visits', 'carried-over-visits', 'leads-waiting']))
    expect(ops.queues.map((x) => x.id)).not.toContain('unassigned-visits')
    expect(ops.queues.map((x) => x.id)).not.toContain('texts-waiting')
    const owner = await go('owner')
    expect(owner.queues.map((x) => x.id)).toEqual(expect.arrayContaining(['carried-over-visits']))
    expect(owner.queues.map((x) => x.id)).not.toContain('texts-waiting') // owners get texts inside the owner list
    expect((await go('closer')).queues.map((x) => x.id)).not.toContain('carried-over-visits')
    ;(global as { __texts?: number }).__texts = 0
  })
  it('empty visits day: no empty Today card, but the tile still has its queue (0); a failed visits load has none (—)', async () => {
    const withPlans = { features: { ...features, servicePlans: true }, today: {}, terms: {} } as never
    const go = () => loadTodayQueues({} as never, profile, { kind: 'owner', perms: { fullAccess: false, permissionNames: new Set<string>() } as never, orgProfile: withPlans })
    const g = global as { __emptyVisits?: boolean; __visitsFail?: boolean }
    g.__emptyVisits = true
    const empty = await go()
    g.__emptyVisits = false
    expect(empty.queues.map((x) => x.id)).not.toContain('todays-visits')
    expect(empty.visitQueues.find((x) => x.id === 'todays-visits')?.count).toBe(0)
    g.__visitsFail = true
    const failed = await go()
    g.__visitsFail = false
    expect(failed.visitQueues.find((x) => x.id === 'todays-visits')).toBeUndefined()
    expect((await go()).queues.map((x) => x.id)).toContain('todays-visits') // a day with visits unchanged
  })
  it('a failed office list stays on Today as a "couldn’t load" row', async () => {
    ;(global as { __fail?: boolean }).__fail = true
    const withPlans = { features: { ...features, servicePlans: true }, today: {}, terms: {} } as never
    const r = await loadTodayQueues({} as never, profile, { kind: 'owner', perms: { fullAccess: false, permissionNames: new Set<string>() } as never, orgProfile: withPlans })
    ;(global as { __fail?: boolean }).__fail = false
    expect(r.queues.find((x) => x.id === 'carried-over-visits')?.empty).toContain('couldn’t load')
  })
  it('closer: leads waiting, then the closer queues; no Needs-you report', async () => {
    const r = await run('closer')
    expect(r.queues.map((x) => x.id)).toEqual(['leads-waiting', 'closer-a', 'closer-b'])
    expect(r.needsYou).toBeNull()
  })
  it('setter and crew: nothing', async () => {
    expect((await run('setter')).queues).toEqual([])
    expect((await run('crew')).queues).toEqual([])
  })
})
