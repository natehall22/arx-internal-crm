/** @jest-environment node */
/**
 * Crew-added lot work (2026-12-19, Nathan): a crew phone link adds extra items on its own lot stop from the lot's price list.
 * Counts only, never prices; only its own job; only its own un-billed line from today; office lines untouched; audited.
 */
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
const mockCatalog = jest.fn()
jest.mock('@/lib/one-off-invoice', () => ({ loadCustomerCatalog: (...a: unknown[]) => mockCatalog(...a) }))
jest.mock('@/lib/invoices', () => ({ createInvoiceForJob: jest.fn(), addInvoiceItem: jest.fn(), voidInvoice: jest.fn() }))
const mockProfile = jest.fn(async (..._a: unknown[]) => ({ id: 'lawn_landscape' }))
jest.mock('@/lib/org-profile', () => ({ loadOrgProfile: (...a: unknown[]) => mockProfile(...a) }))
let mockDb: ReturnType<typeof createFakeDb>
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockDb.client }))
const mockCrew = jest.fn()
jest.mock('@/lib/service-plans-access', () => ({ activeCrewDay: (...a: unknown[]) => mockCrew(...a) }))
const mockStops = jest.fn()
jest.mock('@/lib/crew-day-projects', () => ({ loadCrewProjectStops: (...a: unknown[]) => mockStops(...a) }))

import fs from 'fs'
import path from 'path'

import { DELETE, PATCH, POST } from '@/app/api/crew/day/[token]/lot-items/route'
import { crewAddsLotItemsOn, crewMayChangeLine } from '@/lib/lot-work'
import { addLotWorkLine, loadCrewAddItemsOn, loadCrewLotItems, loadLotWork, removeLotWorkLine, updateLotWorkLine } from '@/lib/lot-work-db'
import { lotMoneyAccess } from '@/lib/lot-work-access'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-a'
const TODAY = '2026-12-19'
const CREW = { subId: 's1', label: 'Smith Sod Crew', today: TODAY }
const catalog = [
  { id: 'i-plant', name: 'Holly 3 gal', unit: 'each', unitPriceCents: 4500, taxable: true, options: [], breaks: [], smallOrder: null },
  { id: 'i-sod', name: 'Sod', unit: 'pallet', unitPriceCents: 28000, taxable: false, options: [{ key: 'z', label: 'Zoysia', priceCents: 31000 }], breaks: [{ minQty: 10, priceCents: 26000 }], smallOrder: { belowQty: 2, priceCents: 5000, label: 'Small order' } },
  { id: 'i-mulch', name: 'Mulch', unit: 'yard', unitPriceCents: 6000, taxable: false, options: [], breaks: [], smallOrder: null },
]
const base = (extra: Record<string, unknown[]> = {}) => ({
  orgs: [{ id: O, settings: {} }, { id: 'org-b', settings: {} }],
  production_jobs: [
    { id: 'j1', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: 'PO-1' },
    { id: 'j2', org_id: O, customer_id: 'c1', property_id: 'p1', customer_po: 'PO-2' },
    { id: 'j9', org_id: 'org-b', customer_id: 'c9', property_id: 'p9', customer_po: null },
  ],
  properties: [{ id: 'p1', org_id: O, customer_id: 'c1', community: 'Oak Ridge', lot: '14' }, { id: 'p9', org_id: 'org-b', customer_id: 'c9', community: 'Elm', lot: '1' }],
  customers: [{ id: 'c1', org_id: O }, { id: 'c9', org_id: 'org-b' }],
  users: [{ id: 'u1', org_id: O, full_name: 'Dana Ops' }],
  lot_work_lines: [],
  production_job_changes: [],
  ...extra,
})
const line = (id: string, over: Record<string, unknown> = {}) => ({ id, org_id: O, job_id: 'j1', item_id: 'i-plant', description: 'Holly 3 gal', unit: 'each', qty: 2, unit_price_cents: 4500, list_price_cents: 4500, taxable: true, line_date: TODAY, invoice_id: null, removed_at: null, added_by: null, crew_sub_id: 's1', crew_label: 'Smith Sod Crew', note: null, created_at: '2026-12-19T15:00:00Z', ...over })
const req = (body: unknown) => new Request('http://x/api/crew/day/tok/lot-items', { method: 'POST', body: JSON.stringify(body) })
const params = { params: { token: 'tok' } }

