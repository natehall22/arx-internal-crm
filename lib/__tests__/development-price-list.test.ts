/** @jest-environment node */
/**
 * Price list per development (owner need 2026-12-19): a builder's lots in one development price from that development's list,
 * which wins over the builder's own list everywhere a lot is priced. ONE resolver (resolvePriceList / resolveQuotePriceList).
 */
import fs from 'fs'
import path from 'path'

import { resolvePriceList } from '@/lib/price-list'
import { canSetDevelopmentPriceList, priceListDeleteBlock } from '@/lib/price-list-access'
import { loadDevelopmentPriceLists, resetDevelopmentListLogForTests, resolveQuotePriceList, setDevelopmentPriceList } from '@/lib/price-list-server'
import { loadCustomerCatalog } from '@/lib/one-off-invoice'
import { addLotWorkLine } from '@/lib/lot-work-db'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const A = 'org-a'
const B = 'org-b'
const U = 'user-1'
const HORTON = 'c-horton'

function seed(extra: Record<string, Array<Record<string, unknown>>> = {}) {
  return {
    customers: [
      { id: HORTON, org_id: A, name: 'D.R. Horton', pricebook_id: 'pl-horton', lot_po_required: false },
      { id: 'c-other', org_id: A, name: 'Other builder', pricebook_id: null },
      { id: 'c-b', org_id: B, name: 'B builder', pricebook_id: 'pl-b' },
    ],
    properties: [
      { id: 'p-wesley', org_id: A, customer_id: HORTON, community: 'Wesley Park', active: true, created_at: '2026-12-01T00:00:00Z', address_text: '1 Wesley' },
      { id: 'p-misting', org_id: A, customer_id: HORTON, community: 'Misting Springs', active: true, created_at: '2026-12-01T00:00:00Z', address_text: '2 Misting' },
      { id: 'p-house', org_id: A, customer_id: HORTON, community: null, active: true, created_at: '2026-12-01T00:00:00Z', address_text: '3 Office' },
      { id: 'p-other', org_id: A, customer_id: 'c-other', community: 'Wesley Park', active: true, created_at: '2026-12-01T00:00:00Z', address_text: '4 Wesley' },
    ],
    pricebooks: [
      { id: 'pl-std', org_id: A, name: 'Standard', is_default: true },
      { id: 'pl-horton', org_id: A, name: 'D.R. Horton', is_default: false },
      { id: 'pl-wesley', org_id: A, name: 'D.R. Horton · Wesley Park', is_default: false },
      { id: 'pl-old', org_id: A, name: 'Old', is_default: false, retired_at: '2026-12-10T00:00:00Z' },
      { id: 'pl-b', org_id: B, name: 'B list', is_default: true },
    ],
    pricebook_items: [
      { id: 'i-plant-h', org_id: A, name: 'Plant package', unit: 'each', unit_price: 375, is_taxable: true, active: true, pricebook_id: 'pl-horton' },
      { id: 'i-pad-w', org_id: A, name: 'Pad', unit: 'each', unit_price: 650, is_taxable: true, active: true, pricebook_id: 'pl-wesley' },
      { id: 'i-std', org_id: A, name: 'Std item', unit: 'each', unit_price: 10, is_taxable: true, active: true, pricebook_id: 'pl-std' },
    ],
    development_price_lists: [{ id: 'd1', org_id: A, customer_id: HORTON, community: 'Wesley Park', community_key: 'wesley park', pricebook_id: 'pl-wesley' }],
    ...extra,
  }
}

/** The fake db with one table answering "not there yet" (42P01), as before the migration. */
function withoutTable(db: ReturnType<typeof createFakeDb>, table: string) {
  const client = db.client as unknown as { from: (t: string) => unknown }
  const real = client.from.bind(client)
  const missing = () => {
    const res = Promise.resolve({ data: null, error: { code: '42P01', message: `relation "public.${table}" does not exist` } })
    const chain: Record<string, unknown> = { then: (a: (v: unknown) => unknown, b?: (e: unknown) => unknown) => res.then(a, b) }
    for (const m of ['select', 'eq', 'in', 'is', 'limit', 'order', 'upsert', 'delete', 'insert', 'update']) chain[m] = () => chain
    chain.maybeSingle = () => res
    chain.single = () => res
    return chain
  }
  client.from = (t: string) => (t === table ? missing() : real(t))
  return db
}

describe('resolvePriceList (the one rule)', () => {
  const lists = [{ id: 'std', is_default: true }, { id: 'cust' }, { id: 'dev' }]
  it('development list beats the customer’s list; the quote’s own choice beats both', () => {
    expect(resolvePriceList({ lists, customerListId: 'cust', developmentListId: 'dev' })).toEqual({ id: 'dev', source: 'development' })
    expect(resolvePriceList({ lists, customerListId: 'cust', developmentListId: 'dev', quoteListId: 'std' })).toEqual({ id: 'std', source: 'quote' })
  })
  it('a development pointer to a list that is not this company’s is ignored', () => {
    expect(resolvePriceList({ lists, customerListId: 'cust', developmentListId: 'other-company' })).toEqual({ id: 'cust', source: 'customer' })
  })
})

