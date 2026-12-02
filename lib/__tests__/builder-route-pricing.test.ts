/** @jest-environment node */
// The builder save routes (POST / PUT /api/proposals/builder) with the price-book pricing step: what the server stores.
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'

const mockDb = { current: null as unknown }
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.current }))
jest.mock('@/lib/category-scope', () => ({ dealHiddenFrom: async () => false, proposalHiddenFrom: async () => false, limitCol: async () => '' }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
jest.mock('@/lib/quotes/recurring-lines', () => ({ builderPlanTemplates: async () => [], cleanRecurringLines: async (_a: unknown, _o: unknown, lines: unknown[]) => ({ ok: true, lines }) }))
jest.mock('@/lib/sales-tax-server', () => {
  const actual = jest.requireActual('@/lib/sales-tax-server')
  return { ...actual, proposalSalesTaxFields: async () => null } // a company with no saved tax rates: the legacy single rate
})
jest.mock('@/lib/org-profile', () => {
  const actual = jest.requireActual('@/lib/org-profile')
  return { ...actual, loadOrgProfile: async () => actual.resolveOrgProfile({}) }
})

import { NextRequest } from 'next/server'

import { POST } from '@/app/api/proposals/builder/route'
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
