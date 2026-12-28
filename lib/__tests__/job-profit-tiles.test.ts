import { applyTableFilters } from '@/components/ui/data-table'
import {
  PROFIT_FILTERS,
  computeProfitTotals,
  profitCompare,
  profitRowMatchesSearch,
  profitStateFromParams,
  profitTicker,
  profitTiles,
  visibleProfitRows,
  type ProfitRow,
} from '@/lib/job-profit-tiles'
import { tickerMonthDays } from '@/lib/ticker-windows'

const row = (o: Partial<ProfitRow> & { id: string }): ProfitRow => ({
  jobNumber: o.id, customerName: `Cust ${o.id}`, address: '1 Main St', saleDate: '2026-10-05', saleAmount: 10000, financeCost: 0,
  commissionBase: 10000, materials: 0, labor: 0, misc: 0, totalExpenses: 6000, commission: 1000, commissionNote: null, grossProfit: 3000, grossPercent: 30,
  notes: null, status: 'Sold', unreviewed: false, jobStatus: 'sold', callCenter: false, ...o,
})
const MONTH = { monthStart: '2026-10-01', today: '2026-10-15', prevStart: '2026-09-01', prevEnd: '2026-09-15' }

const ROWS: ProfitRow[] = [
  row({ id: 'a', saleDate: '2026-10-02' }),
  row({ id: 'b', saleDate: '2026-10-10', saleAmount: 20000, totalExpenses: 12000, grossProfit: 6000, commission: 2000 }),
  row({ id: 'c', saleDate: '2026-09-05', saleAmount: 8000, totalExpenses: 5000, grossProfit: 1000, grossPercent: 12.5, commission: null }),
  row({ id: 'd', saleDate: '2026-09-20' }), // last month, but after the same-days cut-off
  row({ id: 'e', saleDate: '2026-10-03', jobStatus: 'cancelled' }),
  row({ id: 'f', saleDate: null }),
]

describe('month-so-far window', () => {
  it('this month to today against the same days of last month, never past its last day', () => {
    expect(tickerMonthDays('America/New_York', new Date('2026-10-15T16:00:00Z'))).toEqual(MONTH)
    expect(tickerMonthDays('America/New_York', new Date('2026-03-31T16:00:00Z'))).toEqual({ monthStart: '2026-03-01', today: '2026-03-31', prevStart: '2026-02-01', prevEnd: '2026-02-28' })
    expect(tickerMonthDays('America/New_York', new Date('2026-01-10T16:00:00Z')).prevStart).toBe('2025-12-01')
  })
  it('uses the company calendar day (late evening is still today, even when UTC is tomorrow)', () => {
    expect(tickerMonthDays('America/New_York', new Date('2026-11-01T02:30:00Z')).today).toBe('2026-10-31')
  })
})

describe('the one bar', () => {
  it('cancelled jobs stay out until asked for by name; the old status choices still mean what they did', () => {
    expect(visibleProfitRows(ROWS, {}, '').map((r) => r.id)).toEqual(['a', 'b', 'c', 'd', 'f'])
    expect(visibleProfitRows(ROWS, { jstatus: 'cancelled' }, '').map((r) => r.id)).toEqual(['e'])
    expect(visibleProfitRows([row({ id: 'x', jobStatus: 'collected' }), row({ id: 'y', jobStatus: 'in_progress' })], { jstatus: 'closed' }, '').map((r) => r.id)).toEqual(['x'])
    expect(visibleProfitRows([row({ id: 'x', jobStatus: 'collected' }), row({ id: 'y', jobStatus: 'in_progress' })], { jstatus: 'open' }, '').map((r) => r.id)).toEqual(['y'])
  })
  it('dates are inclusive and a job with no sale date never matches a date', () => {
    expect(visibleProfitRows(ROWS, { from: '2026-10-02', to: '2026-10-10' }, '').map((r) => r.id)).toEqual(['a', 'b'])
    expect(visibleProfitRows(ROWS, { from: '2026-09-01' }, '').map((r) => r.id)).not.toContain('f')
  })
  it('keeps the saved-view keys that already existed', () => {
    for (const k of ['status', 'margin', 'recon', 'costs']) expect(PROFIT_FILTERS.map((f) => f.key)).toContain(k)
    expect(visibleProfitRows(ROWS, { margin: 'low' }, '').map((r) => r.id)).toEqual(['c'])
    expect(visibleProfitRows(ROWS, { priced: 'unpriced' }, '').map((r) => r.id)).toEqual(['c'])
  })
  it('an extra key in an old saved view is ignored by the table rule', () => {
    expect(applyTableFilters(ROWS, PROFIT_FILTERS, { nonsense: 'x' }).length).toBe(5)
  })
  it('search looks in job, customer, address, notes and status only (never in the dollar columns)', () => {
    expect(profitRowMatchesSearch(row({ id: 'a', saleAmount: 16325 }), '16325')).toBe(false)
    expect(profitRowMatchesSearch(row({ id: 'a', notes: 'Dumpster on street' }), 'DUMPSTER')).toBe(true)
  })
  it('old top-bar links open the same filters; junk is ignored', () => {
    expect(profitStateFromParams({ status: 'open', from: '2026-10-01', to: '2026-10-31', source: 'call_center', q: ' gaines ' })).toEqual({ filters: { jstatus: 'open', from: '2026-10-01', to: '2026-10-31', source: 'call_center' }, search: 'gaines' })
    expect(profitStateFromParams({ status: 'all', from: 'tomorrow', source: 'x' })).toEqual({ filters: {}, search: '' })
  })
})

