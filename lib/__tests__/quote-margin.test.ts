/** @jest-environment node */
import { readFileSync } from 'fs'
import { join } from 'path'

import { addressKey, fetchDrivingMiles, drivingMilesCached, __clearDriveDistanceMemory, FAILED_RETRY_MS } from '@/lib/drive-distance'
import { settingsForBrowser } from '@/lib/org-settings-browser'
import { isUuid } from '@/lib/uuid'
import { mergeSettingsAt } from '@/lib/org-settings'
import { unitsForArea } from '@/lib/price-list'
import { stripPricebookCosts } from '@/lib/pricebook-costs'
import {
  computeQuoteMargin,
  DEFAULT_QUOTE_MARGIN_SETTINGS,
  formatMarginBp,
  itemUnitCostCents,
  linesCostCents,
  parseQuoteMarginPatch,
  quoteSectionDials,
  NO_COST_CAPTION,
  readQuoteMarginSettings,
  tripChargeDue,
} from '@/lib/quote-margin'
import { loadBuilderQuoteMargin } from '@/lib/quote-margin-server'
import { parseSpec } from '@/lib/reporting/report-spec'
import { runReport, ReportAccessError, type ReportContext } from '@/lib/reporting/run'
import { DATASETS } from '@/lib/reporting/catalog'
import { templateByKey, specTouchesFinancials } from '@/lib/reporting/templates'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

