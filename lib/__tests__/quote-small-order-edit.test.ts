/** @jest-environment node */
// The small-order charge is editable per quote (and per lot): the price book's amount stays the default; the edit is frozen on the quote,
// the price lock asks for a reason, and an amount below the price book's needs an owner through the existing approval path.
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'

const mockDb = { current: null as unknown }
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.current }))
jest.mock('@/lib/category-scope', () => ({ dealHiddenFrom: async () => false, proposalHiddenFrom: async () => false, limitCol: async () => '' }))
jest.mock('@/lib/sales-doc-access', () => ({ resolveSalesDocAccessBarred: async () => false }))
// The builder gate (mayQuote) reads the one viewer resolver: this suite is about pricing, so the caller is a plain salesperson.
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async (_a: unknown, p: { id: string; org_id: string }) => ({ userId: p.id, orgId: p.org_id, ownerLike: false, jobBoard: false, jobEdit: false, jobFinancials: false, managerLike: false, closerLike: true, setterLike: false, pricingBarred: false, insideSales: false, fieldRoleLike: false }) }))
jest.mock('@/lib/quotes/recurring-lines', () => ({ builderPlanTemplates: async () => [], fillRecurringListPrices: async (_a: unknown, _o: unknown, lines: unknown[]) => lines, cleanRecurringLines: async (_a: unknown, _o: unknown, lines: unknown[]) => ({ ok: true, lines, recurring: [] }) }))
jest.mock('@/lib/sales-tax-server', () => ({ ...jest.requireActual('@/lib/sales-tax-server'), proposalSalesTaxFields: async () => null }))
jest.mock('@/lib/org-profile', () => ({ ...jest.requireActual('@/lib/org-profile'), loadOrgProfile: async () => jest.requireActual('@/lib/org-profile').resolveOrgProfile({}) }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'UTC' }))
const mockCatalog = jest.fn()
jest.mock('@/lib/one-off-invoice', () => ({ loadCustomerCatalog: (...a: unknown[]) => mockCatalog(...a) }))
jest.mock('@/lib/invoices', () => ({ createInvoiceForJob: jest.fn(), addInvoiceItem: jest.fn(), voidInvoice: jest.fn() }))
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: jest.fn() }))

import { NextRequest } from 'next/server'

import { POST, PUT } from '@/app/api/proposals/builder/route'
import { addLotWorkLine, updateLotWorkLine } from '@/lib/lot-work-db'
import { overridesOf, readFrozenSmallOrderRules, readSmallOrderOverride, smallOrderCharges } from '@/lib/price-list'
import { assessQuote, chargeEditsOf, readQuotePricing } from '@/lib/quote-pricing'
import { approvePrice, priceFingerprint, quotePriceBlock } from '@/lib/quote-pricing-db'
import { priceQuote } from '@/lib/quotes/pricing'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-a'
const cookie = `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}`
const call = (method: 'POST' | 'PUT', body: unknown) => (method === 'POST' ? POST : PUT)(new NextRequest('http://localhost/api/proposals/builder', { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }))
const proposal = (status = 'draft') => ({ customer_name: 'Pat Lee', customer_address: '12 Oak Ln', tax_rate: 0, subtotal: 400, total: 400, tax_amount: 0, status })
const sod2 = { pricebook_item_id: 'sod', name: 'Sod pallet', quantity: 2, unit_price: 200, line_total: 400, unit: 'pallet' }
const lockOrg = { id: O, settings: { quotePricing: { lockPrices: true, repBandPercent: 5, repTypedLines: false } } }
const seed = (over: { lock: boolean; role?: string; proposals?: Array<Record<string, unknown>>; lines?: Array<Record<string, unknown>> }) => ({
  orgs: [over.lock ? lockOrg : { id: O, settings: {} }],
  users: [{ id: 'u1', org_id: O, role: over.role ?? 'sales_rep', is_super_admin: over.role === 'admin', active: true }, { id: 'own1', org_id: O, role: 'admin', is_super_admin: true, active: true }],
  proposals: over.proposals ?? [],
  proposal_line_items: over.lines ?? [],
  pricebook_items: [{ id: 'sod', org_id: O, name: 'Sod pallet', unit_price: 200, is_taxable: true, quantity_breaks: [{ minQty: 10, price: 195 }], small_order: { belowQty: 5, price: 75, label: 'Small order charge' } }],
  proposal_price_changes: [],
  notifications: [],
  quote_links: [],
})
const auto = (db: ReturnType<typeof createFakeDb>) => db.tables.proposal_line_items.find((l) => l.auto_kind === 'small_order')

