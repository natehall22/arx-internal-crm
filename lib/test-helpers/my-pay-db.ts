/** One closer, one setter and two sold jobs (one paid in full, one still owed): the payroll seed behind the My pay tests. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { fakePayrollRpcs } from '@/lib/test-helpers/fake-payroll-rpc'

export const ORG = 'org1'
export const NOW = new Date('2026-10-22T20:00:00Z')

export function build() {
  const plan = (id: string, pct: number) => ({ id, name: id, plan_type: 'percentage', base_percentage: pct, is_active: true, org_id: ORG })
  return createFakeDb(
    {
      payroll_periods: [],
      production_jobs: [
        { id: 'j1', org_id: ORG, job_number: '26-0141', status: 'complete', address_text: '12 Elm St', sale_date: '2026-10-05', sale_amount: 20000, commission_comp_base: 20000, commission_pre_tax_subtotal: 20000, dealer_fee_amount: 0, salesperson_id: 'c1', project_id: 'pr1', completed_at: '2026-10-10T15:00:00Z' },
        { id: 'j2', org_id: ORG, job_number: '26-0150', status: 'complete', address_text: '5 Oak Dr', sale_date: '2026-10-06', sale_amount: 21000, commission_comp_base: 21000, commission_pre_tax_subtotal: 21000, dealer_fee_amount: 0, salesperson_id: 'c1', project_id: 'pr2', completed_at: '2026-10-12T15:00:00Z' },
      ],
      job_payments: [
        { job_id: 'j1', amount_cents: 2000000, funding_status: 'cleared', paid_at: '2026-10-12', created_at: '2026-10-12T12:00:00Z' },
        { job_id: 'j2', amount_cents: 1680000, funding_status: 'cleared', paid_at: '2026-10-13', created_at: '2026-10-13T12:00:00Z' },
      ],
      projects: [{ id: 'pr1', org_id: ORG, opportunity_id: 'o1' }, { id: 'pr2', org_id: ORG, opportunity_id: 'o2' }],
      opportunities: ['o1', 'o2'].map((id) => ({ id, org_id: ORG, owner_user_id: 'c1', setter_user_id: 's1' })),
      users: [{ id: 'a', org_id: ORG, full_name: 'Owner A', role: 'admin', active: true, is_super_admin: true }, { id: 'admin', org_id: ORG, full_name: 'Owner B', role: 'admin', active: true, is_super_admin: true }, { id: 'c1', org_id: ORG, full_name: 'Jordan Vale', role: 'sales_rep', active: true }, { id: 's1', org_id: ORG, full_name: 'Riley Moss', role: 'setter', active: true }],
      comp_plans: [plan('plan-closer', 7), plan('plan-setter', 5)],
      user_comp_plans: [
        { user_id: 'c1', org_id: ORG, comp_plan_id: 'plan-closer', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null },
        { user_id: 's1', org_id: ORG, comp_plan_id: 'plan-setter', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null },
      ],
    },
    {
      relations: {
        user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } },
        payroll_payout_lines: { payroll_job_snapshots: { table: 'payroll_job_snapshots', fk: 'payroll_job_snapshot_id' } },
        payroll_periods: Object.fromEntries(['payroll_payout_lines', 'payroll_rep_hours', 'payroll_bonus_lines', 'payroll_unit_earnings', 'payroll_week_minimums', 'payroll_adjustments'].map((t) => [t, { table: t, fk: 'payroll_period_id', many: true }])),
      },
      rpc: fakePayrollRpcs,
    }
  )
}
