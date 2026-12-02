/** @jest-environment node */
// Price lock on the database side: settle on save (from the STORED rows), the approval flow (request / approve / send back), the STATELESS send
// gate (every bypass the review found), company scoping, the settings audit.
const push = jest.fn()
jest.mock('@/lib/push-apns', () => ({ sendPushToUserBackground: (...a: unknown[]) => push(...a) }))

import { contractPriceMismatch, loadPriceStatus, logQuotePricingChange, priceFingerprint, approvePrice, quotePriceBlock, requestPriceApproval, sendPriceBack, settlePriceState } from '@/lib/quote-pricing-db'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const O = 'org-1'
const owner = { id: 'own1', role: 'admin', is_super_admin: true, active: true }
const rep = { id: 'rep1', role: 'sales_rep', is_super_admin: false, active: true }

const dbLine = (over: Record<string, unknown> = {}) => ({ org_id: O, proposal_id: 'p1', name: 'Sod pallet', quantity: 10, unit: 'pallet', unit_price: 200, line_total: 2000, pricebook_item_id: 'sod', list_price: 200, sort_order: 0, ...over })
function seed(over: { lock?: boolean; lines?: Array<Record<string, unknown>>; proposal?: Record<string, unknown> } = {}) {
  return createFakeDb({
    orgs: [{ id: O, timezone: 'America/Chicago', settings: over.lock === false ? {} : { quotePricing: { lockPrices: true, repBandPercent: 5 } } }],
    users: [
      { id: 'own1', org_id: O, full_name: 'Nathan', is_super_admin: true, active: true, role: 'admin' },
      { id: 'rep1', org_id: O, full_name: 'Riley Rep', is_super_admin: false, active: true, role: 'sales_rep' },
    ],
    proposals: [{ id: 'p1', org_id: O, created_by: 'rep1', proposal_number: 'P-7', discount_amount: 0, discount_percent: 0, tax_amount: 0, status: 'draft', ...over.proposal }],
    proposal_line_items: over.lines ?? [dbLine({ unit_price: 170, line_total: 1700, price_reason: 'match competitor' })], // 15% below list
    pricebook_items: [{ id: 'sod', org_id: O, name: 'Sod pallet', unit_price: 200 }],
    proposal_price_changes: [],
    quote_links: [{ id: 'ql1', org_id: O, proposal_id: 'p1', revoked_at: null }],
    quote_pricing_settings_log: [],
    notifications: [],
  })
}
const proposal = (db: ReturnType<typeof seed>) => db.tables.proposals[0]
const settle = (db: ReturnType<typeof seed>, actor = rep, free = false) => settlePriceState(db.client, O, 'p1', actor, free)

beforeEach(() => push.mockClear())

