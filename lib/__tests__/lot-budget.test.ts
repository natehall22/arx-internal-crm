import { billedByLot, budgetCountText, budgetLineText, lotBudgetOf, parseBudgetInput, type BudgetInvoiceRow } from '@/lib/lot-budget'

const inv = (id: string, job_id: string, status: string | null, total_cents: number, tax_cents = 0, billed_to_job_id: string | null = null): BudgetInvoiceRow => ({ id, job_id, status, total_cents, tax_cents, billed_to_job_id })

describe('lotBudgetOf', () => {
  it('a blank budget is unknown and never warns, whatever was billed', () => {
    expect(lotBudgetOf(null, 999_999)).toEqual({ budgetCents: null, billedCents: 999_999, leftCents: null, status: 'unknown' })
    expect(lotBudgetOf(undefined, 0).status).toBe('unknown')
  })
  it('ok above the low line, low at exactly 15% left, over past zero (cents exact)', () => {
    expect(lotBudgetOf(250_000, 212_499)).toMatchObject({ leftCents: 37_501, status: 'ok' })
    expect(lotBudgetOf(250_000, 212_500)).toMatchObject({ leftCents: 37_500, status: 'low' })
    expect(lotBudgetOf(250_000, 250_000)).toMatchObject({ leftCents: 0, status: 'low' })
    expect(lotBudgetOf(250_000, 250_001)).toMatchObject({ leftCents: -1, status: 'over' })
  })
  it('honours a different low percent', () => {
    expect(lotBudgetOf(100_000, 75_000, 25).status).toBe('low')
    expect(lotBudgetOf(100_000, 74_999, 25).status).toBe('ok')
  })
  it('a $0 budget is known: over as soon as anything is billed', () => {
    expect(lotBudgetOf(0, 1).status).toBe('over')
  })
})

describe('billedByLot', () => {
  it('counts issued invoices before tax; draft and void are excluded', () => {
    const rows = [inv('a', 'L1', 'sent', 10_000, 700), inv('b', 'L1', 'paid', 5_000), inv('c', 'L1', 'partial', 1_000, 70), inv('d', 'L1', 'draft', 50_000), inv('e', 'L1', 'void', 50_000)]
    expect(billedByLot(rows, ['L1']).get('L1')).toBe(9_300 + 5_000 + 930)
  })
  it('follows the shared invoice rules: a missing status counts as issued, a negative tax counts as 0', () => {
    expect(billedByLot([inv('a', 'L1', null, 3_000), inv('b', 'L1', 'sent', 1_000, -50)], ['L1']).get('L1')).toBe(4_000)
  })
  it('an invoice billed to another lot’s PO counts there, not on its own job', () => {
    const rows = [inv('a', 'L190', 'sent', 4_000, 0, 'L263'), inv('b', 'L263', 'sent', 1_000)]
    const m = billedByLot(rows, ['L190', 'L263'])
    expect(m.get('L190')).toBe(0)
    expect(m.get('L263')).toBe(5_000)
  })
  it('the same invoice read twice counts once; lots not asked for are ignored', () => {
    const a = inv('a', 'L1', 'sent', 2_000)
    const m = billedByLot([a, a, inv('x', 'L9', 'sent', 7)], ['L1'])
    expect(m.get('L1')).toBe(2_000)
    expect(m.has('L9')).toBe(false)
  })
})

describe('text and input', () => {
  it('counts only low and over lots', () => {
    expect(budgetCountText([lotBudgetOf(null, 5), lotBudgetOf(100, 90), lotBudgetOf(100, 95), lotBudgetOf(100, 101), null])).toBe('2 lots low on budget · 1 over budget')
    expect(budgetCountText([lotBudgetOf(null, 5)])).toBe('')
  })
  it('the line says Left or Over by; nothing for unknown', () => {
    expect(budgetLineText(lotBudgetOf(250_000, 220_000))).toBe('Budget $2,500.00 · Billed $2,200.00 · Left $300.00')
    expect(budgetLineText(lotBudgetOf(100_00, 125_50))).toBe('Budget $100.00 · Billed $125.50 · Over by $25.50')
    expect(budgetLineText(lotBudgetOf(null, 1))).toBeNull()
  })
  it('blank clears (never $0); dollars parse to exact cents; junk refused', () => {
    expect(parseBudgetInput('')).toEqual({ ok: true, cents: null })
    expect(parseBudgetInput(null)).toEqual({ ok: true, cents: null })
    expect(parseBudgetInput('$12,500.10')).toEqual({ ok: true, cents: 1_250_010 })
    expect(parseBudgetInput('0')).toEqual({ ok: true, cents: 0 })
    expect(parseBudgetInput('abc').ok).toBe(false)
    expect(parseBudgetInput('-5').ok).toBe(false)
  })
})
