/** @jest-environment node */
// Quote builder PR2: quantity breaks, small-order charge, coverage — the ONE resolver, the server step, and lot work.
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'UTC' }))
const mockCatalog = jest.fn()
jest.mock('@/lib/one-off-invoice', () => ({ loadCustomerCatalog: (...a: unknown[]) => mockCatalog(...a) }))
jest.mock('@/lib/invoices', () => ({ createInvoiceForJob: jest.fn(), addInvoiceItem: jest.fn(), voidInvoice: jest.fn() }))

import {
  catalogUnitCents,
  cleanKitComponents,
  cleanQuantityBreaks,
  cleanSmallOrder,
  readQuantityBreaks,
  resolveLinePrice,
  smallOrderCharges,
  smallOrderQuoteLine,
  unitsForArea,
} from '@/lib/price-list'
import { priceQuoteLines } from '@/lib/price-list-server'
import { addLotWorkLine, loadLotWork, removeLotWorkLine, updateLotWorkLine } from '@/lib/lot-work-db'
import { legacyProposalMoneyFields } from '@/lib/sales-tax-server'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-a'
const U = 'u1'
const sod = { unit_price: 200, quantity_breaks: [{ minQty: 10, price: 195 }, { minQty: 50, price: 180 }] }

describe('quantity breaks (one resolver)', () => {
  it('uses the highest break at or below the quantity; below the first break or with no quantity it is the item price', () => {
    const at = (qty?: number) => (resolveLinePrice({ item: sod, qty }) as { ok: true; line: { unitPrice: number; breakMinQty: number | null } }).line
    expect(at(9).unitPrice).toBe(200)
    expect(at(10)).toMatchObject({ unitPrice: 195, breakMinQty: 10 })
    expect(at(49.5).unitPrice).toBe(195)
    expect(at(50).unitPrice).toBe(180)
    expect(at(undefined).unitPrice).toBe(200)
    expect(at(0).unitPrice).toBe(200)
  })
  it('an item with sizes ignores breaks; a typed price still wins and is flagged manual', () => {
    const sized = { ...sod, price_options: [{ key: 'm', label: 'Medium', price: 60 }] }
    expect(resolveLinePrice({ item: sized, optionKey: 'm', qty: 60 })).toMatchObject({ ok: true, line: { unitPrice: 60 } })
    expect(resolveLinePrice({ item: sod, qty: 60, manualPrice: 150 })).toMatchObject({ ok: true, line: { unitPrice: 150, source: 'manual', listPrice: 180 } })
  })
  it('no rules = exactly the old answer', () => {
    expect(resolveLinePrice({ item: { unit_price: 451.2 }, qty: 28 })).toMatchObject({ ok: true, line: { unitPrice: 451.2, source: 'item', breakMinQty: null } })
  })
  it('the editor refuses bad breaks and breaks on an item with sizes', () => {
    expect(cleanQuantityBreaks([{ minQty: 10, price: 5 }, { minQty: 10, price: 4 }], false)).toMatchObject({ ok: false })
    expect(cleanQuantityBreaks([{ minQty: 10, price: 5 }], true)).toMatchObject({ ok: false })
    expect(cleanQuantityBreaks([{ minQty: 0, price: 5 }], false)).toMatchObject({ ok: false })
    expect(cleanQuantityBreaks([], false)).toEqual({ ok: true, value: null })
    expect(readQuantityBreaks('junk')).toEqual([])
  })
  it('catalogUnitCents shows the same unit price the resolver will save', () => {
    const item = { unitPriceCents: 20000, options: [], breaks: [{ minQty: 10, price: 195 }] }
    expect(catalogUnitCents(item, null, 12)).toBe(19500)
    expect(catalogUnitCents(item, null, 3)).toBe(20000)
  })
})

