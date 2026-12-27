/** @jest-environment node */
// The builder save routes (POST / PUT /api/proposals/builder) with the price-book pricing step: what the server stores.
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'

const mockDb = { current: null as unknown }
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.current }))
jest.mock('@/lib/category-scope', () => ({ dealHiddenFrom: async () => false, proposalHiddenFrom: async () => false, limitCol: async () => '' }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
// The builder gate (mayQuote) reads the one viewer resolver: this suite is about pricing, so the caller is a plain salesperson.
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async (_a: unknown, p: { id: string; org_id: string }) => ({ userId: p.id, orgId: p.org_id, ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: true, setterLike: false, pricingBarred: false, insideSales: false, fieldRoleLike: false }) }))
jest.mock('@/lib/quotes/recurring-lines', () => ({ builderPlanTemplates: async () => [], fillRecurringListPrices: async (_a: unknown, _o: unknown, lines: unknown[]) => lines, cleanRecurringLines: async (_a: unknown, _o: unknown, lines: unknown[]) => ({ ok: true, lines }) }))
jest.mock('@/lib/sales-tax-server', () => {
  const actual = jest.requireActual('@/lib/sales-tax-server')
  return { ...actual, proposalSalesTaxFields: async () => null } // a company with no saved tax rates: the legacy single rate
})
jest.mock('@/lib/org-profile', () => {
  const actual = jest.requireActual('@/lib/org-profile')
  return { ...actual, loadOrgProfile: async () => actual.resolveOrgProfile({}) }
})

import { NextRequest } from 'next/server'