describe('pure: the charge with this quote\'s own amount', () => {
  it('an edit changes what is charged; an edit equal to the price book is no edit; zero waives it', () => {
    const items = new Map([['sod', { small_order: { belowQty: 5, price: 75, label: 'Small order charge' }, is_taxable: true }]])
    const lines = [{ pricebook_item_id: 'sod', quantity: 2 }]
    expect(smallOrderCharges(lines, items)[0]).toMatchObject({ price: 75, listPrice: 75, reason: null })
    expect(smallOrderCharges(lines, items, { sod: { price: 120, reason: 'builder deal' } })[0]).toMatchObject({ price: 120, listPrice: 75, reason: 'builder deal' })
    expect(smallOrderCharges(lines, items, { sod: { price: 75, reason: 'x' } })[0]).toMatchObject({ price: 75, reason: null })
    expect(smallOrderCharges(lines, items, { sod: { price: 0, reason: 'waived' } })[0]).toMatchObject({ price: 0 })
  })
  it('an edit as typed or stored: money of zero or more, bad values are no edit', () => {
    expect(readSmallOrderOverride({ price: '12.5', reason: ' why ' })).toEqual({ price: 12.5, reason: 'why' })
    for (const bad of [{ price: -1 }, { price: 'abc' }, null, [], { reason: 'x' }]) expect(readSmallOrderOverride(bad)).toBeNull()
  })
  it('the customer\'s price (approval) uses the frozen edit, and the fingerprint moves with it', () => {
    const rules = readFrozenSmallOrderRules({ sod: { rule: { belowQty: 5, price: 75, label: 'Small order charge' }, taxable: true, override: { price: 40, reason: 'r' } } })
    expect(overridesOf(rules)).toEqual({ sod: { price: 40, reason: 'r' } })
    const lines = [{ id: 'a', pricebook_item_id: 'sod', name: 'Sod', quantity: 2, unit: 'pallet', unit_price: 200, line_total: 400, taxable: true }]
    const p = priceQuote({ lines, selectedOptionalIds: [], tax: { kind: 'legacy', percent: 0 }, smallOrderRules: rules })
    expect(p.totalCents).toBe(44000)
    expect(p.autoLines[0]).toMatchObject({ cents: 4000 })
    const plain = priceQuote({ lines, selectedOptionalIds: [], tax: { kind: 'legacy', percent: 0 }, smallOrderRules: { sod: { ...rules.sod, override: undefined } } })
    expect(plain.totalCents).toBe(47500)
  })
  const settings = readQuotePricing({ quotePricing: { lockPrices: true, repBandPercent: 5, repTypedLines: false } })
  const edit = (price: number, reason: string | null = null) => ({ itemId: 'sod', name: 'Small order charge', listPrice: 75, price, reason })
  const sod = { pricebook_item_id: 'sod', name: 'Sod', quantity: 2, unit: 'pallet', unit_price: 200, line_total: 400, list_price: 200 }
  it('lock: up needs a reason but no owner; down needs a reason AND an owner (even inside the band); untouched is clean', () => {
    const a = (e: ReturnType<typeof edit>[], free = false) => assessQuote({ lines: [sod], settings, free, chargeEdits: e })
    expect(a([]).exceedsRepLimit).toBe(false)
    const up = a([edit(100, 'far site')])
    expect(up).toMatchObject({ exceedsRepLimit: false, refusal: null })
    expect(up.changes[0]).toMatchObject({ listCents: 7500, priceCents: 10000 })
    expect(a([edit(100)]).refusal).toMatch(/Say why/)
    const down = a([edit(70, 'repeat customer')]) // 5 of 475 is inside the 5% band
    expect(down).toMatchObject({ beyondBand: true, exceedsRepLimit: true, needsApproval: true, refusal: null })
    expect(a([edit(70)]).refusal).toMatch(/Say why/)
    expect(a([edit(70, 'x')], true)).toMatchObject({ exceedsRepLimit: true, needsApproval: false }) // an owner is not held
  })
  it('a saved edit is judged with NO charge line on the quote (the customer can tick an option that owes it)', () => {
    expect(assessQuote({ lines: [], settings, free: false, chargeEdits: [edit(0, 'waived')] })).toMatchObject({ exceedsRepLimit: true, needsApproval: true })
  })
  it('chargeEditsOf reads the frozen rules; the fingerprint moves with an edit and is unchanged without one', () => {
    const rules = { sod: { rule: { belowQty: 5, price: 75, label: 'Small order charge' }, taxable: true, override: { price: 40, reason: 'r' } }, wood: { rule: { belowQty: 3, price: 20, label: 'Small order charge' }, taxable: null } }
    expect(chargeEditsOf(rules)).toEqual([{ itemId: 'sod', name: 'Small order charge', listPrice: 75, price: 40, reason: 'r' }])
    const prop = { discount_amount: 0, discount_percent: 0, tax_amount: 0, tax_rate: 0, tax_lines: null }
    const line = [{ name: 'Sod', quantity: 2, unit: 'pallet', unit_price: 200, line_total: 400 }]
    const none = priceFingerprint(prop, line)
    expect(priceFingerprint(prop, line, [])).toBe(none)
    expect(priceFingerprint(prop, line, [edit(40)])).not.toBe(none)
    expect(priceFingerprint(prop, line, [edit(40)])).not.toBe(priceFingerprint(prop, line, [edit(30)]))
  })
})

