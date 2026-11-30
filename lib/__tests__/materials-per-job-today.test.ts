/**
 * "Orders to send" (Today and the morning email) follows the per-job materials step: a lawn company lists only the jobs that sold
 * something needing an order (or have a purchase order); roofing lists every not-ordered job exactly as before; switch off = no queue.
 */
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: jest.fn(async () => true), getOrgFeatureState: jest.fn(async () => ({ features: { materialOrdering: true }, profileId: 'lawn_landscape' })) }))

import { jobMaterialsNeedDeps } from '@/lib/job-materials-need'
import type { MaterialsPolicy } from '@/lib/job-materials-state'
import { loadOpsQueues } from '@/lib/today'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
const real = jobMaterialsNeedDeps.policy
afterEach(() => {
  jobMaterialsNeedDeps.policy = real
})
const setPolicy = (p: MaterialsPolicy) => {
  jobMaterialsNeedDeps.policy = async () => p
}

const seed = () => ({
  production_jobs: [
    { id: 'sod', org_id: ORG, job_number: '26-1', address_text: '1 Sod St', status: 'sold', materials_status: 'not_ordered', scheduled_date: null, project_id: 'proj-sod' },
    { id: 'mow', org_id: ORG, job_number: '26-2', address_text: '2 Mow St', status: 'sold', materials_status: 'not_ordered', scheduled_date: null, project_id: 'proj-mow' },
    { id: 'po', org_id: ORG, job_number: '26-3', address_text: '3 PO St', status: 'scheduled', materials_status: 'not_ordered', scheduled_date: '2026-12-05', project_id: null },
  ],
  proposals: [
    { id: 'p-sod', org_id: ORG, project_id: 'proj-sod', accepted_at: '2026-11-01' },
    { id: 'p-mow', org_id: ORG, project_id: 'proj-mow', accepted_at: '2026-11-01' },
  ],
  proposal_line_items: [
    { id: 'l1', org_id: ORG, proposal_id: 'p-sod', pricebook_item_id: 'sod-item' },
    { id: 'l2', org_id: ORG, proposal_id: 'p-mow', pricebook_item_id: 'mow-item' },
  ],
  pricebook_items: [
    { id: 'sod-item', org_id: ORG, needs_ordering: true },
    { id: 'mow-item', org_id: ORG, needs_ordering: false },
  ],
  supplier_orders: [{ id: 'po1', org_id: ORG, job_id: 'po', kind: 'general', status: 'draft' }],
})

const ordersToSend = async (p: MaterialsPolicy) => {
  setPolicy(p)
  const queues = await loadOpsQueues(createFakeDb(seed()).client as never, ORG)
  return queues.find((q) => q.id === 'orders-to-send')
}

describe('Orders to send follows the per-job materials step', () => {
  it('lawn: only the sod job and the job with a purchase order; the mowing-only job is not asked about', async () => {
    const q = await ordersToSend('per_job')
    expect(q?.count).toBe(2)
    expect(q?.items.map((i) => i.title).sort()).toEqual(['Job 26-1', 'Job 26-3'])
  })

  it('roofing: every not-ordered job, as before', async () => {
    const q = await ordersToSend('always')
    expect(q?.count).toBe(3)
  })

  it('switch off: no queue at all', async () => {
    expect(await ordersToSend('off')).toBeUndefined()
  })
})
