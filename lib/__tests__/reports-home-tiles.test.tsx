import { render, screen, waitFor } from '@testing-library/react'

import ReportsPage from '@/app/reports/page'
import { REPORT_TEMPLATES } from '@/lib/reporting/templates'

jest.mock('@/components/Nav', () => ({ __esModule: true, default: () => null }))
jest.mock('@/hooks/useOrgFeatures', () => ({ useOrgFeatures: () => ({ insurance: false }) }))

const meta = (finance: boolean) => ({ templates: REPORT_TEMPLATES, canExport: false, finance, scope: 'all', role: 'admin', overview: null })

function mockFetch(finance: boolean) {
  global.fetch = jest.fn(async (_u: unknown, init?: { method?: string }) => {
    if (!init || init.method !== 'POST') return { ok: true, json: async () => meta(finance) } as Response
    return { ok: true, json: async () => ({ result: { columns: [], rows: [], summary: { value: 7 } } }) } as Response
  }) as never
}

describe('Reports home KPI row', () => {
  it('without reports:financials the money tile is not shown; the count tiles are', async () => {
    mockFetch(false)
    render(<ReportsPage />)
    await screen.findByText('Inspections set')
    expect(screen.queryByText('Sales signed ($)')).toBeNull()
  })
  it('with reports:financials the money tile shows beside the counts, as one StatTiles row', async () => {
    mockFetch(true)
    render(<ReportsPage />)
    await screen.findByText('Sales signed ($)')
    await waitFor(() => expect(screen.getAllByText('$7').length).toBeGreaterThan(0))
  })
})
