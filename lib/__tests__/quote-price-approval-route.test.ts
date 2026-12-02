/** @jest-environment node */
// /api/proposals/[id]/price-approval: field roles refused, cross-company / hidden / malformed ids 404, only an owner approves, the lock gates the quote link.
let who = { id: 'rep1', org_id: 'org-1', role: 'sales_rep', is_super_admin: false as boolean, active: true }
let barred = false
let hidden = false
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: who.id }, profile: who }) }))
jest.mock('@/lib/online-payments/access', () => ({ crossSiteWrite: (r: Request) => r.headers.get('origin') === 'https://evil.test' }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => barred }))
jest.mock('@/lib/category-scope', () => ({ proposalHiddenFrom: async () => hidden, dealHiddenFrom: async () => false, limitCol: async () => '' }))
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))
jest.mock('@/lib/org-features-server', () => ({ orgFeatureOffResponse: async () => null, getOrgFeatureState: async () => ({ features: {}, profileId: 'lawn_landscape' }) }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: async () => ({}), t: () => 'quote' }))
const createQuoteLink = jest.fn(async () => ({ id: 'l1', url: 'https://x.test/q/t', expiresAt: '2030-01-01T00:00:00Z' }))
jest.mock('@/lib/quotes/links', () => ({ createQuoteLink: (...a: unknown[]) => (createQuoteLink as (...x: unknown[]) => unknown)(...a), revokeQuoteLinks: jest.fn(), NOT_PORTAL_LINK: 'id.not.is.null' }))
jest.mock('@/lib/quotes/send', () => ({ sendQuoteLinkEmail: async () => ({ ok: true }) }))
jest.mock('@/lib/quotes/approve', () => ({ finalizeApproval: jest.fn(), loadApproval: async () => null }))
jest.mock('@/lib/deal-sale-credit', () => ({ ...jest.requireActual('@/lib/deal-sale-credit'), saveDealSaleCredit: async () => ({ ok: true }), loadDealSaleCredit: async () => ({ credit: { closerUserId: 'c1', setterUserId: null, isSelfGenerated: false }, locked: false }) }))
const ctx = {
  proposal: { id: PID(), org_id: 'org-1', opportunity_id: 'o1', status: 'draft', customer_name: 'Pat', customer_address: '1 Main', customer_email: 'p@x.test', title: 'T', discount_amount: 0, discount_percent: 0 },
  lines: [{ id: 'l1', name: 'Mow', line_total: 100, unit_price: 100, unit: 'each' }],
  tax: { kind: 'legacy', percent: 0 },
  settings: { depositMode: 'none', depositPercent: 0, depositFixedCents: 0, linkDays: 30, terms: '' },
}
function PID() { return '11111111-1111-4111-8111-111111111111' }
jest.mock('@/lib/quotes/load', () => ({ ...jest.requireActual('@/lib/quotes/load'), loadQuoteContext: async () => ctx }))

import { createFakeDb } from '@/lib/test-helpers/fake-db'
const db = createFakeDb({
  orgs: [{ id: 'org-1', settings: { quotePricing: { lockPrices: true, repBandPercent: 5 } } }],
  users: [{ id: 'own1', org_id: 'org-1', full_name: 'Nathan', is_super_admin: true, active: true, role: 'admin' }, { id: 'rep1', org_id: 'org-1', full_name: 'Riley', is_super_admin: false, active: true, role: 'sales_rep' }],
  proposals: [{ id: PID(), org_id: 'org-1', created_by: 'rep1', proposal_number: 'P-7', discount_amount: 0, discount_percent: 0, status: 'draft', price_approval: 'needed' }],
  proposal_line_items: [{ org_id: 'org-1', proposal_id: PID(), name: 'Sod', quantity: 10, unit: 'pallet', unit_price: 170, line_total: 1700, pricebook_item_id: 'sod', list_price: 200, price_reason: 'x', sort_order: 0 }],
  proposal_price_changes: [],
  notifications: [],
  order_form_contracts: [],
  quote_links: [],
})
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => db.client }))

