/** @jest-environment node */
/**
 * A sale whose project was made from a quote is credited to the deal's closer, not to whoever wrote the quote: the real quote routes, the
 * real signing route, then the real payroll calculation on the job it made.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
process.env.SIGNING_TOKEN_SECRET = 'test-signing-secret'
let mockDb: ReturnType<typeof import('@/lib/test-helpers/fake-db').createFakeDb>
const mockProfile = { id: 'writer', org_id: 'o', role: 'admin', is_super_admin: true }
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'writer' }, profile: mockProfile }) }))
jest.mock('@/lib/supabase/active-session', () => ({ getActiveSessionUser: async () => ({ data: { user: { id: 'writer' } }, error: null }) }))
jest.mock('@/lib/category-scope', () => ({ proposalHiddenFrom: async () => false, dealHiddenFrom: async () => false, categoryScopeOf: () => null, limitCol: async () => '' }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
jest.mock('@/lib/company-links', () => ({ tryOrgAppUrl: async () => null, orgAppUrl: async () => 'https://x.test' }))
jest.mock('@/lib/admin-sale-email', () => ({ ...jest.requireActual('@/lib/admin-sale-email'), notifyOrgAdminsOfSale: async () => undefined }))
jest.mock('@/lib/signing/mail', () => ({ sendSigningEmail: async () => true }))

import { NextRequest } from 'next/server'

import { POST as repair } from '@/app/api/admin/repair-contract-project/route'
import { POST as sign } from '@/app/api/contracts/sign/route'
import { POST as createProject } from '@/app/api/proposals/[id]/create-project/route'
import { PATCH as patchProposal } from '@/app/api/proposals/[id]/route'
import { planPayrollPeriod } from '@/lib/payroll-period-materialization'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

type Row = Record<string, any>
const TOKEN = '6b0f3a52-1111-4222-8333-444455556666'
const PEOPLE = ['writer', 'closer', 'closer2', 'setter']

function seed(closer: string | null, over: Record<string, Row[]> = {}) {
  mockDb = createFakeDb(
    {
      orgs: [{ id: 'o', settings: {} }],
      users: PEOPLE.map((id) => ({ ...mockProfile, id, full_name: id, active: true })),
      leads: [{ id: 'l', org_id: 'o', homeowner_name: 'Pat Doe', customer_id: 'c' }],
      customers: [{ id: 'c', org_id: 'o', name: 'Pat Doe' }],
      opportunities: [{ id: 'd', org_id: 'o', lead_id: 'l', customer_id: 'c', owner_user_id: closer, setter_user_id: 'setter', status: 'open', job_source: 'retail' }],
      proposals: [{ id: 'q', org_id: 'o', opportunity_id: 'd', status: 'sent', total: 10000, tax_amount: 0, project_id: null, created_by: 'writer', customer_name: 'Pat Doe' }],
      proposal_line_items: [],
      order_form_contracts: [{ id: 'k', org_id: 'o', opportunity_id: 'd', agreement_type: 'installation', status: 'pending_customer', signing_token: TOKEN, token_expires_at: '2099-01-01T00:00:00Z', proposal_id: 'q', project_cost: 10000, customer_name: 'Pat Doe', project_address: '9 Oak St', created_by: 'writer', signing_steps: {}, quote_approval_id: 'ap' }],
      projects: [], production_jobs: [], activities: [], job_change_orders: [], job_cost_lines: [],
      payroll_periods: [{ id: 'w', org_id: 'o', status: 'open', cutoff_at: '2099-01-08T04:59:59.999Z', scheduled_pay_date: '2099-01-09' }],
      job_payments: [], org_default_comp_plans: [],
      comp_plans: [{ id: 'plan', org_id: 'o', name: 'Sales', plan_type: 'percentage', base_percentage: 5, is_active: true }],
      user_comp_plans: PEOPLE.map((user_id) => ({ user_id, org_id: 'o', comp_plan_id: 'plan', effective_from: '2020-01-01', effective_to: null, override_percentage: null, hourly_rate_override: null })),
      ...over,
    },
    { relations: { user_comp_plans: { comp_plans: { table: 'comp_plans', fk: 'comp_plan_id' } } } }
  )
  return mockDb.tables as Record<string, Row[]>
}

const cookie = `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`
const req = (method: string, body: unknown = {}) => new NextRequest('http://x.test/api', { method, headers: { cookie }, body: JSON.stringify(body) })
const accept = async () => expect((await patchProposal(req('PATCH', { status: 'accepted' }), { params: { id: 'q' } })).status).toBe(200)
const create = async () => {
  mockDb.tables.proposals[0].status = 'accepted'
  expect((await createProject(req('POST'), { params: { id: 'q' } })).status).toBe(200)
}
const signIt = async () => expect((await sign(req('POST', { token: TOKEN, printName: 'Pat Doe', signature: 'typed:Pat Doe' }))).status).toBe(200)

/** Finish and fully pay the job, then who payroll pays for it. */
async function paid(t: Record<string, Row[]>) {
  Object.assign(t.production_jobs[0], { status: 'complete', completed_at: '2026-12-26T15:00:00Z' })
  t.job_payments.push({ org_id: 'o', job_id: t.production_jobs[0].id, amount_cents: 1000000, funding_status: 'cleared', paid_at: '2026-12-26', created_at: '2026-12-26T12:00:00Z' })
  const plan = await planPayrollPeriod(mockDb.client as never, { orgId: 'o', periodId: 'w' })
  return plan.jobs.flatMap((j) => j.rows).map((r) => `${r.participant_role}:${r.user_id}:${r.net_amount}`).sort()
}
const credit = (t: Record<string, Row[]>) => [t.projects.length, t.projects[0].owner_user_id, t.production_jobs.length, t.production_jobs[0]?.salesperson_id]
const ONE_CLOSER = ['sales_rep:closer:500', 'setter:setter:500']

