jest.mock('@/lib/pdf/job-material-order', () => ({
  renderJobMaterialOrderPDF: () => ({ pdf: Buffer.from('%PDF-test'), truncated: false }),
}))

import { readFileSync } from 'fs'
import { join } from 'path'

import { addOnKeptBothNotes, addOnTrade, buildAddOnOrderItems, isPhysicalAddOn, isSoldAdder } from '@/lib/materials-order-addons'
import { DEFAULT_ORG_TRADES } from '@/lib/org-trades'
import { resolveMaterialsCoverageOverrides } from '@/lib/materials-coverage-overrides'
import { buildMaterialsOrderList } from '@/lib/materials-order-list'
import { COMPUTED_ORDER_LINES } from '@/lib/materials-order-lines'
import { saveAddOnReplaces } from '@/lib/pricebook-default-vendor'
import { applyMaterialOrderOverrides } from '@/lib/materials-order-overrides'
import { buildCompanyMaterialOrder, formatAddOns } from '@/lib/job-run-sheet'
import { canonicalLines, describeOrderChanges, lineHasOwnSupplier, resolveSourcing, snapshotLines, supplierCardState, type OrderLine, type SupplierRecord } from '@/lib/material-sourcing'
import { buildSupplierOrderPreview, buildSupplierOrdersView, contextLoadError, materialsStateForContext, PRICEBOOK_UNAVAILABLE_MESSAGE, setOrderLineSupplier, sha256, type SupplierOrderContext } from '@/lib/supplier-orders'
import { saveDefaultVendor } from '@/lib/pricebook-default-vendor'
import type { JobMaterialOrderOverrideRow } from '@/lib/materials-order-overrides'

// Job 26-0052 (Jordan Miller) as sold: price book ids shortened.
const SOLD = [
  { id: 'li-shingles', name: 'Asphalt Shingles Installation', quantity: 36.03, unit: 'square', is_adder: false, pricebook_item_id: null, category: 'Roofing' },
  { id: 'li-osb', name: '4 x 8 OSB', quantity: 85, unit: 'each', is_adder: true, pricebook_item_id: 'pb-osb', category: 'addons' },
  { id: 'li-rafter', name: '2 x 8 Rafter', quantity: 145, unit: 'lf', is_adder: true, pricebook_item_id: 'pb-rafter', category: 'addons' },
  { id: 'li-slats', name: '1" X 6", 12\' Slats', quantity: 14, unit: 'each', is_adder: true, pricebook_item_id: 'pb-slats', category: 'addons' },
  { id: 'li-premier', name: 'Premier Pricing', quantity: 2, unit: 'each', is_adder: true, pricebook_item_id: 'pb-premier', category: 'addons' },
  { id: 'li-boots', name: 'Upgraded 25 Year Pipe Boots', quantity: 4, unit: 'each', is_adder: true, pricebook_item_id: 'pb-boots', category: 'addons' },
  { id: 'li-gutters', name: 'Seamless Gutters', quantity: 30, unit: 'lf', is_adder: true, pricebook_item_id: 'pb-gutters', category: 'addons' },
  { id: 'li-labor', name: 'General Labor', quantity: 20, unit: 'each', is_adder: true, pricebook_item_id: 'pb-labor', category: 'addons', is_labor: true },
  { id: 'li-pct', name: 'Steep fee', quantity: 10, unit: 'percent', is_adder: true, pricebook_item_id: 'pb-pct', category: 'addons' },
]

