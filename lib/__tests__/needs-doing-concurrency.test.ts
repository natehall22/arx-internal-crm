/** @jest-environment node */
/**
 * lib/needs-doing.ts loadTodayQueues runs its reads side by side, at most TODAY_QUEUE_CONCURRENCY at a time (so several people
 * opening Today cannot exhaust the database API's pool). Pins: the cap holds and is filled; every read still runs; the cards come
 * out in the same order whichever read answers first; the chained reads wait for their gate (unpaid / door collections on the
 * money answer, reminders on "may make a visit") and the gates sit outside the cap; a read with no catch of its own still fails.
 */
const q = (id: string, count = 1) => ({ id, title: id, count, items: [], empty: 'none' })

const started: string[] = []
let inFlight = 0
let maxInFlight = 0
const GATES = new Set(['can-bill', 'plan-access'])
let release: () => void = () => {}
let gate = new Promise<void>((r) => (release = r))
/** Per-read delay so the reads answer in the reverse of the order they were asked. */
const order = new Map<string, number>()
const slow = <T,>(id: string, value: T) => async (): Promise<T> => {
  started.push(id)
  const counted = !GATES.has(id)
  if (counted) maxInFlight = Math.max(maxInFlight, ++inFlight)
  try {
    await gate
    await new Promise((r) => setTimeout(r, Math.max(0, 40 - (order.get(id) ?? 0))))
    return value
  } finally {
    if (counted) inFlight -= 1
  }
}
let ownerThrows = false

jest.mock('@/lib/today', () => ({
  scopeQueues: async (_a: unknown, _o: unknown, _s: unknown, qs: unknown) => qs,
  insuranceClaimsFailedQueue: () => q('claims-failed'),
  loadInsuranceClaimsQueue: (...a: unknown[]) => slow('claims', q('claims'))(...(a as [])),
  loadRemindersQueue: (_a: unknown, _o: unknown, _p: unknown, which: string, _n: unknown, opts: { canMakeVisit: boolean }) => slow(`reminders-${which}`, q(`reminders-${which}-${opts.canMakeVisit}`))(),
  loadAiChangesQueue: () => slow('ai', q('ai'))(),
  loadCloserQueues: () => slow('closer', [q('closer-a')])(),
  loadCrewNotDoneQueue: () => slow('crew-not-done', q('crew-not-done'))(),
  loadDoorCollectionsQueue: () => slow('door', q('door'))(),
  loadOpsQueues: () => slow('ops', [q('ops-a')])(),
  loadOwnerExceptions: async () => {
    started.push('owner')
    maxInFlight = Math.max(maxInFlight, ++inFlight)
    try {
      await gate
      if (ownerThrows) throw new Error('owner list failed')
      return [q('owner-a'), q('owner-b')]
    } finally {
      inFlight -= 1
    }
  },
  loadServiceVisitQueues: () => slow('visits', [q('todays-visits')])(),
  visibleVisitQueues: (qs: unknown[]) => qs,
  loadFailedQueue: (id: string) => ({ id, title: id, count: 0, items: [], empty: 'x couldn’t load. Try again.' }),
  loadCarriedOverVisitsQueue: () => slow('carried', q('carried-over-visits'))(),
  loadUnassignedVisitsQueue: () => slow('unassigned', q('unassigned-visits'))(),
  loadSmsInboxQueue: () => slow('texts', q('texts-waiting', 0))(),
  loadUnpaidInvoicesQueue: (_a: unknown, _o: unknown, _n: unknown, opts: { money: boolean }) => slow('unpaid', q(`unpaid-${opts.money}`))(),
  unpaidInvoicesFailedQueue: () => q('unpaid-failed'),
  listUnsignedProposals: async () => [],
}))
jest.mock('@/lib/leads-waiting', () => ({ loadLeadsWaitingQueue: () => slow('leads', q('leads-waiting'))(), leadsWaitingFailedQueue: () => q('leads-failed') }))
jest.mock('@/lib/data-health', () => ({ loadNeedsYouForViewer: () => slow('needs-you', { report: { count: 2 }, audience: 'owner' })() }))
jest.mock('@/lib/org-profile', () => ({ applyTodayProfile: (qs: unknown) => qs }))
jest.mock('@/lib/category-scope', () => ({ categoryScopeOf: () => null, recordScopeOf: () => null }))
jest.mock('@/lib/service-billing-access', () => ({ canBillService: () => slow('can-bill', { bill: true })() }))
jest.mock('@/lib/service-plans-access', () => ({ resolveServicePlanAccess: () => slow('plan-access', { edit: true })() }))
jest.mock('@/lib/payroll-admin-access', () => ({ isPayrollAdminRole: () => true }))
jest.mock('@/lib/time-tracking-db', () => ({ loadOpenShiftsQueue: () => slow('shifts', q('shifts'))() }))
jest.mock('@/lib/payroll-commission-change', () => ({ loadCommissionChangesWaitingQueue: () => slow('commission', q('commission'))() }))
jest.mock('@/lib/customer-messages-db', () => ({ loadCustomerMessagesBlockedQueue: () => slow('blocked', q('blocked'))() }))
jest.mock('@/lib/quickbooks/activity', () => ({ loadQuickBooksStuckQueue: () => slow('qb-stuck', q('qb-stuck'))() }))
jest.mock('@/lib/quickbooks/connection', () => ({ loadQuickBooksNeedsYouQueue: () => slow('qb', q('qb'))() }))
jest.mock('@/lib/online-payments/summary', () => ({ loadPaymentReversalsQueue: () => slow('reversals', q('reversals'))() }))
jest.mock('@/lib/reminders', () => ({ canSeeAllReminders: () => true, listReminders: async () => [] }))
jest.mock('@/lib/service-billing-db', () => ({ loadUnpaidInvoices: async () => ({ rows: [] }) }))
jest.mock('@/lib/project-tools/org-today', () => ({ orgTodayYmd: async () => '2026-12-01' }))