beforeEach(() => {
  mockCatalog.mockReset().mockResolvedValue(catalog)
  mockProfile.mockReset().mockResolvedValue({ id: 'lawn_landscape' })
  mockCrew.mockReset().mockResolvedValue({ orgId: O, subId: 's1', crewName: 'Smith Sod Crew' })
  // This link's own stops: only job j1 (j2 is another crew's, j9 another company's).
  mockStops.mockReset().mockResolvedValue([{ id: 'wo1', jobId: 'j1' }])
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }).setSystemTime(new Date('2026-12-19T17:00:00Z'))
})
afterEach(() => jest.useRealTimers())

describe('pure rules', () => {
  it('the setting: owner choice wins; unset = ON for lawn & landscape only', () => {
    expect(crewAddsLotItemsOn(null, 'lawn_landscape')).toBe(true)
    expect(crewAddsLotItemsOn(null, 'roofing')).toBe(false)
    expect(crewAddsLotItemsOn(undefined, 'exterior_cleaning')).toBe(false)
    expect(crewAddsLotItemsOn(false, 'lawn_landscape')).toBe(false)
    expect(crewAddsLotItemsOn(true, 'roofing')).toBe(true)
  })
  it('a crew changes only its own un-billed, non-automatic line from today', () => {
    const l = { crewSubId: 's1', invoiceId: null, lineDate: TODAY, auto: false }
    expect(crewMayChangeLine(l, CREW)).toBe(true)
    expect(crewMayChangeLine({ ...l, crewSubId: null }, CREW)).toBe(false) // office line
    expect(crewMayChangeLine({ ...l, crewSubId: 's2' }, CREW)).toBe(false) // another crew
    expect(crewMayChangeLine({ ...l, invoiceId: 'inv' }, CREW)).toBe(false) // billed
    expect(crewMayChangeLine({ ...l, lineDate: '2026-12-18' }, CREW)).toBe(false) // yesterday
    expect(crewMayChangeLine({ ...l, auto: true }, CREW)).toBe(false)
  })
  it('the field-role money deny still holds: no money permission = no lot dollars', () => {
    const none = { fullAccess: false, permissionNames: new Set<string>(), denied: new Set<string>() }
    expect(lotMoneyAccess(none as never, false)).toEqual({ mayChangePrice: false, withMoney: false })
  })
})

describe('setting loader', () => {
  it('reads the owner switch, else the profile default, and fails closed', async () => {
    mockDb = createFakeDb(base())
    expect(await loadCrewAddItemsOn(mockDb.client as never, O)).toBe(true)
    mockProfile.mockResolvedValue({ id: 'roofing' })
    expect(await loadCrewAddItemsOn(mockDb.client as never, O)).toBe(false)
    mockDb.tables.orgs[0].settings = { timeTracking: { crewAddItems: true } }
    expect(await loadCrewAddItemsOn(mockDb.client as never, O)).toBe(true)
    mockDb.tables.orgs[0].settings = { timeTracking: { crewAddItems: false } }
    mockProfile.mockResolvedValue({ id: 'lawn_landscape' })
    expect(await loadCrewAddItemsOn(mockDb.client as never, O)).toBe(false)
  })
})

