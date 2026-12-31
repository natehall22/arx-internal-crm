/** @jest-environment node */
/**
 * The year page must show its totals fast (12 to 15 s on its first live opens, 2026-12-31: older weeks worked out one after another).
 * Counts ROUNDS of reads, like my-pay-speed.test.ts, on a company shaped like the slow one: 11 weeks from before per-unit pay was
 * stored, 5 empty weeks past payday, one person who left a per-unit plan in October.
 */
import { loadLateWeeks, loadPayYear } from '@/lib/pay-year'
import { countRounds } from '@/lib/test-helpers/count-rounds'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, unknown>
const ORG = 'org-a'
const NOW = new Date('2026-12-30T17:00:00Z')
const SEE = { viewer: { is_super_admin: true, active: true }, prizeDollars: true }
const day = (n: number, time = '') => new Date(Date.UTC(2026, 8, 6 + n)).toJSON().split('T')[0] + time
const week = (i: number, status: string): Row => ({ id: `w${i}`, org_id: ORG, period_label: null, cutoff_at: day(i * 7 + 1, 'T03:59:59Z'), scheduled_pay_date: day(i * 7 + 5), status, units_frozen_at: null, locked_at: null, lock_claimed_at: null, created_at: '2026-01-01T00:00:00Z' })

function company(unitPlanIsDefault = false) {
  const users = Array.from({ length: 10 }, (_, i) => ({ id: `u${i}`, org_id: ORG, full_name: `Person ${i}`, role: i < 5 ? 'sales_rep' : 'setter', active: true }))
  const plan = (id: string, more: Row): Row => ({ id, org_id: ORG, name: id, plan_type: 'percentage', base_percentage: 7, is_active: true, ...more })
  const job = (i: number): Row => ({ id: `j${i}`, org_id: ORG, job_number: `26-01${i}`, status: 'sold', sale_date: day(i), sale_amount: 10000, commission_comp_base: 10000, commission_pre_tax_subtotal: 10000, dealer_fee_amount: 0, salesperson_id: 'u1', project_id: `p${i}`, completed_at: null })
  const jobs = Array.from({ length: 20 }, (_, i) => i)
  return createFakeDb(
    {
      orgs: [{ id: ORG, timezone: 'America/New_York', settings: { payWeek: { weekStartDay: 1, cutoffTime: '23:59', paydayWeekday: 5, lateFunding: null } } }],
      users,
      payroll_periods: [...Array.from({ length: 11 }, (_, i) => week(i, 'locked')), ...Array.from({ length: 5 }, (_, i) => week(i + 11, 'open'))],
      payroll_payout_lines: Array.from({ length: 11 }, (_, i) => ({ id: `l${i}`, org_id: ORG, payroll_period_id: `w${i}`, user_id: 'u1', net_amount: 100 })),
      production_jobs: jobs.map(job),
      projects: jobs.map((i) => ({ id: `p${i}`, org_id: ORG, opportunity_id: `o${i}` })),
      // A sit a week for the per-unit person, before and after they changed plan.
      opportunities: [...jobs.map((i) => ({ id: `o${i}`, org_id: ORG, owner_user_id: 'u1', setter_user_id: 'u6' })), ...Array.from({ length: 11 }, (_, i) => ({ id: `s${i}`, org_id: ORG, owner_user_id: 'u1', setter_user_id: 'u5', inspection_outcome: 'sale', inspection_outcome_at: day(i * 7 - 2, 'T15:00:00Z') }))],
      comp_plans: [plan('pct', {}), plan('unit', { plan_type: 'hybrid', hybrid_components: [{ type: 'per_unit', unit_type: 'sit', rate: 25 }] })],
      user_comp_plans: [
        ...users.slice(1, 5).map((u) => ({ id: `a-${u.id}`, org_id: ORG, user_id: u.id, comp_plan_id: 'pct', effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null })),
        { id: 'a-u5', org_id: ORG, user_id: 'u5', comp_plan_id: 'unit', effective_from: '2026-05-01', effective_to: '2026-10-21', override_percentage: null, hourly_rate_override: null },
        { id: 'b-u5', org_id: ORG, user_id: 'u5', comp_plan_id: 'pct', effective_from: '2026-10-22', effective_to: null, override_percentage: null, hourly_rate_override: null },
      ],
      org_default_comp_plans: [{ org_id: ORG, role: 'setter', comp_plan_id: unitPlanIsDefault ? 'unit' : 'pct', effective_from: '2026-01-01' }],
    },
    { relations: { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } } } }
  )
}

it('the totals come in a few rounds of reads, with the older weeks’ per-unit pay in them', async () => {
  const { seen, client } = countRounds(company().client as never)
  const y = await loadPayYear(client as never, ORG, 2026, SEE, NOW)
  expect(y.late).toHaveLength(5)
  expect(y.liveUnits.weeks).toBeGreaterThan(3)
  expect(y.rows.find((r) => r.userId === 'u5')?.payroll).toBe(y.liveUnits.amount)
  expect(seen.rounds).toBeLessThanOrEqual(25)
})
it('a default per-unit plan: everybody it could reach is still worked out', async () => {
  const y = await loadPayYear(company(true).client as never, ORG, 2026, SEE, NOW)
  expect(y.liveUnits.weeks).toBeGreaterThan(3)
})
it('five weeks past payday share what they read', async () => {
  const db = company()
  const { seen, client } = countRounds(db.client as never)
  expect(await loadLateWeeks(client as never, ORG, 2026, NOW)).toEqual([])
  expect(seen.rounds).toBeLessThanOrEqual(60)
  expect(db.writes).toEqual([])
})
