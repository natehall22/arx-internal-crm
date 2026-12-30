/** The open report: a month with no date, opening a month, a "Not set" group and an edited ready-made report. */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import ExploreClient from '@/app/reports/explore/ExploreClient'
import { DATASETS } from '@/lib/reporting/catalog'
import { REPORT_TEMPLATES } from '@/lib/reporting/templates'

jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))

// The month rows are 2026 and "Sales by month" lists this year so far: hold the day still, leave the timers real.
beforeAll(() => {
  const real = Date
  const now = real.parse('2026-12-29T17:00:00Z')
  global.Date = class extends real {
    constructor(...a: unknown[]) { super(...((a.length ? a : [now]) as [number])) }
    static now() { return now }
  } as DateConstructor
})

const columns = [
  { key: 'group', label: 'Month', type: 'text' }, { key: 'value', label: 'Total Amount', type: 'money' }, { key: 'rows', label: 'Rows', type: 'number' },
]
const months = [{ group: '2026-09', value: 100.4, rows: 1 }, { group: '2026-10', value: 200, rows: 2 }, { group: 'No date', value: 323446, rows: 96 }]

const people = [{ group: '(none)', value: 900, rows: 1 }, { group: 'Ann', value: 300, rows: 2 }, { group: 'Bo', value: 100, rows: 3 }]

let posted: { spec: Record<string, any>; format?: string; compare?: boolean }[] = []
let previous: Record<string, unknown> | null = null
let saves: Record<string, any>[] = []
/** A records answer to give in place of the small default. */
let records: Record<string, unknown> | null = null
beforeEach(() => {
  posted = []
  previous = null
  saves = []
  records = null
  window.history.replaceState(null, '')
  window.scrollTo = jest.fn()
  window.matchMedia = jest.fn(() => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as never
  global.fetch = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body!)
      if (String(url).includes('/saved')) { saves.push(body); return { ok: true, json: async () => ({ id: 's9' }) } }
      posted.push(body)
      if (body.format === 'csv') return { ok: true, blob: async () => new Blob(['a']) }
      if (records && body.spec.mode === 'rows') return { ok: true, json: async () => ({ previous: null, result: records }) }
      const rows = body.spec.mode === 'rows' ? [{ group: 'x', value: 1 }] : body.spec.groupBy === '@month' ? months : body.spec.groupBy ? people : [{ group: 'Total', value: 200, rows: 2 }]
      return { ok: true, json: async () => ({ previous, result: { columns, rows, matched: rows.length, scanned: 99, truncated: false, summary: { label: 'Total Amount', value: 323746.4 } } }) }
    }
    if (String(url).includes('/saved')) return { ok: true, json: async () => ({ reports: [] }) }
    return { ok: true, json: async () => ({ templates: REPORT_TEMPLATES, datasets: Object.values(DATASETS), canExport: true, finance: true }) }
  }) as never
})

const exportAs = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Export' }))
  fireEvent.click(screen.getByRole('button', { name }))
}
/** Group by and Show live behind the one Filters button. */
const groupBy = (value: string) => {
  fireEvent.click(screen.getByRole('button', { name: /^Filters/ }))
  fireEvent.change(screen.getByLabelText('Group by'), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'Show report' }))
}