describe('writer with a crew actor', () => {
  it('adds at the list price (server side), dated today, with crew name + note, and audits it without a price', async () => {
    mockDb = createFakeDb(base())
    const r = await addLotWorkLine(mockDb.client as never, O, null, 'j1', { itemId: 'i-plant', optionKey: null, qty: 3, lineDate: '2026-01-01', priceCents: null, reason: null }, true, { ...CREW, note: 'corner lot' })
    expect(r.ok).toBe(true)
    expect(mockDb.tables.lot_work_lines[0]).toMatchObject({ job_id: 'j1', org_id: O, unit_price_cents: 4500, line_date: TODAY, added_by: null, crew_sub_id: 's1', crew_label: 'Smith Sod Crew', note: 'corner lot', price_reason: null })
    const audit = JSON.stringify(mockDb.tables.production_job_changes)
    expect(audit).toContain('Smith Sod Crew')
    expect(audit).toContain('corner lot')
    expect(audit).not.toMatch(/\$|4500|45\.00/)
  })
  it('refuses any price from a crew, even with "may change price" passed', async () => {
    mockDb = createFakeDb(base())
    expect(await addLotWorkLine(mockDb.client as never, O, null, 'j1', { itemId: 'i-plant', optionKey: null, qty: 1, lineDate: null, priceCents: 100, reason: 'x' }, true, { ...CREW, note: null })).toMatchObject({ ok: false, status: 403 })
    expect(mockDb.tables.lot_work_lines).toHaveLength(0)
  })
  it('the office still adds without the crew columns (works before migration 202612190090)', async () => {
    mockDb = createFakeDb(base())
    expect((await addLotWorkLine(mockDb.client as never, O, 'u1', 'j1', { itemId: 'i-plant', optionKey: null, qty: 1, lineDate: null, priceCents: null, reason: null }, false)).ok).toBe(true)
    expect(Object.keys(mockDb.tables.lot_work_lines[0])).not.toContain('crew_sub_id')
  })
  it('changes / removes only its own line from today; never an office, other-crew, yesterday or billed line', async () => {
    mockDb = createFakeDb(base({ lot_work_lines: [line('mine'), line('office', { crew_sub_id: null, crew_label: null, added_by: 'u1' }), line('other', { crew_sub_id: 's2' }), line('old', { line_date: '2026-12-18' }), line('billed', { invoice_id: 'inv1' })] }))
    const c = mockDb.client as never
    expect(await updateLotWorkLine(c, O, null, 'j1', 'mine', { qty: 5 }, false, CREW)).toEqual({ ok: true })
    for (const id of ['office', 'other', 'old']) {
      expect(await updateLotWorkLine(c, O, null, 'j1', id, { qty: 9 }, false, CREW)).toMatchObject({ ok: false, status: 403 })
      expect(await removeLotWorkLine(c, O, 'j1', id, null, CREW)).toMatchObject({ ok: false, status: 403 })
    }
    expect(await updateLotWorkLine(c, O, null, 'j1', 'billed', { qty: 9 }, false, CREW)).toMatchObject({ ok: false, status: 409 })
    expect(await removeLotWorkLine(c, O, 'j1', 'billed', null, CREW)).toMatchObject({ ok: false, status: 409 })
    // a crew never changes a price or a date, even on its own line
    expect(await updateLotWorkLine(c, O, null, 'j1', 'mine', { priceCents: 1 }, true, CREW)).toMatchObject({ ok: false, status: 403 })
    expect(await updateLotWorkLine(c, O, null, 'j1', 'mine', { qty: 1, lineDate: '2026-12-01' }, false, CREW)).toMatchObject({ ok: false, status: 403 })
    expect(await removeLotWorkLine(c, O, 'j1', 'mine', null, CREW)).toEqual({ ok: true })
    const byId = new Map(mockDb.tables.lot_work_lines.map((l) => [l.id, l]))
    expect(byId.get('mine')).toMatchObject({ qty: 5 })
    expect(byId.get('mine')?.removed_at).toBeTruthy()
    for (const id of ['office', 'other', 'old', 'billed']) expect(byId.get(id)).toMatchObject({ qty: 2, removed_at: null })
    expect(mockDb.tables.production_job_changes.length).toBe(2) // the qty change + the remove
  })
  it('the office can still change / remove a crew-added line before billing, and sees the tag', async () => {
    mockDb = createFakeDb(base({ lot_work_lines: [line('mine', { note: 'needed more' })] }))
    const c = mockDb.client as never
    const view = await loadLotWork(c, O, 'j1', false)
    expect(view.ok && view.lines[0]).toMatchObject({ crewLabel: 'Smith Sod Crew', note: 'needed more', unitPriceCents: null, totalCents: null })
    expect(await updateLotWorkLine(c, O, 'u1', 'j1', 'mine', { qty: 1 }, false)).toEqual({ ok: true })
    expect(await removeLotWorkLine(c, O, 'j1', 'mine', 'u1')).toEqual({ ok: true })
  })
})

