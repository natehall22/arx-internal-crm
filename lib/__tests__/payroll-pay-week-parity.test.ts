/**
 * Pay this week, speed-up parity lock (perf/pay-week-speed, 2026-12-16).
 *
 * The pay-week read was made faster (per-person plan reads run side by side and are shared between the hours roster,
 * per-unit pay, the weekly minimum and the advance floor; independent reads run together). Not one number may change.
 * The golden file was written by the code on origin/main BEFORE the change (a clean copy of main 7a35b1ea) for these fixtures, and the
 * new code must produce it byte for byte: the draft week, the plan Approve commits, per-unit pay, minimums, recoveries,
 * then the approved week and the next week read back after Approve.
 *
 * Regenerate ONLY when a deliberate behaviour change is made elsewhere: UPDATE_PAY_WEEK_GOLDEN=1 npx jest payroll-pay-week-parity
 */
import fs from 'fs'
import path from 'path'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { fakePayrollRpcs } from '@/lib/test-helpers/fake-payroll-rpc'
import { lockPayrollPeriod } from '@/lib/payroll-period-lock'
import { loadPayWeekFull } from '@/lib/payroll-pay-week'

const ORG = 'org1'
const NOW = new Date('2026-10-22T20:00:00Z') // Thu: the legacy Thu–Wed week ending Wed 2026-10-21 is ready to pay
const GOLDEN = path.join(__dirname, '__fixtures__', 'pay-week-parity.golden.json')

