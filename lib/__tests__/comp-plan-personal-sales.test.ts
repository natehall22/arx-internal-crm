/** @jest-environment node */
/**
 * GET /api/user/comp-plan reads a BLANK comp_plans.personal_sales_enabled as OFF (false), as it always has. Pinned on purpose:
 * lib/comp-plan-version.ts reads blank as ON, and the mismatch (KR-136) waits for the owner's decision because it can change
 * what the dashboard and estimator show for pay. Do not change this reading without that decision.
 */
import { NextRequest } from 'next/server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'

let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/supabase/active-session', () => ({
  getActiveSessionUser: async () => ({ unavailable: false, data: { user: { id: 'u-me' } }, error: null }),
}))

const ORG = 'org-1'
function seed(flag: boolean | null) {
  db = createFakeDb({
    users: [{ id: 'u-me', org_id: ORG, role: 'closer' }],
    comp_plans: [{ id: 'p1', org_id: ORG, name: 'Plan', plan_type: 'percentage', base_percentage: 5, is_active: true, personal_sales_enabled: flag }],
    org_default_comp_plans: [{ org_id: ORG, role: 'closer', comp_plan_id: 'p1', effective_from: '2026-01-01' }],
    user_comp_plans: [],
  })
}
const req = () => new NextRequest('http://x/api/user/comp-plan', { headers: { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 'tok' }))}` } })

test.each([
  [null, false],
  [false, false],
  [true, true],
])('personal_sales_enabled stored %p reads as %p', async (stored, read) => {
  seed(stored)
  const { GET } = await import('@/app/api/user/comp-plan/route')
  const res = await GET(req())
  const body = await res.json()
  expect(res.status).toBe(200)
  expect(body.compPlan.personal_sales_enabled).toBe(read)
})
