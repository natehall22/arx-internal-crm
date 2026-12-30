/**
 * The job profit tracker's layout: one summary with both profits, one "what is missing" line, one Filters button with chips,
 * rows that open in place. The numbers must follow the list under every filter, and old saved views must still work.
 * @jest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import JobProfitTable from '@/components/admin/JobProfitTable'
import { formatMoney } from '@/lib/format'
import { PROFIT_FILTERS, PROFIT_SYSTEM_VIEWS, computeProfitTotals, profitExportSheet, profitStateFromParams, PROFIT_EXPORT_COLUMNS, visibleProfitRows, type ProfitRow } from '@/lib/job-profit-tiles'

jest.mock('next/link', () => ({ __esModule: true, default: require('react').forwardRef(function L({ href, children, ...p }: any, ref: any) { return <a ref={ref} href={href} {...p}>{children}</a> }) }))

const row = (id: string, o: Partial<ProfitRow> = {}): ProfitRow => ({
  id, jobNumber: id, customerName: `Cust ${id}`, address: '1 Main St', saleDate: '2026-10-05', saleAmount: 10000, financeCost: 0, commissionBase: 10000,
  materials: 4000, labor: 2000, misc: 0, totalExpenses: 6000, commission: 1000, commissionNote: 'estimate', profitBeforeCommission: 4000, grossProfit: 3000, grossPercent: 30,
  costState: 'finished', notes: null, status: 'Sold', stage: 'Sold', payment: 'Unpaid', unreviewed: false, jobStatus: 'sold', callCenter: false, ...o,
})
const noProfit = { profitBeforeCommission: null, grossProfit: null, grossPercent: null }
const ROWS: ProfitRow[] = [
  row('OK1'),
  row('OK2', { saleDate: '2026-09-02', saleAmount: 20000, totalExpenses: 8000, profitBeforeCommission: 12000, grossProfit: 11000, grossPercent: 55, status: 'Reconciled & Closed', payment: 'Paid in full', jobStatus: 'collected', notes: 'Gate 704-555-0101' }),
  row('LOSS', { totalExpenses: 12000, profitBeforeCommission: -2000, grossProfit: -3000, grossPercent: -30, unreviewed: true, callCenter: true, status: 'Deposit Received', costState: 'running' }),
  row('NOCOST', { totalExpenses: 0, materials: 0, labor: 0, costState: 'no_costs', commission: null, commissionNote: null, ...noProfit }),
  row('NOCOMM', { commission: null, commissionNote: null, grossProfit: null, grossPercent: null, profitBeforeCommission: 4000 }),
  row('NOPRICE', { saleAmount: 0, costState: 'no_price', commission: null, ...noProfit }),
  row('OUTSIDE', { commission: null, commissionUnrecorded: true, grossProfit: null, grossPercent: null }),
  row('GONE', { jobStatus: 'cancelled', costState: 'cancelled', commission: null, ...noProfit }),
]
const MONTH = { monthStart: '2026-10-01', today: '2026-10-15', prevStart: '2026-09-01', prevEnd: '2026-09-15' }

let views: unknown[] = []
beforeEach(() => {
  views = []
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ views }) })) as never
})
afterEach(cleanup)

const draw = async (props: Partial<React.ComponentProps<typeof JobProfitTable>> = {}) => {
  const r = render(<JobProfitTable rows={ROWS} month={MONTH} {...props} />)
  await act(async () => {})
  return r
}
const summary = () => screen.getByRole('region', { name: 'Job profit at a glance' })
const figure = (key: string) => summary().querySelector(`[data-figure="${key}"]`) as HTMLElement
const value = (key: string) => figure(key).querySelector('p + p, span + span')!.textContent
/** The job numbers on screen, from the computer table's own rows. */
const listedIds = (c: HTMLElement) => Array.from(c.querySelectorAll('tbody tr')).map((tr) => ROWS.find((r) => tr.textContent!.includes(`Cust ${r.id}`))!.id).sort()

