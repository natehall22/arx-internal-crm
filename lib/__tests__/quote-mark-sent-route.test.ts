/** @jest-environment node */
/** "Mark as presented or sent" (PATCH /api/proposals/[id]): the server stamps the date once, and the price gate still stands in front of it. */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
const mockDb = { current: null as unknown }
let hold: { status: number; error: string } | null = null
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.current }))
jest.mock('@/lib/category-scope', () => ({ proposalHiddenFrom: async () => false, limitCol: async () => '' }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
/** Runs while the route is between its read and its write: what the customer does at that moment. */
let meanwhile: () => void = () => undefined
jest.mock('@/lib/quote-pricing-db', () => ({ quotePriceBlock: async () => { meanwhile(); return hold } }))

import { NextRequest } from 'next/server'

import { PATCH } from '@/app/api/proposals/[id]/route'
import { zeroQuoteProblem } from '@/lib/quotes/load'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const patch = (body: unknown) => PATCH(new NextRequest('http://localhost/api/proposals/p1', { method: 'PATCH', headers: { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), { params: { id: 'p1' } })
const seed = (p: Record<string, unknown>, more: Record<string, Array<Record<string, unknown>>> = {}) => {
  const db = createFakeDb({ orgs: [{ id: 'o', settings: {} }], proposal_line_items: [], service_plan_templates: [], ...more, users: [{ id: 'u1', org_id: 'o', role: 'admin' }], order_form_contracts: [], proposals: [{ id: 'p1', org_id: 'o', status: 'draft', sent_at: null, total: 900, ...p }] })
  mockDb.current = db.client
  return db.tables.proposals
}
beforeEach(() => { hold = null; meanwhile = () => undefined })

it('marks a draft sent with the server\'s date, not the browser\'s', async () => {
  const rows = seed({})
  expect((await patch({ status: 'sent', sent_at: '2020-01-01T00:00:00Z' })).status).toBe(200)
  expect(rows[0].status).toBe('sent')
  expect(String(rows[0].sent_at) > '2026').toBe(true)
})
it('a quote already sent keeps its first date, on a second tap too', async () => {
  const rows = seed({ status: 'sent', sent_at: '2026-11-01T10:00:00.000Z' })
  await patch({ status: 'sent', sent_at: '2026-12-24T10:00:00.000Z' })
  expect(rows[0].sent_at).toBe('2026-11-01T10:00:00.000Z')
})
it('a price that needs an owner cannot be marked sent, and a date alone writes nothing', async () => {
  hold = { status: 409, error: 'needs an owner' }
  const rows = seed({})
  expect((await patch({ status: 'sent' })).status).toBe(409)
  expect((await patch({ sent_at: '2026-12-24T10:00:00.000Z' })).status).toBe(400)
  expect(rows[0]).toMatchObject({ status: 'draft', sent_at: null })
})

it.each([
  ['accepted', 'Already approved'],
  ['declined', 'Already declined'],
  ['viewed', 'Already sent, and the customer opened it'],
])('a quote that became %s while the page was open stays that way, before or during the tap', async (status, already) => {
  const before = seed({ status })
  expect(await (await patch({ status: 'sent' })).json()).toMatchObject({ already, proposal: { status } })
  expect(before[0]).toMatchObject({ status, sent_at: null })
  const during = seed({})
  meanwhile = () => { during[0].status = status }
  const res = await patch({ status: 'sent' })
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ already, proposal: { status } })
  expect(during[0]).toMatchObject({ status, sent_at: null })
})
it('an approval that already made its agreement is told the same way, not as a failure', async () => {
  const rows = seed({ status: 'accepted' })
  ;(mockDb.current as { from: (t: string) => { insert: (r: unknown) => unknown } }).from('order_form_contracts').insert({ id: 'c1', org_id: 'o', proposal_id: 'p1', agreement_type: 'installation', status: 'completed', quote_approval_id: 'a1' })
  expect(await (await patch({ status: 'sent' })).json()).toMatchObject({ already: 'Already approved' })
  expect(rows[0].status).toBe('accepted')
})

describe('a $0 quote gets the send gate\'s own check', () => {
  const line = { id: 'l1', org_id: 'o', proposal_id: 'p1', name: 'Work', unit: 'each', quantity: 1, sort_order: 0 }
  it('no lines, or only $0 lines: refused in the send gate\'s words, nothing written', async () => {
    for (const lines of [[], [{ ...line, unit_price: 0, line_total: 0 }]]) {
      const rows = seed({ total: 0 }, { proposal_line_items: lines })
      const res = await patch({ status: 'sent' })
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: 'Add at least one item with a price.', code: 'zero_quote' })
      expect(rows[0]).toMatchObject({ status: 'draft', sent_at: null })
    }
  })
  it('priced options, none ticked: still refused, and says to tick one', async () => {
    const rows = seed({ total: 0 }, { proposal_line_items: [{ ...line, unit_price: 80, line_total: 80, is_optional: true, optional_default_on: false }] })
    const res = await patch({ status: 'sent' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'Check at least one option to start with.', code: 'zero_quote' })
    expect(rows[0]).toMatchObject({ status: 'draft', sent_at: null })
  })
  it('a stored total above $0 is never looked at again, whatever its lines say', async () => {
    const rows = seed({ total: 900 })
    expect((await patch({ status: 'sent' })).status).toBe(200)
    expect(rows[0].status).toBe('sent')
  })
  it('other edits of a $0 quote are untouched', async () => {
    seed({ total: 0 })
    expect((await patch({ notes: 'call back' })).status).toBe(200)
  })
})

