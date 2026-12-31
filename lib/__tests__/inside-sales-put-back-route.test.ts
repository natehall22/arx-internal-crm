/** @jest-environment node */
import { NextRequest } from 'next/server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

let db: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))
jest.mock('@/lib/supabase/active-session', () => ({ ...jest.requireActual('@/lib/supabase/active-session'), getActiveSessionUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) }))

import { POST } from '@/app/api/opportunities/[id]/inside-sales-follow-up/route'

beforeAll(() => { process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://db.example'; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'k' })
const seed = (role: string, deal: object = {}) => {
  db = createFakeDb({
    orgs: [{ id: 'o', settings: {} }],
    users: [{ id: 'u1', org_id: 'o', role, active: true, custom_role_id: null, full_name: 'Caller' }],
    opportunities: [{ id: 'd1', org_id: 'o', lead_id: 'l1', status: 'in_progress', pipeline_stage: 'inside_sales_didnt_sit_unresponsive', follow_up_at: null, assigned_user_id: 'u9', inspection_outcome: null, ...deal }],
  })
}
const put = () => POST(new NextRequest('https://crm.example/x', { method: 'POST', headers: { cookie: `sb-db-auth-token=${encodeURIComponent('{"access_token":"t"}')}`, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'put_back' }) }), { params: { id: 'd1' } } as never)
const row = () => (db.tables.opportunities as Array<Record<string, unknown>>)[0]

it('goes back to its own queue, due now, nobody\'s yet, with a history line', async () => {
  seed('inside_sales')
  expect((await put()).status).toBe(200)
  expect(row()).toMatchObject({ pipeline_stage: 'inside_sales_didnt_sit', assigned_user_id: null, status: 'in_progress' })
  expect(Math.abs(Date.parse(String(row().follow_up_at)) - Date.now())).toBeLessThan(10_000)
  expect(db.writes.filter((w) => w.table === 'activities').flatMap((w) => w.rows)).toEqual([expect.objectContaining({ user_id: 'u1', type: 'status_change', body: 'Put back on the inside sales list.' })])
})
it.each([['still on the list', { pipeline_stage: 'inside_sales_didnt_sit' }], ['won', { status: 'won' }], ['lost', { status: 'lost' }]])('refused when it is %s', async (_what, deal) => {
  seed('inside_sales', deal)
  expect((await put()).status).toBe(400)
  expect(db.writes).toEqual([])
})
it('its history line could not be saved: the deal is left as it was, and it says so', async () => {
  seed('inside_sales', { follow_up_at: '2026-10-01T12:00:00.000Z' })
  const client = db.client as unknown as { from: (t: string) => Record<string, unknown> }
  const from = client.from.bind(client)
  client.from = (t) => (t === 'activities' ? { insert: async () => ({ error: { message: 'down' } }) } : from(t))
  expect((await put()).status).toBe(500)
  expect(row()).toMatchObject({ pipeline_stage: 'inside_sales_didnt_sit_unresponsive', follow_up_at: '2026-10-01T12:00:00.000Z', assigned_user_id: 'u9' })
})
it('refused for someone who does not work the list', async () => {
  seed('canvasser')
  expect((await put()).status).toBe(403)
  expect(db.writes).toEqual([])
})