const ucp = (user_id: string, comp_plan_id: string, more: Record<string, unknown> = {}) => ({ user_id, org_id: ORG, comp_plan_id, effective_from: '2026-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null, ...more })
const job = (id: string, n: string, more: Record<string, unknown>) => ({ id, org_id: ORG, job_number: n, status: 'complete', address_text: `${n} Main St`, sale_date: '2026-10-05', sale_amount: 20000, commission_comp_base: 20000, commission_pre_tax_subtotal: 20000, dealer_fee_amount: 0, salesperson_id: 'c1', completed_at: '2026-10-10T15:00:00Z', ...more })

/** One company with every kind of person the screen handles. */
function seed(variant: 'minimum_asks' | 'minimum_pays') {
  const plan = (id: string, more: Record<string, unknown>) => ({ id, name: id, is_active: true, org_id: ORG, ...more })
  return {
    // Time clock on, so the "clocked hours, no pay rate" check runs (Kim has 4 h clocked and no plan).
    orgs: [{ id: ORG, name: 'Test Co', settings: { features: { timeTracking: true } } }],
    // Last week, already approved: a bonus still pending there can never be paid on it, so the open week shows it.
    payroll_periods: [{ id: 'p-prev', org_id: ORG, period_label: 'Week ending 2026-10-14', cutoff_at: '2026-10-15T03:59:59.999Z', scheduled_pay_date: '2026-10-16', status: 'locked', units_frozen_at: null, locked_at: '2026-10-15T15:00:00Z', lock_claimed_at: null, created_at: '2026-10-08T15:00:00Z' }] as Array<Record<string, unknown>>,
    production_jobs: [
      job('j1', '26-0141', { project_id: 'pr1' }),
      job('j2', '26-0150', { project_id: 'pr2', sale_amount: 21000, commission_comp_base: 21000, commission_pre_tax_subtotal: 21000, sale_date: '2026-10-06' }), // part paid → waiting
      job('j3', '26-0160', { project_id: 'pr3', status: 'scheduled', completed_at: null, sale_date: '2026-10-08' }), // not installed → waiting
      job('j4', '26-0170', { project_id: 'pr4', sale_amount: 9000, commission_comp_base: 9000, commission_pre_tax_subtotal: 9000, salesperson_id: 'd1', sale_date: '2026-10-07' }),
      // Sold before Nia's plan started: a sale-date plan gap ("no pay plan on a sale date") that holds the job.
      job('j5', '26-0180', { project_id: 'pr6', status: 'sold', completed_at: null, sale_date: '2026-10-03' }),
    ],
    job_payments: [
      { job_id: 'j1', amount_cents: 2000000, funding_status: 'cleared', paid_at: '2026-10-12', created_at: '2026-10-12T12:00:00Z' },
      { job_id: 'j2', amount_cents: 1680000, funding_status: 'cleared', paid_at: '2026-10-13', created_at: '2026-10-13T12:00:00Z' },
      { job_id: 'j4', amount_cents: 900000, funding_status: 'cleared', paid_at: '2026-10-14', created_at: '2026-10-14T12:00:00Z' },
    ],
    projects: ['1', '2', '3', '4', '6'].map((n) => ({ id: `pr${n}`, org_id: ORG, opportunity_id: `o${n}` })),
    opportunities: [
      { id: 'o1', org_id: ORG, owner_user_id: 'c1', setter_user_id: 's1' },
      { id: 'o2', org_id: ORG, owner_user_id: 'c1', setter_user_id: 's1' },
      { id: 'o3', org_id: ORG, owner_user_id: 'c1', setter_user_id: 'x1' },
      { id: 'o4', org_id: ORG, owner_user_id: 'd1', setter_user_id: null },
      { id: 'o5', org_id: ORG, owner_user_id: 'c1', setter_user_id: 'u1', address_text: '9 Pine Ct' },
      { id: 'o6', org_id: ORG, owner_user_id: 'c1', setter_user_id: 'n1' },
    ],
    // A sale signed this week that Uma set: per-unit ("$ per sale") pay.
    order_form_contracts: [{ id: 'ofc5', org_id: ORG, opportunity_id: 'o5', agreement_type: 'installation', status: 'completed', customer_name: 'Pine Family', customer_signed_at: '2026-10-16T15:00:00Z' }],
    payroll_disputes: [{ id: 'dq1', org_id: ORG, user_id: 'c1', line_label: '26-0141 closer', message: 'Should this be 7.5%?', payroll_period_id: null, job_id: 'j1', status: 'open', created_at: '2026-10-21T14:00:00Z' }],
    time_entries: [{ id: 'te1', org_id: ORG, user_id: 'k1', kind: 'work', production_job_id: 'j1', started_at: '2026-10-17T12:00:00.000Z', ended_at: '2026-10-17T16:00:00.000Z', source: 'typed', end_source: 'typed' }],
    customers: [] as Array<Record<string, unknown>>,
    users: [
      { id: 'a', org_id: ORG, full_name: 'Owner A', role: 'admin', active: true, is_super_admin: true },
      { id: 'c1', org_id: ORG, full_name: 'Jordan Vale', role: 'sales_rep', active: true },
      { id: 's1', org_id: ORG, full_name: 'Riley Moss', role: 'setter', active: true },
      { id: 'h1', org_id: ORG, full_name: 'Hank Hours', role: 'field_tech', active: true },
      { id: 'h2', org_id: ORG, full_name: 'Hilda Nohours', role: 'field_tech', active: true },
      { id: 'd1', org_id: ORG, full_name: 'Dana Default', role: 'sales_rep', active: true }, // no assignment: the company default plan
      { id: 'x1', org_id: ORG, full_name: 'Xavier Left', role: 'setter', active: false }, // left mid-week: plan found by walking the days
      { id: 't1', org_id: ORG, full_name: 'Test Account', role: 'sales_rep', active: true, is_test_account: true },
      { id: 'z1', org_id: ORG, full_name: 'Zed Noplan', role: 'sales_rep', active: true },
      { id: 'u1', org_id: ORG, full_name: 'Uma Units', role: 'setter', active: true }, // per-unit plan
      { id: 'n1', org_id: ORG, full_name: 'Nia Late', role: 'setter', active: true }, // plan starts after a job she set was sold
      { id: 'k1', org_id: ORG, full_name: 'Kim Clock', role: 'field_tech', active: true }, // clocked, no plan, no rate
      { id: 'g1', org_id: ORG, full_name: 'Gil Gone', role: 'sales_rep', active: false }, // left months ago, still owes an advance
    ],
    comp_plans: [
      plan('plan-closer', { plan_type: 'percentage', base_percentage: 7 }),
      plan('plan-setter', { plan_type: 'percentage', base_percentage: 5, weekly_minimum: variant === 'minimum_asks' ? { amount: 1500, needsCheck: true } : { amount: 1500, needsCheck: false } }),
      plan('plan-hourly', { plan_type: 'hourly', hourly_rate: 22 }),
      plan('plan-default', { plan_type: 'percentage', base_percentage: 4 }),
      plan('plan-units', { plan_type: 'unit_based', unit_type: 'sale', unit_rate: 100 }),
    ],
    comp_plan_versions: [] as Array<Record<string, unknown>>,
    user_comp_plans: [
      ucp('c1', 'plan-closer'),
      ucp('s1', 'plan-setter'),
      ucp('h1', 'plan-hourly'),
      ucp('h2', 'plan-hourly', { hourly_rate_override: 25 }),
      ucp('x1', 'plan-setter', { effective_to: '2026-10-17' }),
      ucp('t1', 'plan-closer'),
      ucp('u1', 'plan-units'),
      ucp('n1', 'plan-setter', { effective_from: '2026-10-10' }),
    ],
    org_default_comp_plans: [{ org_id: ORG, role: 'sales_rep', comp_plan_id: 'plan-default', effective_from: '2026-01-01' }],
    user_payroll_active_history: [] as Array<Record<string, unknown>>,
    payroll_rep_hours: [] as Array<Record<string, unknown>>,
    payroll_bonus_lines: [{ id: 'b0', org_id: ORG, payroll_period_id: 'p-prev', user_id: 's1', bonus_type: 'setter_ramp', amount: 60, description: null, status: 'pending_approval' }] as Array<Record<string, unknown>>,
    payroll_advances: [
      { id: 'adv1', org_id: ORG, user_id: 'c1', amount: 500, given_on: '2026-10-15', note: 'truck', recovery_mode: 'fixed', recovery_value: 300, first_week_ending: '2026-10-21', below_minimum_ok: false, status: 'active', paid_adjustment_id: null },
      { id: 'adv2', org_id: ORG, user_id: 'g1', amount: 250, given_on: '2026-06-01', note: 'tools', recovery_mode: 'fixed', recovery_value: 50, first_week_ending: '2026-06-10', below_minimum_ok: false, status: 'active', paid_adjustment_id: null },
    ],
    payroll_adjustments: [] as Array<Record<string, unknown>>,
  }
}
const relations = { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } }, order_form_contracts: { opportunities: { table: 'opportunities', fk: 'opportunity_id' } } }

