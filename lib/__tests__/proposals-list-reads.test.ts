/**
 * @jest-environment node
 *
 * GET /api/proposals: every page of results is this company's only, it reads past 1,000, it sends only the list's columns,
 * and a failed page is an error, never a short list.
 */
import { NextRequest } from 'next/server'

import { GET } from '@/app/api/proposals/route'

let failFrom: number | null = null
let pages: Array<{ org: unknown; from: number; columns: string }> = []
const all = Array.from({ length: 2300 }, (_, i) => ({ id: `p${i}`, opportunity_id: null, status: 'sent' }))

function query(table: string) {
  const seen = { org: undefined as unknown, from: 0, columns: '' }
  let to = 999
  const chain: any = new Proxy({}, {
    get(_t, prop: string) {
      if (prop === 'then') {
        const result = failFrom === seen.from ? { data: null, error: { message: 'down' } } : { data: all.slice(seen.from, to + 1), error: null }
        return (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok)
      }
      if (prop === 'single') return async () => ({ data: { org_id: 'org-1', role: 'admin' }, error: null })
      return (...args: any[]) => {
        if (prop === 'select') seen.columns = args[0]
        if (prop === 'eq' && args[0] === 'org_id') seen.org = args[1]
        if (prop === 'range') { seen.from = args[0]; to = args[1]; if (table === 'proposals') pages.push(seen) }
        return chain
      }
    },
  })
  return chain
}

jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ from: query }) }))
jest.mock('@/lib/supabase/active-session', () => ({ getActiveSessionUser: async () => ({ unavailable: false, data: { user: { id: 'u1' } }, error: null }) }))
jest.mock('@/lib/category-scope', () => ({ categoryScopeOf: () => ({ limited: false }), filterProposalsToScope: async (_a: unknown, _o: unknown, _s: unknown, rows: unknown[]) => rows, limitCol: async () => '' }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/financials-access', () => ({ canSeeFinancials: async () => false }))

const get = () => GET(new NextRequest('https://crm.example/api/proposals', { headers: { cookie: 'sb-x-auth-token=%7B%22access_token%22%3A%22t%22%7D' } }))

beforeAll(() => { process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co'; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'k' })
beforeEach(() => { failFrom = null; pages = [] })

test('reads past 1,000, every page company-only and only the list columns', async () => {
  const body = await (await get()).json()
  expect(body.proposals).toHaveLength(2300)
  expect(pages.map((p) => [p.from, p.org])).toEqual([[0, 'org-1'], [1000, 'org-1'], [2000, 'org-1']])
  for (const p of pages) {
    expect(p.columns).not.toContain('*')
    expect(p.columns).not.toMatch(/scope_of_work|terms|signature/)
  }
  expect(body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
})

test('a failed later page is an error, not a short list', async () => {
  failFrom = 1000
  const res = await get()
  expect(res.status).toBe(500)
  expect(await res.json()).not.toHaveProperty('proposals')
})
