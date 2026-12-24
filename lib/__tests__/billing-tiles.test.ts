import { moneyTiles, unpaidTotals } from '@/lib/billing-tiles'

const rows = [
  { balanceCents: 100000, dueAt: '2026-11-20T00:00:00Z' }, // 12 days late
  { balanceCents: 25050, dueAt: '2026-12-02T00:00:00Z' }, // due today: not late
  { balanceCents: 5000, dueAt: null }, // no due day: not late
  { balanceCents: 70000, dueAt: '2026-12-10' }, // not due yet
]

describe('money tiles', () => {
  it('unpaid and overdue come from the one unpaid list: overdue = a balance past its due day in the company day', () => {
    expect(unpaidTotals(rows, '2026-12-02')).toEqual({ owedCents: 200050, count: 4, overdueCents: 100000, overdueCount: 1 })
  })
  it('four tiles for a service company that sees financials, each with the list behind it', () => {
    const t = moneyTiles({ unpaid: unpaidTotals(rows, '2026-12-02'), unpaidCapped: false, readyToBill: 6, billed7dCents: 880000 })
    expect(t.map((x) => [x.label, x.value])).toEqual([['Unpaid', '$2,001'], ['Overdue', '$1,000'], ['Ready to bill', 6], ['Billed, last 7 days', '$8,800']])
    expect(t.map((x) => x.href)).toEqual(['/billing', '/billing?view=all&show=overdue', '/billing?view=ready', '/billing?view=all'])
    expect(t[1].tone).toBe('bad')
    expect(t[0].hint).toBe('4 invoices')
  })
  it('a company without service plans gets no Ready tile; without reports:financials no Billed tile (money gates as on Today)', () => {
    const t = moneyTiles({ unpaid: unpaidTotals([], '2026-12-02'), unpaidCapped: false, readyToBill: undefined, billed7dCents: undefined })
    expect(t.map((x) => x.key)).toEqual(['unpaid', 'overdue'])
    expect(t[0].value).toBe('$0')
    expect(t[1].tone).toBeUndefined()
  })
  it('a number that could not load is a dash, never a false 0; a capped read says "+"', () => {
    const t = moneyTiles({ unpaid: null, unpaidCapped: false, readyToBill: null, billed7dCents: null })
    expect(t.map((x) => x.value)).toEqual([null, null, null, null])
    const c = moneyTiles({ unpaid: unpaidTotals(rows, '2026-12-02'), unpaidCapped: true, readyToBill: undefined, billed7dCents: undefined })
    expect(c[0].value).toBe('$2,001+')
  })
})