describe('small order, coverage, kits (pure)', () => {
  const items = new Map([['sod', { small_order: { belowQty: 5, price: 75, label: 'Small order charge' }, is_taxable: true }]])
  it('one charge per item below its limit, counted across lines; optional, automatic and plan lines are ignored', () => {
    const lines = [{ pricebook_item_id: 'sod', quantity: 2 }, { pricebook_item_id: 'sod', quantity: 2 }]
    expect(smallOrderCharges(lines, items)).toEqual([{ itemId: 'sod', label: 'Small order charge', price: 75, listPrice: 75, reason: null, taxable: true, belowQty: 5, qty: 4 }])
    expect(smallOrderCharges([{ pricebook_item_id: 'sod', quantity: 5 }], items)).toEqual([])
    expect(smallOrderCharges([{ pricebook_item_id: 'sod', quantity: 1, is_optional: true }], items)).toEqual([])
    expect(smallOrderCharges([{ pricebook_item_id: 'sod', quantity: 1, auto_kind: 'small_order' }], items)).toEqual([])
    expect(smallOrderCharges([{ pricebook_item_id: 'sod', quantity: 0 }], items)).toEqual([])
  })
  it('the charge line is a fixed one-quantity line marked automatic', () => {
    const [c] = smallOrderCharges([{ pricebook_item_id: 'sod', quantity: 1 }], items)
    expect(smallOrderQuoteLine(c)).toMatchObject({ quantity: 1, unit_price: 75, line_total: 75, auto_kind: 'small_order', pricebook_item_id: null })
  })
  it('coverage: 4,200 sq ft at 475 per pallet is 9 pallets, rounded up, never 0 for a real area', () => {
    expect(unitsForArea(4200, 475)).toBe(9)
    expect(unitsForArea(10, 475)).toBe(1)
    expect(unitsForArea(0, 475)).toBeNull()
    expect(unitsForArea(100, null)).toBeNull()
  })
  it('editor input checks', () => {
    expect(cleanSmallOrder({ belowQty: 5, price: 75 })).toMatchObject({ ok: true, value: { belowQty: 5, price: 75 } })
    expect(cleanSmallOrder({ belowQty: '', price: '' })).toEqual({ ok: true, value: null })
    expect(cleanSmallOrder({ belowQty: 5, price: 0 })).toMatchObject({ ok: false })
    expect(cleanKitComponents([{ itemId: 'a', qty: 1 }, { itemId: 'a', qty: 2 }])).toMatchObject({ ok: false })
    expect(cleanKitComponents([{ itemId: 'a', qty: 2 }])).toMatchObject({ ok: true })
  })
})

describe('priceQuoteLines (the server step)', () => {
  const items = [
    { id: 'sod', org_id: O, name: 'Sod pallet', unit_price: 200, is_taxable: true, quantity_breaks: sod.quantity_breaks, small_order: { belowQty: 5, price: 75, label: 'Small order charge' } },
    { id: 'plain', org_id: O, name: 'Roof', unit_price: 451.2, is_taxable: true },
    { id: 'theirs', org_id: 'other', name: 'Other', unit_price: 1 },
  ]
  const line = (over: Record<string, unknown>) => ({ pricebook_item_id: 'sod', name: 'Sod pallet', quantity: 12, unit_price: 200, line_total: 2400, ...over })

  it('reprices a line that FOLLOWS the list; a typed price is kept', async () => {
    const db = createFakeDb({ pricebook_items: items })
    const r = await priceQuoteLines(db.client as never, O, [line({ price_list_follow: true }), line({ quantity: 20, unit_price: 150, line_total: 3000 })])
    expect(r.lines[0]).toMatchObject({ unit_price: 195, line_total: 2340 })
    expect(r.lines[0]).not.toHaveProperty('price_list_follow')
    expect(r.lines[1]).toMatchObject({ unit_price: 150 })
    expect(r.adjusted).toBe(true)
  })
  it('drops a browser-sent automatic line and stamps ONE per item below its limit', async () => {
    const db = createFakeDb({ pricebook_items: items })
    const r = await priceQuoteLines(db.client as never, O, [line({ quantity: 2 }), line({ quantity: 1 }), { name: 'Small order charge', auto_kind: 'small_order', quantity: 1, unit_price: 1, line_total: 1 }])
    const autos = r.lines.filter((l) => l.auto_kind === 'small_order')
    expect(autos).toHaveLength(1)
    expect(autos[0]).toMatchObject({ unit_price: 75, line_total: 75 })
  })
  it('lines with no rules come back unchanged and not adjusted (ARX)', async () => {
    const db = createFakeDb({ pricebook_items: items })
    const input = [{ pricebook_item_id: 'plain', name: 'Roof', quantity: 28, unit_price: 451.2, line_total: 12633.6 }]
    const r = await priceQuoteLines(db.client as never, O, input)
    expect(r.adjusted).toBe(false)
    expect(r.lines).toEqual(input)
  })
  it('another company’s item is never read', async () => {
    const db = createFakeDb({ pricebook_items: items })
    const r = await priceQuoteLines(db.client as never, O, [line({ pricebook_item_id: 'theirs', quantity: 1, price_list_follow: true })])
    expect(r.adjusted).toBe(false)
  })
})