describe('settle on save (decided from the stored rows)', () => {
  it('a rep beyond the band: needed, the price change is logged once, and a re-save or an unrelated edit does not log it again', async () => {
    const db = seed()
    expect((await settle(db)).state).toBe('needed')
    expect(proposal(db).price_approval).toBe('needed')
    const logged = db.tables.proposal_price_changes
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ kind: 'override', list_cents: 20000, new_cents: 17000, reason: 'match competitor', by_user_id: 'rep1', org_id: O })
    await settle(db)
    expect(db.tables.proposal_price_changes).toHaveLength(1)
    // an unrelated line is added: the content changed, but the SAME override is not written a second time
    db.tables.proposal_line_items.push(dbLine({ name: 'Edging', pricebook_item_id: 'sod', quantity: 1, unit_price: 200, line_total: 200, sort_order: 1 }))
    await settle(db)
    expect(db.tables.proposal_price_changes.filter((r) => r.kind === 'override')).toHaveLength(1)
  })
  it('a rep inside the band needs nothing', async () => {
    const db = seed({ lines: [dbLine({ unit_price: 195, line_total: 1950, price_reason: 'x' })] })
    expect((await settle(db)).state).toBeNull()
    expect(proposal(db).price_approval).toBeNull()
  })
  it('an owner pricing their OWN quote past the limit is the approval itself; the stored approval names the content', async () => {
    const db = seed({ proposal: { created_by: 'own1' } })
    const r = await settle(db, owner, true)
    expect(r).toMatchObject({ state: 'approved', blocked: false })
    expect(proposal(db)).toMatchObject({ price_approval: 'approved', price_approved_by: 'own1' })
    expect(proposal(db).price_approved_fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(await quotePriceBlock(db.client, O, 'p1')).toBeNull()
  })
  it("an owner saving SOMEONE ELSE'S quote past the limit does not approve it: it stays needed until an explicit Approve", async () => {
    const db = seed() // created by rep1
    const r = await settle(db, owner, true)
    expect(r).toMatchObject({ state: 'needed', blocked: true })
    expect(await quotePriceBlock(db.client, O, 'p1')).toMatchObject({ status: 409 })
  })
  it('a re-save with NO change keeps an approval; a change voids it', async () => {
    const db = seed()
    await settle(db, owner, true)
    const fp0 = (await loadPriceStatus(db.client, O, 'p1'))?.fingerprint as string
    expect((await approvePrice(db.client, O, 'p1', owner, fp0)).ok).toBe(true)
    expect((await settle(db)).state).toBe('approved')
    db.tables.proposal_line_items[0].unit_price = 160
    db.tables.proposal_line_items[0].line_total = 1600
    expect((await settle(db)).state).toBe('needed')
    expect(proposal(db)).toMatchObject({ price_approval: 'needed', price_approved_by: null, price_approved_fingerprint: null })
  })
  it('a save that makes the quote need approval ends its live quote links (a customer holding one can no longer approve)', async () => {
    const db = seed()
    await settle(db)
    expect(db.tables.quote_links[0].revoked_at).not.toBeNull()
  })
  it('M3: a save racing another one re-reads and decides again instead of overwriting blindly', async () => {
    const db = seed()
    const real = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    let raced = false
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      const q = real(t) as { update: (...a: unknown[]) => unknown }
      if (t === 'proposals' && !raced) {
        const upd = q.update.bind(q)
        q.update = (...a: unknown[]) => {
          if (!raced) {
            raced = true
            db.tables.proposals[0].price_fingerprint = 'someone-else-saved-first'
          }
          return upd(...a)
        }
      }
      return q
    }
    const r = await settle(db)
    expect(raced).toBe(true)
    expect(r.state).toBe('needed')
    expect(proposal(db).price_fingerprint).toMatch(/^[0-9a-f]{64}$/) // the second pass landed
  })
  it('"ask again" opens only after a change: an unchanged re-save keeps the ask, an edit clears it', async () => {
    const db = seed()
    await settle(db)
    await requestPriceApproval(db.client, O, 'p1', rep)
    expect(proposal(db).price_approval_requested_at).not.toBeNull()
    await settle(db)
    expect(proposal(db).price_approval_requested_at).not.toBeNull()
    db.tables.proposal_line_items[0].unit_price = 168
    db.tables.proposal_line_items[0].line_total = 1680
    await settle(db)
    expect(proposal(db).price_approval_requested_at).toBeNull()
  })
})

