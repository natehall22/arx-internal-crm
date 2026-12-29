/** The funding plan's own arithmetic (lib/funding/plan.ts) and the schedule rule for added days. The database side: money-e2e/d-funding. */
import { harnessFunding } from '@/e2e/funding-fixtures'
import { buildFundingView, heldFor, owingPayerId, splitEvenly, type FundingInvoice, type FundingLineRow, type FundingPayer } from '@/lib/funding/plan'
import { DEFAULT_ORG_FEATURES, resolveOrgFeatures } from '@/lib/org-features'
import { addDaysToSchedule } from '@/lib/job-schedule'

const payer = (id: string, kind: FundingPayer['kind'], held_bps = 0): FundingPayer => ({ id, kind, name: id, contact_name: null, contact_email: null, contact_phone: null, loan_number: null, held_bps, pays: 'us', version: 1 })
const line = (id: string, payer_id: string, amount_cents: number, more: Partial<FundingLineRow> = {}): FundingLineRow => ({ id, payer_id, kind: 'draw', label: id, amount_cents, held_cents: null, asked_cents: null, approved_cents: null, stage_key: null, change_order_id: null, held_from_payer_id: null, adopted: false, asked_on: null, approved_on: null, short_payer_id: null, sort_order: 0, version: 1, created_at: id, ...more })
const inv = (lineId: string, totalCents: number, more: Partial<FundingInvoice> = {}): FundingInvoice => ({ id: `i${lineId}`, number: lineId, status: 'sent', totalCents, taxCents: 0, owedCents: totalCents, dueAt: null, emailed: true, lineId, description: null, extraWork: false, ...more })
const view = (o: { contract?: number; lines?: FundingLineRow[]; invoices?: FundingInvoice[]; cos?: number[] }) =>
  buildFundingView({ contractCents: o.contract ?? 100000, inCents: 0, payers: [payer('bank', 'bank', 1000), payer('buyer', 'buyer')], lines: o.lines ?? [], invoices: o.invoices ?? [], changeOrders: (o.cos ?? []).map((deltaCents, i) => ({ id: `c${i}`, number: `CO-${i}`, description: null, deltaCents, payerId: null })), stages: [] })

it('the plan’s own example', () => {
  const s = harnessFunding('full')
  expect(s.ready && s.view).toMatchObject({ contractCents: 51200000, askedCents: 9500000, heldCents: 2850000, billedUnpaidCents: 1200000, notPlacedCents: 0 })
})

it('billed + held is the line exactly, for every percent and amount', () => {
  for (let i = 0; i < 5000; i++) {
    const amount = 1 + ((i * 7919) % 99999999)
    const held = heldFor('draw', amount, (i * 37) % 5001)
    expect(Number.isInteger(held) && held >= 0 && held <= amount).toBe(true)
  }
  expect([heldFor('draw', 5, 1000), heldFor('draw', 4, 1000), heldFor('deposit', 1000, 1000), heldFor('final', 1000, 1000), heldFor('release', 1000, 1000)]).toEqual([1, 0, 0, 0, 0])
})

it('a split adds up, whatever the count', () => {
  for (const [total, n] of [[100000, 3], [1, 2], [47500000, 5], [999, 7]]) expect(splitEvenly(total, n).reduce((a, b) => a + b, 0)).toBe(total)
})

it('invoice tax is on top: it never reads as a difference with the plan', () => {
  const v = view({ lines: [line('a', 'buyer', 100000)], invoices: [inv('a', 107000, { taxCents: 7000, owedCents: 107000 })] })
  expect(v.lines[0]).toMatchObject({ invoiceDiffCents: 0, state: 'billed', invoice: { billedCents: 100000 } })
})

it('a lot’s extra-work invoice is never “not on the plan”; another one is', () => {
  const v = view({ invoices: [inv('x', 500, { lineId: null, extraWork: true }), inv('y', 600, { lineId: null })] })
  expect(v.otherInvoices.map((i) => i.number)).toEqual(['y'])
})

it('change orders are offered only while the plan is short, a credit never', () => {
  expect(view({ contract: 100000, lines: [line('a', 'bank', 100000)], cos: [5000] }).changeOrdersToPlace).toEqual([])
  expect(view({ contract: 104000, lines: [line('a', 'bank', 100000)], cos: [-1000, 5000, 5000] }).changeOrdersToPlace.map((c) => [c.id, c.placeCents])).toEqual([['c1', 4000]])
})