describe('resolveQuotePriceList for a lot', () => {
  it('a Wesley Park lot uses the development list', async () => {
    const r = await resolveQuotePriceList(createFakeDb(seed()).client as never, A, { customerId: HORTON, propertyId: 'p-wesley' })
    expect(r).toMatchObject({ id: 'pl-wesley', source: 'development' })
  })
  it('another development of the same builder, and a property with no development, use the customer’s list', async () => {
    const db = createFakeDb(seed()).client as never
    expect(await resolveQuotePriceList(db, A, { customerId: HORTON, propertyId: 'p-misting' })).toMatchObject({ id: 'pl-horton', source: 'customer' })
    expect(await resolveQuotePriceList(db, A, { customerId: HORTON, propertyId: 'p-house' })).toMatchObject({ id: 'pl-horton', source: 'customer' })
    expect(await resolveQuotePriceList(db, A, { customerId: HORTON })).toMatchObject({ id: 'pl-horton', source: 'customer' })
  })
  it('another builder’s lot in the same development never borrows Horton’s development list', async () => {
    const db = createFakeDb(seed()).client as never
    expect(await resolveQuotePriceList(db, A, { customerId: 'c-other', propertyId: 'p-other' })).toMatchObject({ id: 'pl-std', source: 'default' })
    // A deal for one customer at another customer's lot: no development list.
    expect(await resolveQuotePriceList(db, A, { customerId: 'c-other', propertyId: 'p-wesley' })).toMatchObject({ id: 'pl-std', source: 'default' })
  })
  it('another company’s property id finds nothing (company-scoped)', async () => {
    const r = await resolveQuotePriceList(createFakeDb(seed()).client as never, B, { customerId: 'c-b', propertyId: 'p-wesley' })
    expect(r).toMatchObject({ id: 'pl-b' })
  })
  it('before the migration (no table): falls back to the customer’s list and logs once', async () => {
    resetDevelopmentListLogForTests()
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const db = withoutTable(createFakeDb(seed()), 'development_price_lists').client as never
    expect(await resolveQuotePriceList(db, A, { customerId: HORTON, propertyId: 'p-wesley' })).toMatchObject({ id: 'pl-horton', source: 'customer' })
    expect(await resolveQuotePriceList(db, A, { customerId: HORTON, propertyId: 'p-wesley' })).toMatchObject({ id: 'pl-horton', source: 'customer' })
    expect(await loadDevelopmentPriceLists(db, A)).toEqual({ ready: false, byKey: new Map() })
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
  it('a development list that was later retired is still honoured (like a customer’s)', async () => {
    const s = seed()
    s.development_price_lists[0].pricebook_id = 'pl-old'
    expect(await resolveQuotePriceList(createFakeDb(s).client as never, A, { customerId: HORTON, propertyId: 'p-wesley' })).toMatchObject({ id: 'pl-old', source: 'development' })
  })
})

describe('lot work offers the development list', () => {
  it('the catalog for a Wesley Park lot is the Wesley Park list; without the lot it is the customer’s', async () => {
    const db = createFakeDb(seed()).client as never
    expect((await loadCustomerCatalog(db, A, HORTON, { propertyId: 'p-wesley' })).map((i) => i.id)).toEqual(['i-pad-w'])
    expect((await loadCustomerCatalog(db, A, HORTON)).map((i) => i.id)).toEqual(['i-plant-h'])
    expect((await loadCustomerCatalog(db, A, HORTON, { propertyId: 'p-misting' })).map((i) => i.id)).toEqual(['i-plant-h'])
  })
  it('adding lot work on a Wesley Park lot job takes the development list’s item and price, and refuses the customer-list item', async () => {
    const fake = createFakeDb(
      seed({ production_jobs: [{ id: 'j1', org_id: A, customer_id: HORTON, property_id: 'p-wesley', customer_po: null }], lot_work_lines: [] }),
      { rpc: { lot_small_order_sync_v2: () => null } }
    )
    const db = fake.client as never
    const input = { optionKey: null, qty: 1, lineDate: '2026-12-19', priceCents: null, reason: null }
    expect(await addLotWorkLine(db, A, U, 'j1', { ...input, itemId: 'i-pad-w' }, false)).toMatchObject({ ok: true })
    expect(await addLotWorkLine(db, A, U, 'j1', { ...input, itemId: 'i-plant-h' }, false)).toMatchObject({ ok: false, status: 404 })
    const line = (fake.tables as Record<string, Array<Record<string, unknown>>>).lot_work_lines[0]
    expect(line).toMatchObject({ item_id: 'i-pad-w', unit_price_cents: 65000, org_id: A })
  })
})

describe('setDevelopmentPriceList (the one writer)', () => {
  it('company B cannot pick company A’s list; a builder of B cannot be set from A', async () => {
    const fake = createFakeDb(seed({ properties: [...seed().properties, { id: 'p-b', org_id: B, customer_id: 'c-b', community: 'Elm', active: true, created_at: '2026-12-01T00:00:00Z' }] }))
    expect(await setDevelopmentPriceList(fake.client as never, B, U, { customerId: 'c-b', development: 'Elm', pricebookId: 'pl-wesley' })).toMatchObject({ ok: false, status: 400 })
    expect(await setDevelopmentPriceList(fake.client as never, A, U, { customerId: 'c-b', development: 'Elm', pricebookId: 'pl-wesley' })).toMatchObject({ ok: false, status: 404 })
  })
  it('sets, re-sets (no second row), and clears; spelling is matched to the lots', async () => {
    const fake = createFakeDb(seed({ development_price_lists: [] }))
    const db = fake.client as never
    expect(await setDevelopmentPriceList(db, A, U, { customerId: HORTON, development: ' wesley  park ', pricebookId: 'pl-wesley' })).toEqual({ ok: true, pricebookId: 'pl-wesley' })
    expect(await setDevelopmentPriceList(db, A, U, { customerId: HORTON, development: 'Wesley Park', pricebookId: 'pl-wesley' })).toEqual({ ok: true, pricebookId: 'pl-wesley' })
    const rows = (fake.tables as Record<string, Array<Record<string, unknown>>>).development_price_lists
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ org_id: A, customer_id: HORTON, community: 'Wesley Park', community_key: 'wesley park', pricebook_id: 'pl-wesley', set_by: U })
    expect(await setDevelopmentPriceList(db, A, U, { customerId: HORTON, development: 'Wesley Park', pricebookId: null })).toEqual({ ok: true, pricebookId: null })
    expect((fake.tables as Record<string, Array<Record<string, unknown>>>).development_price_lists).toHaveLength(0)
  })
  it('refuses a development the builder has no lots in, and a retired list', async () => {
    const db = createFakeDb(seed({ development_price_lists: [] })).client as never
    expect(await setDevelopmentPriceList(db, A, U, { customerId: HORTON, development: 'Nowhere', pricebookId: 'pl-wesley' })).toMatchObject({ ok: false, status: 404 })
    expect(await setDevelopmentPriceList(db, A, U, { customerId: HORTON, development: 'Wesley Park', pricebookId: 'pl-old' })).toMatchObject({ ok: false, status: 400 })
  })
  it('a development name over 120 characters is a plain 400, never a 500', async () => {
    const db = createFakeDb(seed({ development_price_lists: [] })).client as never
    expect(await setDevelopmentPriceList(db, A, U, { customerId: HORTON, development: 'x'.repeat(121), pricebookId: 'pl-wesley' })).toEqual({ ok: false, status: 400, error: 'That development name is too long (up to 120 characters)' })
  })
  it('before the migration: says it needs a database update, writes nothing', async () => {
    const db = withoutTable(createFakeDb(seed()), 'development_price_lists').client as never
    expect(await setDevelopmentPriceList(db, A, U, { customerId: HORTON, development: 'Wesley Park', pricebookId: 'pl-wesley' })).toMatchObject({ ok: false, status: 409 })
  })
})