describe('the send gate is stateless (recomputed from the stored lines every time)', () => {
  it('H1: a quote past the limit is blocked even when the stored state says nothing (quote saved before the lock, PUT without lines, failed settle)', async () => {
    const db = seed({ proposal: { price_approval: null, price_fingerprint: null } })
    expect(await quotePriceBlock(db.client, O, 'p1')).toMatchObject({ status: 409 })
  })
  it('H1: a pre-lock line with no stored list price is judged against the CURRENT price book', async () => {
    const db = seed({ lines: [dbLine({ unit_price: 120, line_total: 1200, list_price: null })] })
    expect(await quotePriceBlock(db.client, O, 'p1')).toMatchObject({ status: 409 })
    const ok = seed({ lines: [dbLine({ unit_price: 200, line_total: 2000, list_price: null })] })
    expect(await quotePriceBlock(ok.client, O, 'p1')).toBeNull()
  })
  it('H1: a pre-lock line whose item is gone from the price book counts as typed', async () => {
    const db = seed({ lines: [dbLine({ pricebook_item_id: 'gone', list_price: null })] })
    expect(await quotePriceBlock(db.client, O, 'p1')).toMatchObject({ status: 409 })
  })
  it('a cached "needed" or "approved" does not decide: a quote inside the limit goes out whatever the column says', async () => {
    const db = seed({ lines: [dbLine()], proposal: { price_approval: 'needed' } })
    expect(await quotePriceBlock(db.client, O, 'p1')).toBeNull()
  })
  it('a forged approval (a fingerprint that is not the content) does not clear a quote past the limit', async () => {
    const db = seed({ proposal: { price_approval: 'approved', price_approved_fingerprint: 'forged', price_approved_by: 'rep1' } })
    expect(await quotePriceBlock(db.client, O, 'p1')).toMatchObject({ status: 409, error: expect.stringMatching(/changed after the owner approved/) })
  })
  it('an approval holds only for the approved content: a line edited through ANY route voids it', async () => {
    const db = seed()
    await settle(db)
    const fp = (await loadPriceStatus(db.client, O, 'p1'))?.fingerprint as string
    expect((await approvePrice(db.client, O, 'p1', owner, fp)).ok).toBe(true)
    expect(await quotePriceBlock(db.client, O, 'p1')).toBeNull()
    db.tables.proposal_line_items[0].quantity = 12
    db.tables.proposal_line_items[0].line_total = 2040
    expect(await quotePriceBlock(db.client, O, 'p1')).toMatchObject({ status: 409 })
  })
  it('the fingerprint sees descriptions, tax and the discount (not only prices)', () => {
    const base = { discount_amount: 0, discount_percent: 0, tax_amount: 10, tax_rate: 0, tax_lines: null }
    const lines = [dbLine()] as never[]
    const fp = priceFingerprint(base, lines)
    expect(fp).toMatch(/^[0-9a-f]{64}$/)
    expect(priceFingerprint(base, [dbLine()] as never[])).toBe(fp)
    expect(priceFingerprint(base, [dbLine({ description: 'Includes delivery' })] as never[])).not.toBe(fp)
    expect(priceFingerprint({ ...base, tax_amount: 11 }, lines)).not.toBe(fp)
    expect(priceFingerprint({ ...base, discount_percent: 3 }, lines)).not.toBe(fp)
    expect(priceFingerprint(base, [dbLine({ list_price: 999 })] as never[])).toBe(fp) // the price book's price is a note, not content
  })
  it('M1: unreadable settings refuse (503), they are never read as "lock off"', async () => {
    const db = seed()
    const bad = { from: (t: string) => (t === 'orgs' ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'boom' } }) }) }) } : (db.client as unknown as { from: (t: string) => unknown }).from(t)) } as never
    expect(await quotePriceBlock(bad, O, 'p1')).toMatchObject({ status: 503 })
    expect(await settlePriceState(bad, O, 'p1', rep, false)).toMatchObject({ blocked: true, error: expect.any(String) })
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
    await settle(db)
    return db
  }
  const fpOf = async (db: ReturnType<typeof seed>) => (await loadPriceStatus(db.client, O, 'p1'))?.fingerprint as string
  it('asking rings the owners once, even on a double tap; the bell names the rep and says owners AND admins can approve', async () => {
    const db = await needed()
    expect(await requestPriceApproval(db.client, O, 'p1', rep)).toEqual({ ok: true, rang: true })
    expect(await requestPriceApproval(db.client, O, 'p1', rep)).toEqual({ ok: true, rang: false })
    expect(db.tables.notifications).toHaveLength(1)
    expect(db.tables.notifications[0]).toMatchObject({ recipient_user_id: 'own1', type: 'quote_price_approval', title: 'Riley Rep needs a price approved', link_url: '/proposals/p1' })
    expect(String(db.tables.notifications[0].body)).toMatch(/owner or admin/)
    expect(push).toHaveBeenCalledTimes(1)
  })
  it('a quote that needs nothing cannot be asked about', async () => {
    const db = seed({ lines: [dbLine()] })
    await settle(db)
    expect(await requestPriceApproval(db.client, O, 'p1', rep)).toMatchObject({ ok: false, status: 409 })
  })
  it('a quote saved before the lock can still be asked about (the stored state is brought in line)', async () => {
    const db = seed({ proposal: { price_approval: null } })
    expect(await requestPriceApproval(db.client, O, 'p1', rep)).toMatchObject({ ok: true, rang: true })
    expect(proposal(db).price_approval).toBe('needed')
  })
  it('a rep cannot approve; an owner can; a double tap approves once (one log row, one bell to the rep)', async () => {
    const db = await needed()
    const fp = await fpOf(db)
    expect(await approvePrice(db.client, O, 'p1', rep, fp)).toMatchObject({ ok: false, status: 403 })
    expect(proposal(db).price_approval).toBe('needed')
    expect(await approvePrice(db.client, O, 'p1', owner, fp)).toEqual({ ok: true, already: false })
    expect(await approvePrice(db.client, O, 'p1', owner, fp)).toEqual({ ok: true, already: true })
    expect(db.tables.proposal_price_changes.filter((r) => r.kind === 'approved')).toHaveLength(1)
    expect(db.tables.notifications.filter((n) => n.type === 'quote_price_approved')).toHaveLength(1)
    expect(proposal(db)).toMatchObject({ price_approval: 'approved', price_approved_by: 'own1', price_approved_fingerprint: fp })
  })
  it('H6: approve carries the fingerprint the approver saw; a quote changed since answers "just changed" and approves nothing', async () => {
    const db = await needed()
    const seen = await fpOf(db)
    db.tables.proposal_line_items[0].unit_price = 150 // the rep edits while the owner has the sheet open
    db.tables.proposal_line_items[0].line_total = 1500
    expect(await approvePrice(db.client, O, 'p1', owner, seen)).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/just changed/) })
    expect(await approvePrice(db.client, O, 'p1', owner, null)).toMatchObject({ ok: false, status: 400 })
    expect(proposal(db).price_approval).toBe('needed')
    expect(await quotePriceBlock(db.client, O, 'p1')).toMatchObject({ status: 409 })
  })
  it('H6: the approval write only lands if the row is as it was read (an edit between the read and the write approves nothing)', async () => {
    const db = await needed()
    const fp = await fpOf(db)
    const real = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    let raced = false
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      const q = real(t) as { update: (...a: unknown[]) => unknown }
      if (t === 'proposals' && !raced) {
        const upd = q.update.bind(q)
        q.update = (...a: unknown[]) => {
          raced = true
          db.tables.proposals[0].price_fingerprint = 'edited-meanwhile'
          return upd(...a)
        }
      }
      return q
    }
    const r = await approvePrice(db.client, O, 'p1', owner, fp)
    expect(r).toMatchObject({ ok: false, status: 409 })
    expect(proposal(db).price_approval).toBe('needed')
  })
  it('send back needs a reason, logs it and tells the rep; the quote stays blocked', async () => {
    const db = await needed()
    expect(await sendPriceBack(db.client, O, 'p1', owner, '  ')).toMatchObject({ ok: false, status: 400 })
    expect(await sendPriceBack(db.client, O, 'p1', rep, 'no')).toMatchObject({ ok: false, status: 403 })
    expect(await sendPriceBack(db.client, O, 'p1', owner, 'too low, keep it at 8%')).toEqual({ ok: true })
    expect(db.tables.proposal_price_changes.some((r) => r.kind === 'sent_back' && r.reason === 'too low, keep it at 8%')).toBe(true)
    expect(db.tables.notifications.some((n) => n.type === 'quote_price_sent_back' && n.recipient_user_id === 'rep1')).toBe(true)
    expect(await quotePriceBlock(db.client, O, 'p1')).toMatchObject({ status: 409 })
  })
  it("another company's quote is not found (approve, request, send back)", async () => {
    const db = await needed()
    expect(await approvePrice(db.client, 'org-2', 'p1', owner, 'x')).toMatchObject({ ok: false, status: 404 })
    expect(await requestPriceApproval(db.client, 'org-2', 'p1', rep)).toMatchObject({ ok: false, status: 404 })
    expect(await sendPriceBack(db.client, 'org-2', 'p1', owner, 'x')).toMatchObject({ ok: false, status: 404 })
    expect(proposal(db).price_approval).toBe('needed')
  })
  it('the status shows the whole-quote numbers, the fingerprint, the company time zone, each change with its reason and the log', async () => {
    const db = await needed()
    const s = await loadPriceStatus(db.client, O, 'p1')
    expect(s).toMatchObject({ lockOn: true, state: 'needed', timeZone: 'America/Chicago' })
    expect(s?.fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(s?.assessment).toMatchObject({ listTotalCents: 200000, quotedNetCents: 170000, belowPercent: 15 })
    expect(s?.assessment.changes[0]).toMatchObject({ reason: 'match competitor', belowPercent: 15 })
    expect(s?.log[0]).toMatchObject({ kind: 'override', byName: 'Riley Rep' })
  })
})