describe('the builder save: the amount is frozen on the quote', () => {
  it('lock OFF: edit up, edit down and waive are saved as typed, with no reason, and are what the quote totals', async () => {
    for (const price of [120, 40, 0]) {
      const db = createFakeDb(seed({ lock: false }))
      mockDb.current = db.client
      const res = await call('POST', { proposal: proposal(), lineItems: [sod2], smallOrderEdits: { sod: { price } } })
      expect(res.status).toBe(200)
      expect(auto(db)).toMatchObject({ unit_price: price, line_total: price })
      expect(auto(db)).not.toHaveProperty('list_price') // ARX / no lock: the lock columns are never named
      expect(db.tables.proposals[0].small_order_rules).toMatchObject({ sod: { rule: { price: 75 }, override: { price } } })
      expect(db.tables.proposals[0]).toMatchObject({ subtotal: 400 + price }) // the charge counts in the sale (and so in commission)
    }
  })
  it('lock OFF, nothing edited: byte-for-byte the price book charge (no override stored)', async () => {
    const db = createFakeDb(seed({ lock: false }))
    mockDb.current = db.client
    await call('POST', { proposal: proposal(), lineItems: [sod2] })
    expect(auto(db)).toMatchObject({ unit_price: 75 })
    expect((db.tables.proposals[0].small_order_rules as Record<string, Record<string, unknown>>).sod.override).toBeUndefined()
  })
  it('an edit equal to the price book\'s amount is no edit', async () => {
    const db = createFakeDb(seed({ lock: false }))
    mockDb.current = db.client
    await call('POST', { proposal: proposal(), lineItems: [sod2], smallOrderEdits: { sod: { price: 75, reason: 'x' } } })
    expect((db.tables.proposals[0].small_order_rules as Record<string, Record<string, unknown>>).sod.override).toBeUndefined()
  })
  it('lock ON: a changed charge without a reason is refused, nothing stored', async () => {
    for (const price of [100, 50]) {
      const db = createFakeDb(seed({ lock: true }))
      mockDb.current = db.client
      const res = await call('POST', { proposal: proposal(), lineItems: [sod2], smallOrderEdits: { sod: { price } } })
      expect(res.status).toBe(400)
      expect((await res.json()).code).toBe('price_reason_needed')
      expect(db.tables.proposals).toHaveLength(0)
    }
  })
  it('lock ON, a rep edits UP with a reason: saved, no approval, the price book amount and reason are on the line', async () => {
    const db = createFakeDb(seed({ lock: true }))
    mockDb.current = db.client
    const res = await call('POST', { proposal: proposal('sent'), lineItems: [sod2], smallOrderEdits: { sod: { price: 100, reason: 'far site' } } })
    expect(res.status).toBe(200)
    expect(auto(db)).toMatchObject({ unit_price: 100, list_price: 75, price_reason: 'far site' })
    expect((await res.json()).priceApproval).toMatchObject({ state: null })
  })
  it('lock ON, a rep edits DOWN with a reason: it saves but needs an owner and is NOT sent; the change is logged', async () => {
    const db = createFakeDb(seed({ lock: true }))
    mockDb.current = db.client
    const res = await call('POST', { proposal: proposal('sent'), lineItems: [sod2], smallOrderEdits: { sod: { price: 50, reason: 'repeat builder' } } })
    expect(res.status).toBe(200)
    expect((await res.json()).priceApproval).toMatchObject({ state: 'needed' })
    expect(db.tables.proposals[0]).toMatchObject({ price_approval: 'needed', status: 'draft' })
    expect(auto(db)).toMatchObject({ unit_price: 50, list_price: 75 })
    expect(db.tables.proposal_price_changes.some((c) => c.kind === 'override' && c.line_name === 'Small order charge')).toBe(true)
  })
  it('lock ON, an owner edits down with a reason: approved by their own pricing', async () => {
    const db = createFakeDb(seed({ lock: true, role: 'admin' }))
    mockDb.current = db.client
    const res = await call('POST', { proposal: proposal(), lineItems: [sod2], smallOrderEdits: { sod: { price: 0, reason: 'goodwill' } } })
    expect((await res.json()).priceApproval).toMatchObject({ state: 'approved' })
    expect(auto(db)).toMatchObject({ unit_price: 0 })
  })
  it('the browser cannot hand in a price book amount or a charge line of its own', async () => {
    const db = createFakeDb(seed({ lock: true }))
    mockDb.current = db.client
    const res = await call('POST', { proposal: proposal(), lineItems: [sod2, { name: 'Small order charge', quantity: 1, unit: 'each', unit_price: 1, line_total: 1, auto_kind: 'small_order', list_price: 1 }] })
    expect(res.status).toBe(200)
    expect(db.tables.proposal_line_items.filter((l) => l.auto_kind === 'small_order')).toHaveLength(1)
    expect(auto(db)).toMatchObject({ unit_price: 75 })
  })
  const stored = (over: Record<string, unknown> = {}): { proposals: Array<Record<string, unknown>>; lines: Array<Record<string, unknown>> } => ({
    proposals: [{ id: 'p9', org_id: O, status: 'draft', sent_at: null, created_by: 'u1', discount_amount: 0, discount_percent: 0, small_order_rules: { sod: { rule: { belowQty: 5, price: 75, label: 'Small order charge' }, taxable: true, override: { price: 100, reason: 'far site' } } }, ...over }],
    lines: [{ org_id: O, proposal_id: 'p9', name: 'Sod pallet', quantity: 2, unit: 'pallet', unit_price: 200, line_total: 400, pricebook_item_id: 'sod', list_price: 200, sort_order: 0 }, { org_id: O, proposal_id: 'p9', name: 'Small order charge', quantity: 1, unit: 'each', unit_price: 100, line_total: 100, auto_kind: 'small_order', list_price: 75, price_reason: 'far site', sort_order: 1 }],
  })
  it('re-sending after an edit does not revert it (a save with no edits keeps the stored amount); reset goes back to the price book', async () => {
    const db = createFakeDb(seed({ lock: true, ...stored() }))
    mockDb.current = db.client
    const res = await call('PUT', { proposal_id: 'p9', proposal: proposal('sent'), lineItems: [sod2] })
    expect(res.status).toBe(200)
    expect(auto(db)).toMatchObject({ unit_price: 100, list_price: 75, price_reason: 'far site' })
    expect(db.tables.proposals[0]).toMatchObject({ status: 'draft', sent_at: null }) // saving never sends
    expect(db.tables.proposals[0].small_order_rules).toMatchObject({ sod: { override: { price: 100 } } })
    const db2 = createFakeDb(seed({ lock: true, ...stored() }))
    mockDb.current = db2.client
    await call('PUT', { proposal_id: 'p9', proposal: proposal('sent'), lineItems: [sod2], smallOrderEdits: { sod: null } })
    expect(auto(db2)).toMatchObject({ unit_price: 75 })
    expect((db2.tables.proposals[0].small_order_rules as Record<string, Record<string, unknown>>).sod.override).toBeUndefined()
  })
  it('re-sending a quote whose charge was cut: still needs the owner (the gate reads the stored amount), not sent', async () => {
    const cut = stored({ small_order_rules: { sod: { rule: { belowQty: 5, price: 75, label: 'Small order charge' }, taxable: true, override: { price: 50, reason: 'deal' } } } })
    cut.lines[1] = { ...cut.lines[1], unit_price: 50, line_total: 50, price_reason: 'deal' }
    const db = createFakeDb(seed({ lock: true, ...cut }))
    mockDb.current = db.client
    const res = await call('PUT', { proposal_id: 'p9', proposal: proposal('sent'), lineItems: [sod2] })
    expect((await res.json()).priceApproval).toMatchObject({ state: 'needed' })
    expect(db.tables.proposals[0].status).toBe('draft')
  })
})