async function openReport(title: string) {
  render(<ExploreClient />)
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${title}`) }))
  await screen.findByRole('region', { name: 'Table' })
}

it('"No date" is in the table and the total, but is no month: not charted, not "highest", not tappable', async () => {
  await openReport('Sales by month')
  expect(screen.getByText('$323,446 has no date')).toBeTruthy()
  expect(screen.getByText('$323,746')).toBeTruthy()
  expect(screen.getByText('Highest month').parentElement?.textContent).toContain('Oct 2026')
  expect(screen.queryByRole('button', { name: /^No date/ })).toBeNull()
  expect(screen.getByText('No date')).toBeTruthy()
  expect(screen.getByText('$323,446.00')).toBeTruthy()
})

it('a month row is a button that lists just that month', async () => {
  await openReport('Sales by month')
  fireEvent.click(screen.getByRole('button', { name: 'Oct 2026' }))
  await waitFor(() => expect(posted.find((p) => p.spec.mode === 'rows')).toBeTruthy())
  expect(posted.find((p) => p.spec.mode === 'rows')!.spec.date).toEqual({ preset: 'custom', start: '2026-10-01', end: '2026-10-31' })
  expect(await screen.findByRole('button', { name: 'Remove filter Oct 2026' })).toBeTruthy()
})

it('removing a filter a ready-made report is built on marks it edited and drops its description', async () => {
  await openReport('Profit by builder')
  expect(screen.queryByText('Edited')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^Remove filter Status is not/ }))
  expect(await screen.findByText('Edited')).toBeTruthy()
  expect(screen.queryByText(/Your builder accounts/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }))
  await waitFor(() => expect(screen.queryByText('Edited')).toBeNull())
})

it('"Not set" is in the table but is never the top', async () => {
  await openReport('Sales by closer')
  expect(screen.getByText('Top closer').parentElement?.textContent).toContain('Ann')
  expect(screen.getByRole('button', { name: 'Not set' })).toBeTruthy()
})

it('an opened row sends the opened records to CSV, shows its totals, and Back closes it, then the report', async () => {
  window.URL.createObjectURL = jest.fn(() => 'blob:x')
  window.URL.revokeObjectURL = jest.fn()
  render(<ExploreClient />)
  fireEvent.click(await screen.findByRole('button', { name: /^Sales by month/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Oct 2026' }))
  expect(await screen.findByText('Oct 2026 records')).toBeTruthy()
  await screen.findByRole('region', { name: 'Table' })
  expect(screen.getByText('Records').previousSibling).toBeNull()
  expect(screen.getByText('$200')).toBeTruthy()
  expect(posted.find((p) => p.spec.mode === 'summary' && p.spec.groupBy === null)!.spec.date).toMatchObject({ start: '2026-10-01', end: '2026-10-31' })
  exportAs('CSV')
  await waitFor(() => expect(posted[posted.length - 1].format).toBe('csv'))
  expect(posted[posted.length - 1].spec).toMatchObject({ mode: 'rows', date: { preset: 'custom', start: '2026-10-01', end: '2026-10-31' } })
  // The screen lists 200; the file asks for all the engine gives.
  expect(posted[posted.length - 1].spec.limit).toBeUndefined()
  window.history.back()
  await waitFor(() => expect(screen.queryByText('Oct 2026 records')).toBeNull())
  expect(screen.getByRole('heading', { level: 1, name: 'Sales by month' })).toBeTruthy()
  window.history.back()
  await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Sales by month' })).toBeNull())
  expect(screen.getByRole('heading', { level: 1, name: 'Reports' })).toBeTruthy()
})

it('grouping the report another way says Edited, and Reset report puts it back', async () => {
  await openReport('Sales by closer')
  groupBy('job_source')
  expect(await screen.findByText('Edited from Sales by closer')).toBeTruthy()
  expect(screen.getByRole('heading', { level: 1, name: 'Sales by lead source' })).toBeTruthy()
  expect(screen.queryByText('Signed sales per closer.')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Reset report' }))
  await waitFor(() => expect(screen.queryByText(/^Edited from/)).toBeNull())
})

it('the total says up or down against the earlier period, and never invents one', async () => {
  previous = { value: 161873.2, records: 4, truncated: false, name: 'Q3', groups: { Ann: 200 } }
  await openReport('Sales by closer')
  expect(posted[0].compare).toBe(true)
  expect(screen.getByTestId('ticker-change').textContent).toContain('Up 100% vs Q3 ($161,873)')
  // Each name from the same earlier read: up or down, or new.
  expect(screen.getByText('Up 50%')).toBeTruthy()
  expect(screen.getAllByText('New').length).toBeGreaterThan(0)
})

it('with nothing in the earlier period it says so', async () => {
  previous = { value: 0, records: 0, truncated: false, name: '2025' }
  await openReport('Sales by month')
  expect(screen.getByText('No earlier data to compare')).toBeTruthy()
  expect(screen.queryByTestId('ticker-change')).toBeNull()
})

it('saving uses one window, and warns that an opened month keeps its dates when it is emailed', async () => {
  await openReport('Sales by month')
  fireEvent.click(screen.getByRole('button', { name: 'Oct 2026' }))
  await screen.findByText('Oct 2026 records')
  exportAs('Save / email…')
  const email = await screen.findByLabelText(/Email it every morning to/)
  expect(screen.queryByText(/dates are fixed/)).toBeNull()
  fireEvent.change(email, { target: { value: 'a@b.co' } })
  expect(screen.getByText('Its dates are fixed: every email will show Oct 1, 2026 to Oct 31, 2026.')).toBeTruthy()
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Sales by month: Oct 2026')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(saves[0]).toMatchObject({ name: 'Sales by month: Oct 2026', schedule: 'daily', spec: { mode: 'rows', metric: { kind: 'sum', column: 'amount' }, date: { start: '2026-10-01', end: '2026-10-31' } } }))
})

it('an opened group names its period, keeps open through a date change, and leaves it the way it came', async () => {
  await openReport('Sales by closer')
  fireEvent.click(screen.getByRole('button', { name: 'Ann' }))
  expect(await screen.findByText('Ann records · Last 90 days')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Dates'), { target: { value: 'ytd' } })
  expect(await screen.findByText('Ann records · This year')).toBeTruthy()
  expect(posted.filter((p) => p.spec.mode === 'rows').pop()!.spec).toMatchObject({ date: { preset: 'ytd' }, filters: [{ column: 'closer', op: 'eq', value: 'Ann' }] })
  fireEvent.click(screen.getByRole('button', { name: 'Back to the report' }))
  await waitFor(() => expect(screen.queryByText(/^Ann records/)).toBeNull())
  expect((screen.getByLabelText('Dates') as HTMLSelectElement).value).toBe('ytd')
})

it('the oldest money opens largest first', async () => {
  await openReport('Balance on sold jobs')
  fireEvent.click(screen.getAllByRole('button', { name: /^\(none\)|^Not set|^Ann/i })[0])
  await waitFor(() => expect(posted.find((p) => p.spec.mode === 'rows')).toBeTruthy())
  expect(posted.find((p) => p.spec.mode === 'rows')!.spec).toMatchObject({ sortBy: 'balance_due', sortDesc: true })
})

it('a row that is one job is never "New", and statuses are neither good nor bad', async () => {
  previous = { value: 100, records: 4, truncated: false, name: 'Q3', groups: { Ann: 200 } }
  await openReport('Profit by job')
  expect(screen.queryByText('New')).toBeNull()
  groupBy('status')
  expect((await screen.findByText('Up 50%')).className).not.toMatch(/green|red/)
})

it('the costliest jobs say they are the top 50 of all of them, and the file takes all', async () => {
  window.URL.createObjectURL = jest.fn(() => 'blob:x')
  window.URL.revokeObjectURL = jest.fn()
  records = {
    columns: [{ key: 'job_number', label: 'Job #', type: 'text' }, { key: 'cost_total', label: 'Total cost', type: 'money' }, { key: 'profit_before_commission', label: 'Profit before commission', type: 'money' }],
    rows: Array.from({ length: 50 }, (_, i) => ({ job_number: `26-${i}`, cost_total: 100, profit_before_commission: 40 })), matched: 260, scanned: 260, truncated: true, summary: null,
  }
  await openReport('Costliest jobs')
  expect(screen.getByText('Last 90 days · Top 50 by total cost')).toBeTruthy()
  expect(screen.getByText('50 of 260')).toBeTruthy()
  expect(screen.getByText('$5,000')).toBeTruthy()
  expect(screen.getByText('$2,000')).toBeTruthy()
  expect(screen.queryByText(/first rows only|Showing 50 of/)).toBeNull()
  exportAs('CSV')
  await waitFor(() => expect(posted[posted.length - 1].format).toBe('csv'))
  expect(posted[posted.length - 1].spec.limit).toBeUndefined()
})

describe('jobs with no costs entered', () => {
  const answer = {
    columns: [{ key: 'group', label: 'Job #', type: 'text' }, { key: 'customer', label: 'Builder', type: 'text' }, { key: 'value', label: 'Total Profit', type: 'money' }, { key: 'sum_profit_so_far', label: 'Total Profit so far', type: 'money' }, { key: 'sum_cost_total', label: 'Total Total cost', type: 'money' }, { key: 'cost_state', label: 'Cost status', type: 'text' }, { key: 'rows', label: 'Rows', type: 'number' }],
    rows: [
      { group: '26-0003', customer: 'Oak Homes', value: 4000, sum_profit_so_far: null, sum_cost_total: 6000, cost_state: 'Finished', rows: 1 },
      { group: '26-0004', customer: 'Oak Homes', value: null, sum_profit_so_far: 700, sum_cost_total: 100, cost_state: 'Still running', rows: 1 },
      { group: '26-0001', customer: 'Sandhill Creek', value: null, sum_profit_so_far: null, sum_cost_total: null, cost_state: 'Costs not entered', rows: 1 },
    ],
    matched: 3, scanned: 3, truncated: false, summary: { label: 'Total Profit', value: 4000 }, note: '3 jobs, 1 without costs yet ($5,200 sold).',
  }
  const serve = (result: unknown) => {
    const plain = global.fetch
    global.fetch = jest.fn((url: string, init?: { method?: string }) => (init?.method === 'POST' && !String(url).includes('/saved') ? Promise.resolve({ ok: true, json: async () => ({ previous: null, result }) }) : (plain as unknown as typeof fetch)(url as never, init as never))) as never
  }
  it('are counted in words, in the table, and not in the chart; a bar carries the customer’s name', async () => {
    serve(answer)
    await openReport('Profit by job')
    expect(screen.getByText('3 jobs, 1 without costs yet ($5,200 sold).')).toBeTruthy()
    const chart = screen.getByRole('region', { name: 'Chart' })
    expect(chart.textContent).toContain('26-0003 · Oak Homes')
    expect(chart.textContent).toContain('26-0004 · Oak Homes')
    expect(chart.textContent).not.toContain('26-0001')
    const last = screen.getByRole('region', { name: 'Table' }).querySelectorAll('tbody tr')[2]
    expect(last.textContent).toBe('26-0001Sandhill CreekCosts not entered——Costs not entered')
    expect(screen.getByText('Top job #').parentElement?.textContent).toContain('26-0003 · Oak Homes')
  })
  it('all of them: no chart and no "$0" total', async () => {
    serve({ ...answer, rows: [answer.rows[2]], matched: 1, summary: null })
    await openReport('Profit by job')
    expect(screen.getAllByText('Profit unavailable').length).toBeGreaterThan(0)
    expect(screen.getByText(/none of these jobs has a profit to show yet/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('$0')
  })
  it('an opened list links each job to its page', async () => {
    records = { columns: [{ key: 'job_number', label: 'Job #', type: 'text' }, { key: 'cost_total', label: 'Total cost', type: 'money' }], rows: [{ job_number: '26-0001', cost_total: null, cost_state: 'Costs not entered', job_id: 'j1' }], matched: 1, scanned: 1, truncated: false, summary: null }
    await openReport('Costliest jobs')
    expect(screen.getByRole('link', { name: '26-0001' }).getAttribute('href')).toBe('/ops/jobs/j1')
    expect(screen.getByRole('link', { name: 'Add costs' }).getAttribute('href')).toBe('/ops/jobs/j1#job-costs-ledger')
  })
  it('the count opens exactly those jobs, with the report’s own filters and dates', async () => {
    serve({ ...answer, missing: [{ state: 'Costs not entered', count: 1 }] })
    await openReport('Profit by job')
    fireEvent.click(screen.getByRole('button', { name: 'See the 1 job without costs' }))
    expect(await screen.findByRole('heading', { level: 1, name: /Jobs with no costs entered/ })).toBeTruthy()
    const sent = (global.fetch as jest.Mock).mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => JSON.parse(c[1].body).spec).filter((x) => x.mode === 'rows').pop()
    expect(sent).toMatchObject({ dataset: 'jobs', date: { preset: '90d' }, filters: [{ column: 'status', op: 'neq', value: 'cancelled' }, { column: 'cost_state', op: 'eq', value: 'Costs not entered' }] })
  })
  it('a builder with lots opens to its developments, not straight to jobs', async () => {
    serve({ ...answer, columns: [{ key: 'group', label: 'Builder', type: 'text' }, { key: 'value', label: 'Total Sold', type: 'money' }], rows: [{ group: 'Oak Homes', value: 100, developments: 2, rows: 3 }], matched: 1 })
    await openReport('Profit by builder')
    fireEvent.click(within(screen.getByRole('region', { name: 'Table' })).getByRole('button', { name: 'Oak Homes' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Oak Homes' })).toBeTruthy()
    const sent = (global.fetch as jest.Mock).mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => JSON.parse(c[1].body).spec).pop()
    expect(sent).toMatchObject({ mode: 'summary', groupBy: 'development' })
    expect(sent.filters).toContainEqual({ column: 'customer', op: 'eq', value: 'Oak Homes' })
  })
})

it('a builder report draws profit once costs exist and says so; Sales is one tap away', async () => {
  const columns = [{ key: 'group', label: 'Builder', type: 'text' }, { key: 'value', label: 'Total Sold', type: 'money' }, { key: 'sum_profit_before_commission', label: 'Total Profit before commission', type: 'money' }]
  const rows = [{ group: 'Oak Homes', value: 900, sum_profit_before_commission: 100 }, { group: 'Pine Homes', value: 500, sum_profit_before_commission: 300 }]
  const plain = global.fetch as unknown as (u: unknown, i?: unknown) => Promise<unknown>
  global.fetch = jest.fn((url: string, init?: { method?: string }) => (init?.method === 'POST' ? Promise.resolve({ ok: true, json: async () => ({ previous: null, result: { columns, rows, matched: 2, scanned: 2, truncated: false, summary: { label: 'Total Sold', value: 1400 } } }) }) : plain(url, init))) as never
  await openReport('Profit by builder')
  const chart = screen.getByRole('region', { name: 'Chart' })
  expect(within(chart).getByRole('heading', { name: 'Profit before commission by builder' })).toBeTruthy()
  expect(chart.textContent).toContain('$300')
  expect(chart.textContent).not.toContain('$900')
  fireEvent.click(within(chart).getByRole('button', { name: 'Sales' }))
  expect(within(chart).getByRole('heading', { name: 'Sales by builder' })).toBeTruthy()
  expect(chart.textContent).toContain('$900')
})

it('with no costs on any listed job the builder chart is sales, and says sales', async () => {
  const columns = [{ key: 'group', label: 'Builder', type: 'text' }, { key: 'value', label: 'Total Sold', type: 'money' }, { key: 'sum_profit_before_commission', label: 'Total Profit before commission', type: 'money' }]
  const rows = [{ group: 'Oak Homes', value: 900, sum_profit_before_commission: null }]
  const plain = global.fetch as unknown as (u: unknown, i?: unknown) => Promise<unknown>
  global.fetch = jest.fn((url: string, init?: { method?: string }) => (init?.method === 'POST' ? Promise.resolve({ ok: true, json: async () => ({ previous: null, result: { columns, rows, matched: 1, scanned: 1, truncated: false, summary: { label: 'Total Sold', value: 900 } } }) }) : plain(url, init))) as never
  await openReport('Profit by builder')
  const chart = screen.getByRole('region', { name: 'Chart' })
  expect(within(chart).getByRole('heading', { name: 'Sales by builder' })).toBeTruthy()
  // Profit with no costs draws nothing: never the sales figure under a profit title.
  fireEvent.click(within(chart).getByRole('button', { name: 'Profit' }))
  expect(within(chart).getByRole('heading', { name: 'Profit before commission by builder' })).toBeTruthy()
  expect(chart.textContent).toContain('Costs not entered yet')
  expect(chart.textContent).not.toContain('$900')
  fireEvent.click(within(chart).getByRole('button', { name: 'Sales' }))
  expect(chart.textContent).toContain('$900')
})