/** Everything the screen and Approve read, after a JSON round trip (Maps → entry lists, in their order). */
function snap(full: Awaited<ReturnType<typeof loadPayWeekFull>>) {
  return JSON.parse(JSON.stringify({ week: full.week, plan: full.plan, units: Array.from(full.units.entries()), minimums: full.minimums, recoveries: full.recoveries }))
}

async function scenario(variant: 'minimum_asks' | 'minimum_pays', paidAs: Array<Record<string, unknown>> = []) {
  const db = createFakeDb({ ...seed(variant), user_paid_as: paidAs }, { relations, rpc: fakePayrollRpcs })
  const out: Record<string, unknown> = {}
  // Open the week, then put the office's work on it: hours for one hourly person, a pending and an approved bonus, a fix.
  const first = await loadPayWeekFull(db.client, ORG, NOW)
  const pid = first.week.period.id
  db.tables.payroll_rep_hours.push({ id: 'hr1', org_id: ORG, payroll_period_id: pid, user_id: 'h1', regular_hours: 38, overtime_hours: 2, hourly_rate_snapshot: 22, hourly_earnings: 902, notes: 'ok', locked_at: null })
  db.tables.payroll_bonus_lines.push(
    { id: 'b1', org_id: ORG, payroll_period_id: pid, user_id: 's1', bonus_type: 'ramp', amount: 150, description: 'Ramp week 2', status: 'pending_approval' },
    { id: 'b2', org_id: ORG, payroll_period_id: pid, user_id: 'c1', bonus_type: 'spiff', amount: 75, description: null, status: 'approved' }
  )
  db.tables.payroll_adjustments.push({ id: 'f1', org_id: ORG, payroll_period_id: pid, user_id: 'd1', amount: -40, reason: 'Fuel card', kind: 'fix', status: 'pending', job_id: 'j4' })
  out.draft = snap(await loadPayWeekFull(db.client, ORG, NOW))
  if (variant === 'minimum_pays') {
    db.tables.payroll_bonus_lines.find((b) => b.id === 'b1')!.status = 'approved'
    // Xavier left mid-week: his minimum needs an explicit yes from the office before Approve.
    ;((db.tables as Record<string, Array<Record<string, unknown>>>).payroll_week_minimums ??= []).push({ org_id: ORG, payroll_period_id: pid, user_id: 'x1', met: true, amount: 0, detail: null })
    out.answered = snap(await loadPayWeekFull(db.client, ORG, NOW))
    const res = await lockPayrollPeriod(db.client, { orgId: ORG, periodId: pid, actorUserId: 'a', status: 'open', now: NOW })
    out.lock = res.ok
    out.approved = snap(await loadPayWeekFull(db.client, ORG, NOW, pid))
    out.nextWeek = snap(await loadPayWeekFull(db.client, ORG, new Date(NOW.getTime() + 7 * 86400000)))
    // The approved week again, now that the next week is open and holds a fix: the "next week" card.
    db.tables.payroll_adjustments.push({ id: 'f2', org_id: ORG, payroll_period_id: (out.nextWeek as { week: { period: { id: string } } }).week.period.id, user_id: 'h1', amount: 12.5, reason: 'Gloves', kind: 'fix', status: 'pending', job_id: null })
    out.approvedWithNext = snap(await loadPayWeekFull(db.client, ORG, NOW, pid))
  }
  return out
}

