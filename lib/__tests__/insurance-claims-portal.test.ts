/** @jest-environment node */
/** Claim progress on the portal job card: plain stage words only, owner-switched, insurance jobs of a company with the switch on. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-a'
let insuranceOn = true
let showClaim = true
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async (_o: string, k: string) => (k === 'insurance' ? insuranceOn : false) }))
jest.mock('@/lib/insurance-claims/db', () => ({ loadClaimSettings: async () => ({ portalShowClaim: showClaim }) }))
jest.mock('@/lib/org-trades', () => ({ loadOrgTrades: async () => [], tradeLabel: (s: string | null) => String(s) }))

import { loadPortalJobs } from '@/lib/portal/job-progress'
import { BASE_TERMS } from '@/lib/industry-profiles'

const job = (id: string, extra: Record<string, unknown> = {}) => ({
  id, org_id: ORG, customer_id: 'c1', status: 'scheduled', address_text: '1 Main St', scheduled_date: null, materials_status: 'not_ordered', sale_amount: 10000,
  allow_close_with_balance: false, close_balance_by: null, project_id: null, linked_proposal_id: null, accepted_proposal_id: null, created_at: '2026-11-01T00:00:00Z',
  internal_notes: 'SECRET-NOTE', job_source: 'insurance', insurance_stage: 'acv_received', ...extra,
})
function load(jobs: Record<string, unknown>[]) {
  const db = createFakeDb({ production_jobs: jobs, work_orders: [], job_payments: [], job_invoices: [], job_invoice_items: [], invoice_payments: [], order_form_contracts: [] })
  return loadPortalJobs(db.client as never, ORG, 'c1', { today: '2026-11-11', exactDays: 3, terms: BASE_TERMS as never, trades: [], oppIds: [], materialsOf: async () => ({ key: 'not_ordered' }) as never })
}
beforeEach(() => { insuranceOn = true; showClaim = true })

describe('portal claim progress', () => {
  it('is hidden on a finished job whose stage was never moved past the early ones, shown once it reaches job complete', async () => {
    expect((await load([job('j1', { status: 'collected', insurance_stage: 'acv_received' })]))[0].claim ?? null).toBeNull()
    expect((await load([job('j1', { status: 'complete', insurance_stage: 'claim_approved' })]))[0].claim ?? null).toBeNull()
    expect((await load([job('j1', { status: 'complete', insurance_stage: 'job_complete' })]))[0].claim?.now).toMatch(/project is complete/)
  })
  it('shows the stage in plain words and nothing else about the claim', async () => {
    const [j] = await load([job('j1')])
    expect(j.claim?.now).toMatch(/first payment has arrived/)
    expect(JSON.stringify(j)).not.toMatch(/SECRET-NOTE|insurance_stage|acv_received/)
  })
  it('is hidden when the owner switch or the insurance switch is off, for non-claim jobs, and for cancelled jobs', async () => {
    showClaim = false
    expect((await load([job('j1')]))[0].claim ?? null).toBeNull()
    showClaim = true
    insuranceOn = false
    expect((await load([job('j1')]))[0].claim ?? null).toBeNull()
    insuranceOn = true
    expect((await load([job('j1', { job_source: 'retail' })]))[0].claim ?? null).toBeNull()
    expect((await load([job('j1', { status: 'cancelled' })]))[0].claim ?? null).toBeNull()
  })
})
