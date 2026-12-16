/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'UTC' }))
jest.mock('@/lib/org-trades', () => ({
  ...jest.requireActual('@/lib/org-trades'),
  loadOrgTrades: async () => [{ slug: 'grading', label: 'Grading', sort: 10, active: true, matchKeywords: null }],
}))
jest.mock('@/lib/job-collection-db', () => ({ jobCollections: async () => new Map() }))

import { builderLineOf } from '@/lib/builder-customer'
import { loadDevelopmentBoard } from '@/lib/development-board-db'
import { developmentProgress } from '@/lib/lot-stage'

const O = 'o1'
const lots = Array.from({ length: 13 }, (_, i) => ({ id: `p${i + 1}`, org_id: O, customer_id: 'c1', community: 'Legacy Oaks', lot: String(i + 1), address_text: `Lot ${i + 1}, Legacy Oaks`, active: true }))
const seed = () => ({
  properties: [...lots, { id: 'pOff', org_id: O, customer_id: 'c1', community: 'Legacy Oaks', lot: '99', address_text: 'old', active: false }, { id: 'pBlank', org_id: O, customer_id: 'c1', community: ' ', lot: '98', address_text: 'blank', active: true }, { id: 'pOther', org_id: 'o2', customer_id: 'c9', community: 'Legacy Oaks', lot: '1', address_text: 'x', active: true }],
  customers: [{ id: 'c1', org_id: O, name: 'D.R. Horton' }],
  production_jobs: [
    { id: 'j1', org_id: O, property_id: 'p1', status: 'sold', cancelled_at: null, scheduled_date: null, created_at: '2026-12-10T12:00:00Z' }, // a job with NO crews yet
    { id: 'j2', org_id: O, property_id: 'p2', status: 'complete', cancelled_at: null, completed_at: '2026-12-11T12:00:00Z', created_at: '2026-12-01T12:00:00Z' },
    { id: 'j3', org_id: O, property_id: 'p3', status: 'cancelled', cancelled_at: '2026-12-02T00:00:00Z', created_at: '2026-12-01T12:00:00Z' },
  ],
  work_orders: [{ id: 'v1', org_id: O, service_plan_id: 'sp1', property_id: 'p4', work_order_type: 'service_visit', status: 'scheduled', scheduled_date: new Date().toISOString().slice(0, 10), assigned_sub_id: null }],
  job_invoices: [{ id: 'i2', org_id: O, job_id: 'j2', status: 'sent', total_cents: 50000, tax_cents: 0 }],
  service_plans: [
    { id: 'sp1', org_id: O, property_id: 'p4', status: 'active', end_date: null, one_off: false },
    { id: 'sp2', org_id: O, property_id: 'p5', status: 'active', end_date: null, one_off: true }, // a one-off visit
    { id: 'sp3', org_id: O, property_id: 'p6', status: 'paused', end_date: null, one_off: false }, // winter pause
    { id: 'sp4', org_id: O, property_id: 'p7', status: 'active', end_date: '2020-01-01', one_off: false }, // past its end date
    { id: 'sp5', org_id: O, property_id: 'p8', status: 'ended', end_date: null, one_off: false },
  ],
})

describe('mowing until sold counts recurring plans only', () => {
  it('active and paused recurring plans count; one-off, ended and past-end-date ones do not', async () => {
    const { loadLotFacts } = await import('@/lib/lot-stage-db')
    const m = await loadLotFacts(createFakeDb(seed()).client as never, O, ['p4', 'p5', 'p6', 'p7', 'p8'], new Date().toISOString().slice(0, 10))
    expect(['p4', 'p5', 'p6', 'p7', 'p8'].map((id) => m.get(id)!.mowing)).toEqual([true, false, true, false, false])
    expect(m.get('p4')!.mowingToday).toHaveLength(1) // today's visit of the recurring plan, for the route
    expect(m.get('p5')!.mowingToday).toEqual([])
  })
})

describe('the board reads jobs by property', () => {
  it('a lot whose job has no crews yet has a job to open and is ready, not scheduled', async () => {
    const b = await loadDevelopmentBoard(createFakeDb(seed()).client as never, O, {}, { withMoney: true })
    const p1 = b.lots.find((l) => l.propertyId === 'p1')!
    expect(p1.jobId).toBe('j1')
    expect(p1.stage).toBe('not_started')
    expect(b.landing.ready.map((i) => i.propertyId)).toContain('p1')
    expect(b.landing.ready.find((i) => i.propertyId === 'p1')?.href).toBe('/ops/jobs/j1')
  })
  it('invoiced work shows Invoiced, a cancelled job is not a job, and dollars come only with money access', async () => {
    const rich = await loadDevelopmentBoard(createFakeDb(seed()).client as never, O, {}, { withMoney: true })
    expect(rich.lots.find((l) => l.propertyId === 'p2')!.stage).toBe('invoiced')
    expect(rich.lots.find((l) => l.propertyId === 'p2')!.invoicedCents).toBe(50000)
    expect(rich.lots.find((l) => l.propertyId === 'p3')!.jobId).toBeNull()
    const poor = await loadDevelopmentBoard(createFakeDb(seed()).client as never, O, {}, {})
    expect(poor.lots.every((l) => l.invoicedCents === null && l.workCents === null)).toBe(true)
  })
  it('counts active lots exactly like the builder file (13), never inactive, blank-name or other-company lots', async () => {
    const b = await loadDevelopmentBoard(createFakeDb(seed()).client as never, O)
    expect(b.lots).toHaveLength(13)
    expect(developmentProgress(b.lots).total).toBe(13)
    expect(builderLineOf(b.lots, false)).toBe('13 lots in 1 development')
    expect(builderLineOf([...lots, { community: 'Legacy Oaks', active: false }, { community: ' ', active: true }], false)).toBe('13 lots in 1 development, 1 no longer serviced')
  })
})
