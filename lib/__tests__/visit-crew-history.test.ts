/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { applyVisitAction, VISIT_CREW_FIELD } from '@/lib/service-plans-db'

const ORG = 'org-1'
const seed = () =>
  createFakeDb({
    work_orders: [{ id: 'v1', org_id: ORG, work_order_type: 'service_visit', status: 'scheduled', scheduled_date: '2027-03-13', updated_at: 't0', visit_step: 'service', service_plan_id: 'p1', service_planned_date: '2027-03-13', assigned_sub_id: 's1' }],
    sub_contractors: [{ id: 's1', org_id: ORG, company_name: 'Crew One' }, { id: 's2', org_id: ORG, company_name: 'Crew Two' }],
    service_plan_changes: [],
  })
const assign = (d: ReturnType<typeof seed>, subId: string | null) => applyVisitAction(d.client, ORG, 'v1', { action: 'assign', subId }, { userId: 'u1', subId: null })

describe('a visit crew change is written to the plan history', () => {
  it('says who moved it, from which crew to which', async () => {
    const d = seed()
    expect(await assign(d, 's2')).toEqual({ ok: true })
    expect(d.tables.service_plan_changes).toEqual([
      expect.objectContaining({ org_id: ORG, plan_id: 'p1', action: 'updated', changed_by: 'u1', changes: [{ field: VISIT_CREW_FIELD, label: 'Crew for the 2027-03-13 visit', old: 'Crew One', new: 'Crew Two' }] }),
    ])
  })
  it('writes nothing when the crew is the same or the change is refused', async () => {
    const d = seed()
    await assign(d, 's1')
    expect((await assign(d, 'nobody')).ok).toBe(false)
    d.tables.work_orders[0].status = 'completed'
    expect((await assign(d, 's2')).ok).toBe(false)
    expect(d.tables.service_plan_changes).toHaveLength(0)
  })
})