describe('Pay this week: the faster read gives exactly the old output', () => {
  it('matches the golden written by the code before the speed-up', async () => {
    const actual = { asks: await scenario('minimum_asks'), pays: await scenario('minimum_pays') }
    if (process.env.UPDATE_PAY_WEEK_GOLDEN === '1') {
      fs.mkdirSync(path.dirname(GOLDEN), { recursive: true })
      fs.writeFileSync(GOLDEN, JSON.stringify(actual, null, 1) + '\n')
    }
    const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))
    expect(actual).toEqual(golden)
    // Order matters on screen (people, lines, needs, warnings): compare the exact serialization too.
    expect(JSON.stringify(actual)).toBe(JSON.stringify(golden))
  })

  // "Paid as" (2026-12-30) is a label: with everybody W-2, everybody 1099, or a switch in the middle of the week, the week, the plan
  // Approve commits, the approved week and the next one are the same golden bytes.
  it.each([
    ['everyone W-2', [['w2', '2000-01-01']]],
    ['everyone 1099', [['1099', '2000-01-01']]],
    ['1099 to W-2 in the middle of the week', [['1099', '2000-01-01'], ['w2', '2026-10-19']]],
  ])('%s: not one number changes', async (_name, lines) => {
    const rows = (seed('minimum_pays').users as Array<{ id: string }>).flatMap((u) => lines.map(([paid_as, starts_on]) => ({ id: `${u.id}-${starts_on}`, org_id: ORG, user_id: u.id, paid_as, starts_on, created_at: '2026-10-01T00:00:00Z', removed_at: null })))
    expect(rows.length).toBeGreaterThan(5)
    const actual = { asks: await scenario('minimum_asks', rows), pays: await scenario('minimum_pays', rows) }
    expect(JSON.stringify(actual)).toBe(JSON.stringify(JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))))
  })

  it('the fixture exercises every per-person path (so the golden is not vacuous)', async () => {
    const { asks, pays } = { asks: await scenario('minimum_asks'), pays: await scenario('minimum_pays') }
    const draft = (asks.draft as { week: { needs: Array<{ kind: string; name?: string }>; people: Array<{ name: string; total: number }> } }).week
    expect(draft.needs.map((n) => n.kind)).toEqual(expect.arrayContaining(['hours', 'minimum', 'bonus', 'plans', 'dispute']))
    const full = asks.draft as { week: { needs: Array<{ kind: string; fromWeek?: string; text?: string }>; warnings: Array<{ code: string; text: string }> }; units: Array<[string, { total: number }]> }
    expect(full.week.needs.some((n) => n.kind === 'bonus' && n.fromWeek === '2026-10-14')).toBe(true) // stuck in the approved week
    expect(full.week.needs.some((n) => n.kind === 'plans' && /sale date/.test(n.text ?? ''))).toBe(true)
    expect(full.week.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['advance_left', 'clock_no_rate']))
    expect(full.week.warnings.find((w) => w.code === 'advance_left')?.text).toMatch(/^Gil Gone /) // name read for someone not on the week
    expect(full.units).toEqual([['u1', expect.objectContaining({ total: 100 })]])
    expect((pays.approved as { units: unknown[] }).units).toHaveLength(1)
    expect(draft.people.map((p) => p.name)).toEqual(expect.arrayContaining(['Jordan Vale', 'Riley Moss', 'Hank Hours', 'Dana Default']))
    expect(draft.people.map((p) => p.name)).not.toContain('Test Account')
    expect(pays.lock).toBe(true)
    const approved = (pays.approved as { week: { state: string; totals: { amount: number } } }).week
    expect(approved.state).toBe('approved')
    expect(approved.totals.amount).toBeGreaterThan(0)
    expect((pays.approvedWithNext as { week: { nextWeek: { fixes: unknown[] } | null } }).week.nextWeek?.fixes).toHaveLength(1)
  })
})