// The calculator's worked examples (precision-calc REPORT.md section 2), exactly, in cents.
describe('margin math (integer cents, the calculator worked examples)', () => {
  it('Horton Express package: cost $101.20, sale $375 -> profit $273.80, 73.0%, goal price ceil(cost / 0.7)', () => {
    const m = computeQuoteMargin({ saleCents: 37500, costCents: 4550 + 3370 + 1000 + 1200, targetPercent: 30 })
    expect(m.costCents).toBe(10120)
    expect(m.profitCents).toBe(27380)
    expect(m.marginBp).toBe(7301)
    expect(formatMarginBp(m.marginBp)).toBe('73.0%')
    expect(m.targetPriceCents).toBe(Math.ceil((10120 * 10000) / 7000)) // 14458
    expect(m.targetPriceCents).toBe(14458)
    expect(m.status).toBe('target_met')
    expect(m.breakEvenShortCents).toBe(0)
  })

  it('New builder package: cost $132.61, sale $469 -> profit $336.39, 71.7%', () => {
    const m = computeQuoteMargin({ saleCents: 46900, costCents: 7280 + 4381 + 1600, targetPercent: 30 })
    expect(m.costCents).toBe(13261)
    expect(m.profitCents).toBe(33639)
    expect(formatMarginBp(m.marginBp)).toBe('71.7%')
  })

  it('site work: wages $624 against $2,450 billed -> $1,826 profit, 74.5%; nothing billed -> charge $624.00 more to break even', () => {
    const wages = 1 * 8 * 3400 + 2 * 8 * 2200
    expect(wages).toBe(62400)
    const billed = computeQuoteMargin({ saleCents: 65000 + 40000 + 50000 + 35000 + 50000 + 5000, costCents: wages, targetPercent: 30 })
    expect(billed.saleCents).toBe(245000)
    expect(billed.profitCents).toBe(182600)
    expect(formatMarginBp(billed.marginBp)).toBe('74.5%')
    const none = computeQuoteMargin({ saleCents: 0, costCents: wages, targetPercent: 30 })
    expect(none.status).toBe('below_cost')
    expect(none.breakEvenShortCents).toBe(62400)
    expect(none.marginBp).toBeNull()
  })

  it('below the goal but above cost says how much more reaches the goal', () => {
    const m = computeQuoteMargin({ saleCents: 13000, costCents: 10120, targetPercent: 30 })
    expect(m.status).toBe('below_target')
    expect(m.targetShortCents).toBe(14458 - 13000)
  })

  it('empty quote is empty, never "below cost"', () => {
    expect(computeQuoteMargin({ saleCents: 0, costCents: 0, targetPercent: 30 }).status).toBe('empty')
  })

  it('section dials use each section’s own line amount and the existing cost; a zero quantity and overhead stay out', () => {
    const items = new Map<string, { id: string; cost_price: number; adder_category: string }>([
      ['p', { id: 'p', cost_price: 40, adder_category: 'Plants' }],
      ['s', { id: 's', cost_price: 25, adder_category: 'Sod' }],
    ])
    const lines = [
      { pricebook_item_id: 'p', quantity: 1, line_total: 100, unit: 'each' },
      { pricebook_item_id: 's', quantity: 2, line_total: 80, unit: 'pallet' },
      { pricebook_item_id: 's', quantity: 0, line_total: 999, unit: 'pallet' },
    ]
    const dials = quoteSectionDials(lines, items, 30)
    expect(dials.map((d) => d.label)).toEqual(['Plants', 'Sod'])
    // Plants: $100 sale, $40 cost → 60.0%. The needle sits at 60% of the arc; the 30% goal is a mark, not the end.
    expect(dials[0]).toMatchObject({ caption: '60.0%', share: 0.6, status: 'target_met' })
    expect(computeQuoteMargin({ saleCents: 10000, costCents: 4000, targetPercent: 30 }).marginBp).toBe(6000)
    // Sod: $80 sale, $25 × 2 cost. The $999 zero-quantity line is not in it.
    expect(dials[1].caption).toBe(formatMarginBp(computeQuoteMargin({ saleCents: 8000, costCents: 5000, targetPercent: 30 }).marginBp))
    expect(quoteSectionDials([{ pricebook_item_id: 'p', quantity: 1 }], items, 30)).toEqual([])
  })

  it('blank cost is not zero: a section with only uncosted lines has no margin; a mixed one is marked', () => {
    const items = new Map<string, { id: string; cost_price?: number | null; adder_category: string }>([
      ['p', { id: 'p', cost_price: 40, adder_category: 'Plants' }],
      ['pad', { id: 'pad', cost_price: null, adder_category: 'Site work' }],
    ])
    const lines = [
      { pricebook_item_id: 'pad', quantity: 1, line_total: 650 },
      { pricebook_item_id: 'p', quantity: 1, line_total: 100 },
      { quantity: 1, line_total: 50, category: 'Plants' },
    ]
    const [site, plants] = quoteSectionDials(lines, items, 30)
    // Site work: $650 sale, no cost anywhere. Never "100.0%" and never a full needle.
    expect(site).toMatchObject({ label: 'Site work', caption: NO_COST_CAPTION, share: null, uncosted: 1, cost: 'none' })
    // Plants: one costed line, one typed line without cost. The margin shows, marked as missing some cost.
    expect(plants).toMatchObject({ label: 'Plants', uncosted: 1, cost: 'some_missing' })
    expect(plants.caption).toBe('73.3%')
    expect(plants.share).toBeCloseTo(0.733, 3)
    // Fully costed stays 'all'.
    expect(quoteSectionDials([{ pricebook_item_id: 'p', quantity: 1, line_total: 100 }], items, 30)[0]).toMatchObject({ cost: 'all', uncosted: 0 })
  })

  it('a percent line’s dial uses the quote’s own line cents, not a second percent rule', () => {
    const lines = [
      { pricebook_item_id: 'p', quantity: 1, line_total: 200, unit: 'each', category: 'Plants' },
      { quantity: 1, line_total: 0, unit_price: 10, unit: 'percent', price_type: 'percentage' as const, category: 'Fees' },
    ]
    const dials = quoteSectionDials(lines, new Map([['p', { id: 'p', cost_price: 50 }]]), 30)
    expect(dials.find((d) => d.label === 'Plants')?.caption).toBe('75.0%')
    expect(dials.find((d) => d.label === 'Fees')?.caption).toBe('100.0%')
  })

  it('sod: 11 pallets x $210 = $2,310 revenue, $1,375 material', () => {
    expect(unitsForArea(5000, 475)).toBe(11)
    const m = computeQuoteMargin({ saleCents: 11 * 21000, costCents: 11 * 12500, targetPercent: 30 })
    expect(m.saleCents).toBe(231000)
    expect(m.costCents).toBe(137500)
  })
})

