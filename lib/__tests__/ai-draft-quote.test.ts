/** @jest-environment node */
/**
 * AI connector draft_quote (owner decision 2026-12-18): the AI only PREPARES a draft quote; the person approves it and it is saved by
 * THE proposal writer (createProposal) as a draft, never sent. Covers: lines from the customer's price list only (by id, by exact
 * name, size options), the preview's money = the saved money (planProposal), the builder's doors (barred, field role, deal not
 * openable), typed lines only where the builder has them, recurring lines (one package, start not in the past, never in the total),
 * Fast start for a customer with no deal (and refused when Fast start is off), and the preview changing when a price changes.
 */
import { randomUUID } from 'crypto'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { previewHash } from '@/lib/ai-connector/changes'
import { ToolError, type ToolContext } from '@/lib/ai-connector/tools/types'

const s = { barred: false, field: false, open: true, roofing: true, fastStart: 'on' as 'on' | 'off', plansOn: true }
const mockFastStart = jest.fn()
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async () => ({ orgId: 'org-a', userId: 'u1', categoryScope: { limited: false } }) }))
jest.mock('@/lib/threads/visibility', () => ({ ...jest.requireActual('@/lib/threads/visibility'), isFieldRole: () => s.field }))
jest.mock('@/lib/threads/api', () => ({ canOpenDeal: () => s.open }))
jest.mock('@/lib/proposals/builder-access', () => ({ ...jest.requireActual('@/lib/proposals/builder-access'), builderRefused: async () => s.barred }))
jest.mock('@/lib/category-scope', () => ({ ...jest.requireActual('@/lib/category-scope'), dealHiddenFrom: async () => false, customerInScope: async () => true }))
jest.mock('@/lib/org-profile', () => ({ ...jest.requireActual('@/lib/org-profile'), loadOrgProfile: async () => (s.roofing ? { id: 'roofing', terms: {} } : { id: 'lawn_landscape', terms: {} }) }))
jest.mock('@/lib/org-features', () => ({ ...jest.requireActual('@/lib/org-features'), loadOrgFeatures: async () => ({ squaresPricing: s.roofing, servicePlans: s.plansOn, quoteApproval: s.plansOn }) }))
jest.mock('@/lib/cron-orgs', () => ({ ...jest.requireActual('@/lib/cron-orgs'), loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/effective-permissions', () => ({ resolveEffectivePermissionNames: async () => ['x'], effectiveHasPermission: () => true }))
jest.mock('@/lib/permissions', () => ({ ...jest.requireActual('@/lib/permissions'), canEditCustomerRecordsFromPermissionNames: () => true }))
jest.mock('@/lib/fast-start', () => ({
  fastStartRefusal: async () => (s.fastStart === 'on' ? null : { status: 404, error: 'Not found' }),
  fastStartQuote: (...a: unknown[]) => mockFastStart(...a),
}))
const PLAN = randomUUID()
const PKG = randomUUID()
const PKG2 = randomUUID()
const tpl = (id: string, name: string, pkg: boolean) => ({ id, name, description: pkg ? 'Monthly care' : '', billing_basis: 'per_month', basisLabel: 'Monthly', schedule: '', defaultPrice: 50, taxable: false, package: pkg ? { id } : null })
jest.mock('@/lib/quotes/recurring-lines', () => ({
  ...jest.requireActual('@/lib/quotes/recurring-lines'),
  builderPlanTemplates: async () => (s.plansOn ? [tpl(PLAN, 'Mowing', false), tpl(PKG, 'Gold care', true), tpl(PKG2, 'Silver care', true)] : []),
  planStartDefaults: async () => ({ planStartDefault: '2026-12-25', packageStartDefault: '2027-01-01' }),
}))
jest.mock('@/lib/service-plans-db', () => ({
  ...jest.requireActual('@/lib/service-plans-db'),
  loadTemplate: async (_a: unknown, _o: unknown, id: string) => ({ id, name: id === PLAN ? 'Mowing' : 'Gold care', active: true, billing_basis: 'per_month', included_services: [], pricing: { allowCustom: true, tiers: [{ price: 50 }] } }),
}))

import { draftQuote } from '@/lib/ai-connector/tools/quote'

const ORG = 'org-a'
const DEAL = randomUUID()
const CUST = randomUUID()
const LEAD = randomUUID()
const LIST_A = randomUUID()
const LIST_B = randomUUID()
const SHINGLES = randomUUID()
const GUTTER = randomUUID()
const OTHER_LIST_ITEM = randomUUID()
const NOW = Date.UTC(2026, 11, 18, 15)

function world(opts: { twoLists?: boolean; salesTax?: unknown; exempt?: boolean } = {}) {
  const db = createFakeDb({
    orgs: [{ id: ORG, settings: opts.salesTax ? { salesTax: opts.salesTax } : {} }],
    users: [{ id: 'u1', org_id: ORG, role: 'sales_rep' }],
    opportunities: [{ id: DEAL, org_id: ORG, customer_id: CUST, lead_id: LEAD, address_text: '12 Elm St, Concord NC', owner_user_id: 'u1' }],
    leads: [{ id: LEAD, org_id: ORG, homeowner_name: 'Dana Homeowner', email: 'dana@example.test', phone: '7045550100' }],
    customers: [{ id: CUST, org_id: ORG, name: 'Dana Customer', address_text: '12 Elm St, Concord NC', pricebook_id: opts.twoLists ? LIST_B : null, tax_exempt: opts.exempt === true }],
    pricebooks: opts.twoLists ? [{ id: LIST_A, org_id: ORG, name: 'Retail', is_default: true }, { id: LIST_B, org_id: ORG, name: 'Builders', is_default: false }] : [],
    pricebook_items: [
      { id: SHINGLES, org_id: ORG, pricebook_id: opts.twoLists ? LIST_B : null, name: 'Shingle repair', category: 'Roofing', unit: 'each', unit_price: 100, active: true, is_taxable: true, visibility: 'all' },
      { id: GUTTER, org_id: ORG, pricebook_id: opts.twoLists ? LIST_B : null, name: 'Gutter guard', category: 'Gutters', unit: 'lf', unit_price: 9.99, active: true, price_options: [{ key: 'w5', label: '5 inch', price: 9.99 }, { key: 'w6', label: '6 inch', price: 12.5 }], visibility: 'all' },
      { id: OTHER_LIST_ITEM, org_id: ORG, pricebook_id: LIST_A, name: 'Retail only', category: 'Roofing', unit: 'each', unit_price: 5, active: true, visibility: 'all' },
    ],
  })
  const ctx: ToolContext = { admin: db.client as never, profile: { id: 'u1', org_id: ORG, role: 'sales_rep' } as never, userId: 'u1', orgId: ORG, now: NOW, writesAllowed: true }
  return { db, ctx }
}
const fail = async (p: Promise<unknown>) => {
  try {
    await p
    return null
  } catch (e) {
    return e as ToolError
  }
}
const val = (p: { lines: Array<{ label: string; value: string }> }, label: string) => p.lines.find((l) => l.label === label)?.value

beforeEach(() => {
  Object.assign(s, { barred: false, field: false, open: true, roofing: true, fastStart: 'on', plansOn: true })
  mockFastStart.mockReset()
})

describe('prepare → approve: the preview is the save', () => {
  it('price-book lines by id and by name, priced by the price book; no tax set up = 0% + a warning (never the builder\'s 8.25%); nothing written by prepare; apply saves a DRAFT with the same money', async () => {
    const { db, ctx } = world()
    const args = draftQuote.schema.parse({ deal_id: DEAL, lines: [{ item_id: SHINGLES, qty: 3 }, { item_name: 'gutter GUARD', option: '6 inch', qty: 10 }], scope_of_work: 'Fix the back slope' })
    const p = await draftQuote.write.prepare(ctx, args)
    expect(val(p, 'Customer')).toBe('Dana Homeowner — 12 Elm St, Concord NC')
    expect(val(p, 'Line 1')).toBe('Shingle repair — 3 each × $100.00 = $300.00')
    expect(val(p, 'Line 2')).toBe('Gutter guard (6 inch) — 10 lf × $12.50 = $125.00')
    expect(val(p, 'Subtotal')).toBe('$425.00')
    expect(val(p, 'Sales tax')).toBe('$0.00')
    expect(val(p, 'Total')).toBe('$425.00')
    expect(p.warnings?.[0]).toMatch(/DRAFT quote only\. It is not sent, approved or signed/)
    expect(p.warnings).toContain('Sales tax isn\'t set up for this company — add it in the quote builder before sending.')
    expect(await draftQuote.write.prepare(ctx, args)).toEqual(p) // stable between prepare and approve
    expect(db.writes).toEqual([])

    const out = await draftQuote.write.apply(ctx, args, 'chg-1')
    const saved = (db.tables.proposals as Array<Record<string, unknown>>)[0]
    expect(saved).toMatchObject({ org_id: ORG, created_by: 'u1', opportunity_id: DEAL, status: 'draft', subtotal: 425, tax_amount: 0, tax_rate: 0, total: 425, scope_of_work: 'Fix the back slope' })
    expect(saved.sent_at ?? null).toBeNull()
    const lines = (db.tables.proposal_line_items as Array<Record<string, unknown>>).filter((l) => l.proposal_id === saved.id)
    expect(lines.map((l) => [l.pricebook_item_id, l.quantity, l.unit_price, l.line_total])).toEqual([[SHINGLES, 3, 100, 300], [GUTTER, 10, 12.5, 125]])
    expect(out.summary).toMatch(/^Draft quote P-\d+ for \$425\.00 saved \(not sent\)\.$/)
    expect(out.recordIds).toEqual([saved.id, DEAL])
  })

  it('a price change between prepare and approve changes the preview (the engine cancels it as changed_since_preview)', async () => {
    const { db, ctx } = world()
    const args = draftQuote.schema.parse({ deal_id: DEAL, lines: [{ item_id: SHINGLES, qty: 1 }] })
    const before = previewHash(await draftQuote.write.prepare(ctx, args))
    ;(db.tables.pricebook_items as Array<Record<string, unknown>>).find((i) => i.id === SHINGLES)!.unit_price = 120
    expect(previewHash(await draftQuote.write.prepare(ctx, args))).not.toBe(before)
  })
})

describe('only the customer\'s price list, only what the builder allows', () => {
  it('an item on another price list is refused, by id and by name; the customer\'s list is named', async () => {
    const { ctx } = world({ twoLists: true })
    expect((await fail(draftQuote.write.prepare(ctx, draftQuote.schema.parse({ deal_id: DEAL, lines: [{ item_id: OTHER_LIST_ITEM, qty: 1 }] }))))?.code).toBe('bad_input')
    expect((await fail(draftQuote.write.prepare(ctx, draftQuote.schema.parse({ deal_id: DEAL, lines: [{ item_name: 'Retail only', qty: 1 }] }))))?.message).toMatch(/No item named/)
    const p = await draftQuote.write.prepare(ctx, draftQuote.schema.parse({ deal_id: DEAL, lines: [{ item_id: SHINGLES, qty: 1 }] }))
    expect(val(p, 'Price list')).toBe('Builders')
  })
  it('an item with sizes needs a size; whole-unit items need whole numbers; unknown keys are refused by the schema', async () => {
    const { ctx } = world()
    expect((await fail(draftQuote.write.prepare(ctx, draftQuote.schema.parse({ deal_id: DEAL, lines: [{ item_id: GUTTER, qty: 1 }] }))))?.message).toMatch(/comes in sizes/)
    expect((await fail(draftQuote.write.prepare(ctx, draftQuote.schema.parse({ deal_id: DEAL, lines: [{ item_id: SHINGLES, qty: 1.5 }] }))))?.message).toMatch(/whole/)
    expect(() => draftQuote.schema.parse({ deal_id: DEAL, lines: [{ item_id: SHINGLES, qty: 1, unit_price: 1 }] })).toThrow()
    expect(() => draftQuote.schema.parse({ deal_id: DEAL, status: 'sent', lines: [{ item_id: SHINGLES, qty: 1 }] })).toThrow()
  })
  it('typed lines: refused where the builder has none (roofing), allowed on the simple builder', async () => {
    const { ctx } = world()
    const args = draftQuote.schema.parse({ deal_id: DEAL, custom_lines: [{ name: 'Haul away', qty: 2, unit_price: 37.5, taxable: false }] })
    expect((await fail(draftQuote.write.prepare(ctx, args)))?.message).toMatch(/no typed lines/)
    s.roofing = false
    const p = await draftQuote.write.prepare(ctx, args)
    expect(val(p, 'Line 1')).toBe('Haul away — 2 each × $37.50 = $75.00 (typed)')
  })
})

describe('recurring lines (the builder\'s rules)', () => {
  it('one package per quote; a start date in the past is refused; a plan line is shown apart and never counted in the total', async () => {
    s.roofing = false
    const { db, ctx } = world()
    expect((await fail(draftQuote.write.prepare(ctx, draftQuote.schema.parse({ deal_id: DEAL, plans: [{ template_id: PKG }, { template_name: 'Silver care' }] }))))?.message).toBe('One package per quote.')
    expect((await fail(draftQuote.write.prepare(ctx, draftQuote.schema.parse({ deal_id: DEAL, plans: [{ template_id: PLAN, start_date: '2026-12-01' }] }))))?.message).toMatch(/in the past/)
    const args = draftQuote.schema.parse({ deal_id: DEAL, lines: [{ item_id: SHINGLES, qty: 1 }], plans: [{ template_name: 'Gold care' }] })
    const p = await draftQuote.write.prepare(ctx, args)
    expect(val(p, 'Line 2 (recurring)')).toBe('Gold care — $50.00 per month, starts 2027-01-01')
    expect(val(p, 'Total (one-time work)')).toBe('$100.00')
    await draftQuote.write.apply(ctx, args, 'chg-2')
    const plan = (db.tables.proposal_line_items as Array<Record<string, unknown>>).find((l) => l.service_plan_template_id === PKG)!
    expect(plan).toMatchObject({ line_total: 0, unit_price: 50, plan_start_date: '2027-01-01' })
    expect((db.tables.proposals as Array<Record<string, unknown>>)[0].total).toBe(100)
  })
  it('plans are refused when the company has no plans on quotes', async () => {
    s.plansOn = false
    const { ctx } = world()
    expect((await fail(draftQuote.write.prepare(ctx, draftQuote.schema.parse({ deal_id: DEAL, plans: [{ template_id: PLAN }] }))))?.code).toBe('bad_input')
  })
})

describe('doors', () => {
  const args = () => draftQuote.schema.parse({ deal_id: DEAL, lines: [{ item_id: SHINGLES, qty: 1 }] })
  it('barred from quoting (sales docs / pricing / setter-like) → denied, at prepare and at approval', async () => {
    s.barred = true
    const { db, ctx } = world()
    expect((await fail(draftQuote.write.prepare(ctx, args())))?.code).toBe('denied')
    expect((await fail(draftQuote.write.apply(ctx, args(), 'chg')))?.code).toBe('denied')
    expect(db.tables.proposals ?? []).toEqual([])
  })
  it('field roles → denied before anything is read', async () => {
    s.field = true
    const { ctx } = world()
    expect((await fail(draftQuote.write.prepare(ctx, args())))?.reason).toBe('field_role')
  })
  it('a deal the person cannot open, or another company\'s deal → not found', async () => {
    s.open = false
    const { ctx } = world()
    expect((await fail(draftQuote.write.prepare(ctx, args())))?.code).toBe('not_found')
    s.open = true
    expect((await fail(draftQuote.write.prepare({ ...ctx, orgId: 'org-b' }, args())))?.code).toBe('not_found')
  })
  it('deal_id and customer_id together, or no lines at all → bad input', async () => {
    const { ctx } = world()
    expect((await fail(draftQuote.write.prepare(ctx, draftQuote.schema.parse({ deal_id: DEAL, customer_id: CUST, lines: [{ item_id: SHINGLES, qty: 1 }] }))))?.reason).toBe('deal_or_customer')
    expect((await fail(draftQuote.write.prepare(ctx, draftQuote.schema.parse({ deal_id: DEAL }))))?.reason).toBe('no_lines')
  })
})

const NC = { enabled: true, rates: [{ id: 'nc', name: 'NC', percent: 7, active: true }], defaultRateIds: ['nc'] }

describe('sales tax = the company\'s own rates', () => {
  it('company rates: the default rate is applied by the writer; preview equals the save; no tax warning', async () => {
    const { db, ctx } = world({ salesTax: NC })
    const args = draftQuote.schema.parse({ deal_id: DEAL, lines: [{ item_id: SHINGLES, qty: 3 }] })
    const p = await draftQuote.write.prepare(ctx, args)
    expect(val(p, 'Sales tax')).toBe('$21.00 (7%)')
    expect(val(p, 'Total')).toBe('$321.00')
    expect(p.warnings?.some((w) => w.includes('Sales tax isn'))).toBe(false)
    await draftQuote.write.apply(ctx, args, 'chg-t')
    expect((db.tables.proposals as Array<Record<string, unknown>>)[0]).toMatchObject({ tax_amount: 21, total: 321, tax_rate: 7 })
  })
  it('a tax-exempt customer with no deal yet (Fast start path): the preview is already exempt, like the save', async () => {
    const { db, ctx } = world({ salesTax: NC, exempt: true })
    const args = draftQuote.schema.parse({ customer_id: CUST, lines: [{ item_id: SHINGLES, qty: 3 }] })
    const p = await draftQuote.write.prepare(ctx, args)
    expect(val(p, 'Sales tax')).toMatch(/^\$0\.00 .*tax exempt/)
    expect(val(p, 'Total')).toBe('$300.00')
    mockFastStart.mockImplementation(async () => ({ ok: true, opportunityId: DEAL, customerId: CUST, reused: false, matchedExisting: true }))
    await draftQuote.write.apply(ctx, args, 'chg-x')
    const saved = (db.tables.proposals as Array<Record<string, unknown>>)[0]
    expect(saved).toMatchObject({ tax_amount: 0, total: 300 })
    expect(saved.customer_id).toBeUndefined() // the hint is never stored
  })
})

describe('a customer with no deal: Fast start', () => {
  it('a refused quote never makes a deal: every check runs before fastStartQuote', async () => {
    const { db, ctx } = world()
    const args = draftQuote.schema.parse({ customer_id: CUST, lines: [{ item_name: 'Nope', qty: 1 }] })
    expect((await fail(draftQuote.write.apply(ctx, args, 'chg-n')))?.reason).toBe('item_not_found')
    expect(mockFastStart).not.toHaveBeenCalled()
    expect(db.tables.proposals ?? []).toEqual([])
  })

  it('Fast start off → asks for a deal; on → the deal is made at approval by fastStartQuote and the quote saved on it', async () => {
    s.fastStart = 'off'
    const { db, ctx } = world()
    const args = draftQuote.schema.parse({ customer_id: CUST, lines: [{ item_id: SHINGLES, qty: 2 }] })
    expect((await fail(draftQuote.write.prepare(ctx, args)))?.reason).toBe('fast_start_off')
    s.fastStart = 'on'
    const p = await draftQuote.write.prepare(ctx, args)
    expect(val(p, 'Deal')).toMatch(/new deal/)
    expect(val(p, 'Customer')).toBe('Dana Customer — 12 Elm St, Concord NC')
    expect(mockFastStart).not.toHaveBeenCalled()
    mockFastStart.mockImplementation(async () => ({ ok: true, opportunityId: DEAL, customerId: CUST, reused: false, matchedExisting: true }))
    await draftQuote.write.apply(ctx, args, 'chg-3')
    expect(mockFastStart).toHaveBeenCalledWith(expect.anything(), expect.anything(), { kind: 'existing', customerId: CUST, propertyId: null })
    expect((db.tables.proposals as Array<Record<string, unknown>>)[0]).toMatchObject({ opportunity_id: DEAL, status: 'draft', total: 200 })
  })
})
