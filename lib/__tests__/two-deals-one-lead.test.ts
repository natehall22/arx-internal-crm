/** @jest-environment node */
/** Two deals on one lead (a roof, later gutters): each deal's signed contract makes its own project and job, exactly once. Real signing route. */
let mockDb: ReturnType<typeof import('@/lib/test-helpers/fake-db').createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
jest.mock('@/lib/company-links', () => ({ tryOrgAppUrl: async () => null, orgAppUrl: async () => 'https://x.test' }))
jest.mock('@/lib/admin-sale-email', () => ({ ...jest.requireActual('@/lib/admin-sale-email'), notifyOrgAdminsOfSale: async () => undefined }))
jest.mock('@/lib/signing/mail', () => ({ sendSigningEmail: async () => true }))

import { NextRequest } from 'next/server'

import { POST as sign } from '@/app/api/contracts/sign/route'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const TOKEN = { a: '6b0f3a52-1111-4222-8333-444455556666', b: '6b0f3a52-1111-4222-8333-444455557777' }
type Which = keyof typeof TOKEN
type Row = Record<string, unknown>
const PRICE = { a: 10700, b: 1200 }
const deal = (x: Which) => ({ id: x, org_id: 'o', lead_id: 'l', customer_id: 'c', owner_user_id: `closer-${x}`, status: 'open', job_source: 'retail' })
const contract = (x: Which) => ({ id: `k-${x}`, org_id: 'o', opportunity_id: x, agreement_type: 'installation', status: 'pending_customer', signing_token: TOKEN[x], token_expires_at: '2099-01-01T00:00:00Z', proposal_id: `q-${x}`, project_cost: PRICE[x], customer_name: 'Pat Doe', project_address: '9 Oak St', created_by: 'office', signing_steps: {}, quote_approval_id: `ap-${x}` })
const quote = (x: Which) => ({ id: `q-${x}`, org_id: 'o', opportunity_id: x, status: 'sent', total: PRICE[x], tax_amount: x === 'a' ? 700 : 0 })

function seed(over: Record<string, Row[]> = {}) {
  mockDb = createFakeDb({
    orgs: [{ id: 'o', settings: {} }], users: [], leads: [{ id: 'l', org_id: 'o', homeowner_name: 'Pat' }], customers: [{ id: 'c', org_id: 'o', name: 'Pat Doe' }],
    opportunities: [deal('a'), deal('b')], proposals: [quote('a'), quote('b')], order_form_contracts: [contract('a'), contract('b')],
    projects: [], production_jobs: [], activities: [], job_change_orders: [], job_cost_lines: [], ...over,
  })
  return mockDb.tables
}
const signIt = async (x: Which) => (await sign(new NextRequest('http://x.test/api', { method: 'POST', body: JSON.stringify({ token: TOKEN[x], printName: 'Pat Doe', signature: 'typed:Pat Doe' }) }))).status

/** One project and one live job per deal, at that deal's price, base and closer. */
function expectOwn(t: Record<string, Row[]>, deals: Which[], where: unknown = '') {
  expect([where, t.projects.length, t.production_jobs.length]).toEqual([where, deals.length, deals.length])
  for (const x of deals) {
    const project = t.projects.find((p) => p.opportunity_id === x)
    const job = t.production_jobs.find((j) => j.project_id === project?.id)
    expect([where, x, job?.sale_amount, job?.commission_comp_base, job?.salesperson_id, job?.accepted_proposal_id, job?.status !== 'cancelled']).toEqual([where, x, PRICE[x], x === 'a' ? 10000 : 1200, `closer-${x}`, `q-${x}`, true])
    // Signing marks the deal won when it makes the project; a taken-over one leaves the deal as it always did.
    if (project?.id !== 'loose') expect(t.opportunities.find((o) => o.id === x)?.status).toBe('won')
    expect(t.order_form_contracts.find((c) => c.opportunity_id === x)).toMatchObject({ status: 'completed', signing_finalized_at: expect.any(String) })
  }
}
/** Each database call waits for `turn` first, so two signings interleave. */
function between(turn: () => Promise<void>) {
  const client = mockDb.client as unknown as { from: (t: string) => object }
  const from = client.from.bind(client)
  const wrap = (q: object): object => new Proxy(q, {
    get(t, p) {
      const v = (t as Record<string | symbol, unknown>)[p]
      if (typeof v !== 'function') return v
      if (p === 'then') return (ok: never, no: never) => turn().then(() => new Promise((a, b) => { v.call(t, a, b) })).then(ok, no)
      if (p === 'single' || p === 'maybeSingle') return async () => { await turn(); return v.call(t) }
      return (...a: unknown[]) => { const r = v.apply(t, a); return r === t ? wrap(t) : r }
    },
  })
  client.from = (table) => wrap(from(table))
}
/** A project made from the lead before any deal was on it. */
const LOOSE = { id: 'loose', org_id: 'o', lead_id: 'l', opportunity_id: null, customer_id: 'c', owner_user_id: 'closer-a', status: 'open', created_at: '2026-01-01' }