describe('line cost from the price book', () => {
  const items = new Map([
    ['pkg', { id: 'pkg', components: [{ itemId: 'p3', qty: 5 }, { itemId: 'p1', qty: 10 }, { itemId: 'inc', qty: 1 }, { itemId: 'ps', qty: 3 }] }],
    ['p3', { id: 'p3', cost_price: 9.1 }],
    ['p1', { id: 'p1', cost_price: '3.37' }],
    ['inc', { id: 'inc', cost_price: 10 }],
    ['ps', { id: 'ps', material_cost: 4, labor_cost: null }],
    ['blank', { id: 'blank', cost_price: 0, material_cost: null, labor_cost: null }],
    ['zero', { id: 'zero', cost_price: 0, material_cost: 0 }],
    ['kitgap', { id: 'kitgap', components: [{ itemId: 'p3', qty: 1 }, { itemId: 'blank', qty: 1 }] }],
    ['own', { id: 'own', cost_price: 101.2, components: [{ itemId: 'p3', qty: 99 }] }],
  ])
  it('a kit with no cost of its own costs the sum of its parts', () => {
    expect(itemUnitCostCents(items.get('pkg')!, items)).toBe(10120)
  })
  it('an item with its own cost uses it (a kit too)', () => {
    expect(itemUnitCostCents(items.get('own')!, items)).toBe(10120)
  })
  it('blank is not zero: no cost at all is null; an explicit $0 material cost is 0', () => {
    expect(itemUnitCostCents(items.get('blank')!, items)).toBeNull()
    expect(itemUnitCostCents(items.get('zero')!, items)).toBe(0)
    expect(itemUnitCostCents(items.get('kitgap')!, items)).toBeNull()
  })
  it('typed lines and uncosted items are counted, the automatic small-order fee and percent lines are not', () => {
    const r = linesCostCents([
      { pricebook_item_id: 'pkg', quantity: 2 },
      { pricebook_item_id: null, quantity: 1 },
      { pricebook_item_id: 'blank', quantity: 3 },
      { pricebook_item_id: 'x', quantity: 1, auto_kind: 'small_order' },
      { pricebook_item_id: null, quantity: 1, unit: 'percent' },
      { pricebook_item_id: 'p1', quantity: 13 },
    ], items)
    expect(r.costCents).toBe(20240 + 13 * 337)
    expect(r.uncosted).toBe(2)
  })
  it('people without cost access get no cost fields at all (the same strip the builder route uses), so every line is uncosted', () => {
    const stripped = stripPricebookCosts([{ id: 'p3', name: '3-gallon', cost_price: 9.1, material_cost: 9.1, labor_cost: 0, components: [] }], false)
    expect(stripped[0]).not.toHaveProperty('cost_price')
    expect(stripped[0]).not.toHaveProperty('components')
    expect(linesCostCents([{ pricebook_item_id: 'p3', quantity: 1 }], new Map(stripped.map((i) => [i.id as string, i as never]))).uncosted).toBe(1)
  })
})

describe('sod waste before rounding up', () => {
  it('adds the waste to the area, then rounds up to whole pallets', () => {
    expect(unitsForArea(4200, 475)).toBe(9)
    expect(unitsForArea(4200, 475, 10)).toBe(10) // 4,620 sq ft
    expect(unitsForArea(4275, 475, 0)).toBe(9) // exact: 9.0 pallets, no extra pallet from float noise
    expect(unitsForArea(4275, 475, 5)).toBe(10)
    expect(unitsForArea(2000, 475, 0)).toBe(5)
  })
  it('no waste (missing, 0, junk, negative) is the old rule exactly', () => {
    for (const area of [1, 474, 475, 476, 4750, 5000, 12345.67]) {
      const old = Math.max(1, Math.ceil(Number((area / 475).toFixed(6))))
      expect(unitsForArea(area, 475)).toBe(old)
      expect(unitsForArea(area, 475, 0)).toBe(old)
      expect(unitsForArea(area, 475, 'x')).toBe(old)
      expect(unitsForArea(area, 475, -5)).toBe(old)
    }
  })
})

describe('travel rule (owner decision: 70 driving miles or more)', () => {
  it('is due at 70 and above, never below, never on unknown miles', () => {
    expect(tripChargeDue(70, 70)).toBe(true)
    expect(tripChargeDue(74, 70)).toBe(true)
    expect(tripChargeDue(69.9, 70)).toBe(false)
    expect(tripChargeDue(null, 70)).toBe(false)
    expect(tripChargeDue('', 70)).toBe(false)
    expect(tripChargeDue(500, null)).toBe(false)
  })
})