describe('crew page loader', () => {
  it('gives names, units and sizes, and never a price', async () => {
    mockDb = createFakeDb(base({ lot_work_lines: [line('mine'), line('office', { crew_sub_id: null }), line('other', { crew_sub_id: 's2' })] }))
    const out = await loadCrewLotItems(mockDb.client as never, O, CREW, ['j1'])
    const text = JSON.stringify(out)
    expect(text).not.toMatch(/[Pp]rice|Cents|4500|28000|31000|26000|5000|breaks|smallOrder/)
    expect(out.j1.catalog.map((i) => i.name)).toEqual(['Holly 3 gal', 'Sod', 'Mulch'])
    expect(out.j1.catalog[1].options).toEqual([{ key: 'z', label: 'Zoysia' }])
    expect(out.j1.catalog[2].fraction).toBe(true)
    expect(out.j1.mine.map((l) => l.id)).toEqual(['mine'])
    expect(out.j1.mine[0].canChange).toBe(true)
  })
})

describe('crew route', () => {
  it('adds to the link’s own stop job, from the lot list, no price in or out', async () => {
    mockDb = createFakeDb(base())
    const res = await POST(req({ id: 'wo1', itemId: 'i-mulch', qty: 1.5, note: 'slope' }), params)
    expect(res.status).toBe(201)
    expect(JSON.stringify(await res.json())).not.toMatch(/[Pp]rice|Cents/)
    expect(mockDb.tables.lot_work_lines[0]).toMatchObject({ job_id: 'j1', org_id: O, qty: 1.5, unit_price_cents: 6000, crew_sub_id: 's1' })
  })
  it('refuses a price, another crew’s stop, another company’s job id, and a switched-off company', async () => {
    mockDb = createFakeDb(base())
    expect((await POST(req({ id: 'wo1', itemId: 'i-plant', qty: 1, priceCents: 1 }), params)).status).toBe(403)
    expect((await POST(req({ id: 'wo-other-crew', itemId: 'i-plant', qty: 1 }), params)).status).toBe(404)
    // a job id in the body is ignored: the write follows the stop
    expect((await POST(req({ id: 'j9', jobId: 'j9', itemId: 'i-plant', qty: 1 }), params)).status).toBe(404)
    mockDb.tables.orgs[0].settings = { timeTracking: { crewAddItems: false } }
    expect((await POST(req({ id: 'wo1', itemId: 'i-plant', qty: 1 }), params)).status).toBe(403)
    expect(mockDb.tables.lot_work_lines).toHaveLength(0)
    mockCrew.mockResolvedValue(null)
    expect((await POST(req({ id: 'wo1', itemId: 'i-plant', qty: 1 }), params)).status).toBe(404)
  })
  it('a line on another job of the same company cannot be reached through this crew’s stop', async () => {
    mockDb = createFakeDb(base({ lot_work_lines: [line('j2line', { job_id: 'j2' })] }))
    expect((await PATCH(req({ id: 'wo1', lineId: 'j2line', qty: 7 }), params)).status).toBe(404)
    expect((await DELETE(req({ id: 'wo1', lineId: 'j2line' }), params)).status).toBe(404)
    expect(mockDb.tables.lot_work_lines[0]).toMatchObject({ qty: 2, removed_at: null })
  })
})

describe('crew page source', () => {
  it('the crew component never shows a price', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'app/crew/day/[token]/LotAddItems.tsx'), 'utf8')
    expect(src).not.toMatch(/priceCents|formatCents|unitPrice|money\(/)
  })
})