describe('sold add-ons become order lines', () => {
  it('one line per physical add-on with the proposal quantity and unit, keyed by price book item', () => {
    const items = buildAddOnOrderItems(SOLD)
    expect(items.map((i) => [i.key, i.label, i.qty])).toEqual([
      ['addon:pb-osb', '4 x 8 OSB', '85 ea'],
      ['addon:pb-rafter', '2 x 8 Rafter', '145 LF'],
      ['addon:pb-slats', '1" X 6", 12\' Slats', '14 ea'],
      ['addon:pb-boots', 'Upgraded 25 Year Pipe Boots', '4 ea'],
      ['addon:pb-gutters', 'Seamless Gutters', '30 LF'],
    ])
    expect(items.every((i) => i.addOn?.category === 'addons')).toBe(true)
  })

  it('waits under "Confirm before ordering" until its price book item or the job says where it comes from', () => {
    const items = buildAddOnOrderItems([
      { ...SOLD[1] },
      { ...SOLD[2], default_vendor_id: 'v-lowes' },
      { ...SOLD[6], default_material_source: 'installer' },
      { ...SOLD[3], default_material_source: 'bogus' },
    ])
    expect(items.map((i) => [i.key, i.status, i.addOn?.defaultVendorId ?? null, i.addOn?.defaultSource ?? null])).toEqual([
      ['addon:pb-osb', 'confirm', null, null],
      ['addon:pb-rafter', 'ready', 'v-lowes', null],
      ['addon:pb-gutters', 'ready', null, 'installer'],
      ['addon:pb-slats', 'confirm', null, null],
    ])
    const row = (patch: Partial<JobMaterialOrderOverrideRow>): JobMaterialOrderOverrideRow => ({
      id: 'o', job_id: 'j', item_key: 'addon:pb-osb', qty_text: null, excluded: false, note: null, updated_by: null, updated_at: '', ...patch,
    })
    expect(applyMaterialOrderOverrides(items, [row({ vendor_id: 'v-lowes' })])[0].status).toBe('ready')
    expect(applyMaterialOrderOverrides(items, [row({ material_source: 'stock' })])[0].status).toBe('ready')
    expect(applyMaterialOrderOverrides(items, [row({ qty_text: '90 ea' })])[0].status).toBe('confirm')
  })

  const MAPPED = { ...resolveMaterialsCoverageOverrides({ settings: { materialsOrder: { 'replaces:pb-boots': 'pipe_boots', 'replaces:pb-foreign': 'drip_edge', 'replaces:pb-osb': 'not_a_line' } } }) }
  const roofInput = (cov = MAPPED) => ({ totalSquaresWithWaste: 30, linear: { ridges_lf: 40, hips_lf: 10, valleys_lf: 20, eaves_lf: 100, rakes_lf: 50, flashing_lf: 5, step_flashing_lf: 10, wall_flashing_lf: 0 }, penetrationCount: 4, lowSlopeAreaSqft: 200, coverageOverrides: cov })
  const ovRow = (item_key: string, patch: Partial<JobMaterialOrderOverrideRow> = {}): JobMaterialOrderOverrideRow => ({
    id: item_key, job_id: 'j', item_key, qty_text: null, excluded: false, note: null, updated_by: null, updated_at: '', ...patch,
  })

  it('a MAPPED add-on replaces only its computed line: left off, marked; an unknown key in settings is dropped', () => {
    expect(MAPPED.addOnReplaces).toEqual({ 'pb-boots': 'pipe_boots', 'pb-foreign': 'drip_edge' })
    const list = buildCompanyMaterialOrder(true, roofInput(), [], SOLD)
    const boots = list.find((i) => i.key === 'pipe_boots')!
    expect([boots.isExcluded, boots.qty, boots.replacedBy]).toEqual([true, null, 'Upgraded 25 Year Pipe Boots'])
    expect(list.filter((i) => i.replacedBy).map((i) => i.key)).toEqual(['pipe_boots'])
    expect(list.find((i) => i.key === 'addon:pb-boots')!.isExcluded).toBe(false)
    // Another company's item id (no sold line has it) changes nothing: drip_edge stays.
    expect(list.find((i) => i.key === 'drip_edge')!.isExcluded).toBe(false)
  })

  it('UNMAPPED partial-scope add-ons never remove a computed line; they only raise the staff warning', () => {
    const names: Array<[string, string]> = [
      ['Field shingles - garage roof', 'field_shingles'],
      ['Ice and Water Shield (chimney)', 'ice_water_valleys'],
      ['Lead pipe boot', 'pipe_boots'],
      ['Drip edge on garage only', 'drip_edge'],
      ['Ridge vent end plugs', 'ridge_vent'],
      ['Starter strip on rakes', 'starter'],
      ['Synthetic underlayment repair at chimney', 'underlayment'],
      ['Roofing nails, hand nail', 'coil_nails'],
    ]
    const sold = names.map(([name], i) => ({ id: `p${i}`, name, quantity: 1, unit: 'each', is_adder: true, pricebook_item_id: `pb-probe-${i}`, category: 'addons' }))
    const before = buildCompanyMaterialOrder(true, roofInput(), [], [])
    const list = buildCompanyMaterialOrder(true, roofInput(), [], sold)
    for (const item of before) {
      const now = list.find((i) => i.key === item.key)!
      expect([item.key, now.isExcluded, now.qty, now.replacedBy ?? null]).toEqual([item.key, item.isExcluded, item.qty, null])
    }
    const notes = addOnKeptBothNotes(list, MAPPED.addOnReplaces)
    for (const [, key] of names) {
      if (key === 'ice_water_valleys') expect(notes.has('ice_water_low_slope') || notes.has('ice_water_valleys')).toBe(true)
      else expect(notes.get(key)).toMatch(/^Ordered as well as the add-on /)
    }
  })

  it('excluding the mapped add-on brings the computed line back', () => {
    const list = buildCompanyMaterialOrder(true, roofInput(), [ovRow('addon:pb-boots', { excluded: true })], SOLD)
    const boots = list.find((i) => i.key === 'pipe_boots')!
    expect([boots.isExcluded, boots.replacedBy ?? null]).toEqual([false, null])
  })

  it('an explicit override on the computed line wins ("Use this instead" stores one); the kept line gets a staff note', () => {
    const kept = buildCompanyMaterialOrder(true, roofInput(), [ovRow('pipe_boots')], SOLD)
    expect(kept.find((i) => i.key === 'pipe_boots')!.isExcluded).toBe(false)
    expect(addOnKeptBothNotes(kept, MAPPED.addOnReplaces).get('pipe_boots')).toMatch(/^Ordered as well as the add-on Upgraded 25 Year Pipe Boots/)
    const off = buildCompanyMaterialOrder(true, roofInput(), [ovRow('pipe_boots', { excluded: true })], SOLD)
    expect([off.find((i) => i.key === 'pipe_boots')!.isExcluded, off.find((i) => i.key === 'pipe_boots')!.replacedBy ?? null]).toEqual([true, null])
    const card = readFileSync(join(process.cwd(), 'components/ops/MaterialsOrderCard.tsx'), 'utf8')
    expect(card).toContain('Replaced by add-on: {item.replacedBy}')
    expect(card).toMatch(/onClick=\{\(\) => void saveOnce\(\{ excluded: false \}\)\}[\s\S]{0,400}Use this instead/)
    expect(card).toContain('This changes an order already sent to {sentTo}.')
  })

  it('no mapping: nothing changes (even when the names match word for word)', () => {
    const none = resolveMaterialsCoverageOverrides(null)
    const withAddOns = buildCompanyMaterialOrder(true, roofInput(none), [], SOLD)
    const roofOnly = buildCompanyMaterialOrder(true, roofInput(none), [], [])
    expect(withAddOns.filter((i) => !i.key.startsWith('addon:'))).toEqual(roofOnly)
  })

  it('the computed line list the editor offers equals what the builder emits', () => {
    const all = buildMaterialsOrderList({ totalSquaresWithWaste: 30, linear: { ridges_lf: 40, hips_lf: 10, valleys_lf: 20, eaves_lf: 100, rakes_lf: 50, flashing_lf: 5, step_flashing_lf: 10, wall_flashing_lf: 0, drip_edge_lf: 150 }, penetrationCount: 4, lowSlopeAreaSqft: 200 })
    expect(all.map((i) => [i.key, i.label]).sort()).toEqual(COMPUTED_ORDER_LINES.map((l) => [l.key, l.label]).sort())
  })

  it('labor, percent and pricing-tier adders are skipped by the same rule the crew sheet uses', () => {
    expect(isPhysicalAddOn(SOLD[7])).toBe(false) // General Labor (is_labor)
    expect(isSoldAdder(SOLD[7])).toBe(true) // still a sold adder: the crew sheet keeps its name to stop a contract echo
    expect(isSoldAdder(SOLD[4])).toBe(false) // Premier Pricing
    expect(isSoldAdder(SOLD[8])).toBe(false) // percent
    expect(isSoldAdder(SOLD[0])).toBe(false) // not an adder
    // The crew run sheet's ADD-ONS SOLD text is unchanged in content (crew info).
    expect(formatAddOns(SOLD, [])).toBe(
      ['4 x 8 OSB — 85 ea', '2 x 8 Rafter — 145 LF', '1" X 6", 12\' Slats — 14 ea', 'Upgraded 25 Year Pipe Boots — 4 ea', 'Seamless Gutters — 30 LF'].join('\n')
    )
  })

  it('a hand-typed line, or a second line from the same item, is keyed by its proposal line id', () => {
    const items = buildAddOnOrderItems([
      { id: 'l1', name: 'OSB', quantity: 10, unit: 'each', is_adder: true, pricebook_item_id: 'pb-osb' },
      { id: 'l2', name: 'OSB (garage)', quantity: 5, unit: 'each', is_adder: true, pricebook_item_id: 'pb-osb' },
      { id: 'l3', name: 'Custom cricket', quantity: 1, unit: 'each', is_adder: true, pricebook_item_id: null },
    ])
    expect(items.map((i) => i.key)).toEqual(['addon:pb-osb', 'addon:l2', 'addon:l3'])
  })

  it('trade: the price book category when it is a company trade, else the job trade (never guessed from the name)', () => {
    expect(addOnTrade({ category: 'addons' }, DEFAULT_ORG_TRADES, 'roofing')).toBe('roofing')
    expect(addOnTrade({ category: 'Siding' }, DEFAULT_ORG_TRADES, 'roofing')).toBe('siding')
    expect(addOnTrade({ category: null }, DEFAULT_ORG_TRADES, 'siding')).toBe('siding')
    // "Gutter apron" is a roof part; "Seamless Gutters" in the addons category stays on the job trade (its usual source routes it).
    const items = buildAddOnOrderItems([{ id: 'a', name: 'Gutter apron', quantity: 10, unit: 'each', is_adder: true, pricebook_item_id: 'pb-apron', category: 'addons' }])
    expect(addOnTrade(items[0].addOn!, DEFAULT_ORG_TRADES, 'roofing')).toBe('roofing')
  })

  it('go through the same ops edits as the roof lines (qty, note, exclude); none for a company not priced by the roof', () => {
    const ov = (item_key: string, patch: Partial<JobMaterialOrderOverrideRow>): JobMaterialOrderOverrideRow => ({
      id: item_key, job_id: 'j', item_key, qty_text: null, excluded: false, note: null, updated_by: null, updated_at: '', ...patch,
    })
    const list = buildCompanyMaterialOrder(true, { totalSquaresWithWaste: 30, linear: null }, [
      ov('addon:pb-osb', { qty_text: '90 ea', note: 'T&G' }),
      ov('addon:pb-gutters', { excluded: true }),
    ], SOLD)
    const osb = list.find((i) => i.key === 'addon:pb-osb')!
    expect([osb.qty, osb.note, osb.isEdited]).toEqual(['90 ea', 'T&G', true])
    expect(list.find((i) => i.key === 'addon:pb-gutters')!.isExcluded).toBe(true)
    expect(list.find((i) => i.key === 'field_shingles')).toBeTruthy()
    expect(buildCompanyMaterialOrder(false, { totalSquaresWithWaste: 30, linear: null }, [], SOLD)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Suppliers: per-line pick, item default, two POs, sent-PO hash
// ---------------------------------------------------------------------------

const supplier = (over: Partial<SupplierRecord> = {}): SupplierRecord => ({
  id: 'v-abc', name: 'ABC Supply', orderEmail: null, ccEmails: [], accountNumber: null, defaultBranch: null,
  defaultDeliveryNotes: null, defaultForTrades: ['roofing', 'gutters'], active: true, connectionType: 'email', ...over,
})
const ABC = supplier()
const LOWES = supplier({ id: 'v-lowes', name: 'Lowes', defaultForTrades: [] })
const roof = (key: string): OrderLine => ({ key, trade: 'roofing', label: key, qty: '3', detail: null, note: null, status: 'ready', excluded: false })
const addOn = (key: string, over: Partial<OrderLine> = {}): OrderLine => ({ ...roof(`addon:${key}`), label: key, ...over })
const ROOF = [roof('field_shingles'), roof('starter'), roof('pipe_boots')]

function ctx(lines: OrderLine[], over: Partial<SupplierOrderContext> = {}): SupplierOrderContext {
  return {
    orgId: 'org', jobId: 'job', jobNumber: '26-0052', jobStatus: 'materials', primaryTrade: 'roofing', address: '1 Main St',
    scheduledDate: null, orgName: 'ARX', fromAddress: 'ARX <info@example.test>', orgPhone: null,
    baseSheet: { sections: [], product: 'IKO Dynasty - Summit Grey', accessories: 'Ridge vent black', isEmpty: false } as any,
    displayByKey: new Map(), lines, suppliers: [ABC, LOWES], trades: [], tradeOverrides: [], orgSourceDefaults: {}, orders: [], sends: [],
    lastSentSourcing: null, ...over,
  }
}
const sourcing = (lines: OrderLine[], over: Partial<Parameters<typeof resolveSourcing>[0]> = {}) =>
  resolveSourcing({ lines, suppliers: [ABC, LOWES], trades: [], tradeOverrides: [], orgSourceDefaults: null, hash: sha256, ...over })

describe('which supplier an add-on line goes to', () => {
  it('a per-line pick splits the job into two POs (ABC roof lines, Lowes lumber)', () => {
    const lines = [...ROOF, addOn('pb-osb', { vendorOverrideId: 'v-lowes' }), addOn('pb-rafter', { vendorOverrideId: 'v-lowes' }), addOn('pb-boots')]
    const s = sourcing(lines)
    expect(s.supplierGroups.map((g) => [g.supplier.name, g.lines.map((l) => l.key)])).toEqual([
      ['ABC Supply', ['field_shingles', 'starter', 'pipe_boots', 'addon:pb-boots']],
      ['Lowes', ['addon:pb-osb', 'addon:pb-rafter']],
    ])
    expect(s.unassigned).toEqual([])
    const view = buildSupplierOrdersView(ctx(lines))
    expect(view.cards.map((c) => c.supplierName)).toEqual(['ABC Supply', 'Lowes'])
  })

  it('the price book item default applies when the job made no pick; a line pick beats it; it beats the job/trade pick', () => {
    const s = sourcing([...ROOF, addOn('pb-osb', { defaultVendorId: 'v-lowes' }), addOn('pb-slats', { defaultVendorId: 'v-lowes', vendorOverrideId: 'v-abc' })], {
      tradeOverrides: [{ trade: 'roofing', source: 'installer', vendorId: null }],
    })
    const by = new Map(s.lines.map((l) => [l.key, l]))
    expect([by.get('addon:pb-osb')!.source, by.get('addon:pb-osb')!.vendorId]).toEqual(['supplier', 'v-lowes'])
    expect(by.get('addon:pb-slats')!.vendorId).toBe('v-abc')
    expect(by.get('field_shingles')!.source).toBe('installer') // the trade pick still decides the roof lines
    expect(lineHasOwnSupplier(by.get('addon:pb-osb')!)).toBe(true)
    expect(lineHasOwnSupplier(by.get('field_shingles')!)).toBe(false)
  })

  it('an item default source (installer / customer / stock) keeps the line off every PO; the job\'s own pick still wins', () => {
    const s = sourcing([...ROOF, addOn('pb-gutters', { trade: 'gutters', defaultSource: 'installer' }), addOn('pb-fan', { defaultSource: 'customer', vendorOverrideId: 'v-lowes' })], {
      trades: [{ trade: 'gutters', installer: { subId: 'sub-g', name: 'Gutter Co', suppliesMaterials: false }, scheduled: false }],
    })
    const by = new Map(s.lines.map((l) => [l.key, l]))
    expect([by.get('addon:pb-gutters')!.source, by.get('addon:pb-gutters')!.pinned]).toEqual(['installer', true])
    expect(s.nonPo.map((g) => [g.source, g.trade, g.installerName])).toEqual([['installer', 'gutters', 'Gutter Co']])
    expect([by.get('addon:pb-fan')!.source, by.get('addon:pb-fan')!.vendorId]).toEqual(['supplier', 'v-lowes'])
    expect(s.supplierGroups.flatMap((g) => g.lines.map((l) => l.key))).not.toContain('addon:pb-gutters')
  })

  it('an item default that is no longer an active supplier is ignored (the trade supplier is used, nothing blocks)', () => {
    const s = resolveSourcing({ lines: [addOn('pb-osb', { defaultVendorId: 'v-gone' }), addOn('pb-rafter', { defaultVendorId: 'v-lowes' })], suppliers: [ABC, { ...LOWES, active: false }], trades: [], tradeOverrides: [], orgSourceDefaults: null })
    expect(s.lines.map((l) => [l.key, l.vendorId, l.problem])).toEqual([
      ['addon:pb-osb', 'v-abc', null],
      ['addon:pb-rafter', 'v-abc', null],
    ])
  })

  it('a card whose lines are pinned by their item default is not offered as a one-tap trade switch', () => {
    const view = buildSupplierOrdersView(ctx([addOn('pb-osb', { defaultVendorId: 'v-lowes' })], { suppliers: [ABC, LOWES, supplier({ id: 'v-qxo', name: 'QXO', defaultForTrades: [] })] }))
    expect(view.cards.find((c) => c.supplierName === 'Lowes')!.supplierPick).toBeNull()
  })
})

describe('the supplier sheet', () => {
  const lines = [...ROOF, addOn('pb-osb', { vendorOverrideId: 'v-lowes' })]
  const req = (vendorId: string) => ({ vendorId, requested: 'order' as const, deliveryDate: '2026-12-15', deliveryAddress: '1 Main St', note: null, manual: true })
  const actor = { id: 'u', name: 'Ops', email: 'ops@example.test' }

  it('each add-on appears only on the PO of its supplier; the job product/accessories text only on the roof PO', () => {
    const abc = buildSupplierOrderPreview(ctx(lines), req('v-abc'), actor)
    const lowes = buildSupplierOrderPreview(ctx(lines), req('v-lowes'), actor)
    if (!abc.ok || !lowes.ok) throw new Error('preview failed')
    expect(abc.preview.lines.map((l) => l.key)).not.toContain('addon:pb-osb')
    expect(lowes.preview.lines.map((l) => l.key)).toEqual(['addon:pb-osb'])
    expect([abc.preview.sheet.product, abc.preview.sheet.accessories]).toEqual(['IKO Dynasty - Summit Grey', 'Ridge vent black'])
    expect([lowes.preview.sheet.product, lowes.preview.sheet.accessories]).toEqual([null, null])
    // The accessories text is the job's typed text, never the add-on list: an order line is not printed twice.
    expect(abc.preview.sheet.accessories).not.toContain('OSB')
  })

  it('a supplier with no order email: the card says so, but its PDF renders and "I sent it myself" is not blocked', () => {
    const view = buildSupplierOrdersView(ctx(lines))
    expect(view.cards.find((c) => c.supplierName === 'Lowes')!.blockers.join(' ')).toMatch(/no order email/)
    const manual = buildSupplierOrderPreview(ctx(lines), req('v-lowes'), actor)
    if (!manual.ok) throw new Error('preview failed')
    expect(manual.preview.pdf).not.toBeNull()
    expect(manual.preview.blockers).toEqual([])
  })
})

describe('a PO sent before add-ons were order lines (26-0052-A)', () => {
  const sentOrder = (hash: string) => ({
    id: 'o1', vendorId: 'v-abc', poLetter: 'A', poNumber: '26-0052-A', revision: 0, status: 'sent' as const, lastLinesHash: hash, lastContentHash: null,
    lastLines: [], lastDeliveryDate: null, lastDeliveryAddress: null, lastSentAt: '2026-12-09T15:24:57Z', lastSentTo: 'sent by hand', receivedAt: null,
  })
  const sentHash = sha256(canonicalLines(ROOF))
  const abcState = (lines: OrderLine[]) => {
    const g = sourcing(lines).supplierGroups.find((x) => x.supplier.id === 'v-abc') ?? null
    return supplierCardState(g, sentOrder(sentHash))
  }

  it('stays Sent when the add-ons go to another supplier', () => {
    expect(abcState([...ROOF, addOn('pb-osb', { vendorOverrideId: 'v-lowes' }), addOn('pb-rafter', { defaultVendorId: 'v-lowes' })])).toBe('sent')
  })
  it('stays Sent when the add-ons start excluded (the data fix for jobs sent before the deploy)', () => {
    expect(abcState([...ROOF, addOn('pb-osb', { excluded: true }), addOn('pb-boots', { excluded: true })])).toBe('sent')
  })
  it('setting the item\'s usual supplier, or confirming the same supplier on the job, keeps a PO that carried the add-on Sent', () => {
    const sentWith = [...ROOF, addOn('pb-boots', { status: 'confirm' })]
    const order = sentOrder(sha256(canonicalLines(sentWith)))
    const state = (lines: OrderLine[]) => supplierCardState(sourcing(lines).supplierGroups.find((x) => x.supplier.id === 'v-abc') ?? null, order)
    expect(state([...ROOF, addOn('pb-boots', { status: 'ready', defaultVendorId: 'v-abc' })])).toBe('sent')
    expect(state([...ROOF, addOn('pb-boots', { status: 'ready', vendorOverrideId: 'v-abc', sourceOverride: 'supplier' })])).toBe('sent')
    expect(state([...ROOF, addOn('pb-boots', { status: 'ready', trade: 'gutters' })])).toBe('sent') // trade is settings too
    expect(state([...ROOF, addOn('pb-boots', { status: 'ready', qty: '6' })])).toBe('changed') // what is asked for still counts
    expect(describeOrderChanges({ previous: snapshotLines(sentWith), current: [...ROOF, addOn('pb-boots', { status: 'ready' })] })).toEqual([])
  })

  it('computed lines keep their exact hash entry (no PO already sent changes)', () => {
    expect(canonicalLines([roof('starter')])).toBe(JSON.stringify([['starter', 'roofing', 'starter', '3', null, 'ready']]))
    expect(describeOrderChanges({ previous: snapshotLines([roof('starter')]), current: [{ ...roof('starter'), status: 'confirm' }] })).toEqual(['Updated: starter'])
  })

  it('shows Changed when an add-on with no pick falls to ABC (why the data fix exists)', () => {
    expect(abcState([...ROOF, addOn('pb-boots')])).toBe('changed')
  })
  it('the data fix keys match the order line keys', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/data-fixes/2026-12-09_addon_lines_off_sent_orders.sql'), 'utf8')
    // Only orders sent before the deploy; the key numbering skips what the code skips (labor, pricing tiers, blank names).
    expect(sql).toContain('so.last_sent_at < p_sent_before')
    expect(sql).toContain("li.name !~* '\\ypricing\\y'")
    expect(sql).toContain('pb.is_labor IS NOT TRUE')
    expect(sql).toContain('ORDER BY li.sort_order, li.id')
    expect(sql).toContain("'addon:' || CASE WHEN a.pricebook_item_id IS NOT NULL AND a.rn = 1 THEN a.pricebook_item_id::text ELSE a.line_id::text END")
    expect(sql).toMatch(/ON CONFLICT \(job_id, item_key\) DO NOTHING/)
    expect(sql).toMatch(/o\.excluded = true AND o\.qty_text IS NULL AND o\.note IS NULL AND o\.vendor_id IS NULL AND o\.material_source IS NULL/)
  })
})

// ---------------------------------------------------------------------------
// Database helpers: a tiny recording fake for the supabase query builder
// ---------------------------------------------------------------------------

type Call = { table: string; op: string; args: unknown[] }
function fakeClient(answer: (table: string, ops: Call[]) => { data?: unknown; error?: unknown }) {
  const calls: Call[][] = []
  return {
    calls,
    from(table: string) {
      const ops: Call[] = []
      calls.push(ops)
      const b: any = new Proxy({}, {
        get(_t, prop: string) {
          if (prop === 'then') return (res: (v: unknown) => void) => res(answer(table, ops))
          if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(answer(table, ops))
          return (...args: unknown[]) => { ops.push({ table, op: prop, args }); return b }
        },
      })
      return b
    },
  }
}
const hasOrg = (ops: Call[], org: string) => ops.some((c) => (c.op === 'eq' && c.args[0] === 'org_id' && c.args[1] === org) || (c.op === 'insert' && (c.args[0] as any).org_id === org))

describe('price book editor: "Usually ordered from"', () => {
  it('saves default_vendor_id after checking the vendor is the same company\'s active supplier', async () => {
    const db = fakeClient((table) => (table === 'vendors' ? { data: { id: 'v-lowes', vendor_type: 'supplier', active: true } } : { error: null }))
    expect(await saveDefaultVendor(db as any, 'org-1', 'pb-osb', { default_vendor_id: 'v-lowes', default_material_source: null })).toBeNull()
    const [vendorRead, update] = db.calls
    expect(vendorRead[0].table).toBe('vendors')
    expect(hasOrg(vendorRead, 'org-1')).toBe(true)
    expect(update.find((c) => c.op === 'update')!.args[0]).toEqual({ default_vendor_id: 'v-lowes', default_material_source: null })
    expect(hasOrg(update, 'org-1')).toBe(true)
  })

  it('saves a usual source instead (installer / customer / stock), clearing the supplier; refuses an unknown one', async () => {
    const db = fakeClient(() => ({ error: null }))
    expect(await saveDefaultVendor(db as any, 'org-1', 'pb-gutters', { default_vendor_id: null, default_material_source: 'installer' })).toBeNull()
    expect(db.calls[0].find((c) => c.op === 'update')!.args[0]).toEqual({ default_vendor_id: null, default_material_source: 'installer' })
    const bad = fakeClient(() => ({ error: null }))
    expect(await saveDefaultVendor(bad as any, 'org-1', 'pb', { default_material_source: 'supplier' })).toMatch(/unknown choice/)
    expect(bad.calls).toHaveLength(0)
  })

  it('refuses an inactive supplier', async () => {
    const db = fakeClient((table) => (table === 'vendors' ? { data: { id: 'v-old', vendor_type: 'supplier', active: false } } : { error: null }))
    expect(await saveDefaultVendor(db as any, 'org-1', 'pb', { default_vendor_id: 'v-old' })).toMatch(/not found/)
    expect(db.calls.some((ops) => ops.some((c) => c.op === 'update'))).toBe(false)
  })

  it('refuses another company\'s vendor or a subcontractor (nothing written); sends nothing when the editor did not send it', async () => {
    const other = fakeClient((table) => (table === 'vendors' ? { data: null } : { error: null }))
    expect(await saveDefaultVendor(other as any, 'org-1', 'pb', { default_vendor_id: 'v-foreign' })).toMatch(/not found/)
    expect(other.calls.some((ops) => ops.some((c) => c.op === 'update'))).toBe(false)
    const sub = fakeClient(() => ({ data: { id: 'v-sub', vendor_type: 'sub' } }))
    expect(await saveDefaultVendor(sub as any, 'org-1', 'pb', { default_vendor_id: 'v-sub' })).toMatch(/not found/)
    const none = fakeClient(() => ({ error: null }))
    expect(await saveDefaultVendor(none as any, 'org-1', 'pb', { name: 'x' })).toBeNull()
    expect(none.calls).toHaveLength(0)
  })

  it('before the migration: clearing is silent, picking says it could not be saved yet', async () => {
    const missing = { code: 'PGRST204', message: "Could not find the 'default_vendor_id' column of 'pricebook_items' in the schema cache" }
    const db = fakeClient((table) => (table === 'vendors' ? { data: { id: 'v', vendor_type: 'supplier' } } : { error: missing }))
    expect(await saveDefaultVendor(db as any, 'org-1', 'pb', { default_vendor_id: null })).toBeNull()
    expect(await saveDefaultVendor(db as any, 'org-1', 'pb', { default_vendor_id: 'v' })).toMatch(/database update is pending/)
  })

  it('the editor sends it (roofing only) and loads it back; both routes save it', () => {
    const page = readFileSync(join(process.cwd(), 'app/admin/pricing/PriceBookPanel.tsx'), 'utf8')
    // The route's add / edit live in the one writer (lib/pricebook-item-save.ts), shared with the AI connector.
    const route = readFileSync(join(process.cwd(), 'lib/pricebook-item-save.ts'), 'utf8')
    expect(page).toContain("...(orgProfile.id === 'roofing' ? { default_vendor_id: defaultVendorId || null, default_material_source: defaultVendorId ? null : defaultSource || null } : {})")
    for (const s of ['installer', 'customer', 'stock']) expect(page).toContain(`<option value="s:${s}">`)
    expect(page).toContain('data-testid="default-vendor"')
    const block = page.slice(page.indexOf('data-testid="default-vendor"') - 700, page.indexOf('data-testid="default-vendor"') + 900)
    expect(block).toContain('min-h-[44px]')
    expect(block).toContain('text-base')
    expect(block).not.toMatch(/text-gray-[1-5]00/)
    expect((route.match(/saveDefaultVendor\(admin, orgId/g) ?? []).length).toBe(2)
  })
})

describe('when the Labor flags could not be read: view-only, cancellations still go', () => {
  const sentOrder = {
    id: 'o1', vendorId: 'v-abc', poLetter: 'A', poNumber: '26-0052-A', revision: 0, status: 'sent' as const, lastLinesHash: 'h', lastContentHash: 'c',
    lastLines: [], lastDeliveryDate: null, lastDeliveryAddress: null, lastSentAt: '2026-12-09T15:24:57Z', lastSentTo: 'orders@abc.test', receivedAt: null,
  }
  const actor = { id: 'u', name: 'Ops', email: 'ops@example.test' }
  const down = ctx([...ROOF, addOn('pb-osb')], { pricebookUnavailable: true, orders: [sentOrder], suppliers: [{ ...ABC, orderEmail: 'orders@abc.test' }, LOWES] })

  it('the view loads with the banner; orders, revisions and "I sent it myself" are blocked; a cancellation is not', () => {
    expect(buildSupplierOrdersView(down).blockers[0]).toBe(PRICEBOOK_UNAVAILABLE_MESSAGE)
    const req = { vendorId: 'v-abc', deliveryDate: '2026-12-15', deliveryAddress: '1 Main St', note: null }
    const order = buildSupplierOrderPreview(down, { ...req, requested: 'order' }, actor)
    const manual = buildSupplierOrderPreview(down, { ...req, requested: 'order', manual: true }, actor)
    const cancel = buildSupplierOrderPreview(down, { ...req, requested: 'cancellation' }, actor)
    if (!order.ok || !manual.ok || !cancel.ok) throw new Error('preview failed')
    expect(order.preview.blockers).toContain(PRICEBOOK_UNAVAILABLE_MESSAGE)
    expect(manual.preview.blockers).toContain(PRICEBOOK_UNAVAILABLE_MESSAGE)
    expect(cancel.preview.blockers).not.toContain(PRICEBOOK_UNAVAILABLE_MESSAGE)
  })

  it('a supplier pick refuses (503) and the materials state is the recorded one', async () => {
    const db = fakeClient(() => ({ error: null }))
    expect(await setOrderLineSupplier(db as any, { ctx: down, itemKey: 'addon:pb-osb', source: null, vendorId: 'v-lowes', userId: 'u' })).toMatchObject({ ok: false, status: 503 })
    expect(db.calls).toHaveLength(0)
    expect(materialsStateForContext(down, 'not_ordered')).toEqual(materialsStateForContext({ ...down, orders: [], lines: [] }, 'not_ordered'))
    expect(contextLoadError('not_found', 'x').status).toBe(404)
    expect(contextLoadError('setup_missing', 'pending')).toEqual({ error: 'pending', status: 409 })
  })
})

describe('per-line supplier pick (setOrderLineSupplier)', () => {
  const lines = [...ROOF, addOn('pb-osb')]
  it('saves supplier + source on the line, company-scoped, without touching qty/exclude', async () => {
    const db = fakeClient((_t, ops) => (ops.some((c) => c.op === 'select') ? { data: null, error: null } : { error: null }))
    const r = await setOrderLineSupplier(db as any, { ctx: ctx(lines), itemKey: 'addon:pb-osb', source: null, vendorId: 'v-lowes', userId: 'u' })
    expect(r).toEqual({ ok: true })
    const insert = db.calls[1].find((c) => c.op === 'insert')!.args[0] as Record<string, unknown>
    expect(insert).toMatchObject({ org_id: 'org', job_id: 'job', item_key: 'addon:pb-osb', material_source: 'supplier', vendor_id: 'v-lowes', excluded: false })
    expect(hasOrg(db.calls[0], 'org')).toBe(true)
  })
  it('an existing row is updated with only the source columns', async () => {
    const db = fakeClient((_t, ops) => (ops.some((c) => c.op === 'select') ? { data: { id: 'ov1' }, error: null } : { error: null }))
    await setOrderLineSupplier(db as any, { ctx: ctx(lines), itemKey: 'addon:pb-osb', source: 'stock', vendorId: null, userId: 'u' })
    const update = db.calls[1].find((c) => c.op === 'update')!.args[0] as Record<string, unknown>
    expect(Object.keys(update).sort()).toEqual(['material_source', 'updated_at', 'updated_by', 'vendor_id'])
    expect(update).toMatchObject({ material_source: 'stock', vendor_id: null })
  })
  it('refuses a line not on the job, a roof line (not an add-on), another company\'s supplier, or a cancelled job', async () => {
    const db = fakeClient(() => ({ error: null }))
    expect(await setOrderLineSupplier(db as any, { ctx: ctx(lines), itemKey: 'pipe_boots', source: null, vendorId: 'v-lowes', userId: 'u' })).toMatchObject({ ok: false, status: 400 })
    expect(await setOrderLineSupplier(db as any, { ctx: ctx(lines), itemKey: 'addon:nope', source: null, vendorId: null, userId: 'u' })).toMatchObject({ ok: false, status: 400 })
    expect(await setOrderLineSupplier(db as any, { ctx: ctx(lines), itemKey: 'addon:pb-osb', source: null, vendorId: 'v-foreign', userId: 'u' })).toMatchObject({ ok: false, status: 400 })
    expect(await setOrderLineSupplier(db as any, { ctx: ctx(lines, { jobStatus: 'cancelled' }), itemKey: 'addon:pb-osb', source: null, vendorId: 'v-lowes', userId: 'u' })).toMatchObject({ ok: false, status: 409 })
    expect(db.calls).toHaveLength(0)
  })
})

describe('an add-on with no supplier never blocks the roof order', () => {
  it('is listed as unassigned but is not a job-wide blocker; a roof line with no supplier still is', () => {
    const noSiding = resolveSourcing({ lines: [...ROOF, addOn('pb-trim', { trade: 'siding' })], suppliers: [ABC], trades: [], tradeOverrides: [], orgSourceDefaults: null })
    expect(noSiding.unassigned.map((l) => l.key)).toEqual(['addon:pb-trim'])
    expect(noSiding.blockers).toEqual([])
    const noRoof = resolveSourcing({ lines: [roof('field_shingles')], suppliers: [LOWES], trades: [], tradeOverrides: [], orgSourceDefaults: null })
    expect(noRoof.blockers.join(' ')).toMatch(/no supplier yet/)
  })
})

describe('one request per change, shared by both cards', () => {
  it('calls made while one is in flight share it', async () => {
    const { fetchSupplierOrders } = await import('@/lib/supplier-orders-client')
    let resolve!: (v: unknown) => void
    const fetchMock = jest.fn(() => new Promise((r) => { resolve = r }))
    ;(global as any).fetch = fetchMock
    const a = fetchSupplierOrders('job-1')
    const b = fetchSupplierOrders('job-1')
    resolve({ ok: true, status: 200, json: async () => ({ lines: [] }) })
    const [ra, rb] = await Promise.all([a, b])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(ra).toBe(rb)
    // Once answered, the next change asks again.
    fetchMock.mockImplementation(() => Promise.resolve({ ok: true, status: 200, json: async () => ({}) }) as any)
    await fetchSupplierOrders('job-1')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('a change made while a read is in flight starts a new read (versioned); callers after the change share the new one', async () => {
    const { fetchSupplierOrders, bumpSupplierOrdersVersion } = await import('@/lib/supplier-orders-client')
    const resolvers: Array<(v: unknown) => void> = []
    const fetchMock = jest.fn(() => new Promise((r) => { resolvers.push(r) }))
    ;(global as any).fetch = fetchMock
    const before = fetchSupplierOrders('job-2')
    bumpSupplierOrdersVersion('job-2')
    const after1 = fetchSupplierOrders('job-2')
    const after2 = fetchSupplierOrders('job-2')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(after1).toBe(after2)
    expect(after1).not.toBe(before)
    resolvers.forEach((r) => r({ ok: true, status: 200, json: async () => ({}) }))
    await Promise.all([before, after1])
  })

  it('every dispatched change bumps the version', () => {
    expect(readFileSync(join(process.cwd(), 'lib/materials-order-overrides.ts'), 'utf8')).toMatch(/bumpSupplierOrdersVersion\(jobId\)[^\n]*\n\s*window\.dispatchEvent/)
  })

  it('the card reloads its own overrides on every update (a pick leaves "Confirm" at once)', () => {
    const card = readFileSync(join(process.cwd(), 'components/ops/MaterialsOrderCard.tsx'), 'utf8')
    const handler = card.slice(card.indexOf('const onUpdated'), card.indexOf('window.addEventListener(MATERIAL_ORDER_UPDATED_EVENT'))
    expect(handler).toContain('loadOverrides({ quiet: true })')
    expect(handler).toContain('loadPlan()')
  })

  it('a pick dispatches the update event once and does not fetch on its own', () => {
    const card = readFileSync(join(process.cwd(), 'components/ops/MaterialsOrderCard.tsx'), 'utf8')
    const pick = card.slice(card.indexOf('const pickSupplier'), card.indexOf('const supplierPick'))
    expect(pick).toContain('dispatchMaterialOrderUpdated(jobId)')
    expect(pick).not.toContain('loadPlan()')
    expect(card).toContain('fetchSupplierOrders(jobId)')
    expect(readFileSync(join(process.cwd(), 'components/ops/SupplierOrdersCard.tsx'), 'utf8')).toContain('fetchSupplierOrders(jobId)')
  })
})

describe('"Confirm before ordering" on an add-on is staff-only', () => {
  const actor = { id: 'u', name: 'Ops', email: 'ops@example.test' }
  const lines = [...ROOF, addOn('pb-boots', { status: 'confirm' }), { ...roof('drip_edge'), status: 'confirm' as const }]
  const req = { vendorId: 'v-abc', requested: 'order' as const, deliveryDate: '2026-12-15', deliveryAddress: '1 Main St', note: null, manual: true }

  it('an unsettled add-on prints under Order on the PO PDF, email and recorded lines; a computed confirm line stays Confirm', () => {
    const built = buildSupplierOrderPreview(ctx(lines), req, actor)
    if (!built.ok) throw new Error('preview failed')
    const sheet = built.preview.sheet
    const order = sheet.sections.find((s) => s.title === 'Order')!
    const confirm = sheet.sections.find((s) => s.title === 'Confirm before ordering')!
    expect(order.rows.map((r) => r.key)).toContain('addon:pb-boots')
    expect(order.rows.find((r) => r.key === 'addon:pb-boots')!.status).toBe('ready')
    expect(confirm.rows.map((r) => r.key)).toEqual(['drip_edge'])
    expect(built.preview.lines.find((l) => l.key === 'addon:pb-boots')!.status).toBe('ready')
    expect(built.preview.email.text ?? JSON.stringify(built.preview.email)).not.toMatch(/Confirm before ordering[\s\S]*pb-boots/)
  })

  it('settling it later does not change the preview token (nothing the supplier sees changed)', () => {
    const a = buildSupplierOrderPreview(ctx(lines), req, actor)
    const b = buildSupplierOrderPreview(ctx(lines.map((l) => (l.key === 'addon:pb-boots' ? { ...l, status: 'ready' as const, defaultVendorId: 'v-abc' } : l))), req, actor)
    if (!a.ok || !b.ok) throw new Error('preview failed')
    expect(b.preview.previewToken).toBe(a.preview.previewToken)
  })

  it('the printed order sheet (no PO) maps it too', () => {
    const src = readFileSync(join(process.cwd(), 'lib/job-material-order.ts'), 'utf8')
    expect(src).toContain('.filter((item) => !item.isExcluded).map(supplierFacing)')
  })

  it('the card applies only the newest overrides reply', () => {
    const card = readFileSync(join(process.cwd(), 'components/ops/MaterialsOrderCard.tsx'), 'utf8')
    expect(card).toContain('const seq = ++overridesSeq.current')
    expect(card).toContain('if (seq === overridesSeq.current) setOverrides(')
  })
})

describe('26-0052: the ABC PO sent before the deploy keeps pipe_boots and stays Sent', () => {
  // Its live override rows, plus the rows the data fix inserts (every add-on excluded).
  const row = (item_key: string, patch: Partial<JobMaterialOrderOverrideRow> = {}): JobMaterialOrderOverrideRow => ({
    id: item_key, job_id: 'job-52', item_key, qty_text: null, excluded: false, note: null, updated_by: null, updated_at: '', ...patch,
  })
  const live = [row('pipe_boots', { qty_text: '4', note: '25 Year' }), row('drip_edge', { excluded: true }), row('ice_water_valleys', { excluded: true })]
  const dataFix = ['addon:pb-osb', 'addon:pb-rafter', 'addon:pb-slats', 'addon:pb-boots', 'addon:pb-gutters', 'addon:pb-labor'].map((k) => row(k, { excluded: true }))
  // With the mapping ops will set after ship (pipe boots add-on → Pipe boots).
  const input = { totalSquaresWithWaste: 36.3, linear: { ridges_lf: 190, hips_lf: 0, valleys_lf: 10, eaves_lf: 150, rakes_lf: 60, flashing_lf: 5, step_flashing_lf: 13, wall_flashing_lf: 0 }, penetrationCount: 4, coverageOverrides: resolveMaterialsCoverageOverrides({ settings: { materialsOrder: { 'replaces:pb-boots': 'pipe_boots' } } }) }
  const toLines = (items: ReturnType<typeof buildCompanyMaterialOrder>): OrderLine[] =>
    items.map((i) => ({ key: i.key, trade: 'roofing', label: i.label, qty: i.qty, detail: i.detail, note: i.note, status: i.status, excluded: i.isExcluded }))
  const abcHash = (items: ReturnType<typeof buildCompanyMaterialOrder>) => sourcing(toLines(items)).supplierGroups.find((g) => g.supplier.id === 'v-abc')!.linesHash

  it('with the data fix: pipe_boots (4, "25 Year") stays on ABC, no add-on joins, the hash equals the list without add-ons', () => {
    const before = buildCompanyMaterialOrder(true, input, live, [])
    const after = buildCompanyMaterialOrder(true, input, [...live, ...dataFix], SOLD)
    const abc = sourcing(toLines(after)).supplierGroups.find((g) => g.supplier.id === 'v-abc')!
    const boots = abc.lines.find((l) => l.key === 'pipe_boots')!
    expect([boots.qty, boots.note]).toEqual(['4', '25 Year'])
    expect(abc.lines.some((l) => l.key.startsWith('addon:'))).toBe(false)
    expect(abcHash(after)).toBe(abcHash(before))
    expect(supplierCardState(abc, { id: 'o', vendorId: 'v-abc', poLetter: 'A', poNumber: '26-0052-A', revision: 0, status: 'sent', lastLinesHash: abcHash(before), lastContentHash: null, lastLines: [], lastDeliveryDate: null, lastDeliveryAddress: null, lastSentAt: '2026-12-09T15:24:57Z', lastSentTo: 'sent by hand', receivedAt: null })).toBe('sent')
  })

  it('its pipe_boots row is an explicit override, so even without the data fix the computed line is not replaced', () => {
    const after = buildCompanyMaterialOrder(true, input, live, SOLD)
    expect(after.find((i) => i.key === 'pipe_boots')!.isExcluded).toBe(false)
  })
})

describe('price book editor: "Replaces this order line"', () => {
  it('saves one flat key per item at path [materialsOrder]; clears on None or a Labor item; rejects an unknown line', async () => {
    const calls: unknown[] = []
    const client = { rpc: async (_fn: string, args: unknown) => { calls.push(args); return { error: null } } }
    expect(await saveAddOnReplaces(client as any, 'org-1', 'pb-boots', { replaces_order_line: 'pipe_boots' })).toEqual({ ok: true, warning: null })
    expect(calls[0]).toEqual({ p_org_id: 'org-1', p_path: ['materialsOrder'], p_set: { 'replaces:pb-boots': 'pipe_boots' }, p_remove: [] })
    await saveAddOnReplaces(client as any, 'org-1', 'pb-boots', { replaces_order_line: '' })
    expect(calls[1]).toEqual({ p_org_id: 'org-1', p_path: ['materialsOrder'], p_set: {}, p_remove: ['replaces:pb-boots'] })
    await saveAddOnReplaces(client as any, 'org-1', 'pb-labor', { replaces_order_line: 'pipe_boots', is_labor: true })
    expect(calls[2]).toMatchObject({ p_set: {}, p_remove: ['replaces:pb-labor'] })
    expect(await saveAddOnReplaces(client as any, 'org-1', 'pb', { replaces_order_line: 'shingles_everything' })).toEqual({ ok: false, error: 'That order line does not exist.' })
    expect(calls).toHaveLength(3)
    expect(await saveAddOnReplaces(client as any, 'org-1', 'pb', { name: 'x' })).toEqual({ ok: true, warning: null })
    expect(calls).toHaveLength(3)
  })

  it('the routes reject an unknown line before saving anything; the editor hides the field for Labor items', () => {
    const route = readFileSync(join(process.cwd(), 'lib/pricebook-item-save.ts'), 'utf8')
    expect((route.match(/if \(data\?\.replaces_order_line && !isComputedOrderLineKey\(data\.replaces_order_line\)\) return \{ ok: false, status: 400, error: 'That order line does not exist\.' \}/g) ?? []).length).toBe(2)
    expect((route.match(/saveAddOnReplaces\(admin, orgId/g) ?? []).length).toBe(2)
    const page = readFileSync(join(process.cwd(), 'app/admin/pricing/PriceBookPanel.tsx'), 'utf8')
    const block = page.slice(page.indexOf('data-testid="replaces-order-line"') - 700, page.indexOf('data-testid="replaces-order-line"') + 600)
    expect(block).toContain("orgProfile.id === 'roofing' && !adderForm.is_labor")
    expect(block).toContain('min-h-[44px]')
    expect(block).toContain('<option value="">None</option>')
  })
})

describe('"Use this instead" double tap', () => {
  it('a duplicate insert updates the row instead of failing; the button ignores a second tap while saving', () => {
    const route = readFileSync(join(process.cwd(), 'app/api/jobs/[id]/material-order/route.ts'), 'utf8')
    expect(route).toContain("if (result.error?.code === '23505') {")
    const card = readFileSync(join(process.cwd(), 'components/ops/MaterialsOrderCard.tsx'), 'utf8')
    expect(card).toContain('if (tapBusy.current) return')
  })
})

describe('sent-order hint for a replace', () => {
  it('the view lists every line on a still-sent PO with its supplier', () => {
    const order = { id: 'o1', vendorId: 'v-abc', poLetter: 'A', poNumber: '26-0052-A', revision: 0, status: 'sent' as const, lastLinesHash: 'h', lastContentHash: null,
      lastLines: [{ key: 'pipe_boots', trade: 'roofing', label: 'Pipe boots', qty: '4', note: '25 Year', status: 'manual' as const }],
      lastDeliveryDate: null, lastDeliveryAddress: null, lastSentAt: '2026-12-09T15:24:57Z', lastSentTo: 'sent by hand', receivedAt: null }
    expect(buildSupplierOrdersView(ctx([...ROOF], { orders: [order] })).sentLines).toEqual({ pipe_boots: 'ABC Supply' })
    expect(buildSupplierOrdersView(ctx([...ROOF], { orders: [{ ...order, status: 'cancelled' }] })).sentLines).toEqual({})
  })
})
