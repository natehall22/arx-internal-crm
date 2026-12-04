/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { buildPayrollStatement, redactStatementReasons } from '@/lib/payroll-statement'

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

describe('chargebacks and reasons on a statement', () => {
  const buildCb = () =>
    createFakeDb(
      {
        orgs: [{ id: ORG, timezone: 'America/New_York', settings: {} }],
        payroll_periods: [{ id: 'p1', org_id: ORG, period_label: '2026-W34', cutoff_at: '2026-08-16T22:10:00Z', scheduled_pay_date: '2026-08-21', status: 'locked', units_frozen_at: null }],
        users: [{ id: 'u1', org_id: ORG, full_name: 'Jordan Vale', role: 'sales_rep', active: true }],
        production_jobs: [
          { id: 'j1', org_id: ORG, job_number: '26-0050', customer_id: 'c1', address_text: '9917 Brigstock Ct, Charlotte, NC 28269, USA' },
          { id: 'jx', org_id: 'other', job_number: '99-0001', customer_id: 'cx', address_text: '1 Other St, Elsewhere' },
        ],
        customers: [{ id: 'c1', org_id: ORG, name: 'Jane Smith' }, { id: 'cx', org_id: 'other', name: 'Someone Else' }],
        payroll_payout_lines: [{ id: 'l1', org_id: ORG, payroll_period_id: 'p1', job_id: 'j1', user_id: 'u1', participant_role: 'sales_rep', gross_amount: 100, net_amount: 100, chargeback_applied_amount: 0, hourly_earnings: 0, total_earnings: 100, payroll_job_snapshot_id: 's1' }],
        payroll_rep_hours: [],
        payroll_bonus_lines: [],
        payroll_adjustments: [{ id: 'a1', org_id: ORG, payroll_period_id: 'p1', user_id: 'u1', amount: 10, reason: 'Secret typed reason', kind: 'fix', status: 'applied', job_id: 'j1' }],
        payroll_chargebacks: [
          { id: 'cb1', org_id: ORG, reason: 'Cancelled install', job_id: 'j1' },
          { id: 'cb2', org_id: ORG, reason: 'Odd one', job_id: 'jx' },
          { id: 'cb3', org_id: ORG, reason: 'No job', job_id: null },
        ],
        payroll_chargeback_applications: [
          { payroll_period_id: 'p1', payout_line_id: 'l1', chargeback_id: 'cb1', applied_amount: 5 },
          { payroll_period_id: 'p1', payout_line_id: 'l1', chargeback_id: 'cb2', applied_amount: 3 },
          { payroll_period_id: 'p1', payout_line_id: 'l1', chargeback_id: 'cb3', applied_amount: 2 },
        ],
        deal_commission_roles: [],
        user_comp_plans: [],
        comp_plans: [],
      },
      { relations: { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } }, payroll_chargeback_applications: { payroll_chargebacks: { table: 'payroll_chargebacks', fk: 'chargeback_id' } } } }
    )

  it('a chargeback on this company\'s job gets the label; another company\'s job and a job-less one get none', async () => {
    const s = await buildPayrollStatement(buildCb().client, ORG, 'p1', 'u1')
    const by = Object.fromEntries(s!.chargebacks.map((c) => [c.chargebackId, c.jobLabel]))
    expect(by).toEqual({ cb1: '26-0050 · Jane Smith · 9917 Brigstock Ct', cb2: undefined, cb3: undefined })
    expect(JSON.stringify(s)).not.toMatch(/Someone Else|Other St|99-0001/)
    expect(s!.deals[0].address).toBe('9917 Brigstock Ct')
  })

  it('redaction: fix reasons stay, weekly-minimum math and chargeback reasons are dropped unless show math is on; amounts stay', async () => {
    const s = (await buildPayrollStatement(buildCb().client, ORG, 'p1', 'u1'))!
    const off = redactStatementReasons(s, false)
    expect(off.adjustments![0]).toMatchObject({ reason: 'Secret typed reason', customer: 'Jane Smith', amount: 10 })
    expect(redactStatementReasons({ ...s, adjustments: [{ id: 'm', kind: 'weekly_minimum', reason: 'math $1,500', amount: 5 }] }, false).adjustments![0].reason).toBe('')
    expect(off.chargebacks.every((c) => c.reason === null)).toBe(true)
    expect(off.chargebacks.map((c) => c.appliedAmount)).toEqual(s.chargebacks.map((c) => c.appliedAmount))
    expect(off.totals).toEqual(s.totals)
    expect(redactStatementReasons(s, true)).toBe(s)
  })
})