describe('lot work: breaks and the small-order charge', () => {
  const catalog = [{ id: 'sod', name: 'Sod pallet', unit: 'each', unitPriceCents: 20000, taxable: true, options: [], breaks: [{ minQty: 10, priceCents: 19500 }], smallOrder: { belowQty: 5, priceCents: 7500, label: 'Small order charge' } }]
  const base = () => ({
    production_jobs: [{ id: 'j1', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: 'PO' }],
    properties: [{ id: 'p1', org_id: O, customer_id: 'c1', community: 'Oak' }],
    users: [{ id: U, org_id: O, full_name: 'Dana' }],
    lot_work_lines: [] as Array<Record<string, unknown>>,
  })
  const add = (c: never, qty: number) => addLotWorkLine(c, O, U, 'j1', { itemId: 'sod', optionKey: null, qty, lineDate: '2026-12-01', priceCents: null, reason: null }, false)
  const live = (db: ReturnType<typeof createFakeDb>) => db.tables.lot_work_lines.filter((l) => !l.removed_at)
  // The locked SQL function (migration 202612030011) is not applied in these tests: the two-step fallback runs. The real SQL: supabase/tests/run-lot-small-order.sh.
  const noFn = { rpc: { lot_small_order_sync_v2: () => { throw Object.assign(new Error('function does not exist'), { code: '42883' }) } } }
  beforeEach(() => { mockCatalog.mockReset().mockResolvedValue(catalog) })

  it('prices at the quantity break and records the list price', async () => {
    const db = createFakeDb(base(), noFn)
    expect((await add(db.client as never, 12)).ok).toBe(true)
    expect(db.tables.lot_work_lines[0]).toMatchObject({ unit_price_cents: 19500, list_price_cents: 19500 })
  })
  it('a small amount adds ONE automatic charge for the lot; more work to the minimum removes it; again, no duplicate', async () => {
    const db = createFakeDb(base(), noFn)
    const c = db.client as never
    await add(c, 2)
    await add(c, 1)
    const autos = () => live(db).filter((l) => l.auto_kind === 'small_order')
    expect(autos()).toHaveLength(1)
    expect(autos()[0]).toMatchObject({ unit_price_cents: 7500, qty: 1 })
    await add(c, 4) // total 7: no longer small
    expect(autos()).toHaveLength(0)
  })
  it('an automatic charge cannot be edited or removed by hand, and shows as automatic', async () => {
    const db = createFakeDb(base(), noFn)
    const c = db.client as never
    await add(c, 2)
    const auto = live(db).find((l) => l.auto_kind === 'small_order')!
    expect(await updateLotWorkLine(c, O, U, 'j1', auto.id as string, { qty: 3 }, true)).toMatchObject({ ok: false, status: 409 })
    expect(await removeLotWorkLine(c, O, 'j1', auto.id as string)).toMatchObject({ ok: false, status: 409 })
    const view = await loadLotWork(c, O, 'j1', true)
    expect(view.ok && view.lines.find((l) => l.id === auto.id)).toMatchObject({ auto: true })
  })
  it('changing a quantity reprices a line at its list price and re-syncs the charge; removing the last work removes the charge', async () => {
    const db = createFakeDb(base(), noFn)
    const c = db.client as never
    await add(c, 2)
    const work = live(db).find((l) => !l.auto_kind)!
    expect(await updateLotWorkLine(c, O, U, 'j1', work.id as string, { qty: 12 }, false)).toEqual({ ok: true })
    expect(db.tables.lot_work_lines.find((l) => l.id === work.id)).toMatchObject({ qty: 12, unit_price_cents: 19500, list_price_cents: 19500 })
    expect(live(db).filter((l) => l.auto_kind)).toHaveLength(0)
    await updateLotWorkLine(c, O, U, 'j1', work.id as string, { qty: 3 }, false)
    expect(live(db).filter((l) => l.auto_kind)).toHaveLength(1)
    await removeLotWorkLine(c, O, 'j1', work.id as string, U)
    expect(live(db).filter((l) => l.auto_kind)).toHaveLength(0)
  })
  it('asks the locked SQL step to recount (item rule, lot total) and does nothing else when it answers', async () => {
    const calls: Array<Record<string, unknown>> = []
    const db = createFakeDb(base(), { rpc: { lot_small_order_sync_v2: (a) => { calls.push(a); return 'added' } }, onRpc: () => {} })
    await add(db.client as never, 2)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ p_org: O, p_job: 'j1', p_item: 'sod', p_below: 5, p_price_cents: 7500, p_taxable: true })
    expect(db.tables.lot_work_lines.filter((l) => l.auto_kind)).toHaveLength(0) // the function owns the write
  })
  it('an invoiced charge is left as billed', async () => {
    const db = createFakeDb(base(), noFn)
    const c = db.client as never
    await add(c, 2)
    const auto = live(db).find((l) => l.auto_kind)!
    auto.invoice_id = 'inv-1'
    const work = live(db).find((l) => !l.auto_kind)!
    work.invoice_id = null
    await updateLotWorkLine(c, O, U, 'j1', work.id as string, { qty: 9 }, false)
    const kept = db.tables.lot_work_lines.find((l) => l.id === auto.id)!
    expect(kept.invoice_id).toBe('inv-1')
    expect(kept.removed_at ?? null).toBeNull()
  })
})

describe('legacy-rate quote the server repriced', () => {
  it('recomputes subtotal, tax and total from the lines at the one typed rate; unticked optional lines stay out', () => {
    const r = legacyProposalMoneyFields({ tax_rate: 8.25, discount_percent: 0, discount_amount: 0 }, [
      { line_total: 1000, unit_price: 1000, unit: 'each' },
      { line_total: 75, unit_price: 75, unit: 'each', auto_kind: 'small_order' },
      { line_total: 500, unit_price: 500, unit: 'each', is_optional: true, optional_default_on: false },
    ])
    expect(r.subtotal).toBe(1075)
    expect(r.tax_amount).toBe(88.69)
    expect(r.total).toBe(1163.69)
  })
})