describe('the gate and the approval', () => {
  const cutQuote = () => seed({ lock: true, proposals: [{ id: 'p9', org_id: O, status: 'draft', created_by: 'u1', discount_amount: 0, discount_percent: 0, proposal_number: 'P-9', small_order_rules: { sod: { rule: { belowQty: 5, price: 75, label: 'Small order charge' }, taxable: true, override: { price: 50, reason: 'deal' } } } }], lines: [{ org_id: O, proposal_id: 'p9', name: 'Sod pallet', quantity: 2, unit: 'pallet', unit_price: 200, line_total: 400, pricebook_item_id: 'sod', list_price: 200, sort_order: 0 }, { org_id: O, proposal_id: 'p9', name: 'Small order charge', quantity: 1, unit: 'each', unit_price: 50, line_total: 50, auto_kind: 'small_order', list_price: 75, price_reason: 'deal', sort_order: 1 }] })
  it('the send gate recomputes from the stored charge: cut below the price book = blocked until an owner approves THIS content', async () => {
    const db = createFakeDb(cutQuote())
    expect(await quotePriceBlock(db.client as never, O, 'p9')).toMatchObject({ status: 409 })
  })
  it('a charge saved while the lock was off is still caught once the lock is on (judged from the frozen rules, by item)', async () => {
    const q = cutQuote()
    delete (q.proposal_line_items[1] as Record<string, unknown>).list_price
    delete (q.proposal_line_items[1] as Record<string, unknown>).price_reason
    const db = createFakeDb(q)
    expect(await quotePriceBlock(db.client as never, O, 'p9')).toMatchObject({ status: 409 })
  })
  it('only an owner or someone with price-book edit approves (a rep is refused, through the existing path); the approved content is what is sent', async () => {
    const db = createFakeDb(cutQuote())
    const rep = { id: 'u1', org_id: O, role: 'sales_rep', is_super_admin: false }
    expect(await approvePrice(db.client as never, O, 'p9', rep as never, 'whatever')).toMatchObject({ ok: false, status: 403 })
    expect(await quotePriceBlock(db.client as never, O, 'p9')).toMatchObject({ status: 409 })
  })
})