it('too much on the plan: lower, then pull back, then less held; owed back only when more is billed than the contract', () => {
  const draw = (id: string, more: Partial<FundingLineRow> = {}) => line(id, 'bank', 100000, { held_cents: 10000, asked_on: '2026-01-01', ...more })
  const ok = { approved_on: '2026-01-02' }
  // Draw a billed 90,000 and holds 10,000; draw b only asked for.
  const o = (contract: number) => view({ contract, lines: [draw('a', ok), draw('b')], invoices: [inv('a', 90000)] }).over
  expect(o(195000)).toMatchObject({ cents: 5000, lowerCents: 0, pullBack: [{ label: 'b' }], pullBackCents: 5000, held: [], owedBackCents: 0 })
  expect(o(95000)).toMatchObject({ cents: 105000, pullBackCents: 100000, held: [{ payerId: 'bank', cents: 5000 }], owedBackCents: 0 })
  expect(o(85000)).toMatchObject({ held: [{ cents: 10000 }], owedBackCents: 5000 })
})

it('all held money is on its own line already: the box says to lower that line, then what the bank holds', () => {
  const draw = line('a', 'bank', 100000, { held_cents: 10000, asked_on: '2026-01-01', approved_on: '2026-01-02' })
  const back = (cents: number, more: Partial<FundingLineRow> = {}) => line('Held money', 'bank', cents, { kind: 'release', held_from_payer_id: 'bank', held_cents: 0, ...more })
  const o = (l: FundingLineRow) => view({ contract: 95000, lines: [draw, l], invoices: [inv('a', 90000)] }).over
  expect(o(back(10000))).toMatchObject({ cents: 5000, held: [], heldLines: [{ label: 'Held money', cents: 5000, asked: false }], owedBackCents: 0 })
  expect(o(back(10000, { asked_on: '2026-01-05' }))!.heldLines).toMatchObject([{ asked: true }])
  expect(o(back(7000))).toMatchObject({ held: [{ cents: 3000 }], heldLines: [{ cents: 2000 }] })
  // Lowered by that much, the next step is the bank's held money.
  expect(o(back(5000))).toMatchObject({ held: [{ cents: 5000 }], heldLines: [] })
})

it('held money counts only once its draw is billed, and drops as it is given back', () => {
  const draw = line('a', 'bank', 100000, { held_cents: 10000, asked_on: '2026-01-01', approved_on: '2026-01-02' })
  const back = line('r', 'bank', 4000, { kind: 'release', held_from_payer_id: 'bank', held_cents: 0 })
  expect(view({ lines: [draw] }).heldCents).toBe(0)
  expect(view({ lines: [draw], invoices: [inv('a', 90000)] })).toMatchObject({ heldCents: 10000, notPlacedCents: 0 })
  const waiting = view({ lines: [draw, back], invoices: [inv('a', 90000)] })
  expect([waiting.heldCents, waiting.payers[0].releasableCents, waiting.notPlacedCents]).toEqual([10000, 6000, 0])
  expect(view({ lines: [draw, back], invoices: [inv('a', 90000), inv('r', 4000)] }).heldCents).toBe(6000)
})

it('on for the home builder profile only, and only with project tools', () => {
  expect(DEFAULT_ORG_FEATURES.fundingPlan).toBe(false)
  const on = (settings: unknown) => resolveOrgFeatures(settings as never, null).fundingPlan
  for (const id of ['roofing', 'lawn_landscape', 'exterior_cleaning', 'service_trades']) expect([id, on({ profile: { id } })]).toEqual([id, false])
  expect(on({})).toBe(false)
  expect(on({ profile: { id: 'home_builder' } })).toBe(true)
  expect(on({ profile: { id: 'home_builder' }, features: { projectTools: false } })).toBe(false)
})

it('added days move only the steps not started yet, in work days', () => {
  const s = (key: string, start: string, doneAt: string | null = null) => ({ key, name: key, trade: null, start, workdays: 2, dependsOn: [], doneAt })
  const list = [s('done', '2027-03-08', 'x'), s('today', '2027-03-01'), s('fri', '2027-03-05')]
  expect(addDaysToSchedule(list, 1, '2027-03-01').map((x) => x.start)).toEqual(['2027-03-08', '2027-03-01', '2027-03-08'])
  expect(addDaysToSchedule(list, 0, '2027-03-01')).toEqual(list)
})

it('whoever is marked for the rest owes it only while money is on the invoice', () => {
  const l = { payer_id: 'bank', short_payer_id: 'buyer' }
  expect(['partially_paid', 'paid'].map((x) => owingPayerId(l, x))).toEqual(['buyer', 'buyer'])
  expect([null, 'draft', 'sent', 'void'].map((x) => owingPayerId(l, x))).toEqual(['bank', 'bank', 'bank', 'bank'])
  expect(owingPayerId({ payer_id: 'bank', short_payer_id: null }, 'paid')).toBe('bank')
})
