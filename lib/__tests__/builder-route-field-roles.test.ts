/** @jest-environment node */
/**
 * CLAUDE.md never-violate: field roles never see production or money. The quote builder (GET and every write) uses THE quote rule
 * `mayQuote`, so a field tech, setter, canvasser or custom field-tech role gets 403 before anything is read or written; owners,
 * admins, salespeople and managers keep access. The real viewer resolver runs (no gate is mocked).
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'

import { NextRequest } from 'next/server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
let me: Record<string, unknown> = {}
const mockDb = { current: null as unknown }
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: me.id } }, error: null }) } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.current }))
const createProposal = jest.fn(async () => ({ ok: true, proposal: { id: 'p-new' } }))
jest.mock('@/lib/proposals/create-proposal', () => ({ ...jest.requireActual('@/lib/proposals/create-proposal'), createProposal: (...a: unknown[]) => (createProposal as (...x: unknown[]) => unknown)(...a) }))

import { GET, POST, PUT } from '@/app/api/proposals/builder/route'

const cookie = `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`
const seed = (role: string, extra: Record<string, unknown> = {}) => {
  me = { id: `u-${role}`, org_id: ORG, role, custom_role_id: null, is_super_admin: false, active: true, ...extra }
  mockDb.current = createFakeDb({
    users: [me],
    custom_roles: [{ id: 'cr-tech', org_id: ORG, name: 'lawn_tech', display_name: 'Lawn Field Technician' }],
    roles: [], role_permissions: [], permissions: [], user_permissions: [],
    orgs: [{ id: ORG, settings: {} }],
    pricebook_items: [], proposal_templates: [], roofing_types: [], financing_programs: [], opportunities: [], proposals: [], proposal_line_items: [],
  }).client
}
const get = async () => (await GET(new NextRequest('http://localhost/api/proposals/builder', { headers: { cookie } }))).status
const post = async () => (await POST(new NextRequest('http://localhost/api/proposals/builder', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ proposal: { title: 'x' }, lineItems: [] }) }))).status

beforeEach(() => createProposal.mockClear())

describe('quote builder: field roles are refused on GET and on a write', () => {
  it.each([
    ['field_tech', {}],
    ['setter', {}],
    ['canvasser', {}],
    ['custom field-tech role', { role: 'sales_rep', custom_role_id: 'cr-tech' }],
  ])('%s: 403 and nothing is written', async (role, extra) => {
    seed(role.split(' ')[0], extra)
    expect(await get()).toBe(403)
    expect(await post()).toBe(403)
    expect((await PUT(new NextRequest('http://localhost/api/proposals/builder', { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ proposal_id: 'p1', proposal: {}, lineItems: [] }) }))).status).toBe(403)
    expect(createProposal).not.toHaveBeenCalled()
  })
  it.each([['owner'], ['admin'], ['sales_rep'], ['manager']])('%s keeps access (never 403)', async (role) => {
    seed(role)
    expect(await get()).not.toBe(403)
    expect(await post()).not.toBe(403)
    expect(createProposal).toHaveBeenCalledTimes(1)
  })
})
