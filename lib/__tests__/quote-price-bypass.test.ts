/** @jest-environment node */
// Price lock bypasses closed by the review: the customer's approval (H4), the price-book step (H2), the agreement route (H5) and the owner/admin list (M2).
jest.mock('@/app/api/contracts/sign/route', () => ({ POST: jest.fn() }))
const push = jest.fn()
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: (...a: unknown[]) => push(...a) }))
const ctx = { proposal: { id: 'p1', org_id: 'org-1', status: 'sent', expires_at: null, opportunity_id: 'o1', customer_name: 'Pat', customer_address: '1 Main' }, lines: [], tax: { kind: 'legacy', percent: 0 }, settings: {}, recurring: {} }
jest.mock('@/lib/quotes/load', () => ({ ...jest.requireActual('@/lib/quotes/load'), loadQuoteContext: async () => ctx }))

import fs from 'fs'
import path from 'path'

import { priceQuoteLines } from '@/lib/price-list-server'
import { approveQuote } from '@/lib/quotes/approve'
import { requestPriceApproval } from '@/lib/quote-pricing-db'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-1'
const link = { id: 'ql1', org_id: O, proposal_id: 'p1' } as never
const input = { typedName: 'Pat Lee', selectedIds: [], fingerprint: 'x', agreed: true, ip: '1.1.1.1', userAgent: null, pageUrl: null }
const seed = (over: { lock?: boolean; unit_price?: number; approval?: Record<string, unknown> } = {}) =>
  createFakeDb({
    orgs: [{ id: O, settings: over.lock === false ? {} : { quotePricing: { lockPrices: true, repBandPercent: 5 } } }],
    users: [{ id: 'own1', org_id: O, full_name: 'Nathan', is_super_admin: true, active: true, role: 'admin' }, { id: 'adm1', org_id: O, full_name: 'Alex Admin', is_super_admin: false, active: true, role: 'admin' }, { id: 'rep1', org_id: O, full_name: 'Riley', is_super_admin: false, active: true, role: 'sales_rep' }],
    proposals: [{ id: 'p1', org_id: O, created_by: 'rep1', proposal_number: 'P-7', discount_amount: 0, discount_percent: 0, status: 'sent', ...over.approval }],
    proposal_line_items: [{ org_id: O, proposal_id: 'p1', name: 'Sod', quantity: 10, unit: 'pallet', unit_price: over.unit_price ?? 150, line_total: (over.unit_price ?? 150) * 10, pricebook_item_id: 'sod', list_price: 200, sort_order: 0 }],
    pricebook_items: [{ id: 'sod', org_id: O, name: 'Sod', unit_price: 200 }],
    quote_approvals: [],
    quote_links: [],
    notifications: [],
    proposal_price_changes: [],
  })

describe('H4: the customer cannot approve a quote that is past the limit without an owner approval of this content', () => {
  it('409 with a neutral message (no mention of owners or prices), nothing is approved', async () => {
    const db = seed()
    const r = await approveQuote(db.client, link, input)
    expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/can no longer be approved online/) })
    expect((r as { error: string }).error).not.toMatch(/owner|price|limit/i)
  })
  it('settings that cannot be read: 503, never approved', async () => {
    const db = seed()
    const bad = { ...(db.client as object), from: (t: string) => (t === 'orgs' ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'x' } }) }) }) } : (db.client as unknown as { from: (t: string) => unknown }).from(t)) } as never
    expect(await approveQuote(bad, link, input)).toMatchObject({ ok: false, status: 503 })
  })
  it('a quote inside the limit (or with the lock off) reaches the next check as before', async () => {
    for (const db of [seed({ unit_price: 198 }), seed({ lock: false })]) {
      const r = await approveQuote(db.client, link, { ...input, agreed: false })
      expect(r).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/check the box/) }) // past the price gate
    }
  })
})

describe('H2: the price-book step', () => {
  const db = () => createFakeDb({ pricebook_items: [{ id: 'sod', org_id: O, name: 'Sod', unit_price: 200 }, { id: 'pct', org_id: O, name: 'Permit', unit_price: 3 }] })
  it('always drops the browser list_price and any auto_kind that is not the small-order one', async () => {
    const out = await priceQuoteLines(db().client, O, [{ pricebook_item_id: 'sod', name: 'Sod', quantity: 1, unit_price: 100, line_total: 100, unit: 'each', list_price: 1, auto_kind: 'rebate' }], { withList: false })
    expect(out.lines[0]).not.toHaveProperty('list_price')
    expect(out.lines[0].auto_kind ?? null).toBeNull()
  })
  it('with the lock on, the server stamps the price book price over anything the browser named; an unknown item gets none', async () => {
    const out = await priceQuoteLines(db().client, O, [{ pricebook_item_id: 'sod', name: 'Sod', quantity: 1, unit_price: 100, line_total: 100, unit: 'each', list_price: 1 }, { pricebook_item_id: 'ghost', name: 'G', quantity: 1, unit_price: 100, line_total: 100, unit: 'each', list_price: 100 }], { withList: true })
    expect(out.lines[0].list_price).toBe(200)
    expect(out.lines[1]).not.toHaveProperty('list_price')
  })
  it('a percent line gets its item\'s percentage as the price book value', async () => {
    const out = await priceQuoteLines(db().client, O, [{ pricebook_item_id: 'pct', name: 'Permit', quantity: 1, unit_price: 1, line_total: 5, unit: 'percent' }], { withList: true })
    expect(out.lines[0].list_price).toBe(3)
  })
})

describe('M2: who is rung and who may approve', () => {
  it('an ask rings the owners AND admins with price-book edit (not the asking rep)', async () => {
    const db = seed()
    await requestPriceApproval(db.client, O, 'p1', { id: 'rep1', role: 'sales_rep', is_super_admin: false })
    const to = db.tables.notifications.map((n) => n.recipient_user_id)
    expect(to).toContain('own1')
    expect(to).not.toContain('rep1')
    expect(String(db.tables.notifications[0].body)).toMatch(/owner or admin/)
  })
  it('an admin listed after 100 other people is still rung (no 60-person cut-off)', async () => {
    const db = seed()
    const many = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, org_id: O, full_name: `R${i}`, is_super_admin: false, active: true, role: 'sales_rep' }))
    db.tables.users.splice(1, 0, ...many)
    await requestPriceApproval(db.client, O, 'p1', { id: 'rep1', role: 'sales_rep', is_super_admin: false })
    expect(db.tables.notifications.map((n) => n.recipient_user_id)).toContain('adm1')
  })
})

describe('H5 / H4 are wired where the money moves', () => {
  const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8')
  it('the agreement route checks the amount against the quote for people who may not price freely', () => {
    const src = read('app/api/contracts/create/route.ts')
    expect(read('lib/quotes/agreement-price.ts')).toContain('contractPriceMismatch(')
    expect(src).toContain('agreementAmountRefusal(')
    expect(src.indexOf('agreementAmountRefusal(')).toBeLessThan(src.indexOf('Sale credit (closer'))
  })
  it('the customer approval runs the same gate', () => {
    expect(read('lib/quotes/approve.ts')).toContain('quotePriceBlock(')
  })
  it('a save that makes a quote need approval ends its live links', () => {
    expect(read('lib/quote-pricing-db.ts')).toContain('revokeQuoteLinks(')
  })
})