function expectSummaryIsTheList(c: HTMLElement, label: string) {
  const ids = listedIds(c)
  const rows = ROWS.filter((r) => ids.includes(r.id))
  const sum = (f: (r: ProfitRow) => number | null | undefined) => rows.reduce((t, r) => t + (f(r) ?? 0), 0)
  const shown = (n: number, any: boolean) => (any ? formatMoney(n) : '—')
  const before = rows.filter((r) => r.profitBeforeCommission != null)
  const after = rows.filter((r) => r.grossProfit != null)
  const blind = rows.some((r) => r.costState === 'no_costs' || r.costState === 'no_price')
  const unpriced = rows.some((r) => r.commission == null && (r.commissionUnrecorded || r.jobStatus !== 'cancelled'))
  expect([label, value('contract'), value('expenses'), value('before'), value('gross')]).toEqual([
    label, formatMoney(sum((r) => r.saleAmount)), formatMoney(sum((r) => r.totalExpenses)),
    shown(sum((r) => r.profitBeforeCommission), before.length > 0 || !blind), shown(sum((r) => r.grossProfit), after.length > 0 || !(blind || unpriced)),
  ])
}

it('every filter value and every built-in view: the summary is the sum of the rows listed', async () => {
  const cases: Array<[Record<string, string>, string]> = [[{}, ''], [{ from: '2026-10-01' }, ''], [{ to: '2026-09-30' }, ''], [{}, 'loss'], [{}, '7045550101']]
  for (const f of PROFIT_FILTERS) for (const o of f.options) cases.push([{ [f.key]: o.value }, ''])
  for (const v of PROFIT_SYSTEM_VIEWS) cases.push([v.state.filters ?? {}, ''])
  let filled = 0
  for (const [filters, search] of cases) {
    const { container } = await draw({ initialFilters: filters, initialSearch: search })
    if (listedIds(container).length > 0) { filled += 1; expectSummaryIsTheList(container, JSON.stringify([filters, search])) }
    // The list is the one rule the totals use.
    expect(listedIds(container)).toEqual(visibleProfitRows(ROWS, filters, search).map((r) => r.id).sort())
    cleanup()
  }
  expect(filled).toBeGreaterThan(20)
})

it('both profits and the margin are in the one place, with why they differ', async () => {
  await draw()
  expect(within(figure('gross')).getByText('Profit after commission')).toBeTruthy()
  expect(within(figure('before')).getByText('Profit before commission')).toBeTruthy()
  expect([value('gross'), value('before'), value('margin')]).toEqual(['$11,000.00', '$22,000.00', '27.5%'])
  expect(summary().textContent).toContain('Commission $3,000 · Finance costs $0')
  expect(summary().textContent).toContain('Profit after commission skips 2 jobs with no commission recorded')
})

it('one line says what is missing, and each part filters to exactly those jobs', async () => {
  const { container } = await draw()
  const strip = screen.getByRole('group', { name: 'What is missing' })
  expect(within(strip).getAllByRole('button').map((b) => b.textContent)).toEqual(['1 job needs costs', '4 jobs have no commission recorded', '1 job has no price yet'])
  for (const [name, ids] of [['1 job needs costs', ['NOCOST']], ['4 jobs have no commission recorded', ['NOCOMM', 'NOCOST', 'NOPRICE', 'OUTSIDE']], ['1 job has no price yet', ['NOPRICE']]] as const) {
    fireEvent.click(screen.getByRole('button', { name }))
    expect(listedIds(container)).toEqual(ids)
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(listedIds(container)).toHaveLength(7)
  }
})

