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
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const patch = (body: unknown) => PATCH(new NextRequest('http://localhost/api/proposals/p1', { method: 'PATCH', headers: { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), { params: { id: 'p1' } })
const seed = (p: Record<string, unknown>) => {
  const db = createFakeDb({ users: [{ id: 'u1', org_id: 'o', role: 'admin' }], order_form_contracts: [], proposals: [{ id: 'p1', org_id: 'o', status: 'draft', sent_at: null, ...p }] })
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