describe('H1: an edit stored apart from the lines is still gated', () => {
  const rules = { sod: { rule: { belowQty: 5, price: 75, label: 'Small order charge' }, taxable: true, override: { price: 0, reason: 'waived' } } }
  const quote = (lines: Array<Record<string, unknown>>) => seed({ lock: true, proposals: [{ id: 'p9', org_id: O, status: 'draft', created_by: 'u1', discount_amount: 0, discount_percent: 0, proposal_number: 'P-9', small_order_rules: rules }], lines })
  it('saved data with an edit but NO charge line (an unticked option) is blocked by the gate', async () => {
    const db = createFakeDb(quote([{ org_id: O, proposal_id: 'p9', name: 'Sod pallet', quantity: 2, unit: 'pallet', unit_price: 200, line_total: 400, pricebook_item_id: 'sod', list_price: 200, is_optional: true, optional_default_on: false, sort_order: 0 }]))
    expect(await quotePriceBlock(db.client as never, O, 'p9')).toMatchObject({ status: 409 })
  })
  it('the save cannot create that state: an edit for a charge that is not owed (unticked option, enough quantity, an item that is not on the save) is dropped', async () => {
    for (const lines of [[{ ...sod2, is_optional: true, optional_default_on: false }], [{ ...sod2, quantity: 6, line_total: 1200 }]]) {
      const db = createFakeDb(seed({ lock: true }))
      mockDb.current = db.client
      const res = await call('POST', { proposal: proposal(), lineItems: lines, smallOrderEdits: { sod: { price: 0, reason: 'x' }, ghost: { price: 0, reason: 'x' } } })
      expect(res.status).toBe(200)
      expect(auto(db)).toBeUndefined()
      const r = (db.tables.proposals[0].small_order_rules ?? {}) as Record<string, Record<string, unknown>>
      expect(r.sod?.override).toBeUndefined()
      expect(r.ghost).toBeUndefined()
      expect((await res.json()).priceApproval).toMatchObject({ state: null })
    }
  })
  it('an edit on an already-approved quote voids the approval (the approved fingerprint no longer matches)', async () => {
    const db = createFakeDb(seed({ lock: true, role: 'admin' }))
    mockDb.current = db.client
    const first = await call('POST', { proposal: proposal(), lineItems: [sod2], smallOrderEdits: { sod: { price: 60, reason: 'a' } } })
    expect((await first.json()).priceApproval).toMatchObject({ state: 'approved' })
    const id = String(db.tables.proposals[0].id)
    const approvedFp = db.tables.proposals[0].price_approved_fingerprint
    await call('PUT', { proposal_id: id, proposal: proposal(), lineItems: [sod2], smallOrderEdits: { sod: { price: 30, reason: 'b' } } })
    expect(db.tables.proposals[0].price_approved_fingerprint).not.toBe(approvedFp)
  })
})

