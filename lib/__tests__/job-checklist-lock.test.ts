/** @jest-environment node */
/**
 * The job checklist lock on every way crews and subs finish work (owner rule 2026-12-22): the 4th walk-around photo
 * (completeTradeFromCrewPhotos, the one completer) and the sub portal's complete are refused while an item is open; the office
 * trade complete asks "complete anyway?" and writes the override to the job's History with who and when.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

jest.mock('@/lib/auth', () => ({
  requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u-ops' }, profile: { id: 'u-ops', org_id: 'org-1', role: 'operations', custom_role_id: null } })),
}))
jest.mock('@/lib/ops-access', () => ({ ...jest.requireActual('@/lib/ops-access'), resolveOpsAccess: jest.fn(async () => ({ canJobBoard: true, canEditJobs: true, canViewJobFinancials: false })) }))
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), jobHiddenFrom: async () => false }))
jest.mock('@/lib/supplier-orders', () => ({ refreshMaterialsOrderedFromSuppliers: jest.fn(async () => undefined) }))
let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/supabase/server', () => ({ createClient: () => db.client }))
jest.mock('@/lib/service-plans-access', () => ({ servicePlanRouteAuth: async () => ({ admin: db.client, orgId: 'org-1', userId: 'u-ops' }) }))

import { completeTradeFromCrewPhotos } from '@/lib/job-status-events'

const ORG = 'org-1'
const OPEN = [{ label: 'Final grade done', done: false }, { label: 'Super sign-off', done: false, kind: 'signoff' }]
const DONE = [{ label: 'Final grade done', done: true }, { label: 'Super sign-off', done: true, kind: 'signoff', signoff: { name: 'Mark Ellis', at: '2026-12-22T19:14:00.000Z' } }]
const photo = (tag: string) => ({ id: `p-${tag}`, org_id: ORG, job_id: 'j1', work_order_id: 'wo1', photo_tag: tag, deleted_at: null })

function seed(checklist: unknown) {
  db = createFakeDb(
    {
      orgs: [{ id: ORG, settings: {} }],
      production_jobs: [{ id: 'j1', org_id: ORG, job_number: '26-0141', status: 'scheduled', job_type: 'other', customer_id: 'c1', address_text: 'Lot 18', job_checklist: checklist, updated_at: '2026-12-22T10:00:00Z', scheduled_date: '2026-12-22', install_days: 1, assigned_sub_id: 's1' }],
      work_orders: [{ id: 'wo1', org_id: ORG, job_id: 'j1', trade: 'other', status: 'scheduled', assigned_sub_id: 's1', scheduled_date: '2026-12-22', install_days: 1, work_order_type: 'install', title: 'Grade', address: 'Lot 18' }],
      photos: ['final_front', 'final_back', 'final_left', 'final_right'].map(photo),
      sub_contractors: [{ id: 's1', org_id: ORG, company_name: 'Green Team', user_id: 'u-ops' }],
      production_job_changes: [],
    },
    { rpc: { get_sub_id_for_user: () => 's1' } }
  )
}
const wo = () => db.tables.work_orders.find((w) => w.id === 'wo1')!

describe('the 4th photo never completes work while the checklist is open', () => {
  it('open checklist: not completed (and says why); finished checklist: completed', async () => {
    seed(OPEN)
    const r = await completeTradeFromCrewPhotos(db.client, { orgId: ORG, jobId: 'j1', workOrderId: 'wo1' })
    expect(r).toMatchObject({ completed: false, checklist: expect.stringContaining('Finish the checklist first') })
    expect(wo().status).toBe('scheduled')
    seed(DONE)
    expect((await completeTradeFromCrewPhotos(db.client, { orgId: ORG, jobId: 'j1', workOrderId: 'wo1' })).completed).toBe(true)
    expect(wo().status).toBe('completed')
  })
  it('photos first, last tick later: the tick that finishes the checklist completes the waiting trade (same completer)', async () => {
    seed([{ label: 'Final grade done', done: false }])
    expect((await completeTradeFromCrewPhotos(db.client, { orgId: ORG, jobId: 'j1', workOrderId: 'wo1' })).completed).toBe(false)
    const { applyJobChecklistAction } = await import('@/lib/job-checklist-db')
    const r = await applyJobChecklistAction(db.client, { orgId: ORG, jobId: 'j1', actor: { kind: 'crew', name: 'Green Team' }, action: { type: 'tick', label: 'Final grade done', done: true } })
    expect(r.ok).toBe(true)
    expect(wo().status).toBe('completed')
  })
  it('a tick that leaves items open completes nothing', async () => {
    seed(OPEN)
    const { applyJobChecklistAction } = await import('@/lib/job-checklist-db')
    await applyJobChecklistAction(db.client, { orgId: ORG, jobId: 'j1', actor: { kind: 'crew', name: 'Green Team' }, action: { type: 'tick', label: 'Final grade done', done: true } })
    expect(wo().status).toBe('scheduled')
  })
  it('a job with no checklist completes as before', async () => {
    seed(null)
    expect((await completeTradeFromCrewPhotos(db.client, { orgId: ORG, jobId: 'j1', workOrderId: 'wo1' })).completed).toBe(true)
  })
})

describe('office trade complete: "complete anyway" with History', () => {
  const patch = async (body: Record<string, unknown>) => (await import('@/app/api/ops/jobs/[id]/trades/route')).PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ workOrderId: 'wo1', action: 'complete', ...body }) }), { params: { id: 'j1' } })
  it('refused with the open items until the office says complete anyway; the override is a History line with who', async () => {
    seed(OPEN)
    const r = await patch({})
    expect(r.status).toBe(409)
    expect((await r.json()).checklistOpen).toContain('Final grade done')
    expect(wo().status).toBe('scheduled')
    expect((await patch({ checklistOverride: true })).status).toBe(200)
    expect(wo().status).toBe('completed')
    const h = db.tables.production_job_changes.at(-1)!
    expect(h.changed_by).toBe('u-ops')
    expect(h.changes).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'checklist_override', old: 'Open: Final grade done, Super sign-off', new: 'Completed anyway' })]))
  })
  it('a finished checklist completes with no question and no override line', async () => {
    seed(DONE)
    expect((await patch({})).status).toBe(200)
    expect(JSON.stringify(db.tables.production_job_changes)).not.toContain('checklist_override')
  })
})

describe('sub portal complete: locked like the crew (no override)', () => {
  it('open checklist = 409 before anything is uploaded or changed', async () => {
    seed(OPEN)
    const { POST } = await import('@/app/api/subs/work-orders/[id]/complete/route')
    const r = await POST(new Request('http://x', { method: 'POST', body: new FormData() }) as never, { params: { id: 'wo1' } })
    expect(r.status).toBe(409)
    expect((await r.json()).error).toContain('Finish the checklist first')
    expect(wo().status).toBe('scheduled')
  })
})

describe('template saves are audited', () => {
  it('a PUT writes the template and one audit row with who and what', async () => {
    seed(null)
    db.tables.org_trades = [{ org_id: ORG, slug: 'other', label: 'Grading', sort: 10, active: true }]
    const { PUT } = await import('@/app/api/admin/job-checklists/route')
    const r = await PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ trade: 'other', items: [{ label: 'Final grade done' }, { label: 'Super sign-off', kind: 'signoff' }] }) }))
    expect(r.status).toBe(200)
    const audit = db.tables.ai_audit_log
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ org_id: ORG, user_id: 'u-ops', tool: 'job_checklists.save_template', result: 'ok', detail: 'Grading: Final grade done, Super sign-off' })
  })
})
