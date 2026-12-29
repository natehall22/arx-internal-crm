/** @jest-environment node */
/** Trade bills, the pure rules: what is owed, how a bill reads, and that an order and its bill are never counted as two. */
import { harnessBills } from '@/e2e/bills-fixtures'
import { buildBudgetView, DEFAULT_COST_CODES } from '@/lib/cost-codes'
import { bidSections, billPill, billState, billTotals, creditLeftCents, houseByCode, owedCents, payableCents, sortBills, withHouse, type HouseBill, type HouseOrder } from '@/lib/trade-bills'
import { knownCode, mainCode } from '@/lib/trade-bills-ready'

const T = '2026-12-28'
const b = (over: object = {}) => ({ isCredit: false, amountCents: 100000, settledCents: 0, heldCents: 0, dueDate: null as string | null, ...over })

describe('one bill', () => {
  it('owed, held and what can be paid now', () => {
    expect([owedCents(b()), payableCents(b({ heldCents: 10000 })), payableCents(b({ heldCents: 10000, settledCents: 90000 })), owedCents(b({ isCredit: true })), creditLeftCents(b({ isCredit: true, settledCents: 40000 }))]).toEqual([100000, 90000, 0, 0, 60000])
  })
  it.each([
    [{}, 'open', 'No due date'],
    [{ settledCents: 1 }, 'open', 'Part paid'],
    [{ dueDate: '2026-12-27' }, 'overdue', '1 day late'],
    [{ dueDate: '2026-12-20' }, 'overdue', '8 days late'],
    [{ dueDate: T }, 'due_soon', 'Due today'],
    [{ dueDate: '2026-12-29' }, 'due_soon', 'Due tomorrow'],
    [{ dueDate: '2027-01-04' }, 'due_soon', 'Due Jan 4, 2027'],
    [{ dueDate: '2027-01-05' }, 'open', 'Due Jan 5, 2027'],
    [{ dueDate: '2026-12-01', settledCents: 100000 }, 'paid', 'Paid'],
    [{ dueDate: '2026-12-01', settledCents: 90000, heldCents: 10000 }, 'held', 'Paid, less held'],
    [{ isCredit: true, dueDate: '2026-12-01' }, 'credit', 'Credit'],
    [{ isCredit: true, settledCents: 100000 }, 'credit', 'Credit used'],
  ])('%j reads %s, "%s"', (over, state, words) => {
    expect([billState(b(over), T), billPill(b(over), T)]).toEqual([state, words])
  })
  it('late first, paid last; totals add only what each means', () => {
    const { bills } = harnessBills()
    expect(sortBills([...bills].reverse(), T).map((x) => x.id)).toEqual(['b1', 'b2', 'b3', 'b4', 'b5'])
    expect(billTotals(bills, T)).toEqual({ owedCents: 840000 + 960000 + 1475050, okCents: 840000 + 864000, overdueCents: 840000, heldCents: 96000, creditCents: 45000 })
  })
})

