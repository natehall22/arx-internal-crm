/** @jest-environment node */
/**
 * AI insights add-on (2026-12-22): revenue_by_service_and_source numbers come from the existing report datasets over exact
 * company days (America/New_York), and the recurring-plan trend from the one in-force rule. Gating and company isolation are in
 * ai-connector-breakin.test.ts; tools/list + call refusal in ai-connector-mcp.test.ts.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true }))
jest.mock('@/lib/effective-permissions', () => ({ resolveIsFieldRole: async () => false, resolveEffectivePermissionNames: async () => ['reports:financials'] }))
jest.mock('@/lib/financials-access', () => ({ hasFinancials: () => true }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/org-trades', () => ({ loadOrgTrades: async () => [], tradeLabel: (s: string) => (s === 'mowing' ? 'Mowing' : s) }))
const plans: unknown[] = []
jest.mock('@/lib/service-plans-db', () => ({ loadServicePlans: async () => ({ ready: true, plans }) }))
let mockOwnOnly = false
jest.mock('@/lib/reporting/run', () => {
  const real = jest.requireActual('@/lib/reporting/run')
  return { ...real, buildReportContext: async () => ({ orgId: 'org-a', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null, features: { servicePlans: true }, ...(mockOwnOnly ? { scope: 'own', scopedUserIds: ['u1'], ownRecordsOnly: true } : {}) }) }
})

import { recurringPlanTrend, revenueBySourceAndService } from '@/lib/ai-connector/tools/insights'
import { recurringPlanInForceOn } from '@/lib/service-plans'

const plan = (o: Record<string, unknown>) => ({ trade: 'mowing', status: 'active', start_date: '2025-01-01', end_date: null, one_off: false, ...o })

function world() {
  return createFakeDb({
    rpt_revenue: [
      { revenue_id: 'r1', org_id: 'org-a', event_date: '2026-03-05', service: 'Mowing', billed: 100, collected: 50 },
      { revenue_id: 'r2', org_id: 'org-a', event_date: '2026-03-31', service: 'Mowing', billed: 20.5, collected: 0 },
      { revenue_id: 'r3', org_id: 'org-a', event_date: '2026-03-20', service: 'Sales tax', billed: 7, collected: 0 },
      { revenue_id: 'r4', org_id: 'org-a', event_date: '2026-04-01', service: 'Mowing', billed: 999, collected: 999 },
      { revenue_id: 'r5', org_id: 'org-b', event_date: '2026-03-10', service: 'Mowing', billed: 555, collected: 555 },
    ],
    rpt_jobs: [
      { job_id: 'j1', org_id: 'org-a', sale_date: '2026-03-10T15:00:00.000Z', job_source: 'Google', job_type: 'roofing', status: 'sold', sale_amount: 1000 },
      { job_id: 'j2', org_id: 'org-a', sale_date: '2026-03-11T15:00:00.000Z', job_source: 'google ads', job_type: 'roofing', status: 'sold', sale_amount: 500 },
      { job_id: 'j3', org_id: 'org-a', sale_date: '2026-03-12T15:00:00.000Z', job_source: 'Google', job_type: 'roofing', status: 'cancelled', sale_amount: 300 },
      // 11 pm on Mar 31 in New York (next UTC day): inside the range. 11:30 pm on Feb 28 (Mar 1 UTC): outside.
      { job_id: 'j4', org_id: 'org-a', sale_date: '2026-04-01T03:00:00.000Z', job_source: 'Door knocking', job_type: 'gutters', status: 'sold', sale_amount: 200 },
      { job_id: 'j5', org_id: 'org-a', sale_date: '2026-03-01T04:30:00.000Z', job_source: 'Door knocking', job_type: 'gutters', status: 'sold', sale_amount: 4000 },
      { job_id: 'j6', org_id: 'org-b', sale_date: '2026-03-10T15:00:00.000Z', job_source: 'Google', job_type: 'roofing', status: 'sold', sale_amount: 777 },
    ],
    rpt_visits: [
      { visit_id: 'v1', org_id: 'org-a', visit_date: '2026-03-03', trade: 'Mowing', is_done: true },
      { visit_id: 'v2', org_id: 'org-a', visit_date: '2026-03-04', trade: 'Mowing', is_done: false },
    ],
    rpt_leads: [{ lead_id: 'l1', org_id: 'org-a', created_at: '2026-03-02T15:00:00.000Z', source: 'Facebook ad', owner_user_id: 'u1' }],
  })
}

describe('revenue_by_service_and_source numbers', () => {
  it('sums the existing datasets for exactly the company days asked, never another company, cancelled left out, sources as stored', async () => {
    plans.length = 0
    const db = world()
    const out = await revenueBySourceAndService.run({ admin: db.client as never, profile: { id: 'u1', org_id: 'org-a', role: 'admin' } as never, userId: 'u1', orgId: 'org-a', now: Date.UTC(2026, 11, 22) }, { from: '2026-03-01', to: '2026-03-31' } as never)
    const d = out.data as Record<string, { rows: Array<Record<string, unknown>>; total: number }>
    const strip = (s: unknown) => String(s).replace(/<\/?untrusted_data>/g, '')
    const svc = Object.fromEntries(d.revenue_by_service.rows.map((r) => [strip(r.service), [r.billed, r.collected, r.entries]]))
    expect(svc).toEqual({ Mowing: [120.5, 50, 2], 'Sales tax': [7, 0, 1] })
    expect(d.revenue_by_service.total).toBe(127.5)
    const src = Object.fromEntries(d.sold_jobs_by_lead_source.rows.map((r) => [strip(r.lead_source), [r.sold_amount, r.jobs]]))
    // "Google" and "google ads" stay apart (not normalized); the cancelled job and the Feb 28 evening sale are out; the Mar 31 evening sale is in.
    expect(src).toEqual({ Google: [1000, 1], 'google ads': [500, 1], 'Door knocking': [200, 1] })
    expect(d.sold_jobs_by_lead_source.total).toBe(1700)
    expect(d.visits_done_by_trade.rows).toEqual([{ trade: '<untrusted_data>Mowing</untrusted_data>', visits_done: 1 }])
    expect((out.data as { notes: string[] }).notes.join(' ')).toMatch(/not normalized[\s\S]*No ad spend/)
  })
})

describe('a person who only sees their own records', () => {
  const recurring = async (own: boolean) => {
    mockOwnOnly = own
    plans.splice(0, plans.length, plan({}), plan({}), plan({ trade: 'cleaning' }))
    try {
      const out = await revenueBySourceAndService.run({ admin: world().client as never, profile: { id: 'u1', org_id: 'org-a', role: own ? 'closer' : 'admin' } as never, userId: 'u1', orgId: 'org-a', now: Date.UTC(2026, 11, 22) }, { from: '2026-03-01', to: '2026-03-31' } as never)
      return (out.data as { recurring_plans: Record<string, unknown> }).recurring_plans
    } finally { mockOwnOnly = false }
  }
  it('never gets the company-wide recurring plan count; everyone else still does', async () => {
    expect(await recurring(true)).toEqual({ unavailable: expect.stringMatching(/own records/) })
    expect(await recurring(false)).toMatchObject({ at_start: 3, at_end: 3 })
  })
})

describe('recurring plan trend (one rule: recurringPlanInForceOn)', () => {
  it('counts plans in force at the start and end, by trade; one-offs never; an ended plan with no end date is not placed', () => {
    const list = [
      plan({}),
      plan({ start_date: '2026-03-15' }),
      plan({ end_date: '2026-03-10', status: 'ended' }),
      plan({ one_off: true, start_date: '2026-03-05', end_date: '2026-03-05' }),
      plan({ status: 'ended' }),
      plan({ trade: 'cleaning', status: 'paused' }),
    ]
    const t = recurringPlanTrend(list as never, '2026-03-01', '2026-03-31', (s) => (s === 'mowing' ? 'Mowing' : 'Cleaning'))
    expect(t).toEqual({ atStart: 3, atEnd: 3, newlyInForce: 1, noLongerInForce: 1, unknown: 1, byTrade: [{ trade: 'Mowing', atStart: 2, atEnd: 2 }, { trade: 'Cleaning', atStart: 1, atEnd: 1 }] })
    expect(recurringPlanInForceOn(plan({ status: 'ended' }) as never, '2026-03-01')).toBe('unknown')
  })
})
