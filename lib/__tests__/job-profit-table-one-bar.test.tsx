import { fireEvent, render, screen, within } from '@testing-library/react'

import JobProfitTable from '@/components/admin/JobProfitTable'
import type { ProfitRow } from '@/lib/job-profit-tiles'

jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }))

const row = (o: Partial<ProfitRow> & { id: string }): ProfitRow => ({
  jobNumber: o.id, customerName: `Cust ${o.id}`, address: '1 Main St', saleDate: '2026-10-05', saleAmount: 10000, financeCost: 0,
  commissionBase: 10000, materials: 0, labor: 0, misc: 0, totalExpenses: 6000, commission: 1000, commissionNote: null, grossProfit: 3000, grossPercent: 30,
  notes: null, status: 'Sold', unreviewed: false, jobStatus: 'sold', callCenter: false, ...o,
})
const ROWS = [
  row({ id: 'AAA', saleDate: '2026-10-02' }),
  row({ id: 'BBB', saleDate: '2026-10-10', saleAmount: 20000 }),
  row({ id: 'CCC', saleDate: '2026-09-05', saleAmount: 8000, commission: null, grossProfit: null, grossPercent: null }),
  row({ id: 'DDD', jobStatus: 'cancelled', saleAmount: 99999 }),
]
const MONTH = { monthStart: '2026-10-01', today: '2026-10-15', prevStart: '2026-09-01', prevEnd: '2026-09-15' }
const tile = (label: string) => within(screen.getByLabelText('Job profit at a glance')).getByText(label).closest('div') as HTMLElement

beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ views: [] }) })) as never
})

describe('Job profit: one bar, tiles that follow it', () => {
  it('lists every job but cancelled; the tile total is the list total; a change line shows vs last month', () => {
    render(<JobProfitTable rows={ROWS} month={MONTH} />)
    expect(within(tile('Contract')).getByText('$38,000.00')).toBeTruthy()
    expect(within(tile('Contract')).getByText(/^3 jobs listed/)).toBeTruthy()
    expect(within(tile('Contract')).getByTestId('ticker-change').textContent).toContain('this month vs same days last month')
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull()
    for (const l of ['From', 'To', 'Job status', 'Source', 'Tracker status', 'Gross margin', 'Payment', 'Cost lines', 'Commission']) expect(screen.getAllByLabelText(l).length).toBeGreaterThan(0)
  })
  it('a job closed short says what was not collected, beside a contract that does not move', () => {
    render(<JobProfitTable rows={[row({ id: 'SHORT', saleAmount: 7700, notCollected: 700, grossProfit: -384.37, costState: 'finished' }), row({ id: 'AAA' })]} month={MONTH} />)
    expect(screen.getAllByText('Not collected $700.00').length).toBeGreaterThan(0)
    expect(within(tile('Contract')).getByText('$17,700.00')).toBeTruthy()
    expect(within(tile('Gross profit')).getByText('$2,615.63')).toBeTruthy()
    expect(within(tile('Gross profit')).getByText(/\$700\.00 not collected, taken off/)).toBeTruthy()
  })
  it('a date or the search box changes the tiles at once (no Apply)', () => {
    render(<JobProfitTable rows={ROWS} month={MONTH} />)
    fireEvent.change(screen.getAllByLabelText('From')[0], { target: { value: '2026-10-01' } })
    expect(within(tile('Contract')).getByText('$30,000.00')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Search customer, job number or address'), { target: { value: 'BBB' } })
    expect(within(tile('Contract')).getByText('$20,000.00')).toBeTruthy()
    expect(within(tile('Contract')).getByText('1 job listed')).toBeTruthy()
  })
  it('Job status Cancelled shows the cancelled job and the tiles follow', () => {
    render(<JobProfitTable rows={ROWS} month={MONTH} />)
    fireEvent.change(screen.getByLabelText('Job status'), { target: { value: 'cancelled' } })
    expect(within(tile('Contract')).getByText('$99,999.00')).toBeTruthy()
  })
  it('an old link (status, dates, search) opens the bar on those filters', () => {
    render(<JobProfitTable rows={ROWS} month={MONTH} initialFilters={{ from: '2026-10-01', to: '2026-10-31' }} initialSearch="aaa" />)
    expect((screen.getAllByLabelText('From')[0] as HTMLInputElement).value).toBe('2026-10-01')
    expect(within(tile('Contract')).getByText('$10,000.00')).toBeTruthy()
  })
  it('the Commission tile opens the unpriced jobs', () => {
    render(<JobProfitTable rows={ROWS} month={MONTH} />)
    expect(within(screen.getByLabelText('Job profit at a glance')).getByText('1 not priced yet').closest('a')?.getAttribute('href')).toBe('/admin/job-profit-tracker?priced=unpriced')
  })
  it('picking a built-in view keeps the dates, job status and source already chosen', () => {
    render(<JobProfitTable rows={ROWS} month={MONTH} initialFilters={{ from: '2026-10-01', source: 'call_center' }} />)
    fireEvent.change(screen.getByLabelText('Saved views'), { target: { value: 'sys:low' } })
    expect((screen.getAllByLabelText('From')[0] as HTMLInputElement).value).toBe('2026-10-01')
    expect((screen.getByLabelText('Source') as HTMLSelectElement).value).toBe('call_center')
    expect((screen.getByLabelText('Gross margin') as HTMLSelectElement).value).toBe('low')
  })
  it('no change line on profit when payroll could not be reached', () => {
    const ok = ROWS.map((r) => (r.id === 'CCC' ? { ...r, commission: 500, grossProfit: 1000 } : r))
    const { unmount } = render(<JobProfitTable rows={ok} month={MONTH} />)
    expect(within(tile('Gross profit')).queryByTestId('ticker-change')).not.toBeNull()
    unmount()
    render(<JobProfitTable rows={ok} month={MONTH} commissionError />)
    expect(within(tile('Gross profit')).queryByTestId('ticker-change')).toBeNull()
    expect(within(tile('Contract')).queryByTestId('ticker-change')).not.toBeNull()
  })
  it('the cancelled-jobs note shows only while such a job is on screen', () => {
    const rows = [...ROWS, row({ id: 'EEE', jobStatus: 'cancelled', commission: null, grossProfit: null })]
    render(<JobProfitTable rows={rows} month={MONTH} />)
    expect(screen.queryByText(/Cancelled jobs are never priced/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Job status'), { target: { value: 'cancelled' } })
    expect(screen.getByText(/Cancelled jobs are never priced/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Search customer, job number or address'), { target: { value: 'zzzz' } })
    expect(screen.queryByText(/Cancelled jobs are never priced/)).toBeNull()
  })
})

describe('Job profit: unreviewed badge and pinned header', () => {
  const U = [row({ id: 'UUU', unreviewed: true })]
  it('links to the job costs section only for someone who can approve', () => {
    const { unmount } = render(<JobProfitTable rows={U} month={MONTH} canApprove />)
    expect(screen.getAllByText('unreviewed')[0].closest('a')?.getAttribute('href')).toBe('/ops/jobs/UUU#job-costs-section')
    unmount()
    render(<JobProfitTable rows={U} month={MONTH} />)
    expect(screen.getAllByText('unreviewed')[0].closest('a')).toBeNull()
  })
  it('keeps the table header sticky', () => {
    const { container } = render(<JobProfitTable rows={U} month={MONTH} />)
    expect(container.querySelector('thead')?.className).toContain('sticky')
  })
})