it('quick choices keep the dates; chips remove one filter each; one Filters button counts them', async () => {
  const { container } = await draw({ initialFilters: { from: '2026-10-01', source: 'call_center' } })
  expect(screen.getByRole('button', { name: 'Filters (1)', expanded: false })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Not paid in full' }))
  expect(screen.getByRole('button', { name: 'Filters (2)', expanded: false })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Remove filter Source' }))
  expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe('2026-10-01')
  expect(screen.queryByRole('button', { name: 'Remove filter Source' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Remove filter Payment' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Missing costs' }))
  expect(listedIds(container)).toEqual(['NOCOST'])
  expect(screen.queryByRole('button', { name: 'Remove filter Payment' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
  expect(listedIds(container)).toHaveLength(7)
})

it('seven columns on a computer; a loss is red with its minus sign; margin is beside it', async () => {
  const { container } = await draw()
  const heads = Array.from(container.querySelectorAll('thead th')).filter((th) => !th.className.split(' ').includes('hidden')).map((th) => th.textContent!.replace(/[▲▼]/g, ''))
  expect(heads).toEqual(['JobCustomer', 'Contract', 'Expenses', 'Commission', 'Profit', 'Margin', 'Status'])
  const loss = Array.from(container.querySelectorAll('tbody td span')).find((s) => s.textContent === '-$3,000.00')!
  expect(loss.closest('.text-red-800')).toBeTruthy()
  expect(loss.closest('tr')!.textContent).toContain('-30.0%')
})

it('a row opens in place to the breakdown and the job; a second click closes it', async () => {
  const { container } = await draw()
  expect(screen.queryByRole('link', { name: 'Open job' })).toBeNull()
  const arrow = screen.getByRole('button', { name: 'Details for Cust LOSS' })
  fireEvent.click(arrow)
  const open = arrow.closest('tr')!.nextElementSibling as HTMLElement
  for (const label of ['Finance cost', 'Commission base', 'Not collected', 'Profit before commission', 'Sale date', 'Payment']) expect(within(open).getByText(label)).toBeTruthy()
  expect(within(open).getByText('Oct 5, 2026')).toBeTruthy()
  expect(within(open).getByRole('link', { name: 'Open job' }).getAttribute('href')).toBe('/ops/jobs/LOSS')
  expect(within(open).getByRole('link', { name: 'Cost lines' }).getAttribute('href')).toBe('/ops/jobs/LOSS?tab=money#job-costs-section')
  fireEvent.click(arrow.closest('tr')!)
  expect(screen.queryByRole('link', { name: 'Open job' })).toBeNull()
  // The phone row is one big button to the same breakdown.
  const phone = Array.from(container.querySelectorAll('li > button')).find((b) => b.textContent!.includes('Cust OK1'))!
  fireEvent.click(phone)
  expect(within(phone.parentElement as HTMLElement).getByRole('link', { name: 'Open job' })).toBeTruthy()
})

it('without payroll access nothing links to approving cost lines', async () => {
  const { container } = await draw()
  fireEvent.click(screen.getByRole('button', { name: 'Details for Cust LOSS' }))
  expect(screen.getAllByText('unreviewed').length).toBeGreaterThan(0)
  expect(Array.from(container.querySelectorAll('a')).filter((a) => a.textContent === 'unreviewed')).toEqual([])
})

it('a view saved before the change still filters, and still sorts by a column the table no longer draws', async () => {
  views = [{ id: 'v1', name: 'My old view', state: { sorting: [{ id: 'materials', desc: false }], search: '', filters: { status: 'Reconciled & Closed', recon: 'done', margin: 'high', priced: 'priced' } } },
    { id: 'v2', name: 'By customer', state: { sorting: [{ id: 'customer', desc: true }], search: '', filters: { costs: 'unreviewed' } } },
    { id: 'v3', name: 'Cheapest materials', state: { sorting: [{ id: 'materials', desc: false }], search: '', filters: {} } }]
  const { container } = await draw()
  fireEvent.change(screen.getByLabelText('Saved views'), { target: { value: 'v1' } })
  expect(listedIds(container)).toEqual(['OK2'])
  fireEvent.change(screen.getByLabelText('Saved views'), { target: { value: 'v2' } })
  expect(listedIds(container)).toEqual(['LOSS'])
  fireEvent.change(screen.getByLabelText('Saved views'), { target: { value: 'v3' } })
  expect(container.querySelector('tbody tr')!.textContent).toContain('Cust NOCOST')
})

it('links with filters in the address still open on them', () => {
  expect(profitStateFromParams({ costs: 'none', priced: 'unpriced', recon: 'open', tracker: 'Sold', margin: 'low' }).filters).toEqual({ costs: 'none', priced: 'unpriced', recon: 'open', status: 'Sold', margin: 'low' })
  expect(profitStateFromParams({ costs: 'noprice' }).filters).toEqual({ costs: 'noprice' })
})

it('a phone number typed any way counts the same rows the list shows', () => {
  expect(computeProfitTotals(visibleProfitRows(ROWS, {}, '(704) 555 0101')).count).toBe(1)
})

const col = (label: string) => PROFIT_EXPORT_COLUMNS.findIndex((c) => c.label === label)
const about = { file: 'f', dates: 'All dates', filters: [] }

it('the file is the listed jobs, with the same money and totals that equal the summary', () => {
  const listed = visibleProfitRows(ROWS, { recon: 'open' }, '')
  const s = profitExportSheet(listed, about)
  expect(s.rows.map((r) => r[col('Job number')])).toEqual(listed.map((r) => r.jobNumber))
  const loss = s.rows.find((r) => r[col('Job number')] === 'LOSS')!
  expect(['Customer', 'Contract', 'Expenses', 'Commission', 'Profit before commission', 'Profit after commission', 'Margin after commission %'].map((l) => loss[col(l)])).toEqual(['Cust LOSS', 10000, 12000, 1000, -2000, -3000, -30])
  expect(s.rows.find((r) => r[col('Job number')] === 'NOCOST')![col('Profit before commission')]).toBeNull()
  const t = computeProfitTotals(listed)
  expect(['Contract', 'Expenses', 'Commission', 'Profit before commission', 'Profit after commission'].map((l) => s.totals![col(l)])).toEqual([t.contract, t.expenses, t.commission, t.before, t.gross])
})

it('Export: Excel and CSV only for someone who may export; the file follows the sort and the filters on screen', async () => {
  const made: string[] = []
  URL.createObjectURL = jest.fn(() => 'blob:x')
  URL.revokeObjectURL = jest.fn()
  const Real = global.Blob
  global.Blob = jest.fn((parts: unknown[]) => { made.push(String(parts[0])); return new Real(parts as BlobPart[]) }) as never
  window.matchMedia = window.matchMedia ?? (((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never)
  HTMLAnchorElement.prototype.click = jest.fn()
  await draw({ canExport: true, initialFilters: { recon: 'open' } })
  // Sort by margin: the file follows.
  fireEvent.click(screen.getByRole('button', { name: 'Margin' }))
  fireEvent.click(screen.getByRole('button', { name: 'Export' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'CSV' })) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  const onScreen = Array.from(document.querySelectorAll('tbody tr')).map((tr) => ROWS.find((r) => tr.textContent!.includes(`Cust ${r.id}`))!.id)
  const inFile = made[0].split('\n').slice(1).map((l) => l.split(',')[1]).filter(Boolean)
  expect(inFile).toEqual(onScreen)
  global.Blob = Real
  cleanup()
  await draw({ canExport: false })
  fireEvent.click(screen.getByRole('button', { name: 'Export' }))
  expect(screen.queryByRole('button', { name: 'Excel' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'CSV' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy()
})

it('the meaning of the old paragraphs is under "How this is counted"', async () => {
  await draw()
  const how = screen.getByText('How this is counted').closest('details')!
  for (const words of ['no costs entered yet', 'payroll has not priced', 'paid outside the CRM', 'same figure Reports shows']) expect(how.textContent).toContain(words)
  expect(how.open).toBe(false)
})

it('commission on a job with no profit yet is said beside the total, on screen and in the file, so the profits subtract', async () => {
  const rows = [row('OK1'), row('WAIT', { totalExpenses: 0, materials: 0, labor: 0, costState: 'no_costs', commission: 3261.95, ...noProfit })]
  const t = computeProfitTotals(rows)
  expect(t.before - t.gross).toBeCloseTo(t.commission - t.commissionNoProfit, 2)
  render(<JobProfitTable rows={rows} month={MONTH} />)
  await act(async () => {})
  const words = 'Commission $4,261.95 ($3,261.95 of it on 1 job with no profit yet)'
  const line = Array.from(summary().querySelectorAll('p')).find((p) => p.textContent!.includes(words))!
  expect(line).toBeTruthy()
  expect(line.innerHTML).not.toContain('max-sm:hidden')
  expect(profitExportSheet(rows, about).notes).toContain(`${words}.`)
})

it('the file carries what moved into the opened row, with the words that qualify each number', () => {
  const rows = [
    row('A', { costState: 'running', billedSoFar: true, unreviewed: true, noPayments: true, notes: 'Gate code', misc: 5, commissionBase: 9000 }),
    row('B', { commissionNote: 'paid' }),
    row('C', { commissionNote: 'pays next week' }),
    row('D', { commission: null, commissionUnrecorded: true, grossProfit: null }),
    row('E', { commission: null, commissionNote: null, grossProfit: null }),
  ]
  const s = profitExportSheet(rows, about)
  const of = (label: string) => s.rows.map((r) => r[col(label)])
  expect(of('Commission status')).toEqual(['estimate', 'paid', 'pays next week', 'paid outside, amount not recorded', 'not recorded'])
  expect(of('Profit status')[0]).toBe('so far, billed so far, unreviewed, no payments recorded')
  expect(['Materials', 'Labor', 'Misc', 'Commission base', 'Notes'].map((l) => s.rows[0][col(l)])).toEqual([4000, 2000, 5, 9000, 'Gate code'])
  expect(s.totals![col('Materials')]).toBe(20000)
})

it('printing from a phone with 130 jobs draws every row in both layouts', async () => {
  const was = window.matchMedia ?? ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }))
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as never
  let drawn: number[] = []
  window.print = () => { drawn = [document.querySelectorAll('tbody tr').length, document.querySelectorAll('li > button').length] }
  render(<JobProfitTable rows={Array.from({ length: 130 }, (_, i) => row(`J${i}`))} month={MONTH} />)
  await act(async () => {})
  expect(document.querySelectorAll('tbody tr')).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Export' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Print' })); await new Promise((r) => setTimeout(r, 0)) })
  expect(drawn).toEqual([130, 130])
  window.matchMedia = was
}, 60000)

it('the small fixes: address in the opened row, search on paper, one-tap job link, Save view after a sort', async () => {
  await draw({ initialSearch: 'Cust OK1' })
  expect(summary().querySelector('.print\\:block')!.textContent).toBe('Search: Cust OK1')
  expect(document.querySelector('tbody a[href="/ops/jobs/OK1"]')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Details for Cust OK1' }))
  expect(screen.getAllByText('Address').length).toBeGreaterThan(0)
  cleanup()
  await draw()
  expect(screen.queryByRole('button', { name: 'Save view' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Margin' }))
  const save = screen.getByRole('button', { name: 'Save view' })
  expect(save.closest('.sm\\:hidden')).toBeNull()
})

it('a view saved sorted by address still sorts by it', async () => {
  views = [{ id: 'a', name: 'By street', state: { sorting: [{ id: 'address', desc: false }], search: '', filters: {} } }]
  const { container } = render(<JobProfitTable rows={[row('Z', { address: '9 Zed St' }), row('Y', { address: '1 Ace St' })]} month={MONTH} />)
  await act(async () => {})
  fireEvent.change(screen.getByLabelText('Saved views'), { target: { value: 'a' } })
  expect(container.querySelector('tbody tr')!.textContent).toContain('1 Ace St')
})

it('a low margin keeps its warning colour, and a tenth of a point down is not red', async () => {
  const rows = [row('NOW', { grossProfit: 1490, grossPercent: 14.9 }), row('THEN', { saleDate: '2026-09-05', grossProfit: 1500, grossPercent: 15 })]
  render(<JobProfitTable rows={rows} month={MONTH} />)
  await act(async () => {})
  expect(figure('margin').querySelector('p + p')!.getAttribute('data-tone')).toBe('warn')
  const change = within(figure('margin')).getByTestId('ticker-change')
  expect(change.textContent).toContain('0.1 pts')
  expect(change.className).not.toContain('text-red-800')
})