describe('zeroQuoteProblem', () => {
  const ctx = (lines: unknown[], cents = 0) => ({
    proposal: { discount_percent: 0, discount_amount: 0 }, lines, tax: { kind: 'legacy', percent: 0 }, today: '2026-12-26', smallOrderRules: {},
    recurring: { r1: { template: { id: 't1', active: true, allowCustom: true, billing_basis: 'per_visit' }, facts: { firstSeasonCents: cents } } },
  }) as never
  const work = { id: 'w', unit: 'each', quantity: 1, unit_price: 100, line_total: 100 }
  const plan = { id: 'r1', unit: 'visit', quantity: 1, unit_price: 45, line_total: 0, service_plan_template_id: 't1', plan_start_date: '2027-03-01' }
  it('recurring only is not a $0 quote; one that bills nothing says why', () => {
    expect(zeroQuoteProblem(ctx([plan], 45000))).toBeNull()
    expect(zeroQuoteProblem(ctx([plan], 0))).toMatch(/nothing to bill from its start date/)
  })
  it('an unticked recurring option starts at $0; one that cannot be sold, or an option with no price, is not offered as the fix', () => {
    const option = { is_optional: true, optional_default_on: false }
    expect(zeroQuoteProblem(ctx([{ ...plan, ...option }], 45000))).toBe('Check at least one option to start with.')
    expect(zeroQuoteProblem(ctx([{ ...plan, ...option, optional_default_on: true }], 45000))).toBeNull()
    expect(zeroQuoteProblem(ctx([{ ...plan, ...option, plan_start_date: null }], 45000))).toBe('Add at least one item with a price.')
    expect(zeroQuoteProblem(ctx([{ ...work, ...option, unit_price: 0, line_total: 0 }]))).toBe('Add at least one item with a price.')
  })
  it('counts what the customer starts with: an unticked option alone is $0', () => {
    expect(zeroQuoteProblem(ctx([work]))).toBeNull()
    expect(zeroQuoteProblem(ctx([{ ...work, is_optional: true, optional_default_on: false }]))).toBe('Check at least one option to start with.')
    expect(zeroQuoteProblem(ctx([{ ...work, is_optional: true, optional_default_on: true }]))).toBeNull()
  })
})
