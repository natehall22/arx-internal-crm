/** @jest-environment node */
/** Record-scoped Needs doing (Customer File strip): only this record's items, money and sales gated, field roles get none. */
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { loadRecordNeeds, sortNeeds, type NeedsItem } from '@/lib/needs-doing'

const ORG = 'org-a'
const NOW = new Date('2026-12-01T15:00:00Z')
const DEAL = '11111111-1111-4111-8111-111111111111'
const CUST = '22222222-2222-4222-8222-222222222222'

function db() {
  return createFakeDb({
    customers: [{ id: CUST, org_id: ORG, name: 'Pat Lee', email: null }, { id: 'c-other', org_id: ORG, name: 'Sam Roe', email: null }],
    proposals: [
      { id: 'p1', org_id: ORG, status: 'sent', opportunity_id: DEAL, customer_name: 'Pat Lee', proposal_number: 'P-1', total: 100, created_at: '2026-11-20T00:00:00Z', sent_at: '2026-11-20T00:00:00Z' },
      { id: 'p2', org_id: ORG, status: 'sent', opportunity_id: 'other-deal', customer_name: 'Sam', proposal_number: 'P-2', total: 100, created_at: '2026-11-20T00:00:00Z', sent_at: '2026-11-20T00:00:00Z' },
    ],
    opportunities: [],
    job_invoices: [
      { id: 'i1', org_id: ORG, job_id: null, customer_id: CUST, invoice_number: 'INV-1', status: 'sent', total_cents: 10000, due_at: '2026-11-20', created_at: '2026-11-01T00:00:00Z' },
      { id: 'i2', org_id: ORG, job_id: null, customer_id: 'c-other', invoice_number: 'INV-2', status: 'sent', total_cents: 5000, due_at: '2026-11-20', created_at: '2026-11-01T00:00:00Z' },
    ],
    invoice_payments: [],
    production_jobs: [{ id: 'job-1', org_id: ORG, customer_id: CUST, job_number: '26-1' }],
    reminders: [],
  })
}
const viewer = { id: 'u1', fieldRole: false, money: true, reminders: false }

describe('loadRecordNeeds', () => {
  it('shows this deal quote and this customer invoice only', async () => {
    const r = await loadRecordNeeds(db().client as never, ORG, viewer, { customerId: CUST, dealId: DEAL }, NOW)
    expect(r.failed).toEqual([])
    expect(r.items.map((i) => i.key).sort()).toEqual(['invoice:i1', 'proposal:p1'])
    expect(r.items.find((i) => i.key === 'invoice:i1')?.severity).toBe('late')
  })
  it('no money: no invoice items', async () => {
    const r = await loadRecordNeeds(db().client as never, ORG, { ...viewer, money: false }, { customerId: CUST, dealId: DEAL }, NOW)
    expect(r.items.map((i) => i.key)).toEqual(['proposal:p1'])
  })
  it('field roles get no sales or money items', async () => {
    const r = await loadRecordNeeds(db().client as never, ORG, { ...viewer, fieldRole: true }, { customerId: CUST, dealId: DEAL }, NOW)
    expect(r.items).toEqual([])
  })
})

describe('scoped reads', () => {
  it('a job invoice of this customer shows (through the job); another customer job invoice does not', async () => {
    const seed = createFakeDb({
      customers: [{ id: CUST, org_id: ORG, name: 'Pat Lee', email: null }, { id: 'c-other', org_id: ORG, name: 'Sam', email: null }],
      production_jobs: [{ id: 'job-1', org_id: ORG, customer_id: CUST, job_number: '26-1' }, { id: 'job-2', org_id: ORG, customer_id: 'c-other', job_number: '26-2' }],
      job_invoices: [
        { id: 'j1', org_id: ORG, job_id: 'job-1', customer_id: null, invoice_number: 'INV-J1', status: 'sent', total_cents: 10000, due_at: '2026-11-20', created_at: '2026-11-01T00:00:00Z' },
        { id: 'j2', org_id: ORG, job_id: 'job-2', customer_id: null, invoice_number: 'INV-J2', status: 'sent', total_cents: 10000, due_at: '2026-11-20', created_at: '2026-11-01T00:00:00Z' },
      ],
      invoice_payments: [], proposals: [], opportunities: [], reminders: [],
    })
    const r = await loadRecordNeeds(seed.client as never, ORG, viewer, { customerId: CUST, dealId: DEAL }, NOW)
    expect(r.items.map((i) => i.key)).toEqual(['invoice:j1'])
  })
})

describe('sortNeeds', () => {
  it('most urgent first', () => {
    const mk = (key: string, severity: NeedsItem['severity']): NeedsItem => ({ key, kind: 'reminder', title: key, detail: '', ref: '', severity, source: 's' })
    expect(sortNeeds([mk('c', 'soon'), mk('a', 'late'), mk('b', 'blocks_pay')]).map((i) => i.key)).toEqual(['b', 'a', 'c'])
  })
})