beforeEach(() => {
  for (const m of ['log', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

describe.each([['quote marked accepted', accept], ['create project from the quote', create]])('%s', (_name, makeProject) => {
  it("the project and the job are the closer's, and payroll pays one closer", async () => {
    const t = seed('closer')
    await makeProject()
    expect(t.projects[0].owner_user_id).toBe('closer')
    await signIt()
    expect(credit(t)).toEqual([1, 'closer', 1, 'closer'])
    expect(await paid(t)).toEqual(ONE_CLOSER)
  })

  it('a deal with no closer falls back to the writer', async () => {
    const t = seed(null)
    await makeProject()
    await signIt()
    expect(credit(t)).toEqual([1, 'writer', 1, 'writer'])
  })

  it('the closer changed after the project was made: the one on the deal at signing', async () => {
    const t = seed('closer2')
    await makeProject()
    t.opportunities[0].owner_user_id = 'closer'
    await signIt()
    expect(credit(t)).toEqual([1, 'closer', 1, 'closer'])
    expect(await paid(t)).toEqual(ONE_CLOSER)
  })
})

const OLD_PROJECT = { id: 'p', org_id: 'o', lead_id: 'l', opportunity_id: 'd', customer_id: 'c', owner_user_id: 'writer', status: 'open' }
const JOB = { id: 'j', org_id: 'o', project_id: 'p', customer_id: 'c', status: 'sold', salesperson_id: 'writer', sale_date: '2026-12-01', sale_amount: 10000 }

it("a project the writer already owned (made before this fix) signs to the deal's closer", async () => {
  const t = seed('closer', { projects: [{ ...OLD_PROJECT }] })
  await signIt()
  expect(credit(t)).toEqual([1, 'closer', 1, 'closer'])
  expect(await paid(t)).toEqual(ONE_CLOSER)
})

it('a live job keeps its credit; a cancelled one sold again goes to the closer', async () => {
  let t = seed('closer', { projects: [{ ...OLD_PROJECT }], production_jobs: [{ ...JOB }] })
  await signIt()
  expect(credit(t)).toEqual([1, 'writer', 1, 'writer'])
  t = seed('closer', { projects: [{ ...OLD_PROJECT }], production_jobs: [{ ...JOB, status: 'cancelled' }] })
  await signIt()
  expect(credit(t)).toEqual([1, 'closer', 1, 'closer'])
})

it('writer = closer: same credit and pay as before', async () => {
  const t = seed('writer', { projects: [{ ...OLD_PROJECT }] })
  await signIt()
  expect(credit(t)).toEqual([1, 'writer', 1, 'writer'])
  expect(await paid(t)).toEqual(['sales_rep:writer:500', 'setter:setter:500'])
})

it.each([['closer', 'closer'], [null, 'writer']])('admin contract repair, deal closer %s: credited to %s', async (closer, expected) => {
  for (const loose of [false, true]) {
    const t = seed(closer, loose ? { projects: [{ ...OLD_PROJECT, opportunity_id: null }] } : {})
    t.opportunities[0].status = 'won'
    Object.assign(t.order_form_contracts[0], { status: 'completed', customer_signed_at: '2026-12-26T15:00:00Z' })
    expect((await repair(req('POST', { opportunity_id: 'd' }))).status).toBe(200)
    expect(credit(t)).toEqual([1, expected, 1, expected])
  }
})