import { POST, PUT } from '@/app/api/proposals/builder/route'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-a'
const req = (body: unknown) =>
  new NextRequest('http://localhost/api/proposals/builder', { method: 'POST', headers: { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })

const seed = () => ({
  users: [{ id: 'u1', org_id: O, role: 'admin' }],
  proposals: [],
  proposal_line_items: [],
  pricebook_items: [
    { id: 'sod', org_id: O, name: 'Sod pallet', unit_price: 200, is_taxable: true, quantity_breaks: [{ minQty: 10, price: 195 }], small_order: { belowQty: 5, price: 75, label: 'Small order charge' } },
    { id: 'roof', org_id: O, name: 'Shingles', unit_price: 451.2, is_taxable: true },
  ],
})
const proposal = { customer_name: 'Pat Lee', customer_address: '12 Oak Ln', tax_rate: 8, subtotal: 2400, total: 2592, tax_amount: 192 }

describe('POST /api/proposals/builder: the price book prices the lines', () => {
  it('a plain quote (no pricing rules) is stored exactly as the browser sent it, with no note', async () => {
    const db = createFakeDb(seed())
    mockDb.current = db.client
    const res = await POST(req({ proposal, lineItems: [{ pricebook_item_id: 'roof', name: 'Shingles', quantity: 28, unit_price: 451.2, line_total: 12633.6, unit: 'sq' }] }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.priceNote).toBeUndefined()
    expect(db.tables.proposals[0]).toMatchObject({ subtotal: 2400, total: 2592, tax_amount: 192 }) // the browser's numbers, untouched
    expect(db.tables.proposal_line_items).toHaveLength(1)
    expect(db.tables.proposal_line_items[0]).not.toHaveProperty('auto_kind')
  })
  it('a stale tier is repriced (a line that follows the list) and the stored money is recomputed from the lines; the note says so', async () => {
    const db = createFakeDb(seed())
    mockDb.current = db.client
    const res = await POST(req({ proposal, lineItems: [{ pricebook_item_id: 'sod', name: 'Sod pallet', quantity: 12, unit_price: 200, line_total: 2400, unit: 'pallet', price_list_follow: true }] }))
    const body = await res.json()
    expect(body.priceNote).toMatch(/price book/)
    expect(db.tables.proposal_line_items[0]).toMatchObject({ unit_price: 195, line_total: 2340 })
    expect(db.tables.proposals[0]).toMatchObject({ subtotal: 2340, tax_amount: 187.2, total: 2527.2 })
  })
  it('a small amount stamps ONE automatic charge, stored marked, and the total includes it', async () => {
    const db = createFakeDb(seed())
    mockDb.current = db.client
    await POST(req({ proposal: { ...proposal, subtotal: 400, tax_amount: 32, total: 432 }, lineItems: [{ pricebook_item_id: 'sod', name: 'Sod pallet', quantity: 2, unit_price: 200, line_total: 400, unit: 'pallet' }, { name: 'Small order charge', auto_kind: 'small_order', quantity: 1, unit_price: 1, line_total: 1 }] }))
    const autos = db.tables.proposal_line_items.filter((l) => l.auto_kind === 'small_order')
    expect(autos).toHaveLength(1)
    expect(autos[0]).toMatchObject({ unit_price: 75, line_total: 75 })
    expect(db.tables.proposals[0]).toMatchObject({ subtotal: 475, total: 513 })
  })
  it('re-saving a quote that already carries the right charge says nothing', async () => {
    const db = createFakeDb(seed())
    mockDb.current = db.client
    const res = await POST(req({ proposal: { ...proposal, subtotal: 475, tax_amount: 38, total: 513 }, lineItems: [{ pricebook_item_id: 'sod', name: 'Sod pallet', quantity: 2, unit_price: 200, line_total: 400, unit: 'pallet' }, { name: 'Small order charge', auto_kind: 'small_order', quantity: 1, unit_price: 75, line_total: 75, taxable: true }] }))
    expect((await res.json()).priceNote).toBeUndefined()
  })
  it('a price book that cannot be read FAILS the save (503): nothing is stored, no charge is silently dropped', async () => {
    const db = createFakeDb(seed())
    const client = db.client as unknown as { from: (t: string) => unknown }
    const from = client.from.bind(client)
    mockDb.current = { ...client, from: (t: string) => (t === 'pricebook_items' ? { select: () => { const q: Record<string, unknown> = { eq: () => q, in: async () => ({ data: null, error: { message: 'connection reset' } }) }; return q } } : from(t)) }
    const res = await POST(req({ proposal, lineItems: [{ pricebook_item_id: 'roof', name: 'Shingles', quantity: 28, unit_price: 451.2, line_total: 12633.6, unit: 'sq' }] }))
    expect(res.status).toBe(503)
    expect(db.tables.proposals).toHaveLength(0)
    expect(db.tables.proposal_line_items).toHaveLength(0)
  })
  it('the small-order rules are frozen onto the proposal at save (even when no charge applies yet)', async () => {
    const db = createFakeDb(seed())
    mockDb.current = db.client
    await POST(req({ proposal, lineItems: [{ pricebook_item_id: 'sod', name: 'Sod pallet', quantity: 8, unit_price: 200, line_total: 1600, unit: 'pallet' }] }))
    expect(db.tables.proposal_line_items.filter((l) => l.auto_kind === 'small_order')).toHaveLength(0)
    expect(db.tables.proposals[0].small_order_rules).toEqual({ sod: { rule: { belowQty: 5, price: 75, label: 'Small order charge' }, taxable: true } })
  })
  it('a quote with no rule items stores no frozen rules (roofing is unchanged)', async () => {
    const db = createFakeDb(seed())
    mockDb.current = db.client
    await POST(req({ proposal, lineItems: [{ pricebook_item_id: 'roof', name: 'Shingles', quantity: 28, unit_price: 451.2, line_total: 12633.6, unit: 'sq' }] }))
    expect('small_order_rules' in db.tables.proposals[0]).toBe(false)
  })
})

describe('price lock on the builder save', () => {
  const lockOrg = { id: O, settings: { quotePricing: { lockPrices: true, repBandPercent: 5, repTypedLines: false } } }
  const lockSeed = (role: string) => ({ ...seed(), orgs: [lockOrg], users: [{ id: 'u1', org_id: O, role, is_super_admin: role === 'admin', active: true }], proposal_price_changes: [], notifications: [] })
  const soddy = (price: number, extra: Record<string, unknown> = {}) => ({ pricebook_item_id: 'sod', name: 'Sod pallet', quantity: 10, unit_price: price, line_total: price * 10, unit: 'pallet', ...extra })
  const prop = (status = 'draft') => ({ ...proposal, status })

  it('lock OFF (nothing stored): the save writes no price-lock column and logs nothing (ARX unchanged)', async () => {
    const db = createFakeDb({ ...seed(), orgs: [{ id: O, settings: {} }], proposal_price_changes: [] })
    mockDb.current = db.client
    const res = await POST(req({ proposal: prop(), lineItems: [soddy(150, { price_reason: 'typed', list_price: 999 })] }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.priceApproval).toBeUndefined()
    expect(db.tables.proposal_line_items[0]).not.toHaveProperty('list_price')
    expect(db.tables.proposal_line_items[0]).not.toHaveProperty('price_reason')
    expect(db.tables.proposals[0]).not.toHaveProperty('price_approval')
    expect(db.tables.proposal_price_changes).toHaveLength(0)
  })
  it('a rep beyond the band: the quote saves and needs approval', async () => {
    const db = createFakeDb(lockSeed('sales_rep'))
    mockDb.current = db.client
    const res = await POST(req({ proposal: prop('sent'), lineItems: [soddy(150, { price_reason: 'match competitor' })] }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.priceApproval).toMatchObject({ state: 'needed', bandPercent: 5 })
    expect(db.tables.proposals[0]).toMatchObject({ price_approval: 'needed', status: 'draft' })
    expect(db.tables.proposal_line_items[0]).toMatchObject({ list_price: 195, price_reason: 'match competitor' }) // list = the price book's break price for 10
    expect(db.tables.proposal_price_changes).toHaveLength(1)
  })
  it('a missing reason below the price book refuses the save (nothing stored)', async () => {
    const db = createFakeDb(lockSeed('sales_rep'))
    mockDb.current = db.client
    const res = await POST(req({ proposal: prop(), lineItems: [soddy(190)] }))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('price_reason_needed')
    expect(db.tables.proposals).toHaveLength(0)
  })
  it('a rep inside the band saves with nothing to approve', async () => {
    const db = createFakeDb(lockSeed('sales_rep'))
    mockDb.current = db.client
    const res = await POST(req({ proposal: prop(), lineItems: [soddy(190, { price_reason: 'repeat customer' })] }))
    expect((await res.json()).priceApproval).toMatchObject({ state: null })
    expect(db.tables.proposals[0].price_approval).toBeNull()
  })
  it('an owner beyond the rep limit saves as approved; the browser cannot name list_price', async () => {
    const db = createFakeDb(lockSeed('admin'))
    mockDb.current = db.client
    const res = await POST(req({ proposal: prop(), lineItems: [soddy(150, { price_reason: 'owner deal', list_price: 1 })] }))
    expect((await res.json()).priceApproval).toMatchObject({ state: 'approved' })
    expect(db.tables.proposal_line_items[0].list_price).toBe(195)
    expect(db.tables.proposals[0]).toMatchObject({ price_approval: 'approved', price_approved_by: 'u1' })
  })
  it('saving a quote that needs approval AS SENT keeps the work but is not sent (status as before, no sent stamp)', async () => {
    const db = createFakeDb({ ...lockSeed('sales_rep'), proposals: [{ id: 'p9', org_id: O, status: 'draft', sent_at: null }] })
    mockDb.current = db.client
    const res = await PUT(new NextRequest('http://localhost/api/proposals/builder', { method: 'PUT', headers: { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`, 'content-type': 'application/json' }, body: JSON.stringify({ proposal_id: 'p9', proposal: prop('sent'), lineItems: [soddy(150, { price_reason: 'match competitor' })] }) }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.priceApproval).toMatchObject({ state: 'needed' })
    expect(body.proposal).toMatchObject({ status: 'draft', sent_at: null })
    expect(db.tables.proposals[0]).toMatchObject({ status: 'draft', sent_at: null, price_approval: 'needed' })
    expect(db.tables.proposal_line_items).toHaveLength(1)
  })
})

describe('price lock: the decision is made from the stored rows, before anything is marked sent', () => {
  const lockOrg = { id: O, settings: { quotePricing: { lockPrices: true, repBandPercent: 5, repTypedLines: false } } }
  const base = (role: string, over: Record<string, unknown> = {}) => ({
    ...seed(),
    orgs: [lockOrg],
    users: [{ id: 'u1', org_id: O, role, is_super_admin: role === 'admin', active: true }],
    proposal_price_changes: [],
    notifications: [],
    quote_links: [],
    proposals: [{ id: 'p9', org_id: O, status: 'draft', sent_at: null, created_by: 'u1', discount_amount: 0, discount_percent: 0 }],
    proposal_line_items: [{ org_id: O, proposal_id: 'p9', name: 'Sod pallet', quantity: 10, unit: 'pallet', unit_price: 150, line_total: 1500, pricebook_item_id: 'sod', list_price: 195, price_reason: 'x', sort_order: 0 }],
    ...over,
  })
  const soddy = (price: number, extra: Record<string, unknown> = {}) => ({ pricebook_item_id: 'sod', name: 'Sod pallet', quantity: 10, unit_price: price, line_total: price * 10, unit: 'pallet', ...extra })
  const put = (body: unknown) => PUT(new NextRequest('http://localhost/api/proposals/builder', { method: 'PUT', headers: { cookie: `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  const prop = (status: string) => ({ ...proposal, status })

  it('H1: a PUT with NO lines array is refused (400) with the lock on, and writes nothing', async () => {
    const db = createFakeDb(base('sales_rep'))
    mockDb.current = db.client
    const res = await put({ proposal_id: 'p9', proposal: prop('sent') })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('lineItems required')
    expect(db.tables.proposals[0]).toMatchObject({ status: 'draft' })
    expect(db.writes.filter((w) => w.table === 'proposal_line_items')).toEqual([])
  })
  it('a blocked "send" never writes sent first and never nulls a historical sent_at', async () => {
    const db = createFakeDb(base('sales_rep', { proposals: [{ id: 'p9', org_id: O, status: 'draft', sent_at: '2026-11-01T10:00:00.000Z', created_by: 'u1', discount_amount: 0, discount_percent: 0 }] }))
    mockDb.current = db.client
    await put({ proposal_id: 'p9', proposal: prop('sent') })
    expect(db.tables.proposals[0].sent_at).toBe('2026-11-01T10:00:00.000Z')
    expect(db.tables.proposals[0].status).toBe('draft')
    const statusWrites = db.writes.filter((w) => w.table === 'proposals' && w.op === 'update').map((w) => w.rows[0]?.status)
    expect(statusWrites).not.toContain('sent')
  })
  it('a quote inside the limit is saved but never sent by the save, even when the browser asks', async () => {
    const db = createFakeDb(base('sales_rep', { proposal_line_items: [{ org_id: O, proposal_id: 'p9', name: 'Sod pallet', quantity: 10, unit: 'pallet', unit_price: 190, line_total: 1900, pricebook_item_id: 'sod', list_price: 195, price_reason: 'x', sort_order: 0 }] }))
    mockDb.current = db.client
    const res = await put({ proposal_id: 'p9', proposal: prop('sent'), lineItems: [soddy(190, { price_reason: 'repeat customer' })] })
    expect(res.status).toBe(200)
    expect(db.tables.proposals[0]).toMatchObject({ status: 'draft', sent_at: null, price_approval: null })
    expect((await res.json()).proposal).toMatchObject({ status: 'draft' })
  })
  it.each([
    ['sent', '2026-11-01T10:00:00.000Z', 'draft'],
    ['viewed', '2026-11-01T10:00:00.000Z', 'sent'],
    ['sent', null, 'sent'], // an older quote with no date: the save does not invent one
  ])('an already %s quote (sent_at %s) saved as %s keeps its status and its date', async (status, sent_at, asked) => {
    const db = createFakeDb({ ...base('sales_rep'), orgs: [{ id: O, settings: {} }], proposals: [{ id: 'p9', org_id: O, status, sent_at, created_by: 'u1' }] })
    mockDb.current = db.client
    expect((await put({ proposal_id: 'p9', proposal: prop(asked), lineItems: [soddy(195)] })).status).toBe(200)
    expect(db.tables.proposals[0]).toMatchObject({ status, sent_at })
  })
  it('lock off: saving a draft as "sent" leaves it a draft with no date', async () => {
    const db = createFakeDb({ ...base('sales_rep'), orgs: [{ id: O, settings: {} }] })
    mockDb.current = db.client
    await put({ proposal_id: 'p9', proposal: prop('sent'), lineItems: [soddy(195)] })
    expect(db.tables.proposals[0]).toMatchObject({ status: 'draft', sent_at: null })
  })
  it('H2: a browser list_price and a made-up auto_kind are never trusted; a line the price book does not know counts as typed', async () => {
    const db = createFakeDb(base('sales_rep'))
    mockDb.current = db.client
    const res = await put({ proposal_id: 'p9', proposal: prop('draft'), lineItems: [soddy(195), { pricebook_item_id: 'ghost', name: 'Mystery', quantity: 1, unit_price: 500, line_total: 500, unit: 'each', list_price: 500, auto_kind: 'rebate' }] })
    expect((await res.json()).priceApproval).toMatchObject({ state: 'needed' })
    const ghost = db.tables.proposal_line_items.find((l) => l.name === 'Mystery')
    expect(ghost?.list_price ?? null).toBeNull()
    expect(ghost?.auto_kind ?? null).toBeNull()
  })
  it('M1: settings that cannot be read refuse the save (503), nothing is written', async () => {
    const db = createFakeDb(base('sales_rep'))
    const client = db.client as unknown as { from: (t: string) => unknown }
    const from = client.from.bind(client)
    mockDb.current = { ...client, from: (t: string) => (t === 'orgs' ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }) }) } : from(t)) }
    const res = await put({ proposal_id: 'p9', proposal: prop('draft'), lineItems: [soddy(195)] })
    expect(res.status).toBe(503)
    expect(db.tables.proposal_line_items).toHaveLength(1) // the stored line is untouched
  })
  it('the full proposal is not logged on create', () => {
    const src = require('fs').readFileSync(require('path').join(process.cwd(), 'app/api/proposals/builder/route.ts'), 'utf8') as string
    expect(src).not.toContain("console.log('Creating proposal")
  })
})

describe('the quote color', () => {
  const save = { ...proposal, customer_phone: '1' }
  const stored = (accent_color: string) => ({ ...seed(), proposals: [{ id: 'p1', org_id: O, status: 'draft', updated_at: null, opportunity_id: null, accent_color }] })
  it('a new quote with none picked gets the company color; a picked one is kept', async () => {
    const db = createFakeDb({ ...seed(), orgs: [{ id: O, settings: { look: { customerButton: '#0b5d3b' } } }] })
    mockDb.current = db.client
    await POST(req({ proposal: save, lineItems: [] }))
    await POST(req({ proposal: { ...save, accent_color: '#dc2626' }, lineItems: [] }))
    expect(db.tables.proposals.map((p) => p.accent_color)).toEqual(['#0b5d3b', '#dc2626'])
  })
  it('editing never changes a stored color unless another is sent', async () => {
    for (const [sent, want] of [[undefined, '#4f46e5'], ['#4f46e5', '#4f46e5'], ['#059669', '#059669']] as const) {
      const db = createFakeDb({ ...stored('#4f46e5'), orgs: [{ id: O, settings: { look: { customerButton: '#0b5d3b' } } }], order_form_contracts: [] })
      mockDb.current = db.client
      const res = await PUT(req({ proposal_id: 'p1', proposal: { ...save, ...(sent ? { accent_color: sent } : {}) }, lineItems: [] }))
      expect(res.status).toBe(200)
      expect(db.tables.proposals[0].accent_color).toBe(want)
    }
  })
})
