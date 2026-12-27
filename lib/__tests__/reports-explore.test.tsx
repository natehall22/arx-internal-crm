/** The open report: a month with no date, opening a month, a "Not set" group and an edited ready-made report. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import ExploreClient from '@/app/reports/explore/ExploreClient'
import { DATASETS } from '@/lib/reporting/catalog'
import { REPORT_TEMPLATES } from '@/lib/reporting/templates'

jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))

const columns = [
  { key: 'group', label: 'Month', type: 'text' }, { key: 'value', label: 'Total Amount', type: 'money' }, { key: 'rows', label: 'Rows', type: 'number' },
]
const months = [{ group: '2026-09', value: 100.4, rows: 1 }, { group: '2026-10', value: 200, rows: 2 }, { group: 'No date', value: 323446, rows: 96 }]

let posted: { spec: Record<string, any> }[] = []
beforeEach(() => {
  posted = []
  window.scrollTo = jest.fn()
  window.matchMedia = jest.fn(() => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as never
  global.fetch = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body!)
      posted.push(body)
      const rows = body.spec.mode === 'rows' ? [] : months
      return { ok: true, json: async () => ({ result: { columns, rows, matched: rows.length, scanned: 99, truncated: false, summary: { label: 'Total Amount', value: 323746.4 } } }) }
    }
    if (String(url).includes('/saved')) return { ok: true, json: async () => ({ reports: [] }) }
    return { ok: true, json: async () => ({ templates: REPORT_TEMPLATES, datasets: Object.values(DATASETS), canExport: false, finance: true }) }
  }) as never
})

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
  await waitFor(() => expect(posted[posted.length - 1].spec.mode).toBe('rows'))
  expect(posted[posted.length - 1].spec.date).toEqual({ preset: 'custom', start: '2026-10-01', end: '2026-10-31' })
  expect(await screen.findByRole('button', { name: 'Remove filter Oct 2026' })).toBeTruthy()
})

it('removing a filter a ready-made report is built on marks it edited and drops its description', async () => {
  await openReport('Profit by builder')
  expect(screen.queryByText('Edited')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^Remove filter Has a/ }))
  expect(await screen.findByText('Edited')).toBeTruthy()
  expect(screen.queryByText(/Finished jobs grouped by customer/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }))
  await waitFor(() => expect(screen.queryByText('Edited')).toBeNull())
})