describe('H5: the agreement amount cannot be a way round the quote', () => {
  const total = async () => 1700_00
  const input = (over: Partial<{ proposalId: string | null; projectCost: number }> = {}) => ({ proposalId: 'p1', projectCost: 1700, ...over })
  it('lock off: nothing is checked', async () => {
    const db = seed({ lock: false })
    expect(await contractPriceMismatch(db.client, O, rep, input({ proposalId: null, projectCost: 1 }), total)).toBeNull()
  })
  it('a person who may price freely is not held to the quote', async () => {
    const db = seed()
    expect(await contractPriceMismatch(db.client, O, owner, input({ proposalId: null, projectCost: 1 }), total)).toBeNull()
  })
  it('a rep must come from a quote, and the amount must be that quote\'s own total', async () => {
    const db = seed()
    expect(await contractPriceMismatch(db.client, O, rep, input({ proposalId: null }), total)).toMatchObject({ status: 409 })
    expect(await contractPriceMismatch(db.client, O, rep, input({ projectCost: 900 }), total)).toMatchObject({ status: 409, error: expect.stringMatching(/does not match/) })
    expect(await contractPriceMismatch(db.client, O, rep, input(), total)).toBeNull()
    expect(await contractPriceMismatch(db.client, O, rep, input(), async () => null)).toMatchObject({ status: 409 })
  })
  it('a financed deal may carry the proposal\'s stored financed contract total', async () => {
    const db = seed()
    const two = async () => [1700_00, 1850_00]
    expect(await contractPriceMismatch(db.client, O, rep, input({ projectCost: 1850 }), two)).toBeNull()
    expect(await contractPriceMismatch(db.client, O, rep, input({ projectCost: 1851 }), two)).toMatchObject({ status: 409 })
  })
  it('unreadable settings refuse', async () => {
    const bad = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'x' } }) }) }) }) } as never
    expect(await contractPriceMismatch(bad, O, rep, input(), total)).toMatchObject({ status: 503 })
  })
})

describe('settings audit', () => {
  it('writes who changed what (only the values that changed), and nothing when nothing changed', async () => {
    const db = seed()
    const before = { lockPrices: true, repBandPercent: 5, repTypedLines: false }
    await logQuotePricingChange(db.client, O, { id: 'own1' }, before, { repBandPercent: 8, lockPrices: true })
    expect(db.tables.quote_pricing_settings_log).toHaveLength(1)
    expect(db.tables.quote_pricing_settings_log[0]).toMatchObject({ by_user_id: 'own1', org_id: O, changes: [{ field: 'repBandPercent', old: 5, new: 8 }] })
    await logQuotePricingChange(db.client, O, { id: 'own1' }, before, { lockPrices: true })
    expect(db.tables.quote_pricing_settings_log).toHaveLength(1)
  })
})
