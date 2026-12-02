/** @jest-environment node */
// The small-order rule is FROZEN onto the quote when the builder saves it. The customer page, the fingerprint and the approval read only that
// copy: a price-book edit after the quote was sent changes nothing, and approval never deletes a charge the customer approved.
const signContract = jest.fn()
jest.mock('@/app/api/contracts/sign/route', () => ({ POST: (...a: unknown[]) => signContract(...a) }))
jest.mock('@/lib/invoices', () => ({ addInvoiceItem: jest.fn(), finalizeAndSendInvoice: jest.fn(), computeInvoiceBalance: jest.fn() }))
jest.mock('@/lib/quotes/pdf', () => ({ storeApprovalPdf: async () => 'org/org-1/quotes/a1.pdf' }))
jest.mock('@/lib/quotes/send', () => ({ sendApprovalConfirmation: async () => true }))
jest.mock('@/lib/company-links', () => ({ orgAppUrl: async () => 'https://crm.example.test', tryOrgAppUrl: async () => 'https://crm.example.test' }))
jest.mock('@/lib/online-payments/accounts', () => ({ loadOnlinePayments: jest.fn() }))
jest.mock('@/lib/online-payments/links', () => ({ createPaymentLink: jest.fn(), tooManyLinks: jest.fn() }))
jest.mock('@/lib/sales-tax-server', () => ({ loadCustomerTaxExemption: async () => false, loadOrgSalesTax: async () => null }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'UTC' }))
jest.mock('@/lib/org-brand', () => ({ getDocumentBrand: async () => ({}) }))

import { priceForSelection, loadQuoteContext, fingerprintOf } from '@/lib/quotes/load'
import { finalizeApproval } from '@/lib/quotes/approve'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'org-1'
const frozen = { sod: { rule: { belowQty: 5, price: 75, label: 'Small order charge' }, taxable: false } }
const proposal = (over: Record<string, unknown> = {}) => ({ id: 'p1', org_id: ORG, opportunity_id: null, status: 'sent', title: 'Sod', proposal_number: 'P-1', customer_name: 'Pat', discount_amount: 0, discount_percent: 0, tax_rate: 0, total: 475, terms_conditions: 'T', small_order_rules: frozen, ...over })
const lines = () => [
  { id: 'l1', org_id: ORG, proposal_id: 'p1', pricebook_item_id: 'sod', name: 'Sod pallet', unit: 'pallet', quantity: 2, unit_price: 200, line_total: 400, taxable: false, sort_order: 0 },
  { id: 'a1', org_id: ORG, proposal_id: 'p1', pricebook_item_id: null, name: 'Small order charge', unit: 'each', quantity: 1, unit_price: 75, line_total: 75, taxable: false, auto_kind: 'small_order', sort_order: 1 },
]
const pricebook = (over: Record<string, unknown> = {}) => ({ id: 'sod', org_id: ORG, name: 'Sod pallet', unit_price: 200, is_taxable: false, small_order: { belowQty: 5, price: 75, label: 'Small order charge' }, ...over })