describe('the house', () => {
  const line = (code: string | null, dollars: number, costType = 'subcontractor') => ({ costCode: code, costType, totalCents: dollars * 100 })
  const order = (id: string, lines: HouseOrder['lines'], status = 'sent'): HouseOrder => ({ id, status, lines })
  const bill = (orderId: string, code: string | null, dollars: number, over: Partial<HouseBill> = {}): HouseBill => ({ orderId, costCode: code, costType: 'subcontractor', isCredit: false, amountCents: dollars * 100, paidCents: 0, ...over })
  const come = (o: HouseOrder[], bs: HouseBill[]) => Object.fromEntries(Array.from(houseByCode(o, bs)).map(([k, v]) => [k, v.toComeCents / 100]))

  it('ordered, part billed, billed over, credited', () => {
    const o = [order('a', [line('sub', 1000)])]
    expect(come(o, [])).toEqual({ sub: 1000 })
    expect(come(o, [bill('a', 'sub', 400)])).toEqual({ sub: 600 })
    expect(come(o, [bill('a', 'sub', 1200)])).toEqual({ sub: 0 })
    expect(come(o, [bill('a', 'sub', 1000), bill('a', 'sub', 100, { isCredit: true })])).toEqual({ sub: 100 })
  })
  it('a bill under another code still uses up its order; draft, cancelled and fully billed orders bring nothing', () => {
    expect(come([order('a', [line('sub', 1000)])], [bill('a', 'labor', 1000)])).toEqual({ sub: 0, labor: 0 })
    expect(come([order('a', [line('sub', 500)], 'draft'), order('b', [line('sub', 500)], 'cancelled'), order('c', [line('sub', 500)], 'billed')], [bill('c', 'sub', 499.5)])).toEqual({ sub: 0 })
  })
  it('several codes on one order: what is to come adds up to the order less its bills, to the cent', () => {
    const o = [order('a', [line('sub', 333.33), line('labor', 333.33), line('materials', 333.34)])]
    for (const billed of [0, 0.01, 100, 333.33, 700, 999.99, 1000]) {
      const m = houseByCode(o, billed ? [bill('a', 'sub', billed)] : [])
      expect(Array.from(m.values()).reduce((a, x) => a + x.toComeCents, 0)).toBe(Math.round((1000 - billed) * 100))
      expect(Array.from(m.values()).every((x) => x.toComeCents >= 0)).toBe(true)
    }
  })
  it('a line with no code falls under its type, as the cost list does', () => {
    expect(come([order('a', [line(null, 10, 'material')])], [])).toEqual({ materials: 10 })
  })
  it('left = budget less spent less what is to come; paying changes only Paid; a code with only an order still shows', () => {
    const codes = [...DEFAULT_COST_CODES]
    const view = buildBudgetView({ codes, budgets: [{ cost_code: 'sub', amount: 1000 }], lines: [{ amount: 400, cost_type: 'subcontractor', cost_code: 'sub' }] })
    const orders = [order('a', [line('sub', 900), line('gone_code', 50)])]
    const at = (paid: number) => withHouse(view, codes, Object.fromEntries(houseByCode(orders, [bill('a', 'sub', 400, { paidCents: paid })])))
    const before = at(0)
    expect(before.rows.find((r) => r.code === 'sub')).toMatchObject({ actual: 400, orderedCents: 90000, billedCents: 40000, toComeCents: 50000, leftCents: 10000, state: 'near' })
    expect(before.rows.find((r) => r.code === 'gone_code')).toMatchObject({ budget: null, orderedCents: 5000, leftCents: null })
    const after = at(40000)
    expect(after.totals).toEqual({ ...before.totals, paidCents: 40000 })
  })
})

describe('cost codes and the bid', () => {
  const codes = [...DEFAULT_COST_CODES, { code: 'framing', label: 'Framing & lumber', costType: 'subcontractor', active: true }]
  it('a typed code is matched by code or name, else left to its type; the order’s main code is where most of the money is', () => {
    expect([knownCode('framing', codes), knownCode('Framing & Lumber', codes), knownCode('03-100', codes), knownCode(' ', codes)]).toEqual(['framing', 'framing', null, null])
    expect(mainCode([{ costCode: '03-100', costType: 'material', quantity: 2, unitCostCents: 500 }, { costCode: 'framing', costType: 'subcontractor', quantity: 1, unitCostCents: 999 }], codes)).toBe('materials')
    expect(mainCode([], codes)).toBeNull()
  })
  it('a section with one unknown cost has no cost at all: the price is never offered as the budget', () => {
    expect(bidSections([
      { section: 'Labor', name: 'a', priceCents: 200, costCents: 100 },
      { section: 'Labor', name: 'b', priceCents: 200, costCents: 50 },
      { section: 'Framing', name: 'c', priceCents: 900, costCents: 500 },
      { section: 'Framing', name: 'd', priceCents: 900, costCents: null },
    ], codes)).toEqual([
      { section: 'Labor', priceCents: 400, costCents: 150, missing: 0, code: 'labor' },
      { section: 'Framing', priceCents: 1800, costCents: null, missing: 1, code: null },
    ])
  })
})