beforeEach(() => {
  process.env.SIGNING_TOKEN_SECRET = 'test-signing-secret'
  for (const m of ['log', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

it('the second deal signed after the first makes its own job; the first is untouched', async () => {
  const t = seed()
  expect(await signIt('a')).toBe(200)
  const first = JSON.stringify([t.projects, t.production_jobs])
  expect(await signIt('b')).toBe(200)
  expectOwn(t, ['a', 'b'])
  expect(JSON.stringify([[t.projects[0]], [t.production_jobs[0]]])).toBe(first)
})

it('both signed at once, at every point and in many orders', async () => {
  for (let k = 1, ran = true; ran; k++) {
    const t = seed()
    let n = 0
    ran = false
    between(async () => { if (++n === k) { ran = true; await signIt('b') } })
    await signIt('a')
    if (ran) expectOwn(t, ['a', 'b'], k)
  }
  for (let s = 1; s <= 60; s++) {
    const t = seed()
    let x = s * 7919
    between(async () => { x = (x * 1103515245 + 12345) % 2147483648; for (let i = x % 9; i > 0; i--) await null })
    await Promise.all([signIt('a'), signIt('b')])
    expectOwn(t, ['a', 'b'], `order ${s}`)
  }
})

it('a project made from the lead before any deal goes to exactly one of them, also when both sign at once', async () => {
  const one = seed({ projects: [LOOSE], opportunities: [deal('a')], order_form_contracts: [contract('a')] })
  await signIt('a')
  expectOwn(one, ['a'])
  expect(one.projects[0].id).toBe('loose')
  for (let k = 1, ran = true; ran; k++) {
    const t = seed({ projects: [LOOSE] })
    let n = 0
    ran = false
    between(async () => { if (++n === k) { ran = true; await signIt('b') } })
    await signIt('a')
    if (!ran) break
    expect([k, t.projects.length, t.production_jobs.length]).toEqual([k, 2, 2])
    expect(t.projects.map((p) => p.opportunity_id).sort()).toEqual(['a', 'b'])
    for (const x of ['a', 'b'] as const) expect(t.production_jobs.find((j) => j.project_id === t.projects.find((p) => p.opportunity_id === x)!.id)?.sale_amount).toBe(PRICE[x])
  }
})

it('the first deal cancelled: it stays cancelled and the second makes its own job', async () => {
  const t = seed()
  await signIt('a')
  Object.assign(t.production_jobs[0], { status: 'cancelled', cancellation_reason: 'credit_fail' })
  t.projects[0].status = 'cancelled'
  t.order_form_contracts[0].status = 'voided'
  expect(await signIt('b')).toBe(200)
  expect([t.projects.length, t.production_jobs.length, t.production_jobs[0].status, t.projects[0].status]).toEqual([2, 2, 'cancelled', 'cancelled'])
  expect(t.production_jobs[1].sale_amount).toBe(1200)
  expect(t.production_jobs[1].status).not.toBe('cancelled')
})

it('a second tap, and a retry after the job or the project read failed, never make another', async () => {
  for (const [table, op] of [['production_jobs', 'insert'], ['projects', 'insert'], ['projects', 'select'], ['projects', 'update']] as const) {
    const t = seed({ projects: [] })
    await signIt('a')
    if (op === 'update') t.projects.push({ ...LOOSE, owner_user_id: 'closer-b' })
    const client = mockDb.client as unknown as { from: (name: string) => Record<string, unknown> }
    const from = client.from.bind(client)
    let broken = true
    const down = { data: null, error: { message: 'down' } }
    const failing: Record<string, unknown> = new Proxy({}, { get: (_t, p) => (p === 'then' ? (r: (v: unknown) => unknown) => Promise.resolve(down).then(r) : p === 'single' || p === 'maybeSingle' ? async () => down : () => failing) })
    client.from = (name) => {
      const q = from(name)
      if (name === table && broken) q[op] = () => failing
      return q
    }
    await signIt('b')
    broken = false
    t.order_form_contracts[1].signing_finalize_lease_at = '2026-01-01T00:00:00Z'
    expect(await signIt('b')).toBe(200)
    expect(await signIt('b')).toBe(200)
    expectOwn(t, ['a', 'b'], `${table} ${op}`)
  }
})