describe('a saved quote reads only its frozen rule', () => {
  it('a price-book edit after send leaves the quote total unchanged (and the fingerprint)', async () => {
    const db = createFakeDb({ proposals: [proposal()], proposal_line_items: lines(), pricebook_items: [pricebook()], opportunities: [] })
    const before = await loadQuoteContext(db.client, ORG, 'p1')
    expect(priceForSelection(before!, []).totalCents).toBe(47500)
    // the office raises the charge to $120 and the limit to 10 AFTER the quote went out
    db.tables.pricebook_items[0].small_order = { belowQty: 10, price: 120, label: 'Small order charge' }
    const after = await loadQuoteContext(db.client, ORG, 'p1')
    expect(priceForSelection(after!, []).totalCents).toBe(47500)
    expect(fingerprintOf(after!)).toBe(fingerprintOf(before!))
  })
  it('a rule removed from the price book after send still charges the approved $75', async () => {
    const db = createFakeDb({ proposals: [proposal()], proposal_line_items: lines(), pricebook_items: [pricebook()], opportunities: [] })
    db.tables.pricebook_items[0].small_order = null
    const ctx = await loadQuoteContext(db.client, ORG, 'p1')
    expect(priceForSelection(ctx!, []).totalCents).toBe(47500)
  })
  it("removing one item's rule on a re-save never drops another item's stored charge", async () => {
    // the quote froze rules for two items; only the item that lost its rule is gone from a RE-SAVE, the other keeps its own charge
    const two = { ...frozen, mulch: { rule: { belowQty: 3, price: 40, label: 'Mulch minimum' }, taxable: false } }
    const db = createFakeDb({ proposals: [proposal({ small_order_rules: two })], proposal_line_items: [...lines(), { id: 'l2', org_id: ORG, proposal_id: 'p1', pricebook_item_id: 'mulch', name: 'Mulch', unit: 'yd', quantity: 1, unit_price: 50, line_total: 50, taxable: false, sort_order: 2 }, { id: 'a2', org_id: ORG, proposal_id: 'p1', pricebook_item_id: null, name: 'Mulch minimum', unit: 'each', quantity: 1, unit_price: 40, line_total: 40, taxable: false, auto_kind: 'small_order', sort_order: 3 }], opportunities: [] })
    const ctx = await loadQuoteContext(db.client, ORG, 'p1')
    const p = priceForSelection(ctx!, [])
    expect(p.autoLines.map((a) => a.name).sort()).toEqual(['Mulch minimum', 'Small order charge'])
    expect(p.totalCents).toBe(40000 + 5000 + 7500 + 4000)
  })
  it('a quote saved without frozen rules is priced as stored (no price-book read)', async () => {
    const db = createFakeDb({ proposals: [proposal({ small_order_rules: null })], proposal_line_items: lines(), pricebook_items: [pricebook()], opportunities: [] })
    const ctx = await loadQuoteContext(db.client, ORG, 'p1')
    expect(ctx!.smallOrderRules).toEqual({})
    expect(ctx!.lines).toHaveLength(2)
    expect(priceForSelection(ctx!, []).totalCents).toBe(47500)
  })
})

describe('approval and the stored charge', () => {
  const base = { id: 'a1', org_id: ORG, proposal_id: 'p1', opportunity_id: null, link_id: null, typed_name: 'Pat', approved_at: '2026-11-01T12:00:00Z', approved_ip: '1.1.1.1', selected_item_ids: [], subtotal_cents: 47500, discount_cents: 0, tax_cents: 0, total_cents: 47500, deposit_cents: 0, contract_id: null, job_id: null, deposit_invoice_id: null, proposal_rewritten_at: null, finalized_at: null, finalize_error: null, confirmation_sent_at: null, finalize_claimed_at: null }
  const snap = (extra: Record<string, unknown>) => ({ proposalNumber: 'P-1', title: 'Sod', terms: 'T', legacyTax: true, taxLines: [], taxableCents: 0, declinedIds: [], lines: [], deposit: { mode: 'none', percent: 0, cents: 0 }, ...extra })
  async function run(snapshot: Record<string, unknown>) {
    const db = createFakeDb({ quote_approvals: [{ ...base, snapshot }], proposals: [proposal()], proposal_line_items: lines(), opportunities: [] }, { relations: {} })
    signContract.mockResolvedValue({ ok: true, json: async () => ({ success: true }) })
    try { await finalizeApproval(db.client, ORG, 'a1', { now: new Date('2026-11-01T12:05:00Z') }) } catch { /* later steps are not under test */ }
    return db.tables.proposal_line_items.filter((l) => l.auto_kind === 'small_order')
  }
  it('a snapshot with NO small-order marker never deletes the approved charge', async () => {
    const autos = await run(snap({}))
    expect(autos).toHaveLength(1)
    expect(autos[0]).toMatchObject({ unit_price: 75 })
  })
  it('an explicit smallOrder: [] (priced with rules, nothing owed) removes the stored charge', async () => {
    expect(await run(snap({ smallOrder: [] }))).toHaveLength(0)
  })
  it('the approved charge replaces the stored one', async () => {
    const autos = await run(snap({ smallOrder: [{ itemId: 'sod', name: 'Small order charge', cents: 7500, taxable: false }] }))
    expect(autos).toHaveLength(1)
    expect(autos[0]).toMatchObject({ unit_price: 75, line_total: 75 })
  })
})