describe('settings', () => {
  const ITEM = '11111111-2222-4333-8444-555555555555'
  it('nothing stored = everything off (ARX and every existing company)', () => {
    expect(readQuoteMarginSettings({})).toEqual(DEFAULT_QUOTE_MARGIN_SETTINGS)
    expect(readQuoteMarginSettings(null)).toEqual(DEFAULT_QUOTE_MARGIN_SETTINGS)
    expect(DEFAULT_QUOTE_MARGIN_SETTINGS).toMatchObject({ panel: false, quickPricing: false, sodWastePercent: null, tripMinMiles: null })
  })
  it('half a travel rule is no rule', () => {
    expect(readQuoteMarginSettings({ quoteMargin: { tripMinMiles: 70 } }).tripMinMiles).toBeNull()
    expect(readQuoteMarginSettings({ quoteMargin: { tripItemId: ITEM } }).tripItemId).toBeNull()
    expect(readQuoteMarginSettings({ quoteMargin: { tripMinMiles: 70, tripItemId: ITEM } })).toMatchObject({ tripMinMiles: 70, tripItemId: ITEM })
  })
  it('patch: validates, clears with null, refuses unknown keys', () => {
    expect(parseQuoteMarginPatch({ quoteMargin: { panel: true, targetPercent: 30, overheadCents: 1500, sodWastePercent: 5, tripMinMiles: 70, tripItemId: ITEM } }))
      .toEqual({ set: { panel: true, targetPercent: 30, overheadCents: 1500, sodWastePercent: 5, tripMinMiles: 70, tripItemId: ITEM }, remove: [] })
    expect(parseQuoteMarginPatch({ quoteMargin: { sodWastePercent: null, tripMinMiles: null, tripItemId: null } })).toEqual({ set: {}, remove: ['sodWastePercent', 'tripMinMiles', 'tripItemId'] })
    expect(parseQuoteMarginPatch({ quoteMargin: { targetPercent: 95 } })).toHaveProperty('error')
    expect(parseQuoteMarginPatch({ quoteMargin: { tripItemId: 'nope' } })).toHaveProperty('error')
    expect(parseQuoteMarginPatch({ quoteMargin: { lockPrices: true } })).toHaveProperty('error')
    expect(parseQuoteMarginPatch({})).toHaveProperty('error')
  })
  it('the generic top-level settings write refuses quoteMargin (one writer, path [quoteMargin])', () => {
    const src = read('lib/org-settings.ts')
    expect(src).toMatch(/'quoteMargin' in set \|\| remove\.includes\('quoteMargin'\)/)
    expect(mergeSettingsAt({ a: 1 }, ['quoteMargin'], { panel: true })).toEqual({ a: 1, quoteMargin: { panel: true } })
  })
})

