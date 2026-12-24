/**
 * @jest-environment node
 *
 * GET /api/leads?counts=tiles: one request answers all four tiles, under the search given, in this company only; a failed count
 * is null (a dash), never 0.
 */
import { NextRequest } from 'next/server'

import { GET } from '@/app/api/leads/route'

let failCounts = false
let queries: Array<{ org: unknown; calls: string[] }> = []

function leads(org: string) {
  const seen = { org, calls: [] as string[] }
  queries.push(seen)
  const chain: any = new Proxy({}, {
    get(_t, prop: string) {
      if (prop === 'then') return (ok: (v: unknown) => unknown) => Promise.resolve(failCounts ? { count: null, error: { message: 'down' } } : { count: seen.calls.includes('eq status new') ? 4 : 9, error: null }).then(ok)
      return (...args: unknown[]) => { seen.calls.push(`${prop} ${args.slice(0, 2).join(' ')}`); return chain }
    },
  })
  return chain
}

jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({
  from: () => { const c: any = { select: () => c, eq: () => c, single: async () => ({ data: { org_id: 'org-1', role: 'admin' }, error: null }) }; return c },
  rpc: () => ({ limit: async () => ({ data: ['l1'], error: null }) }),
}) }))
jest.mock('@/lib/supabase/active-session', () => ({ getActiveSessionUser: async () => ({ unavailable: false, data: { user: { id: 'u1' } }, error: null }) }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: async () => ({ fullAccess: true, permissionNames: new Set() }), effectiveHasPermission: () => true }))
jest.mock('@/lib/category-scope', () => ({ applyCategoryScope: (q: unknown) => q, categoryScopeOf: () => ({ limited: false }), limitCol: async () => '' }))
jest.mock('@/lib/pipeline-stage-db', () => ({ isInsideSalesScoped: async () => false, stageTabsFor: () => false }))
jest.mock('@/lib/pipeline-leads', () => ({ pipelineLeadsViewReady: async () => true, selectPipelineLeads: (_a: unknown, _v: unknown, org: string) => leads(org) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))

const get = () => GET(new NextRequest('https://crm.example/api/leads?counts=tiles&search=704-555&stage=lead', { headers: { cookie: 'sb-x-auth-token=%7B%22access_token%22%3A%22t%22%7D' } }))

beforeAll(() => { process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co'; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'k' })
beforeEach(() => { failCounts = false; queries = [] })

test('four tiles from one request, each under the search', async () => {
  expect(await (await get()).json()).toEqual({ counts: { new: 9, not_contacted: 4, appt: 9, deal: 9 } })
  expect(queries).toHaveLength(4)
  for (const q of queries) {
    expect(q.org).toBe('org-1')
    expect(q.calls.join()).toContain('phone.imatch.')
  }
})

test('a failed count is a dash, never 0', async () => {
  failCounts = true
  expect((await (await get()).json()).counts).toEqual({ new: null, not_contacted: null, appt: null, deal: null })
})
