/** @jest-environment node */
/** Status chips on All work: "ready to bill" is ONLY the Ready to bill screen's own answer, and only for people who can bill. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
const visit = (id: string, status: string) => ({ id, status, step: 'service', stepLabel: null, planName: 'Mowing', trade: 'lawn', scheduledDate: '2026-11-10', address: '1 Oak', subId: null, subName: null, userId: null, userName: null, customerId: 'c1', customerName: 'Pat', propertyId: null, workOrderNumber: `WO-${id}`, rolls: 0 })
const U = (month: string, ...ids: string[]) => ({ kind: 'visit', month, visits: ids.map((visitId) => ({ visitId })) })
let ready: unknown = { ready: true, currentMonth: '2026-11', units: [U('2026-10', 'v1'), U('2026-10', 'v2', 'v2b')] }
const loadReadyToBill = jest.fn(async () => ready)
jest.mock('@/lib/service-billing-db', () => ({ loadReadyToBill: (...a: unknown[]) => (loadReadyToBill as (...x: unknown[]) => unknown)(...a) }))
jest.mock('@/lib/service-plans-db', () => ({ loadVisitsPage: async () => ({ visits: [visit('v1', 'completed'), visit('v2', 'completed'), visit('v3', 'completed'), visit('v4', 'scheduled')], total: 4, hasMore: false }) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))

function db() {
  return createFakeDb({
    orgs: [{ id: ORG, settings: {}, timezone: 'America/New_York' }],
    org_trades: [{ org_id: ORG, slug: 'lawn', label: 'Lawn care', sort: 1, active: true, match_keywords: [] }],
    production_jobs: [{ id: 'j1', org_id: ORG, job_number: '26-1', customer_id: 'c1', job_type: 'lawn', status: 'complete', address_text: '2 Oak', cancelled_at: null }],
    work_orders: [{ id: 'w1', org_id: ORG, job_id: 'j1', trade: 'lawn', work_order_type: 'install', status: 'completed', assigned_sub_id: null, scheduled_date: '2026-11-10', scheduled_time_start: null, install_days: 1 }],
    sub_contractors: [], customers: [{ id: 'c1', name: 'Pat' }], job_stages: [], scheduled_appointments: [], users: [], work_order_moves: [], job_invoices: [],
  })
}
const run = async (canBill: boolean) => {
  const { loadAllWork } = await import('@/lib/all-work-db')
  const r = await loadAllWork(db().client, ORG, '2026-11-01', '2026-11-30', { visits: true, appointments: false, timeZone: 'America/New_York', canBill })
  return new Map(r.items.map((i) => [i.key, i.statuses]))
}

describe('ready to bill on All work', () => {
  beforeEach(() => { loadReadyToBill.mockClear(); ready = { ready: true, currentMonth: '2026-11', units: [U('2026-10', 'v1'), U('2026-10', 'v2', 'v2b')] } })
  it('a done visit is ready only when it sits in a visit unit or a month unit of the Ready to bill screen', async () => {
    const m = await run(true)
    expect(m.get('visit:v1')).toEqual(['done', 'ready_to_bill'])
    expect(m.get('visit:v2')).toEqual(['done', 'ready_to_bill'])
    expect(m.get('visit:v3')).toEqual(['done']) // not in any unit (billed / not billable): no claim
    expect(m.get('visit:v4')).toEqual(['scheduled'])
  })
  it('units that wait under the screen default (this month, not included) read just done', async () => {
    ready = { ready: true, currentMonth: '2026-11', units: [U('2026-10', 'v1'), U('2026-11', 'v2'), { ...U('2026-11', 'v3'), kind: 'month' }] }
    const m = await run(true)
    expect(m.get('visit:v1')).toEqual(['done', 'ready_to_bill'])
    expect(m.get('visit:v2')).toEqual(['done'])
    expect(m.get('visit:v3')).toEqual(['done'])
  })
  it('install trades are done only, never ready to bill', async () => {
    expect((await run(true)).get('wo:w1')).toEqual(['done'])
  })
  it('people who cannot bill never get the status and the screen rule is not even read', async () => {
    const m = await run(false)
    expect(m.get('visit:v1')).toEqual(['done'])
    expect(loadReadyToBill).not.toHaveBeenCalled()
  })
  it('"not set up" or a failed read is unknown: no claim', async () => {
    ready = { ready: false, error: 'x' }
    expect((await run(true)).get('visit:v1')).toEqual(['done'])
    loadReadyToBill.mockRejectedValueOnce(new Error('boom'))
    expect((await run(true)).get('visit:v1')).toEqual(['done'])
  })
})
