/** @jest-environment node */
// Price lock on the database side: settle on save, the approval flow (request / approve / send back), the send gate, company scoping.
const push = jest.fn()
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: (...a: unknown[]) => push(...a) }))

import { assessQuote, priceFingerprint, type PricedLine } from '@/lib/quote-pricing'
import { approvePrice, loadPriceStatus, quotePriceBlock, requestPriceApproval, sendPriceBack, settlePriceState } from '@/lib/quote-pricing-db'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-1'
const owner = { id: 'own1', role: 'admin', is_super_admin: true, active: true }
const rep = { id: 'rep1', role: 'sales_rep', is_super_admin: false, active: true }
const settings = { lockPrices: true, repBandPercent: 5, repTypedLines: false }

const dbLine = (over: Record<string, unknown> = {}) => ({ org_id: O, proposal_id: 'p1', name: 'Sod pallet', quantity: 10, unit: 'pallet', unit_price: 200, line_total: 2000, pricebook_item_id: 'sod', list_price: 200, sort_order: 0, ...over })
function seed(over: { lock?: boolean; lines?: Array<Record<string, unknown>>; proposal?: Record<string, unknown> } = {}) {
  return createFakeDb({
    orgs: [{ id: O, settings: over.lock === false ? {} : { quotePricing: { lockPrices: true, repBandPercent: 5 } } }],
    users: [{ id: 'own1', org_id: O, full_name: 'Nathan', is_super_admin: true, active: true, role: 'admin' }, { id: 'rep1', org_id: O, full_name: 'Riley Rep', is_super_admin: false, active: true, role: 'sales_rep' }],
    proposals: [{ id: 'p1', org_id: O, created_by: 'rep1', proposal_number: 'P-7', discount_amount: 0, discount_percent: 0, status: 'draft', ...over.proposal }],
    proposal_line_items: over.lines ?? [dbLine({ unit_price: 170, line_total: 1700, price_reason: 'match competitor' })], // 15% below list
    proposal_price_changes: [],
    notifications: [],
  })
}
const rows = (db: ReturnType<typeof seed>): PricedLine[] => db.tables.proposal_line_items as unknown as PricedLine[]
const assessOf = (db: ReturnType<typeof seed>, free: boolean) => assessQuote({ lines: rows(db), settings, free })
const proposal = (db: ReturnType<typeof seed>) => db.tables.proposals[0]

beforeEach(() => push.mockClear())

describe('settle on save', () => {
  it('a rep beyond the band: needed, and the price change is logged once (an unchanged re-save logs nothing)', async () => {
    const db = seed()
    expect((await settlePriceState(db.client, O, 'p1', rep, assessOf(db, false), false)).state).toBe('needed')
    expect(proposal(db).price_approval).toBe('needed')
    const logged = db.tables.proposal_price_changes
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ kind: 'override', list_cents: 20000, new_cents: 17000, reason: 'match competitor', by_user_id: 'rep1', org_id: O })
    await settlePriceState(db.client, O, 'p1', rep, assessOf(db, false), false)
    expect(db.tables.proposal_price_changes).toHaveLength(1)
  })
  it('a rep inside the band needs nothing', async () => {
    const db = seed({ lines: [dbLine({ unit_price: 195, line_total: 1950, price_reason: 'x' })] })
    expect((await settlePriceState(db.client, O, 'p1', rep, assessOf(db, false), false)).state).toBeNull()
    expect(proposal(db).price_approval).toBeNull()
  })
  it('an owner saving a quote past the rep limit is the approval itself (reason logged)', async () => {
    const db = seed()
    expect((await settlePriceState(db.client, O, 'p1', owner, assessOf(db, true), true)).state).toBe('approved')
    expect(proposal(db)).toMatchObject({ price_approval: 'approved', price_approved_by: 'own1' })
    expect(await quotePriceBlock(db.client, O, 'p1')).toBeNull()
  })
  it('a rep re-saving an approved quote with NO change keeps the approval; a change voids it', async () => {
    const db = seed()
    await settlePriceState(db.client, O, 'p1', owner, assessOf(db, true), true)
    expect((await settlePriceState(db.client, O, 'p1', rep, assessOf(db, false), false)).state).toBe('approved')
    // the rep lowers the price further and saves: fingerprint changed, so it is 'needed' again
    db.tables.proposal_line_items[0].unit_price = 160
    db.tables.proposal_line_items[0].line_total = 1600
    expect((await settlePriceState(db.client, O, 'p1', rep, assessOf(db, false), false)).state).toBe('needed')
    expect(proposal(db)).toMatchObject({ price_approval: 'needed', price_approved_by: null, price_approved_fingerprint: null })
  })
})