describe('who sees the margin (builder route payload)', () => {
  const settings = { quoteMargin: { panel: true, targetPercent: 30, overheadCents: 2500 } }
  const admin = { from: () => { throw new Error('no reads without a travel rule') } } as never
  it('people who may see costs get goal and overhead', async () => {
    const r = await loadBuilderQuoteMargin(admin, 'org-1', settings, { costsOk: true, opportunity: null })
    expect(r.quoteMargin).toEqual({ targetPercent: 30, overheadCents: 2500 })
  })
  it('everyone else (sales reps, field roles: no reports:financials) gets null: the browser never holds goal or overhead', async () => {
    const r = await loadBuilderQuoteMargin(admin, 'org-1', settings, { costsOk: false, opportunity: null })
    expect(r.quoteMargin).toBeNull()
  })
  it('switch off = null even for owners (ARX unchanged)', async () => {
    const r = await loadBuilderQuoteMargin(admin, 'org-1', {}, { costsOk: true, opportunity: null })
    expect(r.quoteMargin).toBeNull()
    expect(r.quoteExtras).toEqual({ quickPricing: false, sodWastePercent: null, trip: null, drivingMiles: null, straightLineMiles: null })
  })
  it('the builder route decides costsOk with canSeeFinancials (reports:financials) and passes it through', () => {
    const src = read('app/api/proposals/builder/route.ts')
    expect(src).toMatch(/const costsOk = await canSeeFinancials\(/)
    expect(src).toMatch(/loadBuilderQuoteMargin\(adminClient, profile\.org_id, org\?\.settings, \{ costsOk, opportunity \}\)/)
  })
  it('the panel renders only from that payload, and no customer surface reads it', () => {
    const page = read('app/proposals/builder/page.tsx')
    expect(page).toMatch(/\{quoteMargin && step !== 6 && \(/)
    for (const f of ['components/QuoteApprovalPDF.tsx', 'lib/quotes/pricing.ts', 'lib/quotes/approve.ts', 'lib/proposals/create-proposal.ts']) {
      expect(read(f)).not.toMatch(/quoteMargin|QuoteMarginPanel|computeQuoteMargin/)
    }
    // the stored line never carries the client-only waste number
    expect(page).not.toMatch(/waste_percent: item\.waste_percent/)
  })
})

describe('driving miles (travel fee)', () => {
  beforeEach(() => __clearDriveDistanceMemory())
  const ok = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }))
  it('Routes API first; meters -> miles to 1 decimal', async () => {
    const f = jest.fn(() => ok([{ originIndex: 0, destinationIndex: 0, distanceMeters: 119091, condition: 'ROUTE_EXISTS' }]))
    expect(await fetchDrivingMiles('Office', 'Job', { fetchImpl: f as never, apiKey: 'k' })).toBe(74)
    expect(f).toHaveBeenCalledTimes(1)
    expect((f.mock.calls[0] as unknown as [string])[0]).toContain('routes.googleapis.com')
  })
  it('falls back to the Distance Matrix API when Routes is not enabled (403)', async () => {
    const f = jest.fn()
      .mockImplementationOnce(() => ok({ error: { status: 'PERMISSION_DENIED' } }, 403))
      .mockImplementationOnce(() => ok({ status: 'OK', rows: [{ elements: [{ status: 'OK', distance: { value: 109435 } }] }] }))
    expect(await fetchDrivingMiles('Office', 'Job', { fetchImpl: f as never, apiKey: 'k' })).toBe(68)
  })
  it('no key, no route or an error = null (never a straight-line guess)', async () => {
    expect(await fetchDrivingMiles('Office', 'Job', { apiKey: '' })).toBeNull()
    const noRoute = jest.fn(() => ok([{ condition: 'ROUTE_NOT_FOUND' }]))
    expect(await fetchDrivingMiles('Office', 'Job', { fetchImpl: noRoute as never, apiKey: 'k' })).toBeNull()
    const boom = jest.fn(() => Promise.reject(new Error('net')))
    expect(await fetchDrivingMiles('Office', 'Job', { fetchImpl: boom as never, apiKey: 'k' })).toBeNull()
  })
  it('cached per (company, office, job address): the second open makes no Google call; a new address is a new lookup', async () => {
    const stored: Record<string, unknown>[] = []
    let f: Record<string, unknown> = {}
    const table = {
      select() { return table },
      eq(col: string, v: unknown) { f = { ...f, [col]: v }; return table },
      async maybeSingle() { const hit = stored.find((r) => r.org_id === f.org_id && r.from_key === f.from_key && r.to_key === f.to_key); f = {}; return { data: hit ?? null, error: null } },
      async upsert(row: Record<string, unknown>) { stored.push(row); return { error: null } },
    }
    const admin = { from: () => table } as never
    const g = jest.fn(() => ok([{ distanceMeters: 119091, condition: 'ROUTE_EXISTS' }]))
    expect(await drivingMilesCached(admin, 'org-1', 'Office St', '1 Job Rd', { fetchImpl: g as never, apiKey: 'k' })).toBe(74)
    __clearDriveDistanceMemory()
    expect(await drivingMilesCached(admin, 'org-1', 'office st', ' 1  Job Rd ', { fetchImpl: g as never, apiKey: 'k' })).toBe(74)
    expect(g).toHaveBeenCalledTimes(1)
    expect(stored[0]).toMatchObject({ org_id: 'org-1', from_key: addressKey('Office St'), to_key: addressKey('1 Job Rd'), miles: 74 })
    await drivingMilesCached(admin, 'org-1', 'Office St', '2 Other Rd', { fetchImpl: g as never, apiKey: 'k' })
    expect(g).toHaveBeenCalledTimes(2)
  })
  it('a failed lookup is stored as unknown and not retried for 24 hours (no bill on every open), then retried', async () => {
    const stored: Record<string, unknown>[] = []
    let f: Record<string, unknown> = {}
    const table = {
      select() { return table },
      eq(col: string, v: unknown) { f = { ...f, [col]: v }; return table },
      async maybeSingle() { const hit = stored.find((r) => r.from_key === f.from_key && r.to_key === f.to_key); f = {}; return { data: hit ?? null, error: null } },
      async upsert(row: Record<string, unknown>, o?: { ignoreDuplicates?: boolean }) { const i = stored.findIndex((r) => r.from_key === row.from_key && r.to_key === row.to_key); if (i >= 0) { if (!o?.ignoreDuplicates) stored[i] = row } else stored.push(row); return { error: null } },
      update(patch: Record<string, unknown>) {
        const w: Record<string, unknown> = {}
        const u = { eq(c: string, v: unknown) { w[c] = v; return u }, async is(c: string, v: unknown) { for (const r of stored) if (r.from_key === w.from_key && r.to_key === w.to_key && r[c] === v) Object.assign(r, patch); return { error: null } } }
        return u
      },
    }
    const admin = { from: () => table } as never
    const none = jest.fn(() => ok([{ condition: 'ROUTE_NOT_FOUND' }]))
    expect(await drivingMilesCached(admin, 'org-1', 'Office', 'Island', { fetchImpl: none as never, apiKey: 'k' })).toBeNull()
    __clearDriveDistanceMemory()
    expect(await drivingMilesCached(admin, 'org-1', 'Office', 'Island', { fetchImpl: none as never, apiKey: 'k' })).toBeNull()
    expect(none).toHaveBeenCalledTimes(1)
    expect(stored[0]).toMatchObject({ miles: null })
    stored[0].computed_at = new Date(Date.now() - FAILED_RETRY_MS - 1000).toISOString()
    __clearDriveDistanceMemory()
    await drivingMilesCached(admin, 'org-1', 'Office', 'Island', { fetchImpl: none as never, apiKey: 'k' })
    expect(none).toHaveBeenCalledTimes(2)
  })
  it('a failed lookup never overwrites a good cached answer', async () => {
    const src = read('lib/drive-distance.ts')
    const fail = src.slice(src.indexOf('} else {', src.indexOf('if (miles !== null) {')))
    expect(fail).toMatch(/\.update\(\{ computed_at: now \}\)[^\n]*\.is\('miles', null\)/)
    expect(fail).toMatch(/ignoreDuplicates: true/)
  })
  it('one budget for the whole lookup: a hanging Routes call is cut off and nothing else is tried after it', async () => {
    const hang = jest.fn((_u: string, i: RequestInit) => new Promise<Response>((_, rej) => { i.signal?.addEventListener('abort', () => rej(new Error('aborted'))) }))
    const t0 = Date.now()
    expect(await fetchDrivingMiles('Office', 'Job', { fetchImpl: hang as never, apiKey: 'k', budgetMs: 50 })).toBeNull()
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(hang).toHaveBeenCalledTimes(1)
  })
})