import { GET, POST } from '@/app/api/proposals/[id]/price-approval/route'
import { POST as LINK } from '@/app/api/proposals/[id]/quote-link/route'

const P = { params: { id: PID() } }
const fp = async () => (await (await GET(new Request('http://x.test/api/x'), P)).json()).fingerprint as string
const post = (body: unknown, headers: Record<string, string> = {}, p = P) => POST(new Request('http://x.test/api/x', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }), p)

beforeEach(() => {
  who = { id: 'rep1', org_id: 'org-1', role: 'sales_rep', is_super_admin: false, active: true }
  barred = false
  hidden = false
  jest.clearAllMocks()
  db.tables.proposals[0].price_approval = 'needed'
  db.tables.proposals[0].price_approved_by = null
  db.tables.proposals[0].price_approved_fingerprint = null
  db.tables.proposals[0].price_fingerprint = null
  db.tables.proposals[0].price_approval_requested_at = null
  db.tables.proposal_price_changes.length = 0
  db.tables.notifications.length = 0
})

describe('price-approval route', () => {
  it('a field role is refused', async () => {
    barred = true
    expect((await GET(new Request('http://x.test/api/x'), P)).status).toBe(403)
    expect((await post({ action: 'request' })).status).toBe(403)
  })
  it('a malformed id, a hidden quote and another company all read as not found', async () => {
    expect((await post({ action: 'request' }, {}, { params: { id: 'nope' } })).status).toBe(404)
    hidden = true
    expect((await post({ action: 'request' })).status).toBe(404)
    hidden = false
    who = { ...who, org_id: 'org-2', role: 'admin', is_super_admin: true }
    expect((await GET(new Request('http://x.test/api/x'), P)).status).toBe(404)
    expect((await post({ action: 'approve' })).status).toBe(404)
    expect(db.tables.proposals[0].price_approval).toBe('needed')
  })
  it('a cross-site write is refused', async () => {
    expect((await post({ action: 'request' }, { origin: 'https://evil.test' })).status).toBe(403)
  })
  it('a rep asks (once) and cannot approve or send back', async () => {
    expect((await post({ action: 'request' })).status).toBe(200)
    expect((await post({ action: 'approve' })).status).toBe(403)
    expect((await post({ action: 'send_back', note: 'x' })).status).toBe(403)
    expect(db.tables.proposals[0].price_approval).toBe('needed')
    expect(db.tables.notifications).toHaveLength(1)
  })
  it('an owner approves; the same tap twice is one approval', async () => {
    who = { ...who, id: 'own1', role: 'admin', is_super_admin: true }
    const f = await fp()
    const [a, b] = await Promise.all([post({ action: 'approve', fingerprint: f }), post({ action: 'approve', fingerprint: f })])
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(db.tables.proposal_price_changes.filter((r) => r.kind === 'approved')).toHaveLength(1)
    expect((await (await GET(new Request('http://x.test/api/x'), P)).json()).state).toBe('approved')
  })
  it('an unknown action is 400', async () => {
    expect((await post({ action: 'delete' })).status).toBe(400)
  })
})

describe('the quote link is refused while approval is needed', () => {
  const link = () => (LINK(new Request('http://x.test/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'link', saleCredit: { closerUserId: 'c1' } }) }), P) as Promise<Response>)
  it('409 with the reason, and no link is made', async () => {
    const res = await link()
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/needs an owner/)
    expect(createQuoteLink).not.toHaveBeenCalled()
  })
  it('after the owner approves it goes out', async () => {
    who = { ...who, id: 'own1', role: 'admin', is_super_admin: true }
    expect((await post({ action: 'approve', fingerprint: await fp() })).status).toBe(200)
    who = { ...who, id: 'rep1', role: 'sales_rep', is_super_admin: false }
    expect((await link()).status).toBe(200)
    expect(createQuoteLink).toHaveBeenCalled()
  })
})