import { loadTodayQueues, TODAY_QUEUE_CONCURRENCY } from '@/lib/needs-doing'

const allOn = { payroll: true, servicePlans: true, projectTools: true, timeTracking: true, customerMessages: true, quickbooks: true, onlinePayments: true, insurance: true, aiConnectorWrites: true, reminders: true }
const orgProfile = { features: allOn, today: {}, terms: {} } as never
const profile = { id: 'u1', org_id: 'o1', role: 'admin' } as never
const perms = { fullAccess: false, permissionNames: new Set<string>() } as never
const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  started.length = 0
  inFlight = 0
  maxInFlight = 0
  order.clear()
  ownerThrows = false
  gate = new Promise<void>((r) => (release = r))
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('Today reads run side by side', () => {
  it('owner: at most TODAY_QUEUE_CONCURRENCY reads in flight (cap filled), the gates outside it, every read still runs', async () => {
    expect(TODAY_QUEUE_CONCURRENCY).toBeGreaterThanOrEqual(6)
    expect(TODAY_QUEUE_CONCURRENCY).toBeLessThanOrEqual(8)
    const done = loadTodayQueues({} as never, profile, { kind: 'owner', perms, orgProfile })
    await flush()
    // The two gates run beside the cap. The first TODAY_QUEUE_CONCURRENCY slots are taken (longest chains first): four reads plus
    // the unpaid and door-collections slots, which wait on the money gate. Nothing past the cap has started.
    expect(new Set(started)).toEqual(new Set(['can-bill', 'plan-access', 'needs-you', 'owner', 'commission', 'blocked']))
    release()
    const r = await done
    // Never more than the cap (+1: the office-visits slot reads its two lists together, as it always did).
    expect(maxInFlight).toBeLessThanOrEqual(TODAY_QUEUE_CONCURRENCY + 1)
    expect(maxInFlight).toBeGreaterThanOrEqual(TODAY_QUEUE_CONCURRENCY - 2)
    for (const id of ['commission', 'blocked', 'qb', 'qb-stuck', 'shifts', 'reversals', 'claims', 'carried', 'unassigned', 'visits', 'ai', 'crew-not-done', 'unpaid', 'door', 'reminders-mine', 'reminders-others']) expect(started).toContain(id)
    // The chained reads got their gate's answer (money true from canBillService, canMakeVisit true from plan access).
    expect(r.queues.map((x) => x.id)).toEqual(expect.arrayContaining(['unpaid-true', 'door', 'reminders-mine-true', 'reminders-others-true']))
  })

  it('the cards come out in the same order whichever read answers first', async () => {
    const run = async (reverse: boolean) => {
      started.length = 0
      gate = new Promise<void>((r) => (release = r))
      const done = loadTodayQueues({} as never, profile, { kind: 'owner', perms, orgProfile })
      await flush()
      started.forEach((id, i) => order.set(id, reverse ? 40 - i * 2 : i * 2))
      release()
      return (await done).queues.map((x) => x.id)
    }
    const a = await run(false)
    order.clear()
    const b = await run(true)
    expect(a).toEqual(b)
    // Reminders first, then AI changes, then the profile-ordered cards (applyTodayProfile is identity here), as before.
    expect(a.slice(0, 3)).toEqual(['reminders-mine-true', 'reminders-others-true', 'ai'])
  })

  it('a read with no catch of its own (the owner list) still fails the call', async () => {
    ownerThrows = true
    const done = loadTodayQueues({} as never, profile, { kind: 'owner', perms, orgProfile })
    release()
    await expect(done).rejects.toThrow('owner list failed')
  })
})