describe('deleting a price list a development uses', () => {
  it('is refused (retire instead), so the lots never silently fall back', () => {
    expect(priceListDeleteBlock({ isDefault: false, customers: 0, quotes: 0, itemUses: 0, developments: 1 })).toMatch(/1 development is set to it/)
    expect(priceListDeleteBlock({ isDefault: false, customers: 0, quotes: 0, itemUses: 0 })).toBeNull()
  })
})

describe('who may set it', () => {
  it('owners and admins only', () => {
    expect(canSetDevelopmentPriceList({ role: 'admin' })).toBe(true)
    expect(canSetDevelopmentPriceList({ role: 'owner' })).toBe(true)
    expect(canSetDevelopmentPriceList({ role: 'sales_manager', is_super_admin: true })).toBe(true)
    expect(canSetDevelopmentPriceList({ role: 'operations' })).toBe(false)
    expect(canSetDevelopmentPriceList({ role: 'sales_rep' })).toBe(false)
    expect(canSetDevelopmentPriceList({ role: 'admin', active: false })).toBe(false)
    expect(canSetDevelopmentPriceList(null)).toBe(false)
  })
  it('the route checks the same function before reading the body', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'app/api/ops/developments/price-list/route.ts'), 'utf8')
    expect(src.indexOf('canSetDevelopmentPriceList(profile')).toBeGreaterThan(-1)
    expect(src.indexOf('canSetDevelopmentPriceList(profile')).toBeLessThan(src.indexOf('req.json()'))
  })
})
