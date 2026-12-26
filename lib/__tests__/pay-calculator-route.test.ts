/** @jest-environment node */
/** GET /api/user/comp-plan?calculator=1: the signed-in person's own plan and rates, as payroll resolves them today, and nothing else. */
import { NextRequest } from 'next/server'

import { recentFrom } from '@/lib/pay-calculator-db'
import { loadActiveCompPlanForUser } from '@/lib/payroll-export'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'

let db: ReturnType<typeof createFakeDb>
let me = ''
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/supabase/active-session', () => ({ getActiveSessionUser: async () => ({ unavailable: false, data: { user: { id: me } }, error: null }) }))

const [REP, OTHER, SETTER, LAWN, NEW] = [1, 2, 3, 4, 5].map((n) => `00000000-0000-4000-8000-00000000000${n}`)
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)
const job = (org: string, who: string, n: number, base: number, extra = {}) => ({ id: `${who}-${n}-${base}`, org_id: org, salesperson_id: who, status: 'complete', sale_date: daysAgo(n), commission_comp_base: base, ...extra })

function seed(extra: Record<string, Array<Record<string, unknown>>> = {}) {
  db = createFakeDb(
    {
      orgs: [{ id: 'o1', timezone: 'America/New_York', settings: {} }, { id: 'o2', timezone: 'America/Chicago', settings: { timeTracking: { overtimeAfterHours: 45 } } }],
      users: [
        { id: REP, org_id: 'o1', role: 'sales_rep', active: true },
        { id: OTHER, org_id: 'o1', role: 'sales_rep', active: true },
        { id: SETTER, org_id: 'o1', role: 'setter', active: true },
        { id: LAWN, org_id: 'o2', role: 'sales_rep', active: true },
        { id: NEW, org_id: 'o1', role: 'operations', active: true },
      ],
      comp_plans: [
        { id: 'close', org_id: 'o1', name: 'Closer', plan_type: 'percentage', base_percentage: 5, is_active: true },
        { id: 'big', org_id: 'o1', name: 'Other', plan_type: 'percentage', base_percentage: 11, is_active: true },
        { id: 'set', org_id: 'o1', name: 'Setter', plan_type: 'percentage', base_percentage: 5, is_active: false },
        { id: 'lawn', org_id: 'o2', name: 'Sales', plan_type: 'percentage', base_percentage: 8, is_active: true },
      ],
      // The plan row still says 5%; the version in force today says 7%, and a later one is not in force yet.
      comp_plan_versions: [
        { org_id: 'o1', comp_plan_id: 'close', effective_from: '2000-01-01', plan_type: 'percentage', base_percentage: 5 },
        { org_id: 'o1', comp_plan_id: 'close', effective_from: daysAgo(30), plan_type: 'percentage', base_percentage: 7 },
        { org_id: 'o1', comp_plan_id: 'close', effective_from: daysAgo(-30), plan_type: 'percentage', base_percentage: 9 },
      ],
      user_comp_plans: [
        { id: 'a2', org_id: 'o1', user_id: OTHER, effective_from: '2026-01-01', effective_to: null, override_percentage: 12.5, comp_plan_id: 'big' },
        { id: 'a4', org_id: 'o2', user_id: LAWN, effective_from: '2026-01-01', effective_to: null, override_percentage: null, comp_plan_id: 'lawn' },
      ],
      // REP and SETTER have no assignment: the role default pays them, as in payroll.
      org_default_comp_plans: [
        { org_id: 'o1', role: 'sales_rep', comp_plan_id: 'close', effective_from: '2026-01-01' },
        { org_id: 'o1', role: 'setter', comp_plan_id: 'set', effective_from: '2026-01-01' },
      ],
      org_derived_commission_rates: [
        { org_id: 'o1', effective_from: '2026-01-01', self_gen_commission_rate: 0, inspection_commission_rate: 1.5, manager_override_commission_rate: 0 },
        { org_id: 'o1', effective_from: daysAgo(20), self_gen_commission_rate: 6, inspection_commission_rate: 1.5, manager_override_commission_rate: 0 },
        { org_id: 'o1', effective_from: daysAgo(-20), self_gen_commission_rate: 9, inspection_commission_rate: 1.5, manager_override_commission_rate: 0 },
      ],
      production_jobs: [
        job('o1', REP, 5, 14000), job('o1', REP, 40, 15000), job('o1', REP, 80, 16000), job('o1', REP, 120, 90000),
        job('o1', REP, 10, 70000, { status: 'cancelled' }),
        job('o1', OTHER, 5, 50000), job('o1', OTHER, 6, 50000), job('o1', OTHER, 7, 50000),
      ],
      ...extra,
    },
    { relations: { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } } } }
  )
}
const ask = async (who: string, query = 'calculator=1') => {
  me = who
  const { GET } = await import('@/app/api/user/comp-plan/route')
  const res = await GET(new NextRequest(`http://x/api/user/comp-plan?${query}`, { headers: { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 'tok' }))}` } }))
  return { status: res.status, body: await res.json() }
}
beforeEach(() => seed())

test('a rep on the role default gets payroll’s own answer for today: plan version, dated self-generated rate, own pace', async () => {
  const { status, body } = await ask(REP)
  expect(status).toBe(200)
  expect(Object.keys(body)).toEqual(['calculator'])
  expect(body.calculator).toMatchObject({ plan: { id: 'close', base_percentage: 7 }, overridePercentage: null, selfGenRatePercent: 6, side: 'closer', recent: { jobs: 3, perMonth: 1, avgPrice: 15000 } })
  const paid = await loadActiveCompPlanForUser(db.client as never, REP, 'o1', daysAgo(0))
  expect(body.calculator.plan.base_percentage).toBe(paid?.comp_plans?.base_percentage)
})

test('nobody can ask for another person', async () => {
  const mine = (await ask(REP)).body
  const tried = (await ask(REP, `calculator=1&user_id=${OTHER}&userId=${OTHER}&id=${OTHER}`)).body
  expect(tried).toEqual(mine)
  expect(JSON.stringify(tried)).not.toMatch(/12\.5|50000|big/)
  expect((await ask(OTHER)).body.calculator).toMatchObject({ overridePercentage: 12.5, recent: { avgPrice: 50000 } })
})

test('a setter gets their rate, never a job price or the closer’s self-generated rate', async () => {
  seed({ rpt_sales: [3, 10, 20, 50].map((n) => ({ org_id: 'o1', opportunity_id: `op${n}`, contract_id: `c${n}`, agreement_type: 'installation', signed_at: `${daysAgo(n)}T15:00:00Z`, closer_user_id: REP, setter_user_id: SETTER })) })
  const { calculator } = (await ask(SETTER)).body
  expect(calculator).toMatchObject({ plan: { base_percentage: 5 }, side: 'setter', selfGenRatePercent: 0, recent: { jobs: 4, avgPrice: null } })
})

test.each([
  ['setter', null], ['canvasser', null], ['inside_sales', null], ['call_center', null], ['field_tech', null], ['setter_manager', null], ['custom', 'Lead Setter'],
])('a %s (custom role: %s) never gets a job price or the self-generated rate, even on jobs under their own name', async (role, custom) => {
  const users = [{ id: REP, org_id: 'o1', role, active: true, custom_role_id: custom ? 'cr' : null }]
  seed({ users, custom_roles: [{ id: 'cr', org_id: 'o1', name: custom, display_name: custom }], user_comp_plans: [{ id: 'a1', org_id: 'o1', user_id: REP, effective_from: '2026-01-01', effective_to: null, override_percentage: null, comp_plan_id: 'close' }] })
  const { status, body } = await ask(REP)
  expect(status).toBe(200)
  expect(body.calculator).toMatchObject({ plan: { base_percentage: 7 }, side: 'setter', selfGenRatePercent: 0, recent: null })
  expect(JSON.stringify(body)).not.toMatch(/1[456]000/)
})

test('another company with no self-generated rate: 0, its own overtime limit, nothing recent', async () => {
  expect((await ask(LAWN)).body.calculator).toMatchObject({ plan: { base_percentage: 8 }, selfGenRatePercent: 0, overtimeAfterHours: 45, recent: null })
})

test('no plan in payroll = no plan here, even when an old-style default plan exists', async () => {
  seed({ comp_plans: [{ id: 'old', org_id: 'o1', plan_type: 'percentage', base_percentage: 10, is_active: true, is_default: true }] })
  expect((await ask(NEW)).body.calculator).toMatchObject({ plan: null, selfGenRatePercent: 0, recent: null })
})

test('recent pace: too few sales say nothing; a new person is measured from their first sale', () => {
  const s = (day: string) => ({ day, price: 10000 })
  expect(recentFrom([s('2026-12-01'), s('2026-12-02')], '2026-12-26')).toBeNull()
  expect(recentFrom([s('2026-12-01'), s('2026-12-08'), s('2026-12-20'), s('2026-12-22')], '2026-12-26')).toEqual({ jobs: 4, perMonth: 4, avgPrice: 10000 })
  // Here for longer: the same four sales are spread over the whole 90 days.
  expect(recentFrom([s('2026-08-01'), s('2026-12-01'), s('2026-12-08'), s('2026-12-20'), s('2026-12-22')], '2026-12-26')).toEqual({ jobs: 4, perMonth: 1, avgPrice: 10000 })
  // Across the March and November clock changes the day count stays whole.
  expect(recentFrom([s('2026-03-07'), s('2026-03-08'), s('2026-03-09')], '2026-03-31')?.perMonth).toBe(3)
  expect(recentFrom([s('2026-10-31'), s('2026-11-01'), s('2026-11-02')], '2026-11-25')?.perMonth).toBe(3)
})
