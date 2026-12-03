/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { buildPayrollStatement } from '@/lib/payroll-statement'

const ORG = 'org1'
const build = () =>
  createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }],
      payroll_periods: [{ id: 'p1', org_id: ORG, period_label: '2026-W34', cutoff_at: '2026-08-16T22:10:00Z', scheduled_pay_date: '2026-08-21', status: 'locked', units_frozen_at: null }],
      users: [{ id: 'u1', org_id: ORG, full_name: 'Jordan Vale', role: 'sales_rep', active: true }],
      production_jobs: [
        { id: 'j1', org_id: ORG, job_number: '26-0050', customer_id: 'c1', address_text: '12 Elm St, Concord, NC 28027' },
        { id: 'jx', org_id: 'other', job_number: '99-0001', customer_id: 'cx' },
      ],
      customers: [{ id: 'c1', org_id: ORG, name: 'Carann Brown' }, { id: 'cx', org_id: 'other', name: 'Someone Else' }],
      payroll_payout_lines: [],
      payroll_rep_hours: [],
      payroll_bonus_lines: [],
      payroll_adjustments: [
        { id: 'a1', org_id: ORG, payroll_period_id: 'p1', user_id: 'u1', amount: 154.5, reason: 'One-off: Carann Brown 26-0050, closer 7%', kind: 'fix', status: 'applied', job_id: 'j1' },
        { id: 'a2', org_id: ORG, payroll_period_id: 'p1', user_id: 'u1', amount: -50, reason: 'Gutter credit', kind: 'fix', status: 'applied', job_id: null },
      ],
      payroll_chargebacks: [],
      deal_commission_roles: [],
      user_comp_plans: [],
      comp_plans: [],
    },
    { relations: { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } } } }
  )

describe('statement fixes carry their job and customer', () => {
  it('a fix tied to a job names its customer and job number; one with no job has neither key; totals are the same', async () => {
    const s = await buildPayrollStatement(build().client, ORG, 'p1', 'u1')
    expect(s!.adjustments).toEqual([
      { id: 'a1', kind: 'fix', reason: 'One-off: Carann Brown 26-0050, closer 7%', amount: 154.5, jobId: 'j1', customer: 'Carann Brown', jobNumber: '26-0050', address: '12 Elm St' },
      { id: 'a2', kind: 'fix', reason: 'Gutter credit', amount: -50 },
    ])
    expect(s!.totals.adjustments).toBe(104.5)
    expect(s!.totals.netPayout).toBe(104.5)
  })
})