describe('totals and the ticker', () => {
  it('gross profit and margin count only jobs payroll could price', () => {
    const t = computeProfitTotals(ROWS.filter((r) => r.id === 'a' || r.id === 'c'))
    expect(t).toMatchObject({ count: 2, contract: 18000, gross: 4000, grossBase: 18000, unpriced: 1, commission: 1000 })
    expect(t.margin).toBeCloseTo(22.2, 1)
    expect(computeProfitTotals([row({ id: 'z', grossProfit: null })]).margin).toBeNull()
  })
  it('no dates: month so far against the same days last month, from the very rows the list holds', () => {
    const t = profitTicker(ROWS, {}, '', MONTH, null)
    expect(t.vs).toBe('this month vs same days last month')
    expect(t.listed.count).toBe(5)
    expect(t.period.contract).toBe(30000) // a + b (the cancelled one is out)
    expect(t.previous?.contract).toBe(8000) // c only: d is after Sep 15
  })
  it('dates chosen: the window before it, of the same length', () => {
    expect(profitCompare({ from: '2026-10-01', to: '2026-10-10' }, MONTH)).toEqual({ cur: { start: '2026-10-01', end: '2026-10-10' }, prev: { start: '2026-09-21', end: '2026-09-30' }, vs: 'vs the 10 days before', monthOnly: false })
    const t = profitTicker(ROWS, { from: '2026-09-01', to: '2026-09-30' }, '', MONTH, null)
    expect(t.period.contract).toBe(18000)
    expect(t.previous?.count).toBe(0) // August has none: previous is a real zero, not a missing number
  })
  it('only a To date, backwards dates, or a window the loader did not reach: no change line', () => {
    expect(profitTicker(ROWS, { to: '2026-10-10' }, '', MONTH, null).previous).toBeNull()
    expect(profitTicker(ROWS, { from: '2026-10-10', to: '2026-10-01' }, '', MONTH, null).previous).toBeNull()
    expect(profitTicker(ROWS, {}, '', MONTH, '2026-09-10').previous).toBeNull()
  })
  it('the previous period follows the other filters (here: unpriced only)', () => {
    const t = profitTicker(ROWS, { priced: 'unpriced' }, '', MONTH, null)
    expect(t.period.count).toBe(0)
    expect(t.previous?.count).toBe(1)
  })
  it('tiles: one per figure, value = the list, costs down is good, Commission opens the unpriced jobs', () => {
    const tiles = profitTiles(profitTicker(ROWS, {}, '', MONTH, null), {})
    expect(tiles.map((t) => t.label)).toEqual(['Contract', 'Finance costs', 'Expenses', 'Profit before commission', 'Profit after commission', 'Margin after commission', 'Commission'])
    expect(tiles[0].value).toBe('$58,000.00')
    expect(tiles[2].compare?.lowerIsBetter).toBe(true)
    expect(tiles[6].href).toBe('/admin/job-profit-tracker?priced=unpriced')
    expect(tiles[5].href).toBe('/admin/job-profit-tracker?margin=low')
  })
  it('no previous number: no change on any tile', () => {
    const tiles = profitTiles(profitTicker(ROWS, { to: '2026-10-10' }, '', MONTH, null), { to: '2026-10-10' })
    expect(tiles.every((t) => !t.compare && !t.trend)).toBe(true)
  })
  it('call center labels and the tap-through keep the window', () => {
    const chosen = { source: 'call_center', from: '2026-10-01', to: '2026-10-10', jstatus: 'open' }
    const tiles = profitTiles(profitTicker(ROWS, chosen, '', MONTH, null), chosen)
    expect(tiles[0].label).toBe('Call Center Contract')
    expect(tiles[5].href).toBe('/admin/job-profit-tracker?from=2026-10-01&to=2026-10-10&status=open&source=call_center&margin=low')
  })

  it('no change line on profit, margin or commission when payroll could not price jobs, or the windows have different unpriced counts', () => {
    // ROWS: last month holds one unpriced job, this month none -> the three money lines are withheld, contract/expenses keep theirs.
    const t = profitTiles(profitTicker(ROWS, {}, '', MONTH, null), {})
    expect(t.find((x) => x.key === 'contract')?.compare).toBeTruthy()
    for (const k of ['gross', 'commission']) expect(t.find((x) => x.key === k)?.compare).toBeUndefined()
    expect(t.find((x) => x.key === 'margin')?.trend).toBeUndefined()
    // Fully priced both sides: the lines are back.
    const priced = ROWS.map((r) => (r.id === 'c' ? { ...r, commission: 500, grossProfit: 1000 } : r))
    const ok = profitTiles(profitTicker(priced, {}, '', MONTH, null), {})
    expect(ok.find((x) => x.key === 'gross')?.compare).toBeTruthy()
    expect(ok.find((x) => x.key === 'commission')?.compare).toBeTruthy()
    // Payroll down: withheld even though the numbers look priced.
    const down = profitTiles(profitTicker(priced, {}, '', MONTH, null, true), {})
    for (const k of ['gross', 'commission']) expect(down.find((x) => x.key === k)?.compare).toBeUndefined()
    expect(down.find((x) => x.key === 'margin')?.trend).toBeUndefined()
    expect(down.find((x) => x.key === 'expenses')?.compare).toBeTruthy()
  })
  it('a cancelled job with nothing paid is not an unpriced gap; one with a paid commission still counts its commission', () => {
    const cancelled = [row({ id: 'k', jobStatus: 'cancelled', commission: null, grossProfit: null }), row({ id: 'l', jobStatus: 'cancelled', commission: 700 })]
    expect(computeProfitTotals(cancelled)).toMatchObject({ unpriced: 0, commission: 700 })
    expect(visibleProfitRows(cancelled, { jstatus: 'cancelled', priced: 'unpriced' }, '')).toEqual([])
    expect(visibleProfitRows(cancelled, { jstatus: 'cancelled', priced: 'priced' }, '').map((r) => r.id)).toEqual(['l'])
  })
  it('with no dates the sub-label says what the change line is about; with dates it does not', () => {
    const priced = ROWS.map((r) => (r.id === 'c' ? { ...r, commission: 500, grossProfit: 1000 } : r))
    const t = profitTiles(profitTicker(priced, {}, '', MONTH, null), {})
    expect(t[0].hint).toBe('5 jobs listed · This month so far: $30,000.00')
    expect(t[2].hint).toBe('This month so far: $18,000.00')
    const dated = profitTiles(profitTicker(priced, { from: '2026-10-01', to: '2026-10-15' }, '', MONTH, null), { from: '2026-10-01', to: '2026-10-15' })
    expect(dated[0].hint).toBe('2 jobs listed')
  })
  it('a tile tap keeps the whole bar: search, tracker, reconciled, cost lines, dates, job status, source', () => {
    const chosen = { from: '2026-10-01', jstatus: 'open', source: 'call_center', status: 'Sold', recon: 'open', costs: 'unreviewed' }
    const href = profitTiles(profitTicker(ROWS, chosen, 'gaines', MONTH, null), chosen, 'gaines')[5].href!
    const q = new URL(href, 'http://x').searchParams
    expect(Object.fromEntries(q)).toEqual({ from: '2026-10-01', status: 'open', source: 'call_center', tracker: 'Sold', recon: 'open', costs: 'unreviewed', q: 'gaines', margin: 'low' })
    // ...and opens the same bar.
    expect(profitStateFromParams(Object.fromEntries(q))).toEqual({ filters: { from: '2026-10-01', jstatus: 'open', source: 'call_center', status: 'Sold', recon: 'open', costs: 'unreviewed', margin: 'low' }, search: 'gaines' })
  })
})
