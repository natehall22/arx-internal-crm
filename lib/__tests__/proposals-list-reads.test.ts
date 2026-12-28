/**
 * @jest-environment node
 *
 * GET /api/proposals: every page of results is this company's only, it reads past 1,000, it sends only the list's columns,
 * and a failed page is an error, never a short list.
 */
import { NextRequest } from 'next/server'

import { GET } from '@/app/api/proposals/route'
import { isWaiting } from '@/lib/proposal-tiles'
import { listUnsignedProposals } from '@/lib/today'

let failFrom: number | null = null
let pages: Array<{ org: unknown; from: number; columns: string }> = []
const all = Array.from({ length: 2300 }, (_, i) => ({ id: `p${i}`, opportunity_id: i < 3 ? `deal-${i}` : null, status: 'sent' }))
// deal-0 was won and deal-1 lost; deal-2 is still open.
const DEALS: Record<string, { status: string; org_id: string }> = { 'deal-0': { status: 'won', org_id: 'org-1' }, 'deal-1': { status: 'lost', org_id: 'org-1' }, 'deal-2': { status: 'open', org_id: 'org-1' } }
let dealReads: Array<{ org: unknown }> = []
let dealsFail = false
let noJoin = false

function query(table: string) {
  const seen = { org: undefined as unknown, from: 0, columns: '' }
  let to = 999
  const chain: any = new Proxy({}, {
    get(_t, prop: string) {
      if (prop === 'then') {
        if (table === 'opportunities') {
          dealReads.push(seen)
          const result = dealsFail ? { data: null, error: { message: 'down' } } : { data: [{ id: 'deal-0' }, { id: 'deal-1' }], error: null }
          return (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok)
        }
        const joins = seen.columns.includes('opportunities!')
        const result = joins && noJoin
          ? { data: null, error: { code: 'PGRST200', message: 'Could not find a relationship' } }
          : failFrom === seen.from
            ? { data: null, error: { message: 'down' } }
            : { data: all.slice(seen.from, to + 1).map((p) => (joins ? { ...p, deal: p.opportunity_id ? DEALS[p.opportunity_id] : null } : { ...p })), error: null }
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
beforeEach(() => { failFrom = null; pages = []; dealReads = []; dealsFail = false; noJoin = false })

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

test('a quote on a deal already won or lost is marked, from the deal that came with the quote (no second read)', async () => {
  const rows = (await (await get()).json()).proposals
  expect(rows.slice(0, 4).map((p: { deal_closed: boolean }) => p.deal_closed)).toEqual([true, true, false, false])
  expect(dealReads).toEqual([])
  expect(rows[0]).not.toHaveProperty('deal')
  expect(rows.filter(isWaiting)).toHaveLength(2298)
})

test("another company's deal status is never used", async () => {
  DEALS['deal-0'].org_id = 'org-2'
  const rows = (await (await get()).json()).proposals
  DEALS['deal-0'].org_id = 'org-1'
  expect(rows[0].deal_closed).toBe(false)
})

test('a database that cannot join them is asked for the deals on their own', async () => {
  noJoin = true
  const rows = (await (await get()).json()).proposals
  expect(rows).toHaveLength(2300)
  expect(rows.slice(0, 3).map((p: { deal_closed: boolean }) => p.deal_closed)).toEqual([true, true, false])
  expect(dealReads).toEqual([expect.objectContaining({ org: 'org-1' })])
})

test('unreadable deals are an error, never a wrong count', async () => {
  noJoin = true
  dealsFail = true
  expect((await get()).status).toBe(500)
})

test('the Dashboard and follow-up lists count the same statuses as waiting', async () => {
  const asked: unknown[] = []
  const chain: any = new Proxy({}, {
    get: (_t, prop: string) => (prop === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok) : (...a: unknown[]) => { if (prop === 'in' && a[0] === 'status') asked.push(a[1]); return chain }),
  })
  await listUnsignedProposals({ from: () => chain } as never, 'org-1')
  expect(asked).toEqual([['sent', 'viewed']])
  expect(isWaiting({ status: 'viewed' })).toBe(true)
})