describe('the invoice side: a lot\'s automatic charge', () => {
  const catalog = [{ id: 'sod', name: 'Sod pallet', unit: 'each', unitPriceCents: 20000, taxable: true, options: [], breaks: [], smallOrder: { belowQty: 5, priceCents: 7500, label: 'Small order charge' } }]
  const base = () => ({
    production_jobs: [{ id: 'j1', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: 'PO' }],
    properties: [{ id: 'p1', org_id: O, customer_id: 'c1', community: 'Oak' }],
    users: [{ id: 'u1', org_id: O, full_name: 'Dana' }],
    lot_work_lines: [] as Array<Record<string, unknown>>,
  })
  const noFn = { rpc: { lot_small_order_sync_v2: () => { throw Object.assign(new Error('function does not exist'), { code: '42883' }) } } }
  const add = (c: never, qty: number) => addLotWorkLine(c, O, 'u1', 'j1', { itemId: 'sod', optionKey: null, qty, lineDate: '2026-12-01', priceCents: null, reason: null }, false)
  const live = (db: ReturnType<typeof createFakeDb>) => db.tables.lot_work_lines.filter((l) => !l.removed_at)
  beforeEach(() => { mockCatalog.mockReset().mockResolvedValue(catalog) })

  it('staff with money access change the charge with a reason; a person without it is refused; quantity and date still cannot be changed by hand', async () => {
    const db = createFakeDb(base(), noFn)
    const c = db.client as never
    await add(c, 2)
    const a = live(db).find((l) => l.auto_kind)!
    expect(await updateLotWorkLine(c, O, 'u1', 'j1', a.id as string, { priceCents: 5000, reason: 'builder rate' }, false)).toMatchObject({ ok: false, status: 403 })
    expect(await updateLotWorkLine(c, O, 'u1', 'j1', a.id as string, { priceCents: 5000 }, true)).toMatchObject({ ok: false, status: 400 }) // a reason is needed
    expect(await updateLotWorkLine(c, O, 'u1', 'j1', a.id as string, { priceCents: 5000, reason: 'builder rate' }, true)).toEqual({ ok: true })
    expect(db.tables.lot_work_lines.find((l) => l.id === a.id)).toMatchObject({ unit_price_cents: 5000, list_price_cents: 7500, price_reason: 'builder rate' })
    expect(await updateLotWorkLine(c, O, 'u1', 'j1', a.id as string, { qty: 3 }, true)).toMatchObject({ ok: false, status: 409 })
  })
  it('more work on the lot re-syncs the charge WITHOUT putting the price book amount back over the edit; moving it back to the price book needs no reason', async () => {
    const db = createFakeDb(base(), noFn)
    const c = db.client as never
    await add(c, 2)
    const a = live(db).find((l) => l.auto_kind)!
    await updateLotWorkLine(c, O, 'u1', 'j1', a.id as string, { priceCents: 5000, reason: 'builder rate' }, true)
    await add(c, 1) // total 3, still small: the charge is re-synced
    expect(live(db).find((l) => l.auto_kind)).toMatchObject({ unit_price_cents: 5000, list_price_cents: 7500 })
    expect(await updateLotWorkLine(c, O, 'u1', 'j1', a.id as string, { priceCents: 7500 }, true)).toEqual({ ok: true })
    expect(live(db).find((l) => l.auto_kind)).toMatchObject({ unit_price_cents: 7500, price_reason: null })
  })
})