describe('Profit by builder report', () => {
  const t = templateByKey('profit-by-builder')!
  const ctx = (over: Partial<ReportContext> = {}): ReportContext => ({ orgId: 'org-1', userId: 'u1', scope: 'all', finance: true, canExport: true, scopedUserIds: null, ...over })
  function fakeAdmin(rows: Record<string, unknown>[]) {
    const calls: string[] = []
    const q: Record<string, any> = {}
    for (const m of ['select', 'eq', 'in', 'gte', 'lte', 'gt', 'neq', 'ilike', 'order']) q[m] = (...a: unknown[]) => { calls.push(`${m}:${a[0]}${a.length > 1 ? '=' + a[1] : ''}`); return q }
    q.range = async (from: number) => ({ data: from === 0 ? rows : [], error: null })
    return { admin: { from: (v: string) => { calls.push(`from:${v}`); return q } } as any, calls }
  }
  const job = (customer: string, sale: number, cost: number) => ({ job_id: `${customer}-${sale}`, customer, sale_amount: sale, cost_total: cost, profit_before_commission: sale - cost, completed_at: '2026-11-01', status: 'collected', sale_date: '2026-10-01' })

  it('is a valid finance-only spec grouped by customer over the existing job profit (rpt_jobs), finished jobs with cost only', () => {
    expect(parseSpec(t.spec).ok).toBe(true)
    expect(t.finance).toBe(true)
    expect(specTouchesFinancials(t.spec)).toBe(true)
    expect(t.spec).toMatchObject({ dataset: 'jobs', groupBy: 'customer', metric: { kind: 'sum', column: 'sale_amount' }, alsoSum: ['cost_total', 'profit_before_commission'], alsoRatio: ['margin'] })
    expect(DATASETS.jobs.columns.find((c) => c.key === 'customer')?.pendingMigration).toBe('202612160130_rpt_jobs_customer')
  })
  it('groups jobs per builder: jobs, revenue, cost, profit, margin; filters and org scope go to the query', async () => {
    const { admin, calls } = fakeAdmin([job('D.R. Horton', 2450, 624), job('D.R. Horton', 375, 101.2), job('Golden', 1260, 625)])
    const res = await runReport(admin, ctx(), t.spec)
    const by = Object.fromEntries(res.rows.map((r) => [r.group as string, r]))
    expect(by['D.R. Horton']).toMatchObject({ value: 2825, sum_cost_total: 725.2, sum_profit_before_commission: 2099.8, rows: 2, ratio_margin: 74.33 })
    expect(by['Golden']).toMatchObject({ value: 1260, rows: 1, ratio_margin: 50.4 })
    expect(calls).toEqual(expect.arrayContaining(['from:rpt_jobs', 'eq:org_id=org-1', 'gte:completed_at=2000-01-01', 'neq:status=cancelled', 'gt:cost_total=0']))
  })
  it('refused without reports:financials', async () => {
    const { admin } = fakeAdmin([])
    await expect(runReport(admin, ctx({ finance: false }), t.spec)).rejects.toBeInstanceOf(ReportAccessError)
  })
  it('the view migration only appends the customer column to the live definition', () => {
    const sql = read('supabase/migrations/202612160130_rpt_jobs_customer.sql')
    expect(sql).toMatch(/cu\.name AS customer\n   FROM production_jobs j/)
    expect(sql).toMatch(/WITH \(security_invoker = true\)/)
    expect(sql).toMatch(/LEFT JOIN customers cu ON cu\.id = j\.customer_id AND cu\.org_id = j\.org_id/)
  })
})

