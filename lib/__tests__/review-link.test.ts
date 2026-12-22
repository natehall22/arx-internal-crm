/** @jest-environment node */
/** A company only ever sends customers to its OWN Google review page; with no link there is nothing to send. */
import { NextRequest } from 'next/server'

const ARX_LINK = 'https://g.page/r/company-a/review'
const OTHER_LINK = 'https://g.page/r/company-b/review'

let settings: Record<string, Record<string, unknown>> = {}
let writes: Array<{ table: string; row: Record<string, unknown> }> = []
const TOKENS: Record<string, string> = { 'token-org-a': 'org-a', 'token-org-b': 'org-b' }

jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const f: Record<string, unknown> = {}
      let inserted: Record<string, unknown> | null = null
      const result = () => {
        if (table === 'orgs') return { data: { settings: settings[f.id as string] ?? null }, error: null }
        if (table === 'production_jobs') return { data: { id: 'job-1', org_id: 'org-b', status: 'complete', customer_id: 'c1', salesperson_id: 'u1', customer: { name: 'Jane', phone: '555' }, salesperson: { full_name: 'Sam Rep' } }, error: null }
        if (inserted) return { data: { id: 'rr1', token: inserted.token, sent_at: null, sent_by: null }, error: null }
        const orgId = TOKENS[f.token as string]
        return { data: orgId ? { id: 'rr1', org_id: orgId, clicked_at: null, click_count: 0 } : null, error: null }
      }
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (col: string, v: unknown) => ((f[col] = v), q),
        is: () => q,
        maybeSingle: async () => result(),
        single: async () => result(),
        insert: (row: Record<string, unknown>) => ((inserted = row), writes.push({ table, row }), q),
        update: (row: Record<string, unknown>) => (writes.push({ table, row }), q),
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(ok),
      }
      return q
    },
  }),
}))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: { id: 'u1', org_id: 'org-b', full_name: 'Sam Rep' } }) }))
jest.mock('@/lib/category-scope', () => ({ jobHiddenFrom: async () => false }))
jest.mock('@/lib/company-links', () => ({ orgAppUrl: async () => 'https://crm.example.test' }))
jest.mock('@/lib/org-brand', () => ({ getDocumentBrand: async () => ({ casualName: 'Summit Lawn', shortName: 'Summit' }) }))

import { POST } from '@/app/api/jobs/[id]/review-request/route'
import { GET } from '@/app/api/r/[token]/route'
import { composeReviewMessage, DEFAULT_REVIEW_MESSAGE_TEMPLATE, resolveReviewRedirectUrl } from '@/lib/review-requests'

const send = (action: 'prepare' | 'sent') =>
  POST(new Request('https://crm.example.test/x', { method: 'POST', body: JSON.stringify({ action }) }), { params: { id: 'job-1' } })
const click = (token: string) => GET(new NextRequest(`https://crm.example.test/api/r/${token}`), { params: { token } })

beforeEach(() => {
  settings = { 'org-a': { google_review_url: ARX_LINK }, 'org-b': {} }
  writes = []
})

it.each([undefined, '', '  ', 'not a url', 'http://g.page/r/x', 'https://evil.example/review', 'https://g.page.evil.example/x'])('no link from %p', (raw) => {
  expect(resolveReviewRedirectUrl(raw)).toBeNull()
})

it.each(['prepare', 'sent'] as const)('a company with no link is refused on %s, and nothing is written', async (action) => {
  const res = await send(action)
  expect(res.status).toBe(409)
  const body = await res.json()
  expect(body).toEqual({ error: 'Add your Google review link in Settings first.', code: 'no_review_link' })
  expect(writes).toEqual([])
})

it('a company with a link can send, and its customer lands on its own link', async () => {
  settings['org-b'] = { google_review_url: OTHER_LINK }
  const res = await send('prepare')
  expect(res.status).toBe(200)
  expect((await res.json()).message).toContain('https://crm.example.test/api/r/')
  const go = await click('token-org-b')
  expect(go.status).toBe(302)
  expect(go.headers.get('location')).toBe(OTHER_LINK)
})

it.each(['token-org-b', 'unknown-token', 'x'])('%s never redirects anywhere when there is no link of its own', async (token) => {
  const res = await click(token)
  expect(res.status).toBe(404)
  expect(res.headers.get('location')).toBeNull()
  expect(writes).toEqual([])
})

it('the default message is trade-neutral', () => {
  expect(DEFAULT_REVIEW_MESSAGE_TEMPLATE).not.toMatch(/roof|ARX/i)
  expect(composeReviewMessage({ link: 'L', company: { casualName: 'Summit Lawn', shortName: 'Summit' } })).not.toMatch(/roof|ARX/i)
})