describe('the send gate', () => {
  it('blocks while needed, and a line changed after approval voids it even when no save ran (any route)', async () => {
    const db = seed()
    await settlePriceState(db.client, O, 'p1', rep, assessOf(db, false), false)
    expect(await quotePriceBlock(db.client, O, 'p1')).toMatch(/needs an owner/)
    expect((await approvePrice(db.client, O, 'p1', owner)).ok).toBe(true)
    expect(await quotePriceBlock(db.client, O, 'p1')).toBeNull()
    db.tables.proposal_line_items[0].quantity = 12 // edited through some other route
    db.tables.proposal_line_items[0].line_total = 2040
    expect(await quotePriceBlock(db.client, O, 'p1')).toMatch(/changed after the owner approved/)
  })
  it('lock OFF (nothing stored, ARX): never blocks, whatever the columns say', async () => {
    const db = seed({ lock: false, proposal: { price_approval: 'needed' } })
    expect(await quotePriceBlock(db.client, O, 'p1')).toBeNull()
    expect((await loadPriceStatus(db.client, O, 'p1'))?.lockOn).toBe(false)
  })
})

describe('request / approve / send back', () => {
  async function needed() {
    const db = seed()
    await settlePriceState(db.client, O, 'p1', rep, assessOf(db, false), false)
    return db
  }
  it('asking rings the owners once, even on a double tap; the bell names the rep', async () => {
    const db = await needed()
    expect(await requestPriceApproval(db.client, O, 'p1', rep)).toEqual({ ok: true, rang: true })
    expect(await requestPriceApproval(db.client, O, 'p1', rep)).toEqual({ ok: true, rang: false })
    expect(db.tables.notifications).toHaveLength(1)
    expect(db.tables.notifications[0]).toMatchObject({ recipient_user_id: 'own1', type: 'quote_price_approval', title: 'Riley Rep needs a price approved', link_url: '/proposals/p1' })
    expect(push).toHaveBeenCalledTimes(1)
  })
  it('a quote that needs nothing cannot be asked about', async () => {
    const db = seed({ lines: [dbLine()] })
    await settlePriceState(db.client, O, 'p1', rep, assessOf(db, false), false)
    expect((await requestPriceApproval(db.client, O, 'p1', rep))).toMatchObject({ ok: false, status: 409 })
  })
  it('a rep cannot approve; an owner can; a double tap approves once (one log row, one bell to the rep)', async () => {
    const db = await needed()
    expect(await approvePrice(db.client, O, 'p1', rep)).toMatchObject({ ok: false, status: 403 })
    expect(proposal(db).price_approval).toBe('needed')
    expect(await approvePrice(db.client, O, 'p1', owner)).toEqual({ ok: true, already: false })
    expect(await approvePrice(db.client, O, 'p1', owner)).toEqual({ ok: true, already: true })
    expect(db.tables.proposal_price_changes.filter((r) => r.kind === 'approved')).toHaveLength(1)
    expect(db.tables.notifications.filter((n) => n.type === 'quote_price_approved')).toHaveLength(1)
    expect(proposal(db)).toMatchObject({ price_approval: 'approved', price_approved_by: 'own1' })
  })
  it('send back needs a reason, logs it and tells the rep; the quote stays blocked', async () => {
    const db = await needed()
    expect(await sendPriceBack(db.client, O, 'p1', owner, '  ')).toMatchObject({ ok: false, status: 400 })
    expect(await sendPriceBack(db.client, O, 'p1', rep, 'no')).toMatchObject({ ok: false, status: 403 })
    expect(await sendPriceBack(db.client, O, 'p1', owner, 'too low, keep it at 8%')).toEqual({ ok: true })
    expect(db.tables.proposal_price_changes.some((r) => r.kind === 'sent_back' && r.reason === 'too low, keep it at 8%')).toBe(true)
    expect(db.tables.notifications.some((n) => n.type === 'quote_price_sent_back' && n.recipient_user_id === 'rep1')).toBe(true)
    expect(await quotePriceBlock(db.client, O, 'p1')).toMatch(/needs an owner/)
  })
  it("another company's quote is not found (approve, request, send back)", async () => {
    const db = await needed()
    expect(await approvePrice(db.client, 'org-2', 'p1', owner)).toMatchObject({ ok: false, status: 404 })
    expect(await requestPriceApproval(db.client, 'org-2', 'p1', rep)).toMatchObject({ ok: false, status: 404 })
    expect(await sendPriceBack(db.client, 'org-2', 'p1', owner, 'x')).toMatchObject({ ok: false, status: 404 })
    expect(proposal(db).price_approval).toBe('needed')
  })
  it('the status shows the whole-quote numbers, each change with its reason and the log', async () => {
    const db = await needed()
    const s = await loadPriceStatus(db.client, O, 'p1')
    expect(s).toMatchObject({ lockOn: true, state: 'needed' })
    expect(s?.assessment).toMatchObject({ listTotalCents: 200000, quotedNetCents: 170000, belowPercent: 15 })
    expect(s?.assessment.changes[0]).toMatchObject({ reason: 'match competitor', belowPercent: 15 })
    expect(s?.log[0]).toMatchObject({ kind: 'override', byName: 'Riley Rep' })
  })
})

it('priceFingerprint of stored rows matches the one settle stored (so an unchanged quote is never voided)', async () => {
  const db = seed()
  await settlePriceState(db.client, O, 'p1', owner, assessOf(db, true), true)
  expect(proposal(db).price_approved_fingerprint).toBe(priceFingerprint(rows(db), {}))
})