describe('settings sent to browsers never carry the owner-only margin setting', () => {
  const settings = { profile: { id: 'lawn_landscape' }, quoteMargin: { targetPercent: 30, overheadCents: 2500 }, salesTax: { enabled: true } }
  it('settingsForBrowser drops quoteMargin and keeps the rest', () => {
    expect(settingsForBrowser(settings)).toEqual({ profile: { id: 'lawn_landscape' }, salesTax: { enabled: true } })
    expect(settingsForBrowser(null)).toEqual({})
  })
  it('the canvass app (canvassers), the Settings page (sales / regional managers) and the pricing page use it', () => {
    expect(read('app/api/canvass/data/route.ts')).toMatch(/orgSettings: settingsForBrowser\(org\?\.settings\)/)
    const s = read('app/api/admin/settings/route.ts')
    expect(s).toMatch(/settings: settingsForBrowser\(org\?\.settings\)/)
    expect(s).toMatch(/org: org \? \{ \.\.\.org, settings: settingsForBrowser\(org\.settings\) \}/)
    expect(read('app/api/admin/pricing/route.ts')).toMatch(/orgSettings: settingsForBrowser\(org\?\.settings\)/)
  })
  it('no API route returns org.settings whole any more', () => {
    const { execFileSync } = require('child_process') as typeof import('child_process')
    let hits = ''
    // git grep exits 1 when nothing matches (the pass case)
    try { hits = execFileSync('git', ['grep', '-nE', '(orgSettings|settings): org\\??\\.settings( \\|\\| \\{\\})?,', '--', 'app/api'], { cwd: process.cwd(), encoding: 'utf8' }).trim() } catch { hits = '' }
    expect(hits).toBe('')
  })
})

describe('one uuid check', () => {
  it('lib/uuid.ts answers for every former copy', () => {
    expect(isUuid('11111111-2222-4333-8444-555555555555')).toBe(true)
    expect(isUuid('nope')).toBe(false)
    for (const f of ['lib/purchase-orders.ts', 'lib/payroll-pay-week.ts', 'lib/ai/job-context.ts', 'lib/time-tracking.ts', 'lib/hourly-billing.ts', 'lib/quote-margin.ts', 'lib/invoice-document.ts']) {
      expect(read(f)).toMatch(/from '@\/lib\/uuid'/)
      expect(read(f)).not.toMatch(/isUuid\w* = \(v: unknown\)/)
    }
  })
})
